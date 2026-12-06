import { DurableObject } from 'cloudflare:workers';
import { pruneActivity } from './activity';
import { AdminFeed, cleanText, MAX_CONTACT_CHARS, MAX_REASON_CHARS } from './admin-feed';
import { createUserReport, getChatProfile, getLevels, verifyUserToken, writeAudit, type ChatProfile, type Env, type LevelInfo } from './auth';
import { announceDmDeleted, deleteDirectMessage } from './dm-store';
import { CHAT_ACTIVITY_COOLDOWN_MS, cleanBody, createRateLimiter, GLOBAL_RETENTION_MS, HISTORY_PAGE, parseCursor } from './rules.mjs';
import { ack, event, keepAlive, parseIncoming } from './socket';

/** Message as sent to clients. */
export type GlobalMessage = {
  id: number;
  /** Clerk user id — already public on leaderboards; used to open the profile box. */
  userId: string;
  publicId: string;
  name: string;
  avatarUrl: string;
  body: string;
  at: number;
  /** Filled from user_progression when sent out (level ring). */
  level?: number;
  percentToNext?: number;
};

type Attachment = { profile: ChatProfile | null; profileAt: number };

const PROFILE_TTL_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_SOCKETS = 5000;
const LEVEL_TTL_MS = 10 * 60_000;
const RECENT_VERSION = 1;
const REPORT_REASONS = ['Spam', 'Harassment', 'Hate speech', 'Inappropriate', 'Other'];
/** One "typing" broadcast per person per this long (the client pings about every 3 s). */
const TYPING_GAP_MS = 2500;

function rowToMessage(row: Record<string, unknown>): GlobalMessage {
  return {
    id: Number(row.id),
    userId: String(row.user_id || ''),
    publicId: String(row.public_id || ''),
    name: String(row.username),
    avatarUrl: String(row.avatar_url || ''),
    body: String(row.body),
    at: Number(row.created_at),
  };
}

/**
 * Single instance (`global`). Holds every Community viewer's socket (guests too),
 * writes posts to D1 and broadcasts them. Keeps the latest page in memory.
 */
export class GlobalChat extends DurableObject<Env> {
  private recent: GlobalMessage[] | null = null;
  private limiter = createRateLimiter();
  private levels = new Map<string, LevelInfo & { at: number }>();
  private feed: AdminFeed;
  private reportLimiter = createRateLimiter({ count: 5, windowMs: 10 * 60_000 });
  private contactLimiter = createRateLimiter({ count: 3, windowMs: 10 * 60_000 });
  private reported = new Set<string>();
  private activitySent = new Map<string, number>();
  private typingAt = new Map<string, number>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    keepAlive(ctx);
    this.feed = new AdminFeed(ctx.storage.sql);
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/internal/contact' && request.method === 'POST') {
      return this.handleContact(request);
    }
    if (path === '/internal/report' && request.method === 'POST') {
      return this.handleDmReport(request);
    }
    if (request.headers.get('Upgrade') !== 'websocket') {
      return Response.json({ ok: true, service: 'usertypo-chat-global' });
    }
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) {
      return Response.json({ ok: false, error: 'busy' }, { status: 503 });
    }
    this.ctx.waitUntil(this.ensureAlarm());
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ profile: null, profileAt: 0 } satisfies Attachment);
    // Finish the handshake first; the latest page follows right after (usually from local storage).
    this.ctx.waitUntil(this.latest().then((messages) => event(server, 'global.init', { messages })).catch(() => {}));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const msg = parseIncoming(message);
    if (!msg) return;
    if (msg.t === 'auth') {
      await this.handleAuth(ws, msg.p, msg.id);
      return;
    }
    if (msg.t !== 'req') return;
    switch (msg.e) {
      case 'global.history':
        ack(ws, msg.id, { ok: true, messages: await this.withLevels(await this.history(parseCursor(msg.p.before))) });
        return;
      case 'global.send':
        await this.handleSend(ws, msg.p, msg.id);
        return;
      case 'global.delete':
        await this.handleDelete(ws, msg.p, msg.id);
        return;
      case 'global.report':
        await this.handleReport(ws, msg.p, msg.id);
        return;
      case 'global.typing':
        await this.handleTyping(ws, msg.id);
        return;
      case 'admin.history': {
        const profile = await this.currentProfile(ws);
        if (!profile?.isAdmin) return ack(ws, msg.id, { ok: false, error: 'forbidden' });
        ack(ws, msg.id, { ok: true, entries: this.feed.history(parseCursor(msg.p.before)) });
        return;
      }
      default:
        ack(ws, msg.id, { ok: false, error: 'unknown_event' });
    }
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try { ws.close(code >= 1000 && code !== 1005 && code !== 1006 && code !== 1015 ? code : 1000, 'closed'); } catch { /* already closed */ }
  }

  async alarm(): Promise<void> {
    const cutoff = Date.now() - GLOBAL_RETENTION_MS;
    await this.env.CHAT_DB.prepare('DELETE FROM chat_global WHERE created_at < ?').bind(cutoff).run();
    // Friend/follow activity lives 24 hours, like the notifications inbox.
    try {
      await pruneActivity(this.env.NOTIFY_DB, new Date(Date.now() - DAY_MS).toISOString());
    } catch (err) {
      console.warn('[chat] activity prune failed', err);
    }
    await this.ctx.storage.setAlarm(Date.now() + DAY_MS);
  }

  private async handleAuth(ws: WebSocket, p: Record<string, unknown>, id: string): Promise<void> {
    try {
      const userId = await verifyUserToken(this.env, String(p.token || ''));
      const profile = await getChatProfile(this.env, userId);
      ws.serializeAttachment({ profile, profileAt: Date.now() } satisfies Attachment);
      ack(ws, id, {
        ok: true,
        canPost: !profile.isBanned,
        isAdmin: profile.isAdmin,
        publicId: profile.publicId,
        userId: profile.userId,
        adminLatestId: profile.isAdmin ? this.feed.latestId() : 0,
      });
    } catch {
      ack(ws, id, { ok: false, error: 'unauthorized' });
    }
  }

  private async currentProfile(ws: WebSocket): Promise<ChatProfile | null> {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att?.profile) return null;
    if (Date.now() - att.profileAt < PROFILE_TTL_MS) return att.profile;
    const profile = await getChatProfile(this.env, att.profile.userId);
    ws.serializeAttachment({ profile, profileAt: Date.now() } satisfies Attachment);
    return profile;
  }

  private async handleSend(ws: WebSocket, p: Record<string, unknown>, id: string): Promise<void> {
    const profile = await this.currentProfile(ws);
    if (!profile) return ack(ws, id, { ok: false, error: 'sign_in_required' });
    if (profile.isBanned) return ack(ws, id, { ok: false, error: 'banned' });
    const cleaned = cleanBody(p.body);
    if (!cleaned.ok) return ack(ws, id, { ok: false, error: cleaned.error });
    if (!this.limiter.hit(profile.userId)) return ack(ws, id, { ok: false, error: 'rate_limited' });

    const now = Date.now();
    // Store the message and look up the poster's level at the same time.
    const [row] = await Promise.all([
      this.env.CHAT_DB
        .prepare('INSERT INTO chat_global (user_id, public_id, username, avatar_url, body, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
        .bind(profile.userId, profile.publicId, profile.name, profile.avatarUrl, cleaned.body, now)
        .first<{ id: number }>(),
      this.withLevels([{ id: 0, userId: profile.userId, publicId: '', name: '', avatarUrl: '', body: '', at: 0 }]),
    ]);
    if (!row) return ack(ws, id, { ok: false, error: 'store_failed' });

    const message: GlobalMessage = {
      id: Number(row.id),
      userId: profile.userId,
      publicId: profile.publicId,
      name: profile.name,
      avatarUrl: profile.avatarUrl,
      body: cleaned.body,
      at: now,
    };
    const [out] = await this.withLevels([message]); // level is cached by now: no network
    ack(ws, id, { ok: true, message: out });
    this.broadcast('global.new', out, ws);
    this.forwardActivity(profile.userId, cleaned.body, now);
    const recent = await this.latest();
    recent.push(out);
    if (recent.length > HISTORY_PAGE) recent.splice(0, recent.length - HISTORY_PAGE);
    this.saveRecent();
  }

  private async handleDelete(ws: WebSocket, p: Record<string, unknown>, id: string): Promise<void> {
    const profile = await this.currentProfile(ws);
    if (!profile?.isAdmin) return ack(ws, id, { ok: false, error: 'forbidden' });
    const messageId = parseCursor(p.id);
    if (!messageId) return ack(ws, id, { ok: false, error: 'bad_id' });
    if (p.kind === 'dm') {
      // A flagged DM (from the Admin channel): gone for both people.
      const deleted = await deleteDirectMessage(this.env, messageId);
      ack(ws, id, { ok: true });
      this.broadcastAdmins('admin.dm-deleted', { id: messageId });
      if (deleted) {
        this.ctx.waitUntil(announceDmDeleted(this.env, deleted));
        await writeAudit(this.env, profile.userId, 'chat_dm_delete', deleted.from, { message_id: messageId, body: deleted.body });
      }
      return;
    }
    const row = await this.env.CHAT_DB
      .prepare('UPDATE chat_global SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL RETURNING user_id, body')
      .bind(Date.now(), messageId)
      .first<{ user_id: string; body: string }>();
    if (this.recent) {
      this.recent = this.recent.filter((m) => m.id !== messageId);
      this.saveRecent();
    }
    ack(ws, id, { ok: true });
    this.broadcast('global.deleted', { id: messageId });
    if (row) {
      await writeAudit(this.env, profile.userId, 'chat_message_delete', row.user_id, {
        message_id: messageId,
        body: row.body,
      });
    }
  }

  /** A signed-in user flags a Community message. Goes to the Admin channel and user_reports. */
  private async handleReport(ws: WebSocket, p: Record<string, unknown>, id: string): Promise<void> {
    const profile = await this.currentProfile(ws);
    if (!profile) return ack(ws, id, { ok: false, error: 'sign_in_required' });
    const messageId = parseCursor(p.id);
    if (!messageId) return ack(ws, id, { ok: false, error: 'bad_id' });
    const reason = REPORT_REASONS.includes(String(p.reason)) ? String(p.reason) : 'Other';
    const note = cleanText(p.note, MAX_REASON_CHARS);
    if (reason === 'Other' && !note) return ack(ws, id, { ok: false, error: 'reason_required' });
    const key = `${profile.userId}:${messageId}`;
    if (this.reported.has(key)) return ack(ws, id, { ok: true, duplicate: true });
    if (!this.reportLimiter.hit(profile.userId)) return ack(ws, id, { ok: false, error: 'rate_limited' });

    const row = await this.env.CHAT_DB
      .prepare('SELECT id, user_id, public_id, username, body, created_at FROM chat_global WHERE id = ? AND deleted_at IS NULL')
      .bind(messageId)
      .first<Record<string, unknown>>();
    if (!row) return ack(ws, id, { ok: false, error: 'not_found' });
    if (String(row.user_id) === profile.userId) return ack(ws, id, { ok: false, error: 'own_message' });

    this.reported.add(key);
    if (this.reported.size > 20000) this.reported.clear();
    const author = { userId: String(row.user_id), publicId: String(row.public_id || ''), name: String(row.username) };
    const reporter = { userId: profile.userId, publicId: profile.publicId, name: profile.name };
    const entry = this.feed.add('report', `Flagged: ${reason}`, String(row.body), {
      source: 'community', reason, note, messageId, messageAt: Number(row.created_at), author, reporter,
    });
    ack(ws, id, { ok: true });
    this.broadcastAdmins('admin.new', entry);
    this.ctx.waitUntil(createUserReport(this.env, {
      reporterUserId: profile.userId,
      reportedUserId: author.userId,
      reportedPublicId: author.publicId,
      reason: 'Chat message',
      details: `${reason}${note ? ` — ${note}` : ''}\nCommunity chat message #${messageId} (${new Date(Number(row.created_at)).toISOString()}):\n${row.body}`,
    }));
  }

  /** A flagged DM, sent by the reporter's UserHub (which already checked and rate limited it). */
  private async handleDmReport(request: Request): Promise<Response> {
    let b: Record<string, unknown> = {};
    try { b = await request.json() as Record<string, unknown>; } catch { /* empty */ }
    const person = (v: unknown) => {
      const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
      return { userId: cleanText(o.userId, 128), publicId: cleanText(o.publicId, 64), name: cleanText(o.name, 80) };
    };
    const reason = REPORT_REASONS.includes(String(b.reason)) ? String(b.reason) : 'Other';
    const messageId = parseCursor(b.messageId);
    const body = cleanText(b.body, 1000);
    if (!messageId || !body) return Response.json({ ok: false, error: 'bad_request' }, { status: 400 });
    const entry = this.feed.add('report', `Flagged DM: ${reason}`, body, {
      source: 'dm',
      reason,
      note: cleanText(b.note, MAX_REASON_CHARS),
      messageId,
      messageAt: Number(b.messageAt) || 0,
      author: person(b.author),
      reporter: person(b.reporter),
    });
    this.broadcastAdmins('admin.new', entry);
    return Response.json({ ok: true });
  }

  /** "X is typing..." for everyone else viewing Community. Signed-in posters only, throttled per person. */
  private async handleTyping(ws: WebSocket, id: string): Promise<void> {
    const profile = await this.currentProfile(ws);
    if (!profile || profile.isBanned) return ack(ws, id, { ok: false, error: 'sign_in_required' });
    const now = Date.now();
    if (now - (this.typingAt.get(profile.userId) || 0) < TYPING_GAP_MS) return ack(ws, id, { ok: true });
    this.typingAt.set(profile.userId, now);
    if (this.typingAt.size > 5000) this.typingAt.clear();
    ack(ws, id, { ok: true });
    this.broadcast('global.typing', { userId: profile.userId, name: profile.name }, ws);
  }

  /** Contact-form copy from the gateway (POST /contact). Rate limited per IP. */
  private async handleContact(request: Request): Promise<Response> {
    const ip = request.headers.get('X-Chat-Client-Ip') || 'unknown';
    let body: Record<string, unknown> = {};
    try { body = await request.json() as Record<string, unknown>; } catch { /* empty */ }
    const name = cleanText(body.name, 80);
    const email = cleanText(body.email, 160);
    const problem = cleanText(body.problem, 80) || 'Contact';
    const description = cleanText(body.description, MAX_CONTACT_CHARS);
    if (!name || !email || !description) return Response.json({ ok: false, error: 'bad_request' }, { status: 400 });
    if (!this.contactLimiter.hit(ip)) return Response.json({ ok: false, error: 'rate_limited' }, { status: 429 });
    let sender: Record<string, unknown> | null = null;
    const token = String(body.token || '');
    if (token) {
      try {
        const profile = await getChatProfile(this.env, await verifyUserToken(this.env, token));
        sender = { userId: profile.userId, publicId: profile.publicId, name: profile.name };
      } catch { /* sent as a guest */ }
    }
    const entry = this.feed.add('contact', problem, description, { name, email, problem, sender });
    this.broadcastAdmins('admin.new', entry);
    return Response.json({ ok: true });
  }

  /**
   * Tell the poster's hub, which notifies their friends and followers (it applies the real
   * 30-minute cooldown). The memory copy here just avoids a hub call for every message.
   */
  private forwardActivity(userId: string, body: string, now: number): void {
    const last = this.activitySent.get(userId) || 0;
    if (now - last < CHAT_ACTIVITY_COOLDOWN_MS) return;
    this.activitySent.set(userId, now);
    if (this.activitySent.size > 5000) this.activitySent.clear();
    const hub = this.env.USER_HUB.get(this.env.USER_HUB.idFromName(`user:${userId}`));
    this.ctx.waitUntil(hub.fetch('https://chat.internal/internal/activity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, kind: 'chat', body: body.slice(0, 300) }),
    }).catch((err) => console.warn('[chat] activity forward failed', err)));
  }

  private broadcastAdmins(e: string, p: unknown): void {
    for (const sock of this.ctx.getWebSockets()) {
      const att = sock.deserializeAttachment() as Attachment | null;
      if (att?.profile?.isAdmin) event(sock, e, p);
    }
  }

  /**
   * Latest page (with levels), oldest first. Memory while awake; the object's own storage after
   * it wakes from hibernation (no D1 or Supabase call); D1 only the very first time.
   */
  private async latest(): Promise<GlobalMessage[]> {
    if (this.recent) return this.recent;
    const stored = await this.ctx.storage.get<{ v: number; at: number; messages: GlobalMessage[] }>('recent');
    if (stored && stored.v === RECENT_VERSION && Array.isArray(stored.messages)) {
      this.recent = stored.messages;
      // Levels in the stored copy may be old: refresh in the background for next time.
      if (Date.now() - stored.at > LEVEL_TTL_MS) this.ctx.waitUntil(this.refreshRecentLevels());
      return this.recent;
    }
    this.recent = await this.withLevels(await this.history(0));
    this.saveRecent();
    return this.recent;
  }

  private saveRecent(): void {
    if (!this.recent) return;
    this.ctx.waitUntil(this.ctx.storage.put('recent', { v: RECENT_VERSION, at: Date.now(), messages: this.recent }).catch(() => {}));
  }

  private async refreshRecentLevels(): Promise<void> {
    if (!this.recent) return;
    this.recent = await this.withLevels(this.recent);
    this.saveRecent();
  }

  private async ensureAlarm(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + DAY_MS);
  }

  /** One page of messages older than `before` (or the newest page), oldest first. */
  private async history(before: number): Promise<GlobalMessage[]> {
    const stmt = before
      ? this.env.CHAT_DB.prepare(
        'SELECT id, user_id, public_id, username, avatar_url, body, created_at FROM chat_global WHERE deleted_at IS NULL AND id < ? ORDER BY id DESC LIMIT ?',
      ).bind(before, HISTORY_PAGE)
      : this.env.CHAT_DB.prepare(
        'SELECT id, user_id, public_id, username, avatar_url, body, created_at FROM chat_global WHERE deleted_at IS NULL ORDER BY id DESC LIMIT ?',
      ).bind(HISTORY_PAGE);
    const { results } = await stmt.all<Record<string, unknown>>();
    return (results || []).map(rowToMessage).reverse();
  }

  /** Copies of `messages` with each poster's level (cached 10 min). Never throws. */
  private async withLevels(messages: GlobalMessage[]): Promise<GlobalMessage[]> {
    const now = Date.now();
    const missing = [...new Set(messages.map((m) => m.userId).filter((id) => {
      const hit = id && this.levels.get(id);
      return id && (!hit || now - hit.at > LEVEL_TTL_MS);
    }))];
    if (missing.length) {
      const found = await getLevels(this.env, missing);
      for (const id of missing) this.levels.set(id, { ...(found[id] || { level: 1, percentToNext: 0 }), at: now });
      if (this.levels.size > 5000) this.levels.clear();
    }
    return messages.map((m) => {
      const info = this.levels.get(m.userId);
      return info ? { ...m, level: info.level, percentToNext: info.percentToNext } : { ...m };
    });
  }

  private broadcast(e: string, p: unknown, except?: WebSocket): void {
    for (const sock of this.ctx.getWebSockets()) {
      if (sock !== except) event(sock, e, p);
    }
  }
}
