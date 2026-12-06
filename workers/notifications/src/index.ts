/**
 * usertypo_ Notifications Worker — friend inbox on D1 (staging first).
 * Auth: Clerk JWT. Friend emit verified via Supabase notify_* RPCs (user JWT).
 */
import {
  type Env,
  bearerToken,
  fetchFriendRequest,
  fetchPendingIncomingFriendRequests,
  friendshipExists,
  profileDisplayLabel,
  requireUserId,
} from './auth';

const RETENTION_MS = 24 * 60 * 60 * 1000;

const DEFAULT_ORIGINS = [
  'https://usertypo.com',
  'https://www.usertypo.com',
  'https://usertypo.pages.dev',
  'https://dev.usertypo.com',
  'https://dev.usertypo.pages.dev',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

type NotificationRow = {
  id: string;
  user_id: string;
  type: string;
  title: string;
  body: string | null;
  data: string;
  read_at: string | null;
  created_at: string;
};

function parseOrigins(env: Env): string[] {
  const fromEnv = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  return fromEnv.length ? fromEnv : DEFAULT_ORIGINS;
}

function applyCors(env: Env, request: Request | undefined, headers: Record<string, string>) {
  const origin = request?.headers.get('Origin') || '';
  if (origin && parseOrigins(env).includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
    headers['Access-Control-Allow-Credentials'] = 'true';
  }
  headers['Access-Control-Allow-Headers'] = 'content-type, authorization';
  headers['Access-Control-Allow-Methods'] = 'GET, POST, DELETE, OPTIONS';
}

function json(env: Env, status: number, body: unknown, request?: Request): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
  };
  applyCors(env, request, headers);
  return new Response(JSON.stringify(body), { status, headers });
}

function uuid(): string {
  return crypto.randomUUID();
}

function parseData(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function toClientRow(row: NotificationRow) {
  return {
    id: row.id,
    user_id: row.user_id,
    type: row.type,
    title: row.title,
    body: row.body,
    data: parseData(row.data),
    read_at: row.read_at,
    created_at: row.created_at,
  };
}

function cutoffIso(): string {
  return new Date(Date.now() - RETENTION_MS).toISOString();
}

async function insertNotification(
  env: Env,
  input: {
    userId: string;
    type: 'friend_request' | 'friend_accepted' | 'friend_online' | 'friend_pb' | 'friend_chat';
    title: string;
    body: string;
    data: Record<string, unknown>;
  },
): Promise<NotificationRow> {
  const id = uuid();
  const createdAt = new Date().toISOString();
  const dataJson = JSON.stringify(input.data || {});
  await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, type, title, body, data, read_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
  )
    .bind(id, input.userId, input.type, input.title, input.body, dataJson, createdAt)
    .run();

  return {
    id,
    user_id: input.userId,
    type: input.type,
    title: input.title,
    body: input.body,
    data: dataJson,
    read_at: null,
    created_at: createdAt,
  };
}

const ACTIVITY_PREFIX = 'act:';

type ActivityRow = {
  id: string;
  actor_id: string;
  kind: string;
  title: string;
  body: string | null;
  data: string;
  created_at: string;
};

/**
 * Activity of players this user follows (new PBs, Community posts), from the shared
 * rows the chat worker writes once per event. Friends already got their own copy, so
 * any activity already in `ownRows` (same activity_id) is skipped.
 */
async function listFollowedActivity(
  env: Env,
  userId: string,
  limit: number,
  ownRows: ReturnType<typeof toClientRow>[],
) {
  let rows: ActivityRow[] = [];
  type ActivityState = { seen_at: string | null; cleared_at: string | null };
  let state: ActivityState | null = null;
  try {
    const [activity, stateRow] = await env.DB.batch([
      env.DB.prepare(
        `SELECT a.id, a.actor_id, a.kind, a.title, a.body, a.data, a.created_at
         FROM follows f
         JOIN activity a ON a.actor_id = f.followee_id
         WHERE f.follower_id = ?
           AND a.created_at >= ?
           AND a.created_at >= f.created_at
           AND a.created_at > COALESCE((SELECT cleared_at FROM activity_state WHERE user_id = ?), '')
           AND NOT EXISTS (SELECT 1 FROM activity_hidden h WHERE h.user_id = ? AND h.activity_id = a.id)
           AND NOT EXISTS (SELECT 1 FROM notify_prefs p WHERE p.user_id = ? AND p.activity_off = 1)
         ORDER BY a.created_at DESC
         LIMIT ?`,
      ).bind(userId, cutoffIso(), userId, userId, userId, limit),
      env.DB.prepare('SELECT seen_at, cleared_at FROM activity_state WHERE user_id = ?').bind(userId),
    ]);
    rows = (activity.results || []) as ActivityRow[];
    state = ((stateRow.results || [])[0] as ActivityState | undefined) || null;
  } catch (err) {
    // Tables not migrated yet in this environment: inbox works without activity.
    console.warn('[notifications] activity unavailable', err);
    return [];
  }
  const already = new Set(ownRows.map((r) => String((r.data || {}).activity_id || '')).filter(Boolean));
  const seenAt = (state as ActivityState | null)?.seen_at || '';
  return rows
    .filter((a) => !already.has(a.id))
    .map((a) => ({
      id: `${ACTIVITY_PREFIX}${a.id}`,
      user_id: userId,
      type: a.kind === 'pb' ? 'follow_pb' : 'follow_chat',
      title: a.title,
      body: a.body,
      data: parseData(a.data),
      read_at: seenAt && a.created_at <= seenAt ? seenAt : null,
      created_at: a.created_at,
    }));
}

async function listNotifications(env: Env, userId: string, limit: number) {
  const rows = await env.DB.prepare(
    `SELECT id, user_id, type, title, body, data, read_at, created_at
     FROM notifications
     WHERE user_id = ?
       AND created_at >= ?
     ORDER BY created_at DESC
     LIMIT ?`,
  )
    .bind(userId, cutoffIso(), limit)
    .all<NotificationRow>();
  const own = (rows.results || []).map(toClientRow);
  const followed = await listFollowedActivity(env, userId, limit, own);
  if (!followed.length) return own;
  return own.concat(followed)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
    .slice(0, limit);
}

function splitIds(ids: string[]): { own: string[]; activity: string[] } {
  const own: string[] = [];
  const activity: string[] = [];
  for (const id of ids) {
    if (id.startsWith(ACTIVITY_PREFIX)) activity.push(id.slice(ACTIVITY_PREFIX.length));
    else own.push(id);
  }
  return { own, activity };
}

/** Marks shared activity read up to `seenAt` (never moves it backwards). */
async function markActivitySeen(env: Env, userId: string, seenAt: string) {
  try {
    await env.DB.prepare(
      `INSERT INTO activity_state (user_id, seen_at, cleared_at) VALUES (?, ?, NULL)
       ON CONFLICT (user_id) DO UPDATE SET seen_at = MAX(COALESCE(activity_state.seen_at, ''), excluded.seen_at)`,
    ).bind(userId, seenAt).run();
  } catch (err) {
    console.warn('[notifications] activity seen failed', err);
  }
}

async function markRead(env: Env, userId: string, allIds: string[] | null) {
  const now = new Date().toISOString();
  // An empty list means "all", as before.
  const split = allIds && allIds.length ? splitIds(allIds) : null;
  if (split && split.activity.length) {
    const placeholdersA = split.activity.map(() => '?').join(',');
    const latest = await env.DB.prepare(
      `SELECT MAX(created_at) AS at FROM activity WHERE id IN (${placeholdersA})`,
    ).bind(...split.activity).first<{ at: string | null }>().catch(() => null);
    if (latest?.at) await markActivitySeen(env, userId, latest.at);
  } else if (!split) {
    await markActivitySeen(env, userId, now);
  }
  const ids = split ? split.own : null;
  if (split && !ids?.length) return { ok: true, read_at: now };
  if (ids && ids.length) {
    const placeholders = ids.map(() => '?').join(',');
    await env.DB.prepare(
      `UPDATE notifications
       SET read_at = ?
       WHERE user_id = ?
         AND read_at IS NULL
         AND id IN (${placeholders})`,
    )
      .bind(now, userId, ...ids)
      .run();
  } else {
    await env.DB.prepare(
      `UPDATE notifications
       SET read_at = ?
       WHERE user_id = ?
         AND read_at IS NULL`,
    )
      .bind(now, userId)
      .run();
  }
  return { ok: true, read_at: now };
}

async function deleteOne(env: Env, userId: string, id: string) {
  if (id.startsWith(ACTIVITY_PREFIX)) {
    await env.DB.prepare(
      'INSERT OR IGNORE INTO activity_hidden (user_id, activity_id, created_at) VALUES (?, ?, ?)',
    ).bind(userId, id.slice(ACTIVITY_PREFIX.length), new Date().toISOString()).run();
    return { ok: true, deleted: 1 };
  }
  const result = await env.DB.prepare(
    `DELETE FROM notifications WHERE user_id = ? AND id = ?`,
  )
    .bind(userId, id)
    .run();
  return { ok: true, deleted: result.meta.changes || 0 };
}

async function purgeOld(env: Env, userId: string) {
  const result = await env.DB.prepare(
    `DELETE FROM notifications WHERE user_id = ? AND created_at < ?`,
  )
    .bind(userId, cutoffIso())
    .run();
  return { ok: true, deleted: result.meta.changes || 0 };
}

async function clearAllForUser(env: Env, userId: string) {
  const result = await env.DB.prepare(
    `DELETE FROM notifications WHERE user_id = ?`,
  )
    .bind(userId)
    .run();
  // Shared activity rows stay for other followers; hide everything up to now for this user.
  const now = new Date().toISOString();
  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO activity_state (user_id, seen_at, cleared_at) VALUES (?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET seen_at = excluded.seen_at, cleared_at = excluded.cleared_at`,
      ).bind(userId, now, now),
      env.DB.prepare('DELETE FROM activity_hidden WHERE user_id = ?').bind(userId),
    ]);
  } catch (err) {
    console.warn('[notifications] activity clear failed', err);
  }
  return { ok: true, deleted: result.meta.changes || 0 };
}

async function existingFriendRequestIds(env: Env, userId: string): Promise<Set<string>> {
  const rows = await env.DB.prepare(
    `SELECT data FROM notifications
     WHERE user_id = ?
       AND type = 'friend_request'
       AND created_at >= ?`,
  )
    .bind(userId, cutoffIso())
    .all<{ data: string }>();

  const ids = new Set<string>();
  for (const row of rows.results || []) {
    const data = parseData(row.data);
    const requestId = String(data.request_id || '').trim();
    if (requestId) ids.add(requestId);
  }
  return ids;
}

/** Backfill D1 inbox from pending Postgres friend_requests (self-heals missed emits). */
async function syncIncomingFriendRequests(
  env: Env,
  userId: string,
  userToken: string,
): Promise<{ ok: true; created: ReturnType<typeof toClientRow>[]; kind: string }> {
  const pending = await fetchPendingIncomingFriendRequests(env, userId, userToken);
  if (!pending.length) {
    return { ok: true, created: [], kind: 'sync' };
  }

  const existing = await existingFriendRequestIds(env, userId);
  const created: ReturnType<typeof toClientRow>[] = [];

  for (const fr of pending) {
    if (existing.has(fr.id)) continue;
    const label = fr.from_label || await profileDisplayLabel(env, fr.from_user_id, userToken);
    const row = await insertNotification(env, {
      userId,
      type: 'friend_request',
      title: `${label} sent you a friend request`,
      body: 'Accept or decline below.',
      data: {
        request_id: fr.id,
        from_user_id: fr.from_user_id,
        from_username: label,
      },
    });
    created.push(toClientRow(row));
    existing.add(fr.id);
  }

  return { ok: true, created, kind: 'sync' };
}

async function emitFriendOnlineNotification(
  env: Env,
  actorId: string,
  body: Record<string, unknown>,
): Promise<{ ok: true; notification: ReturnType<typeof toClientRow>; kind: string }> {
  const title = String(body.title || '').trim();
  if (!title) throw new Error('missing_title');
  if (title.length > 240) throw new Error('title_too_long');

  const bodyText = String(body.body || '').trim().slice(0, 500);
  const dataRaw = body.data && typeof body.data === 'object'
    ? body.data as Record<string, unknown>
    : {};

  const row = await insertNotification(env, {
    userId: actorId,
    type: 'friend_online',
    title,
    body: bodyText,
    data: dataRaw,
  });
  return { ok: true, notification: toClientRow(row), kind: 'friend_online' };
}

async function emitFriendNotification(
  env: Env,
  actorId: string,
  userToken: string,
  body: Record<string, unknown>,
): Promise<{ ok: true; notification: ReturnType<typeof toClientRow>; kind: string }> {
  const typeHint = String(body.type || '').trim();
  if (typeHint === 'friend_online') {
    return emitFriendOnlineNotification(env, actorId, body);
  }

  const requestId = String(body.request_id || '').trim();
  if (!requestId) throw new Error('missing_request_id');

  const fr = await fetchFriendRequest(env, requestId, userToken);
  if (!fr) throw new Error('request_not_found');

  // Auto-accept via send_friend_request returns an already-accepted reverse request
  // where the caller is the accepter (to_user_id). Treat that as friend_accepted.
  if (
    typeHint === 'friend_request'
    && fr.status === 'accepted'
    && fr.to_user_id === actorId
  ) {
    const label = await profileDisplayLabel(env, actorId, userToken);
    const row = await insertNotification(env, {
      userId: fr.from_user_id,
      type: 'friend_accepted',
      title: `${label} accepted your friend request`,
      body: 'You are now friends.',
      data: {
        request_id: fr.id,
        friend_user_id: actorId,
        friend_username: label,
      },
    });
    return { ok: true, notification: toClientRow(row), kind: 'friend_accepted' };
  }

  if (typeHint === 'friend_request' || (!typeHint && fr.status === 'pending' && fr.from_user_id === actorId)) {
    if (fr.from_user_id !== actorId) throw new Error('forbidden');
    if (fr.status !== 'pending') throw new Error('request_not_pending');
    const label = await profileDisplayLabel(env, actorId, userToken);
    const row = await insertNotification(env, {
      userId: fr.to_user_id,
      type: 'friend_request',
      title: `${label} sent you a friend request`,
      body: 'Accept or decline below.',
      data: {
        request_id: fr.id,
        from_user_id: actorId,
        from_username: label,
      },
    });
    return { ok: true, notification: toClientRow(row), kind: 'friend_request' };
  }

  if (typeHint === 'friend_accepted' || (!typeHint && fr.status === 'accepted' && fr.to_user_id === actorId)) {
    if (fr.to_user_id !== actorId) throw new Error('forbidden');
    if (fr.status !== 'accepted') {
      const friends = await friendshipExists(env, fr.from_user_id, userToken);
      if (!friends) throw new Error('not_friends');
    }
    const label = await profileDisplayLabel(env, actorId, userToken);
    const row = await insertNotification(env, {
      userId: fr.from_user_id,
      type: 'friend_accepted',
      title: `${label} accepted your friend request`,
      body: 'You are now friends.',
      data: {
        request_id: fr.id,
        friend_user_id: actorId,
        friend_username: label,
      },
    });
    return { ok: true, notification: toClientRow(row), kind: 'friend_accepted' };
  }

  // Explicit to_user_id path from plan (accepter notifies original requester)
  const toUserId = String(body.to_user_id || '').trim();
  if (typeHint === 'friend_accepted' && toUserId) {
    const friends = await friendshipExists(env, toUserId, userToken);
    if (!friends) throw new Error('not_friends');
    const label = await profileDisplayLabel(env, actorId, userToken);
    const row = await insertNotification(env, {
      userId: toUserId,
      type: 'friend_accepted',
      title: `${label} accepted your friend request`,
      body: 'You are now friends.',
      data: {
        request_id: requestId || null,
        friend_user_id: actorId,
        friend_username: label,
      },
    });
    return { ok: true, notification: toClientRow(row), kind: 'friend_accepted' };
  }

  throw new Error('invalid_emit');
}

function statusForAuthError(err: unknown): number {
  const msg = err instanceof Error ? err.message : String(err || '');
  if (msg === 'missing_token' || msg === 'invalid_token') return 401;
  if (msg === 'forbidden' || msg === 'request_not_pending' || msg === 'not_friends') return 403;
  if (
    msg === 'request_not_found'
    || msg === 'missing_request_id'
    || msg === 'missing_title'
    || msg === 'title_too_long'
  ) return 400;
  if (msg === 'supabase_not_configured') return 500;
  if (msg === 'supabase_lookup_failed' || msg === 'friend_request_lookup_failed') return 502;
  return 400;
}

/**
 * Live delivery through the chat worker's per-user hub (Durable Object binding to
 * that script). Best effort: the inbox row is already stored, and clients still
 * reload the inbox when they reconnect or come back to the tab.
 */
async function pushToUserHub(env: Env, recipientId: string, notification: ReturnType<typeof toClientRow>): Promise<void> {
  if (!env.USER_HUB || !recipientId) return;
  try {
    const hub = env.USER_HUB.get(env.USER_HUB.idFromName(`user:${recipientId}`));
    await hub.fetch('https://chat.internal/internal/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notification }),
    });
  } catch (err) {
    console.warn('[notifications] hub push failed', err);
  }
}

const FOLLOW_COUNT_MAX_IDS = 60;
const FOLLOW_COUNT_CACHE_S = 60;

/**
 * Public follower counts: GET /follows/counts?ids=a,b,c → { counts: { a: 3, b: 0 } }.
 * One indexed GROUP BY in D1; the body is cached at the edge for a minute per id set.
 */
async function followerCounts(env: Env, request: Request, url: URL, ctx: ExecutionContext): Promise<Response> {
  const ids = Array.from(new Set(
    String(url.searchParams.get('ids') || '').split(',').map((v) => v.trim()).filter((v) => /^[A-Za-z0-9_]{1,64}$/.test(v)),
  )).sort().slice(0, FOLLOW_COUNT_MAX_IDS);
  if (!ids.length) return json(env, 200, { counts: {} }, request);

  const cache = (caches as unknown as { default: Cache }).default;
  const key = new Request(`https://follow-counts.internal/?ids=${encodeURIComponent(ids.join(','))}`);
  let body: string | null = null;
  const hit = await cache.match(key).catch(() => undefined);
  if (hit) body = await hit.text();
  if (body === null) {
    const counts: Record<string, number> = Object.fromEntries(ids.map((id) => [id, 0]));
    try {
      const rows = await env.DB.prepare(
        `SELECT followee_id, COUNT(*) AS n FROM follows WHERE followee_id IN (${ids.map(() => '?').join(',')}) GROUP BY followee_id`,
      ).bind(...ids).all<{ followee_id: string; n: number }>();
      for (const row of rows.results || []) counts[row.followee_id] = Number(row.n) || 0;
    } catch (err) {
      console.warn('[notifications] follower counts failed', err);
    }
    body = JSON.stringify({ counts });
    ctx.waitUntil(cache.put(key, new Response(body, {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${FOLLOW_COUNT_CACHE_S}` },
    })).catch(() => undefined));
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': `public, max-age=${FOLLOW_COUNT_CACHE_S}`,
  };
  applyCors(env, request, headers);
  return new Response(body, { status: 200, headers });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method === 'OPTIONS') {
      const headers: Record<string, string> = {};
      applyCors(env, request, headers);
      return new Response('ok', { headers });
    }

    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return json(env, 200, { ok: true, service: 'usertypo-notifications' }, request);
    }
    if (url.pathname === '/follows/counts' && request.method === 'GET') {
      return followerCounts(env, request, url, ctx);
    }

    let userId: string;
    try {
      userId = await requireUserId(env, request);
    } catch (err) {
      return json(env, statusForAuthError(err), {
        ok: false,
        error: err instanceof Error ? err.message : 'unauthorized',
      }, request);
    }

    try {
      if (url.pathname === '/notifications' && request.method === 'GET') {
        const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit')) || 50));
        const rows = await listNotifications(env, userId, limit);
        return json(env, 200, rows, request);
      }

      if (url.pathname === '/notifications/read' && request.method === 'POST') {
        const body = await request.json().catch(() => ({})) as Record<string, unknown>;
        const idsRaw = Array.isArray(body.ids) ? body.ids : null;
        const ids = idsRaw
          ? idsRaw.map((v) => String(v || '').trim()).filter(Boolean).slice(0, 100)
          : null;
        const result = await markRead(env, userId, ids);
        return json(env, 200, result, request);
      }

      if (url.pathname === '/notifications/purge' && request.method === 'POST') {
        const result = await purgeOld(env, userId);
        return json(env, 200, result, request);
      }

      if (url.pathname === '/notifications/clear' && request.method === 'POST') {
        const result = await clearAllForUser(env, userId);
        return json(env, 200, result, request);
      }

      if (url.pathname === '/notifications/sync' && request.method === 'POST') {
        const token = bearerToken(request);
        if (!token) return json(env, 401, { ok: false, error: 'missing_token' }, request);
        const result = await syncIncomingFriendRequests(env, userId, token);
        return json(env, 200, result, request);
      }

      if (url.pathname === '/notifications/emit' && request.method === 'POST') {
        const body = await request.json().catch(() => null) as Record<string, unknown> | null;
        if (!body) return json(env, 400, { ok: false, error: 'invalid_json' }, request);
        const token = bearerToken(request);
        if (!token) return json(env, 401, { ok: false, error: 'missing_token' }, request);
        const result = await emitFriendNotification(env, userId, token, body);
        // Deliver live to the recipient's open tabs (their own friend_online notices come back in this response).
        if (result.notification.user_id !== userId) {
          ctx.waitUntil(pushToUserHub(env, result.notification.user_id, result.notification));
        }
        return json(env, 200, result, request);
      }

      const deleteMatch = url.pathname.match(/^\/notifications\/([^/]+)$/);
      if (deleteMatch && request.method === 'DELETE') {
        const id = decodeURIComponent(deleteMatch[1]);
        const result = await deleteOne(env, userId, id);
        return json(env, 200, result, request);
      }

      return json(env, 404, { error: 'not_found' }, request);
    } catch (err) {
      console.warn('[notifications] handler error', err);
      return json(env, statusForAuthError(err), {
        ok: false,
        error: err instanceof Error ? err.message : 'error',
      }, request);
    }
  },
};
