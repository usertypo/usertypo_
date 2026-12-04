import { DurableObject } from 'cloudflare:workers';
import { getChatProfile, getLevels, verifyUserToken, writeAudit, type ChatProfile, type Env, type LevelInfo } from './auth';
import { cleanBody, createRateLimiter, GLOBAL_RETENTION_MS, HISTORY_PAGE, parseCursor } from './rules.mjs';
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

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    keepAlive(ctx);
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return Response.json({ ok: true, service: 'usertypo-chat-global' });
    }
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) {
      return Response.json({ ok: false, error: 'busy' }, { status: 503 });
    }
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + DAY_MS);
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ profile: null, profileAt: 0 } satisfies Attachment);
    event(server, 'global.init', { messages: await this.withLevels(await this.latest()) });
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
    await this.ctx.storage.setAlarm(Date.now() + DAY_MS);
  }

  private async handleAuth(ws: WebSocket, p: Record<string, unknown>, id: string): Promise<void> {
    try {
      const userId = await verifyUserToken(this.env, String(p.token || ''));
      const profile = await getChatProfile(this.env, userId);
      ws.serializeAttachment({ profile, profileAt: Date.now() } satisfies Attachment);
      ack(ws, id, { ok: true, canPost: !profile.isBanned, isAdmin: profile.isAdmin, publicId: profile.publicId });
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
    const row = await this.env.CHAT_DB
      .prepare('INSERT INTO chat_global (user_id, public_id, username, avatar_url, body, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
      .bind(profile.userId, profile.publicId, profile.name, profile.avatarUrl, cleaned.body, now)
      .first<{ id: number }>();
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
    const recent = await this.latest();
    recent.push(message);
    if (recent.length > HISTORY_PAGE) recent.splice(0, recent.length - HISTORY_PAGE);
    const [out] = await this.withLevels([message]);
    ack(ws, id, { ok: true, message: out });
    this.broadcast('global.new', out, ws);
  }

  private async handleDelete(ws: WebSocket, p: Record<string, unknown>, id: string): Promise<void> {
    const profile = await this.currentProfile(ws);
    if (!profile?.isAdmin) return ack(ws, id, { ok: false, error: 'forbidden' });
    const messageId = parseCursor(p.id);
    if (!messageId) return ack(ws, id, { ok: false, error: 'bad_id' });
    const row = await this.env.CHAT_DB
      .prepare('UPDATE chat_global SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL RETURNING user_id, body')
      .bind(Date.now(), messageId)
      .first<{ user_id: string; body: string }>();
    if (this.recent) this.recent = this.recent.filter((m) => m.id !== messageId);
    ack(ws, id, { ok: true });
    this.broadcast('global.deleted', { id: messageId });
    if (row) {
      await writeAudit(this.env, profile.userId, 'chat_message_delete', row.user_id, {
        message_id: messageId,
        body: row.body,
      });
    }
  }

  /** Latest page, oldest first. Cached in memory while the object is awake. */
  private async latest(): Promise<GlobalMessage[]> {
    if (!this.recent) this.recent = await this.history(0);
    return this.recent;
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
