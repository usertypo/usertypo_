/**
 * Follows and friend/follow activity (new PBs, Community chat posts), stored in the
 * notifications worker's D1 (`NOTIFY_DB`) so its inbox can serve them.
 *
 * - Friends get one inbox row each (`friend_pb` / `friend_chat`), pushed live to their hub.
 * - Followers who aren't friends share ONE `activity` row per event; the notifications
 *   worker merges it into their inbox on load (fan-out on read). Online followers also
 *   get a live push (capped), without any extra rows.
 *
 * Nothing here runs on a timer; every call is caused by a user action.
 */
import { MAX_FOLLOWER_PUSHES, MAX_FOLLOWING } from './rules.mjs';

export type ActivityKind = 'pb' | 'chat';

/** Same shape the notifications worker returns to clients. */
export type ClientNotification = {
  id: string;
  user_id: string;
  type: string;
  title: string;
  body: string | null;
  data: Record<string, unknown>;
  read_at: string | null;
  created_at: string;
};

const CHUNK = 50; // statements per D1 batch

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function placeholders(n: number): string {
  return new Array(n).fill('?').join(',');
}

// ---- follows ----

export async function setFollow(db: D1Database, followerId: string, followeeId: string, on: boolean): Promise<'ok' | 'limit'> {
  if (!on) {
    await db.prepare('DELETE FROM follows WHERE follower_id = ? AND followee_id = ?').bind(followerId, followeeId).run();
    return 'ok';
  }
  const count = await db.prepare('SELECT COUNT(*) AS n FROM follows WHERE follower_id = ?').bind(followerId).first<{ n: number }>();
  if (Number(count?.n || 0) >= MAX_FOLLOWING) return 'limit';
  await db.prepare('INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)')
    .bind(followerId, followeeId, new Date().toISOString())
    .run();
  return 'ok';
}

/** Removes follows in both directions (after a block). */
export async function dropFollows(db: D1Database, a: string, b: string): Promise<void> {
  await db.prepare('DELETE FROM follows WHERE (follower_id = ? AND followee_id = ?) OR (follower_id = ? AND followee_id = ?)')
    .bind(a, b, b, a)
    .run();
}

/** Current follower totals for these players (0 when nobody follows them). */
export async function countFollowers(db: D1Database, ids: string[]): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (!unique.length) return counts;
  for (const id of unique) counts[id] = 0;
  const { results } = await db.prepare(
    `SELECT followee_id, COUNT(*) AS n FROM follows WHERE followee_id IN (${placeholders(unique.length)}) GROUP BY followee_id`,
  ).bind(...unique).all<{ followee_id: string; n: number }>();
  for (const row of results || []) counts[String(row.followee_id)] = Number(row.n) || 0;
  return counts;
}

export async function listFollowing(db: D1Database, userId: string): Promise<string[]> {
  const { results } = await db.prepare('SELECT followee_id FROM follows WHERE follower_id = ? ORDER BY created_at DESC LIMIT ?')
    .bind(userId, MAX_FOLLOWING)
    .all<{ followee_id: string }>();
  return (results || []).map((r) => String(r.followee_id));
}

// ---- preferences ----

export async function activityEnabled(db: D1Database, userId: string): Promise<boolean> {
  const row = await db.prepare('SELECT activity_off FROM notify_prefs WHERE user_id = ?').bind(userId).first<{ activity_off: number }>();
  return !row || Number(row.activity_off) !== 1;
}

export async function setActivityEnabled(db: D1Database, userId: string, enabled: boolean): Promise<void> {
  await db.prepare(
    `INSERT INTO notify_prefs (user_id, activity_off, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET activity_off = excluded.activity_off, updated_at = excluded.updated_at`,
  ).bind(userId, enabled ? 0 : 1, new Date().toISOString()).run();
}

/** Of `ids`, those who turned activity notifications off. */
async function optedOut(db: D1Database, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const part of chunks(ids, 90)) {
    const { results } = await db.prepare(
      `SELECT user_id FROM notify_prefs WHERE activity_off = 1 AND user_id IN (${placeholders(part.length)})`,
    ).bind(...part).all<{ user_id: string }>();
    for (const r of results || []) out.add(String(r.user_id));
  }
  return out;
}

// ---- fan-out ----

export type FanOutInput = {
  actorId: string;
  actorName: string;
  kind: ActivityKind;
  title: string;
  body: string;
  data: Record<string, unknown>;
  /** Friends allowed to hear about it (already filtered by visibility). */
  friendIds: string[];
  /** Whether non-friend followers may hear about it. */
  followers: boolean;
};

export type FanOutResult = {
  /** Inbox rows written for friends, to push to each friend's hub. */
  friendRows: ClientNotification[];
  /** Non-friend followers to push to live (capped), and the shared notice they get. */
  followerIds: string[];
  followerNotice: ClientNotification | null;
};

/**
 * Stores the event: one inbox row per friend (minus opt-outs) and, when any
 * non-friend follower exists, one shared activity row.
 */
export async function fanOut(db: D1Database, input: FanOutInput): Promise<FanOutResult> {
  const now = new Date().toISOString();
  const activityId = crypto.randomUUID();
  const data = { ...input.data, activity_id: activityId, actor_user_id: input.actorId, actor_username: input.actorName };
  const dataJson = JSON.stringify(data);
  const friendSet = new Set(input.friendIds.filter((id) => id && id !== input.actorId));

  let followerIds: string[] = [];
  if (input.followers) {
    const { results } = await db.prepare(
      `SELECT f.follower_id FROM follows f
       LEFT JOIN notify_prefs p ON p.user_id = f.follower_id
       WHERE f.followee_id = ? AND COALESCE(p.activity_off, 0) = 0
       LIMIT ?`,
    ).bind(input.actorId, MAX_FOLLOWER_PUSHES + friendSet.size + 1).all<{ follower_id: string }>();
    followerIds = (results || [])
      .map((r) => String(r.follower_id))
      .filter((id) => id && id !== input.actorId && !friendSet.has(id));
  }

  const friends = [...friendSet];
  const skip = friends.length ? await optedOut(db, friends) : new Set<string>();
  const recipients = friends.filter((id) => !skip.has(id));
  const type = input.kind === 'pb' ? 'friend_pb' : 'friend_chat';

  const statements: D1PreparedStatement[] = [];
  const friendRows: ClientNotification[] = recipients.map((userId) => {
    const id = crypto.randomUUID();
    statements.push(db.prepare(
      `INSERT INTO notifications (id, user_id, type, title, body, data, read_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
    ).bind(id, userId, type, input.title, input.body, dataJson, now));
    return { id, user_id: userId, type, title: input.title, body: input.body, data, read_at: null, created_at: now };
  });

  // Followers can exist beyond the live-push cap; the shared row covers all of them.
  let followerNotice: ClientNotification | null = null;
  if (followerIds.length) {
    statements.push(db.prepare(
      'INSERT INTO activity (id, actor_id, kind, title, body, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).bind(activityId, input.actorId, input.kind, input.title, input.body, dataJson, now));
    followerNotice = {
      id: `act:${activityId}`,
      user_id: '',
      type: input.kind === 'pb' ? 'follow_pb' : 'follow_chat',
      title: input.title,
      body: input.body,
      data,
      read_at: null,
      created_at: now,
    };
  }

  for (const part of chunks(statements, CHUNK)) await db.batch(part);
  return { friendRows, followerIds: followerIds.slice(0, MAX_FOLLOWER_PUSHES), followerNotice };
}

/** Daily cleanup: shared activity and per-user hidden markers older than `cutoffIso`. */
export async function pruneActivity(db: D1Database, cutoffIso: string): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM activity WHERE created_at < ?').bind(cutoffIso),
    db.prepare('DELETE FROM activity_hidden WHERE created_at < ?').bind(cutoffIso),
  ]);
}
