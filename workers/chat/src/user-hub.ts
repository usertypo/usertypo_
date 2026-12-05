import { DurableObject } from 'cloudflare:workers';
import { canDirectMessage, getChatProfile, getFriendIds, recordPresenceEdge, type ChatProfile, type Env } from './auth';
import {
  aggregatePresence, cleanBody, cleanTabState, convKey, createRateLimiter, HISTORY_PAGE, parseCursor, PRESENCE_GRACE_MS,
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

/**
 * One per signed-in user (`user:<clerkId>`). Holds that user's live sockets.
 *
 * - Chat: `dm.*` / `conv.*`.
 * - Presence: each tab reports online (visible) or away (background). The user is
 *   online if any tab is visible, away if all are hidden, and offline once no tab
 *   has been connected for PRESENCE_GRACE_MS. Only changes are sent, hub to hub,
 *   to friends' hubs (`presence.update`). Nothing polls.
 * - Pushes: `notify.new` (a new inbox notification, from the notifications worker)
 *   and `friends.changed` (friend list or requests changed; refetch them).
 */
export class UserHub extends DurableObject<Env> {
  private limiter = createRateLimiter();
  private friendsLimiter = createRateLimiter(FRIENDS_CHANGED_LIMIT);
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

  // Memory is wiped when the object hibernates between messages, so these caches are
  // backed by the object's own storage (local, ~1 ms) to avoid Supabase round trips on every send.
  private async ownProfile(userId: string): Promise<ChatProfile> {
    const now = Date.now();
    if (!this.profile || now - this.profile.at >= PROFILE_TTL_MS) {
      const stored = await this.ctx.storage.get<{ value: ChatProfile; at: number }>('profile');
      if (stored && stored.value.userId === userId) this.profile = stored;
    }
    if (this.profile && now - this.profile.at < PROFILE_TTL_MS) return this.profile.value;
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
