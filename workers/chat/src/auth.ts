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
