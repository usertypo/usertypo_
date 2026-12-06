import { DurableObject } from 'cloudflare:workers';
import {
  activityEnabled, countFollowers, dropFollows, fanOut, listFollowing, setActivityEnabled, setFollow, type ActivityKind, type ClientNotification,
} from './activity';
import { cleanText, MAX_REASON_CHARS } from './admin-feed';
import {
  blockExists, canDirectMessage, createUserReport, getChatProfile, getFriendIds, getPbSession, recordPresenceEdge, writeFollowerCounts,
  type ChatProfile, type Env,
} from './auth';
import { announceDmDeleted, deleteDirectMessage } from './dm-store';
import {
  activityAudience, aggregatePresence, CHAT_ACTIVITY_COOLDOWN_MS, chatText, cleanBody, cleanTabState, convKey, createRateLimiter,
  HISTORY_PAGE, parseCursor, PB_MAX_AGE_MS, pbText, pbThrottle, PRESENCE_GRACE_MS,
} from './rules.mjs';
import { ack, event, keepAlive, parseIncoming } from './socket';

/** DM as sent to clients. */
export type DirectMessage = {
  id: number;
  from: string;
  to: string;
  body: string;
  at: number;
};

type TabState = 'online' | 'away';
type Presence = TabState | 'offline';
type Attachment = { userId: string; state?: TabState };

const MAX_SOCKETS_PER_USER = 8;
const PROFILE_TTL_MS = 5 * 60_000;
const PERMISSION_TTL_MS = 60_000;
const MAX_CONVERSATIONS = 200;
const FRIENDS_TTL_MS = 10 * 60_000;
const MAX_PRESENCE_PEERS = 200;
const FRIENDS_CHANGED_LIMIT = { count: 10, windowMs: 10_000 };
const FOLLOW_LIMIT = { count: 30, windowMs: 60_000 };
const PB_SHARE_LIMIT = { count: 10, windowMs: 60_000 };
const SHARED_PB_MEMORY = 50;
/** Typing pings: the client sends at most one every ~3 s while typing. */
const TYPING_LIMIT = { count: 40, windowMs: 60_000 };
const REPORT_LIMIT = { count: 5, windowMs: 10 * 60_000 };
const DELETE_LIMIT = { count: 30, windowMs: 60_000 };
const REPORT_REASONS = ['Spam', 'Harassment', 'Hate speech', 'Inappropriate', 'Other'];

/**
 * One per signed-in user (`user:<clerkId>`). Holds that user's live sockets.
 *
 * - Chat: `dm.*` / `conv.*`. Senders can delete their own DMs (gone for both people); the recipient can
 *   flag one, which lands in the Admin channel (GlobalChat). `dm.typing` pings the friend's tabs.
 * - Presence: each tab reports online (visible) or away (background). The user is
 *   online if any tab is visible, away if all are hidden, and offline once no tab
 *   has been connected for PRESENCE_GRACE_MS. Only changes are sent, hub to hub,
 *   to friends' hubs (`presence.update`). Nothing polls.
 * - Pushes: `notify.new` (a new inbox notification, from the notifications worker)
 *   and `friends.changed` (friend list or requests changed; refetch them).
 * - Activity: `follow.*` / `prefs.*` requests, `pb.share` after a saved PB, and
 *   `/internal/activity` from GlobalChat after a Community post. The actor's hub tells
 *   friends and followers (see activity.ts), throttled per actor.
 */
export class UserHub extends DurableObject<Env> {
  private limiter = createRateLimiter();
  private friendsLimiter = createRateLimiter(FRIENDS_CHANGED_LIMIT);
  private followLimiter = createRateLimiter(FOLLOW_LIMIT);
  private pbLimiter = createRateLimiter(PB_SHARE_LIMIT);
  private typingLimiter = createRateLimiter(TYPING_LIMIT);
  private reportLimiter = createRateLimiter(REPORT_LIMIT);
  private deleteLimiter = createRateLimiter(DELETE_LIMIT);
  private profile: { value: ChatProfile; at: number } | null = null;
  private permissions = new Map<string, { ok: boolean; at: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    keepAlive(ctx);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Called by another UserHub after a DM to this user has been stored.
    if (url.pathname === '/internal/deliver' && request.method === 'POST') {
      const body = await request.json() as { message?: DirectMessage };
      const message = body.message;
      if (message && this.ctx.getWebSockets().length) {
        const unread = await this.unreadTotal(message.to);
        this.broadcast('dm.new', { message, unread });
      }
      return Response.json({ ok: true });
    }

    // A friend is typing to this user (sent by their hub).
    if (url.pathname === '/internal/typing' && request.method === 'POST') {
      const body = await request.json() as { from?: string };
      const from = String(body.from || '');
      if (from) this.broadcast('dm.typing', { from });
      return Response.json({ ok: true });
    }

    // A DM in one of this user's conversations was deleted (by its sender or an admin).
    if (url.pathname === '/internal/dm-deleted' && request.method === 'POST') {
      const body = await request.json() as { userId?: string; peerId?: string; id?: number; last?: unknown };
      const userId = String(body.userId || '');
      if (userId && this.ctx.getWebSockets().length) {
        this.broadcast('dm.deleted', { id: Number(body.id), peerId: String(body.peerId || ''), last: body.last || null, unread: await this.unreadTotal(userId) });
      }
      return Response.json({ ok: true });
    }

    // A friend's presence changed (sent by their hub).
    if (url.pathname === '/internal/presence' && request.method === 'POST') {
      const body = await request.json() as { from?: string; state?: string };
      const from = String(body.from || '');
      const state = body.state === 'online' || body.state === 'away' ? body.state : 'offline';
      if (from) this.broadcast('presence.update', { userId: from, state });
      return Response.json({ ok: true });
    }

    // A friend's hub asking for this user's presence (snapshot on connect).
    if (url.pathname === '/internal/presence-state') {
      return Response.json({ ok: true, state: await this.currentPresence() });
    }

    // The other side of a friend action (request, accept, decline, remove, block).
    if (url.pathname === '/internal/friends-changed' && request.method === 'POST') {
      const body = await request.json() as { from?: string };
      await this.forgetFriend(String(body.from || ''));
      this.broadcast('friends.changed', { userId: String(body.from || '') });
      return Response.json({ ok: true });
    }

    // A notification the notifications worker just stored for this user.
    if (url.pathname === '/internal/notify' && request.method === 'POST') {
      const body = await request.json() as { notification?: { type?: string; data?: Record<string, unknown> } };
      const notification = body.notification;
      if (notification) {
        this.broadcast('notify.new', { notification });
        if (notification.type === 'friend_request' || notification.type === 'friend_accepted') {
          const data = notification.data || {};
          const from = String(data.from_user_id || data.friend_user_id || '');
          await this.forgetFriend(from);
          this.broadcast('friends.changed', { userId: from });
        }
      }
      return Response.json({ ok: true });
    }

    // GlobalChat: this user just posted in Community.
    if (url.pathname === '/internal/activity' && request.method === 'POST') {
      const body = await request.json() as { userId?: string; kind?: string; body?: string };
      const actorId = String(body.userId || '');
      if (actorId && body.kind === 'chat') {
        this.ctx.waitUntil(this.chatActivity(actorId, String(body.body || '')).catch((err) => console.warn('[chat] activity failed', err)));
      }
      return Response.json({ ok: true });
    }

    if (request.headers.get('Upgrade') !== 'websocket') {
      return Response.json({ ok: true, service: 'usertypo-chat-user' });
    }

    // Set by the gateway after verifying the Clerk token; never taken from the client.
    const userId = request.headers.get('X-Chat-User-Id') || '';
    if (!userId) return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });

    const existing = this.ctx.getWebSockets();
    if (existing.length >= MAX_SOCKETS_PER_USER) {
      try { existing[0].close(4000, 'replaced'); } catch { /* ignore */ }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    // The tab says whether it starts visible, so a background tab doesn't flash "online".
    server.serializeAttachment({ userId, state: cleanTabState(url.searchParams.get('state')) } satisfies Attachment);
    await this.ctx.storage.put('presence:me', userId);
    event(server, 'hub.ready', { userId, unread: await this.unreadTotal(userId) });
    this.ctx.waitUntil(this.presenceChanged().catch((err) => console.warn('[chat] presence failed', err)));
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { 'Sec-WebSocket-Protocol': 'usertypo-chat' },
    });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const msg = parseIncoming(message);
    if (!msg || msg.t !== 'req') return;
    const att = ws.deserializeAttachment() as Attachment | null;
    const userId = att?.userId;
    if (!userId) {
      ws.close(4401, 'unauthorized');
      return;
    }
    const peerId = String(msg.p.peerId || '').slice(0, 128);

    switch (msg.e) {
      case 'conv.list':
        ack(ws, msg.id, { ok: true, conversations: await this.conversations(userId) });
        return;
      case 'dm.history':
        if (!peerId) return ack(ws, msg.id, { ok: false, error: 'bad_peer' });
        // Warm the send checks while the user reads, so their first message doesn't wait on Supabase.
        this.ctx.waitUntil(Promise.all([this.ownProfile(userId), this.allowed(userId, peerId)]).catch(() => {}));
        ack(ws, msg.id, { ok: true, messages: await this.history(userId, peerId, parseCursor(msg.p.before)) });
        return;
      case 'dm.read':
        if (!peerId) return ack(ws, msg.id, { ok: false, error: 'bad_peer' });
        await this.env.CHAT_DB
          .prepare('UPDATE chat_conv SET unread = 0 WHERE user_id = ? AND peer_id = ? AND unread > 0')
          .bind(userId, peerId)
          .run();
        {
          const unread = await this.unreadTotal(userId);
          ack(ws, msg.id, { ok: true, unread });
          this.broadcast('dm.read', { peerId, unread }, ws);
        }
        return;
      case 'dm.send':
        await this.handleSend(ws, userId, peerId, msg.p.body, msg.id);
        return;
      case 'dm.typing':
        await this.handleTyping(ws, userId, peerId, msg.id);
        return;
      case 'dm.delete':
        await this.handleDelete(ws, userId, peerId, parseCursor(msg.p.id), msg.id);
        return;
      case 'dm.report':
        await this.handleReport(ws, userId, peerId, msg.p, msg.id);
        return;
      case 'presence.set':
        ws.serializeAttachment({ userId, state: cleanTabState(msg.p.state) } satisfies Attachment);
        ack(ws, msg.id, { ok: true });
        await this.presenceChanged();
        return;
      case 'presence.snapshot':
        ack(ws, msg.id, { ok: true, presence: await this.friendsPresence(userId) });
        return;
      case 'friends.changed':
        await this.handleFriendsChanged(ws, userId, peerId, msg.id);
        return;
      case 'follow.set':
        await this.handleFollow(ws, userId, peerId, msg.p.on !== false, msg.id);
        return;
      case 'follow.list':
        ack(ws, msg.id, { ok: true, following: await listFollowing(this.env.NOTIFY_DB, userId) });
        return;
      case 'follow.drop':
        // After a block: no follows either way between the two.
        if (!peerId || peerId === userId) return ack(ws, msg.id, { ok: false, error: 'bad_peer' });
        if (!this.followLimiter.hit(userId)) return ack(ws, msg.id, { ok: false, error: 'rate_limited' });
        await dropFollows(this.env.NOTIFY_DB, userId, peerId);
        this.syncFollowerCounts([userId, peerId]);
        ack(ws, msg.id, { ok: true });
        this.broadcast('follow.changed', { peerId, following: false }, ws);
        return;
      case 'prefs.get':
        ack(ws, msg.id, { ok: true, activity: await activityEnabled(this.env.NOTIFY_DB, userId) });
        return;
      case 'prefs.set':
        if (!this.followLimiter.hit(userId)) return ack(ws, msg.id, { ok: false, error: 'rate_limited' });
        await setActivityEnabled(this.env.NOTIFY_DB, userId, msg.p.activity !== false);
        ack(ws, msg.id, { ok: true, activity: msg.p.activity !== false });
        return;
      case 'pb.share':
        await this.handlePbShare(ws, userId, String(msg.p.sessionId || '').slice(0, 64), msg.id);
        return;
      default:
        ack(ws, msg.id, { ok: false, error: 'unknown_event' });
    }
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try { ws.close(code >= 1000 && code !== 1005 && code !== 1006 && code !== 1015 ? code : 1000, 'closed'); } catch { /* already closed */ }
    await this.presenceChanged(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try { ws.close(1011, 'error'); } catch { /* already closed */ }
    await this.presenceChanged(ws);
  }

  /** Runs PRESENCE_GRACE_MS after the last tab closed: still nobody here means offline. */
  async alarm(): Promise<void> {
    if (this.liveSockets().length) return;
    if (await this.publishPresence('offline')) {
      const me = await this.ctx.storage.get<string>('presence:me');
      if (me) await recordPresenceEdge(this.env, me, false);
    }
  }

  // ---- presence ----

  private liveSockets(except?: WebSocket): WebSocket[] {
    return this.ctx.getWebSockets().filter((s) => s !== except && s.readyState <= 1);
  }

  private tabPresence(sockets: WebSocket[]): Presence {
    return aggregatePresence(sockets.map((s) => {
      const att = s.deserializeAttachment() as Attachment | null;
      return cleanTabState(att?.state);
    }));
  }

  /** What friends should see now. In the grace period after the last tab closes, the last state holds. */
  private async currentPresence(): Promise<Presence> {
    const live = this.liveSockets();
    if (live.length) return this.tabPresence(live);
    const last = (await this.ctx.storage.get<Presence>('presence:last')) || 'offline';
    if (last === 'offline') return last;
    const emptyAt = await this.ctx.storage.get<number>('presence:emptyAt');
    // Safety net in case the alarm never ran.
    if (!emptyAt || Date.now() - emptyAt > PRESENCE_GRACE_MS * 3) return 'offline';
    return last;
  }

  /** Recompute after a tab opened, closed or changed visibility. */
  private async presenceChanged(closing?: WebSocket): Promise<void> {
    const live = this.liveSockets(closing);
    if (!live.length) {
      // Don't announce offline yet: a reload or page change reconnects within a second or two.
      await this.ctx.storage.put('presence:emptyAt', Date.now());
      await this.ctx.storage.setAlarm(Date.now() + PRESENCE_GRACE_MS);
      return;
    }
    await this.ctx.storage.delete('presence:emptyAt');
    const wasOffline = ((await this.ctx.storage.get<Presence>('presence:last')) || 'offline') === 'offline';
    if (await this.publishPresence(this.tabPresence(live)) && wasOffline) {
      const me = await this.ctx.storage.get<string>('presence:me');
      if (me) this.ctx.waitUntil(recordPresenceEdge(this.env, me, true));
    }
  }

  /** Sends a new state to every friend's hub. Returns false when nothing changed. */
  private async publishPresence(next: Presence): Promise<boolean> {
    const last = (await this.ctx.storage.get<Presence>('presence:last')) || 'offline';
    if (last === next) return false;
    await this.ctx.storage.put('presence:last', next);
    const me = await this.ctx.storage.get<string>('presence:me');
    if (!me) return true;
    const ids = (await this.friendIds(me)).slice(0, MAX_PRESENCE_PEERS);
    await Promise.allSettled(ids.map((id) => this.hub(id).fetch('https://chat.internal/internal/presence', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: me, state: next }),
    })));
    return true;
  }

  /** Each friend's presence, asked of their hubs directly (in parallel). */
  private async friendsPresence(userId: string): Promise<Record<string, Presence>> {
    const ids = (await this.friendIds(userId)).slice(0, MAX_PRESENCE_PEERS);
    const out: Record<string, Presence> = {};
    await Promise.all(ids.map(async (id) => {
      try {
        const res = await this.hub(id).fetch('https://chat.internal/internal/presence-state');
        const body = await res.json() as { state?: string };
        out[id] = body.state === 'online' || body.state === 'away' ? body.state : 'offline';
      } catch {
        out[id] = 'offline';
      }
    }));
    return out;
  }

  /** Friend ids, cached in this object's storage. A failed refresh keeps the old list. */
  private async friendIds(userId: string): Promise<string[]> {
    const cached = await this.ctx.storage.get<{ ids: string[]; at: number }>('friends');
    if (cached && Date.now() - cached.at < FRIENDS_TTL_MS) return cached.ids;
    const ids = await getFriendIds(this.env, userId);
    if (!ids) return cached ? cached.ids : [];
    await this.ctx.storage.put('friends', { ids, at: Date.now() });
    return ids;
  }

  /** Drops cached friend data so the next use rereads it from Supabase. */
  private async forgetFriend(peerId: string): Promise<void> {
    await this.ctx.storage.delete('friends');
    if (peerId) {
      this.permissions.delete(peerId);
      await this.ctx.storage.delete(`perm:${peerId}`);
    }
  }

  /** The client changed a friendship with peerId: refresh both sides. */
  private async handleFriendsChanged(ws: WebSocket, userId: string, peerId: string, id: string): Promise<void> {
    if (!peerId || peerId === userId) return ack(ws, id, { ok: false, error: 'bad_peer' });
    if (!this.friendsLimiter.hit(userId)) return ack(ws, id, { ok: false, error: 'rate_limited' });
    await this.forgetFriend(peerId);
    ack(ws, id, { ok: true });
    this.broadcast('friends.changed', { userId: peerId }, ws);
    this.ctx.waitUntil(this.hub(peerId).fetch('https://chat.internal/internal/friends-changed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: userId }),
    }).catch((err) => console.warn('[chat] friends-changed failed', err)));
  }

  private hub(userId: string): DurableObjectStub {
    return this.env.USER_HUB.get(this.env.USER_HUB.idFromName(`user:${userId}`));
  }

  private async handleSend(
    ws: WebSocket,
    userId: string,
    peerId: string,
    rawBody: unknown,
    id: string,
  ): Promise<void> {
    if (!peerId || peerId === userId) return ack(ws, id, { ok: false, error: 'bad_peer' });
    const cleaned = cleanBody(rawBody);
    if (!cleaned.ok) return ack(ws, id, { ok: false, error: cleaned.error });
    if (!this.limiter.hit(userId)) return ack(ws, id, { ok: false, error: 'rate_limited' });

    // Both checks at once (each is cached in DO storage, so usually no network at all).
    const [profile, ok] = await Promise.all([this.ownProfile(userId), this.allowed(userId, peerId)]);
    if (profile.isBanned) return ack(ws, id, { ok: false, error: 'banned' });
    if (!ok) return ack(ws, id, { ok: false, error: 'not_friends' });

    const now = Date.now();
    const preview = cleaned.body.slice(0, 140);
    const db = this.env.CHAT_DB;
    const [inserted] = await db.batch([
      db.prepare('INSERT INTO chat_dm (conv_key, sender_id, recipient_id, body, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id')
        .bind(convKey(userId, peerId), userId, peerId, cleaned.body, now),
      db.prepare(
        `INSERT INTO chat_conv (user_id, peer_id, last_body, last_at, unread) VALUES (?, ?, ?, ?, 0)
         ON CONFLICT (user_id, peer_id) DO UPDATE SET last_body = excluded.last_body, last_at = excluded.last_at`,
      ).bind(userId, peerId, preview, now),
      db.prepare(
        `INSERT INTO chat_conv (user_id, peer_id, last_body, last_at, unread) VALUES (?, ?, ?, ?, 1)
         ON CONFLICT (user_id, peer_id) DO UPDATE SET last_body = excluded.last_body, last_at = excluded.last_at, unread = chat_conv.unread + 1`,
      ).bind(peerId, userId, preview, now),
    ]);
    const newId = Number((inserted.results?.[0] as { id?: number } | undefined)?.id || 0);
    if (!newId) return ack(ws, id, { ok: false, error: 'store_failed' });

    const message: DirectMessage = { id: newId, from: userId, to: peerId, body: cleaned.body, at: now };
    ack(ws, id, { ok: true, message });
    // The sender's other tabs.
    this.broadcast('dm.new', { message }, ws);

    const peerHub = this.env.USER_HUB.get(this.env.USER_HUB.idFromName(`user:${peerId}`));
    this.ctx.waitUntil(
      peerHub.fetch('https://chat.internal/internal/deliver', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      }).catch((err) => console.warn('[chat] deliver failed', err)),
    );
  }

  /** "Typing..." for the friend's open tabs. Friends only. */
  private async handleTyping(ws: WebSocket, userId: string, peerId: string, id: string): Promise<void> {
    if (!peerId || peerId === userId) return ack(ws, id, { ok: false, error: 'bad_peer' });
    if (!this.typingLimiter.hit(userId)) return ack(ws, id, { ok: false, error: 'rate_limited' });
    if (!await this.allowed(userId, peerId)) return ack(ws, id, { ok: false, error: 'not_friends' });
    ack(ws, id, { ok: true });
    this.ctx.waitUntil(this.hub(peerId).fetch('https://chat.internal/internal/typing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: userId }),
    }).catch(() => { /* typing is best effort */ }));
  }

  /** The sender deletes their own message: gone for both people, everywhere. */
  private async handleDelete(ws: WebSocket, userId: string, peerId: string, messageId: number, id: string): Promise<void> {
    if (!peerId || !messageId) return ack(ws, id, { ok: false, error: 'bad_id' });
    if (!this.deleteLimiter.hit(userId)) return ack(ws, id, { ok: false, error: 'rate_limited' });
    const deleted = await deleteDirectMessage(this.env, messageId, userId);
    if (!deleted) return ack(ws, id, { ok: false, error: 'not_found' });
    const unread = await this.unreadTotal(userId);
    ack(ws, id, { ok: true, last: deleted.last });
    this.broadcast('dm.deleted', { id: messageId, peerId: deleted.to, last: deleted.last, unread }, ws);
    this.ctx.waitUntil(announceDmDeleted(this.env, deleted, userId));
  }

  /** The recipient flags a DM. It goes to the Admin channel (with the message and its sender) and user_reports. */
  private async handleReport(ws: WebSocket, userId: string, peerId: string, p: Record<string, unknown>, id: string): Promise<void> {
    const messageId = parseCursor(p.id);
    if (!peerId || !messageId) return ack(ws, id, { ok: false, error: 'bad_id' });
    const reason = REPORT_REASONS.includes(String(p.reason)) ? String(p.reason) : 'Other';
    const note = cleanText(p.note, MAX_REASON_CHARS);
    if (reason === 'Other' && !note) return ack(ws, id, { ok: false, error: 'reason_required' });
    const seenKey = `reported:${messageId}`;
    if (await this.ctx.storage.get(seenKey)) return ack(ws, id, { ok: true, duplicate: true });
    if (!this.reportLimiter.hit(userId)) return ack(ws, id, { ok: false, error: 'rate_limited' });

    const row = await this.env.CHAT_DB
      .prepare('SELECT id, sender_id, recipient_id, body, created_at FROM chat_dm WHERE id = ? AND conv_key = ? AND deleted_at IS NULL')
      .bind(messageId, convKey(userId, peerId))
      .first<{ id: number; sender_id: string; recipient_id: string; body: string; created_at: number }>();
    if (!row) return ack(ws, id, { ok: false, error: 'not_found' });
    // Only messages sent to you can be flagged.
    if (String(row.sender_id) === userId) return ack(ws, id, { ok: false, error: 'own_message' });

    const [reporterProfile, authorProfile] = await Promise.all([
      this.ownProfile(userId),
      getChatProfile(this.env, String(row.sender_id)).catch(() => null),
    ]);
    const author = { userId: String(row.sender_id), publicId: authorProfile?.publicId || '', name: authorProfile?.name || 'Unknown player' };
    const reporter = { userId, publicId: reporterProfile.publicId, name: reporterProfile.name };
    const res = await this.env.GLOBAL_CHAT.get(this.env.GLOBAL_CHAT.idFromName('global')).fetch('https://chat.internal/internal/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'dm', reason, note, messageId, messageAt: Number(row.created_at), body: String(row.body), author, reporter,
      }),
    }).catch(() => null);
    if (!res || !res.ok) return ack(ws, id, { ok: false, error: 'report_failed' });
    await this.ctx.storage.put(seenKey, Date.now());
    ack(ws, id, { ok: true });
    this.ctx.waitUntil(createUserReport(this.env, {
      reporterUserId: userId,
      reportedUserId: author.userId,
      reportedPublicId: author.publicId,
      reason: 'Chat message',
      details: `${reason}${note ? ` (${note})` : ''}\nDirect message #${messageId} (${new Date(Number(row.created_at)).toISOString()}):\n${row.body}`,
    }));
  }

  // Memory is wiped when the object hibernates between messages, so these caches are
  // backed by the object's own storage (local, ~1 ms) to avoid Supabase round trips on every send.
  private async ownProfile(userId: string): Promise<ChatProfile> {
    const now = Date.now();
    if (!this.profile || now - this.profile.at >= PROFILE_TTL_MS) {
      const stored = await this.ctx.storage.get<{ value: ChatProfile; at: number }>('profile');
      if (stored && stored.value.userId === userId) this.profile = stored;
    }
    // Profiles cached before visibility was stored are refetched once.
    if (this.profile && now - this.profile.at < PROFILE_TTL_MS && this.profile.value.visibility !== undefined) {
      return this.profile.value;
    }
    const value = await getChatProfile(this.env, userId);
    this.profile = { value, at: Date.now() };
    await this.ctx.storage.put('profile', this.profile);
    return value;
  }

  private async allowed(userId: string, peerId: string): Promise<boolean> {
    const now = Date.now();
    let cached = this.permissions.get(peerId);
    if (!cached || now - cached.at >= PERMISSION_TTL_MS) {
      cached = await this.ctx.storage.get<{ ok: boolean; at: number }>(`perm:${peerId}`);
      if (cached) this.permissions.set(peerId, cached);
    }
    if (cached && now - cached.at < PERMISSION_TTL_MS) return cached.ok;
    const ok = await canDirectMessage(this.env, userId, peerId);
    const entry = { ok, at: Date.now() };
    this.permissions.set(peerId, entry);
    await this.ctx.storage.put(`perm:${peerId}`, entry);
    return ok;
  }

  // ---- follows and activity ----

  private async handleFollow(ws: WebSocket, userId: string, peerId: string, on: boolean, id: string): Promise<void> {
    if (!peerId || peerId === userId || !/^[A-Za-z0-9_]+$/.test(peerId)) return ack(ws, id, { ok: false, error: 'bad_peer' });
    if (!this.followLimiter.hit(userId)) return ack(ws, id, { ok: false, error: 'rate_limited' });
    if (on && await blockExists(this.env, userId, peerId)) return ack(ws, id, { ok: false, error: 'blocked' });
    const result = await setFollow(this.env.NOTIFY_DB, userId, peerId, on);
    if (result === 'limit') return ack(ws, id, { ok: false, error: 'follow_limit' });
    this.syncFollowerCounts([peerId]);
    ack(ws, id, { ok: true, following: on });
    this.broadcast('follow.changed', { peerId, following: on }, ws);
  }

  /** Copy these players' follower totals to Supabase (Community sort), in the background. */
  private syncFollowerCounts(ids: string[]): void {
    this.ctx.waitUntil(
      countFollowers(this.env.NOTIFY_DB, ids)
        .then((counts) => writeFollowerCounts(this.env, counts))
        .catch((err) => console.warn('[chat] follower sync failed', err)),
    );
  }

  /** The client saved a test the database marked as a PB. Confirm it, then tell people. */
  private async handlePbShare(ws: WebSocket, userId: string, sessionId: string, id: string): Promise<void> {
    if (!sessionId) return ack(ws, id, { ok: false, error: 'bad_session' });
    if (!this.pbLimiter.hit(userId)) return ack(ws, id, { ok: false, error: 'rate_limited' });
    const shared = (await this.ctx.storage.get<string[]>('pb:shared')) || [];
    if (shared.includes(sessionId)) return ack(ws, id, { ok: true, duplicate: true });

    const session = await getPbSession(this.env, sessionId);
    const now = Date.now();
    if (!session || session.userId !== userId || !session.isPb || session.failed || now - session.createdAt > PB_MAX_AGE_MS) {
      return ack(ws, id, { ok: false, error: 'not_a_pb' });
    }
    await this.ctx.storage.put('pb:shared', [sessionId, ...shared].slice(0, SHARED_PB_MEMORY));

    const throttle = pbThrottle((await this.ctx.storage.get<{ key: string; at: number }[]>('pb:recent')) || [], `${session.mode}:${session.amount}`, now);
    await this.ctx.storage.put('pb:recent', throttle.recent);
    if (!throttle.ok) return ack(ws, id, { ok: true, throttled: true });

    const profile = await this.ownProfile(userId);
    if (profile.isBanned) return ack(ws, id, { ok: true, skipped: true });
    const text = pbText(profile.name, session);
    ack(ws, id, { ok: true });
    this.ctx.waitUntil(this.announce(userId, profile, 'pb', text.title, text.body, {
      session_id: session.id, mode: session.mode, amount: session.amount, wpm: session.wpm,
    }).catch((err) => console.warn('[chat] pb activity failed', err)));
  }

  /** A Community post by this hub's user; at most one notice per CHAT_ACTIVITY_COOLDOWN_MS. */
  private async chatActivity(userId: string, body: string): Promise<void> {
    const now = Date.now();
    const last = Number(await this.ctx.storage.get<number>('chat:activityAt')) || 0;
    if (now - last < CHAT_ACTIVITY_COOLDOWN_MS) return;
    await this.ctx.storage.put('chat:activityAt', now);
    const profile = await this.ownProfile(userId);
    if (profile.isBanned) return;
    const text = chatText(profile.name, body);
    await this.announce(userId, profile, 'chat', text.title, text.body, {});
  }

  /** Store for friends + followers (activity.ts), then push live to their hubs. */
  private async announce(
    userId: string,
    profile: ChatProfile,
    kind: ActivityKind,
    title: string,
    body: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    const audience = activityAudience(kind, profile.visibility);
    if (!audience.friends && !audience.followers) return;
    const friendIds = (await this.friendIds(userId)).slice(0, MAX_PRESENCE_PEERS);
    const result = await fanOut(this.env.NOTIFY_DB, {
      actorId: userId,
      actorName: profile.name,
      kind,
      title,
      body,
      data: { ...data, actor_avatar_url: profile.avatarUrl, actor_public_id: profile.publicId },
      friendIds: audience.friends ? friendIds : [],
      followers: audience.followers,
    });
    const pushes: Array<[string, ClientNotification]> = result.friendRows.map((row) => [row.user_id, row]);
    if (result.followerNotice) {
      for (const followerId of result.followerIds) pushes.push([followerId, { ...result.followerNotice, user_id: followerId }]);
    }
    await Promise.allSettled(pushes.map(([recipient, notification]) => this.hub(recipient).fetch('https://chat.internal/internal/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notification }),
    })));
  }

  private async conversations(userId: string) {
    const { results } = await this.env.CHAT_DB
      .prepare('SELECT peer_id, last_body, last_at, unread FROM chat_conv WHERE user_id = ? ORDER BY last_at DESC LIMIT ?')
      .bind(userId, MAX_CONVERSATIONS)
      .all<{ peer_id: string; last_body: string; last_at: number; unread: number }>();
    return (results || []).map((r) => ({
      peerId: r.peer_id,
      lastBody: r.last_body,
      lastAt: Number(r.last_at),
      unread: Number(r.unread),
    }));
  }

  /** One page older than `before` (or newest), oldest first. */
  private async history(userId: string, peerId: string, before: number): Promise<DirectMessage[]> {
    const key = convKey(userId, peerId);
    const stmt = before
      ? this.env.CHAT_DB.prepare(
        'SELECT id, sender_id, recipient_id, body, created_at FROM chat_dm WHERE conv_key = ? AND deleted_at IS NULL AND id < ? ORDER BY id DESC LIMIT ?',
      ).bind(key, before, HISTORY_PAGE)
      : this.env.CHAT_DB.prepare(
        'SELECT id, sender_id, recipient_id, body, created_at FROM chat_dm WHERE conv_key = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT ?',
      ).bind(key, HISTORY_PAGE);
    const { results } = await stmt.all<Record<string, unknown>>();
    return (results || []).map((r) => ({
      id: Number(r.id),
      from: String(r.sender_id),
      to: String(r.recipient_id),
      body: String(r.body),
      at: Number(r.created_at),
    })).reverse();
  }

  private async unreadTotal(userId: string): Promise<number> {
    const row = await this.env.CHAT_DB
      .prepare('SELECT COALESCE(SUM(unread), 0) AS total FROM chat_conv WHERE user_id = ?')
      .bind(userId)
      .first<{ total: number }>();
    return Number(row?.total || 0);
  }

  private broadcast(e: string, p: unknown, except?: WebSocket): void {
    for (const sock of this.ctx.getWebSockets()) {
      if (sock !== except) event(sock, e, p);
    }
  }
}
