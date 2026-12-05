import { verifyToken } from '@clerk/backend';

export interface Env {
  ENVIRONMENT?: string;
  PUBLIC_SITE_URL?: string;
  ALLOWED_ORIGINS?: string;
  CLERK_AUTHORIZED_PARTIES?: string;
  CLERK_SECRET_KEY?: string;
  CLERK_JWT_KEY?: string;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SUPABASE_ANON_KEY?: string;
  /** Comma-separated profile public_ids allowed to moderate chat. */
  ADMIN_PUBLIC_IDS?: string;
  USER_HUB: DurableObjectNamespace;
  GLOBAL_CHAT: DurableObjectNamespace;
  SITE_HUB: DurableObjectNamespace;
  CHAT_DB: D1Database;
}

/** What chat needs to know about a signed-in user. */
export interface ChatProfile {
  userId: string;
  publicId: string;
  name: string;
  avatarUrl: string;
  isBanned: boolean;
  isAdmin: boolean;
}

function authorizedParties(env: Env): string[] {
  const fromEnv = String(env.CLERK_AUTHORIZED_PARTIES || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  const extra = String(env.PUBLIC_SITE_URL || '').trim().replace(/\/+$/, '');
  if (extra && !fromEnv.includes(extra)) fromEnv.push(extra);
  return fromEnv;
}

/** Verifies a Clerk session token and returns the Clerk user id. */
export async function verifyUserToken(env: Env, token: string): Promise<string> {
  if (!token || typeof token !== 'string') throw new Error('missing_token');
  const options: Record<string, unknown> = { secretKey: env.CLERK_SECRET_KEY };
  if (env.CLERK_JWT_KEY) options.jwtKey = env.CLERK_JWT_KEY.replace(/\\n/g, '\n');
  const parties = authorizedParties(env);
  if (parties.length) options.authorizedParties = parties;
  const verified = await verifyToken(token, options);
  if (!verified?.sub) throw new Error('invalid_token');
  return String(verified.sub);
}

function supabaseBase(env: Env): string {
  return String(env.SUPABASE_URL || '').replace(/\/+$/, '');
}

/**
 * Server-side Supabase headers. SUPABASE_SERVICE_ROLE_KEY may hold either the new
 * secret key (`sb_secret_…`) or the legacy service_role JWT. The key goes in BOTH
 * headers: Supabase picks the role from `apikey`, and swaps a `Bearer sb_…`
 * Authorization for the matching internal JWT.
 */
function serviceHeaders(env: Env): Record<string, string> | null {
  const key = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!key) return null;
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
  };
}

function adminPublicIds(env: Env): Set<string> {
  return new Set(
    String(env.ADMIN_PUBLIC_IDS || '')
      .split(',')
      .map((v) => v.trim().toUpperCase())
      .filter(Boolean),
  );
}

/** Loads username, avatar, ban flag and admin status. Fails closed (banned) if Supabase is unreachable. */
export async function getChatProfile(env: Env, userId: string): Promise<ChatProfile> {
  const base = supabaseBase(env);
  const headers = serviceHeaders(env);
  const fallback: ChatProfile = {
    userId, publicId: '', name: 'Player', avatarUrl: '', isBanned: true, isAdmin: false,
  };
  if (!base || !headers) return fallback;
  try {
    const res = await fetch(
      `${base}/rest/v1/profiles?select=user_id,public_id,username,avatar_url,is_banned&user_id=eq.${encodeURIComponent(userId)}&limit=1`,
      { headers },
    );
    if (!res.ok) return fallback;
    const rows = await res.json() as Array<Record<string, unknown>>;
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) return fallback;
    const publicId = String(row.public_id || '').toUpperCase();
    return {
      userId,
      publicId,
      // Always the app username — never the OAuth display name.
      name: String(row.username || '').trim() || 'Player',
      avatarUrl: String(row.avatar_url || ''),
      isBanned: row.is_banned === true,
      isAdmin: !!publicId && adminPublicIds(env).has(publicId),
    };
  } catch {
    return fallback;
  }
}

export interface LevelInfo { level: number; percentToNext: number }

/** Same curve as public.xp_needed_for_level / js/api/progression.js. */
function xpNeededForLevel(level: number): number {
  return Math.max(1, Math.floor(100 * Math.pow(Math.max(1, level), 1.45)));
}

/** Levels for the level ring, keyed by user id. Missing users are left out. Never throws. */
export async function getLevels(env: Env, userIds: string[]): Promise<Record<string, LevelInfo>> {
  const out: Record<string, LevelInfo> = {};
  const base = supabaseBase(env);
  const headers = serviceHeaders(env);
  const ids = userIds.filter((id) => /^[A-Za-z0-9_]+$/.test(id)).slice(0, 100);
  if (!base || !headers || !ids.length) return out;
  try {
    const res = await fetch(
      `${base}/rest/v1/user_progression?select=user_id,level,xp_into_level&user_id=in.(${ids.map(encodeURIComponent).join(',')})`,
      { headers },
    );
    if (!res.ok) return out;
    const rows = await res.json() as Array<Record<string, unknown>>;
    for (const row of Array.isArray(rows) ? rows : []) {
      const level = Math.max(1, Math.floor(Number(row.level) || 1));
      const into = Math.max(0, Number(row.xp_into_level) || 0);
      out[String(row.user_id)] = {
        level,
        percentToNext: Math.min(100, Math.round((into / xpNeededForLevel(level)) * 1000) / 10),
      };
    }
  } catch { /* ring falls back to level 1 */ }
  return out;
}

/** True when both users are friends and neither has blocked the other. Fails closed. */
export async function canDirectMessage(env: Env, a: string, b: string): Promise<boolean> {
  if (!a || !b || a === b) return false;
  const base = supabaseBase(env);
  const headers = serviceHeaders(env);
  if (!base || !headers) return false;
  try {
    const [friendRes, blockRes] = await Promise.all([
      fetch(
        `${base}/rest/v1/friendships?select=user_id&user_id=eq.${encodeURIComponent(a)}&friend_id=eq.${encodeURIComponent(b)}&limit=1`,
        { headers },
      ),
      fetch(`${base}/rest/v1/rpc/_block_exists`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ p_a: a, p_b: b }),
      }),
    ]);
    if (!friendRes.ok || !blockRes.ok) return false;
    const rows = await friendRes.json() as unknown[];
    const blocked = await blockRes.json();
    return Array.isArray(rows) && rows.length > 0 && !blocked;
  } catch {
    return false;
  }
}

export type Announcement = { id: string; message: string };

/** The active site announcement, null when there is none, undefined when Supabase can't be reached. */
export async function getActiveAnnouncement(env: Env): Promise<Announcement | null | undefined> {
  const base = supabaseBase(env);
  const headers = serviceHeaders(env);
  if (!base || !headers) return undefined;
  try {
    const res = await fetch(
      `${base}/rest/v1/site_announcements?active=is.true&select=id,message&order=updated_at.desc&limit=1`,
      { headers },
    );
    if (!res.ok) return undefined;
    const rows = await res.json() as Array<{ id?: unknown; message?: unknown }>;
    const row = Array.isArray(rows) ? rows[0] : null;
    return row && row.id ? { id: String(row.id), message: String(row.message || '') } : null;
  } catch {
    return undefined;
  }
}

/** The user's friends' ids (capped). Returns null when Supabase can't be reached, so callers keep their cache. */
export async function getFriendIds(env: Env, userId: string): Promise<string[] | null> {
  const base = supabaseBase(env);
  const headers = serviceHeaders(env);
  if (!base || !headers || !userId) return null;
  try {
    const res = await fetch(
      `${base}/rest/v1/friendships?select=friend_id&user_id=eq.${encodeURIComponent(userId)}&limit=500`,
      { headers },
    );
    if (!res.ok) return null;
    const rows = await res.json() as Array<{ friend_id?: unknown }>;
    return (Array.isArray(rows) ? rows : [])
      .map((r) => String(r.friend_id || ''))
      .filter(Boolean);
  } catch {
    return null;
  }
}

/**
 * Keeps profiles in step with live presence, once per session edge (not a heartbeat):
 * coming online stamps last_active_at; going offline also clears last_seen_at,
 * the same as the go_offline RPC. Best effort.
 */
export async function recordPresenceEdge(env: Env, userId: string, online: boolean): Promise<void> {
  const base = supabaseBase(env);
  const headers = serviceHeaders(env);
  if (!base || !headers || !userId) return;
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = { last_active_at: now };
  if (!online) patch.last_seen_at = null;
  try {
    await fetch(`${base}/rest/v1/profiles?user_id=eq.${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      headers: { ...headers, Prefer: 'return=minimal' },
      body: JSON.stringify(patch),
    });
  } catch (err) {
    console.warn('[chat] presence write failed', err);
  }
}

/** Best-effort insert into user_reports, so chat flags also show in the admin panel's Reports tab. */
export async function createUserReport(env: Env, report: {
  reporterUserId: string;
  reportedUserId: string;
  reportedPublicId: string;
  reason: string;
  details: string;
}): Promise<void> {
  const base = supabaseBase(env);
  const headers = serviceHeaders(env);
  if (!base || !headers) return;
  try {
    await fetch(`${base}/rest/v1/user_reports`, {
      method: 'POST',
      headers: { ...headers, Prefer: 'return=minimal' },
      body: JSON.stringify({
        reporter_user_id: report.reporterUserId,
        reported_user_id: report.reportedUserId || null,
        reported_public_id: report.reportedPublicId || null,
        reason: report.reason,
        details: report.details,
        status: 'open',
      }),
    });
  } catch (err) {
    console.warn('[chat] report write failed', err);
  }
}

/** Best-effort write to admin_audit_log (same table the admin worker uses). */
export async function writeAudit(
  env: Env,
  actorAdminId: string,
  action: string,
  targetUserId: string | null,
  metadata: Record<string, unknown>,
): Promise<void> {
  const base = supabaseBase(env);
  const headers = serviceHeaders(env);
  if (!base || !headers) return;
  try {
    await fetch(`${base}/rest/v1/admin_audit_log`, {
      method: 'POST',
      headers: { ...headers, Prefer: 'return=minimal' },
      body: JSON.stringify({
        actor_admin_id: actorAdminId,
        action,
        target_user_id: targetUserId,
        metadata,
      }),
    });
  } catch (err) {
    console.warn('[chat] audit write failed', err);
  }
}
