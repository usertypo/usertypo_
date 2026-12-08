import type { Env } from './auth';

/**
 * Paid duels and rooms: coin holds, payouts and refunds (Supabase RPCs, service role).
 * See supabase/migrations/20261222_paid_matches.sql. Every call is idempotent per
 * (matchKey, userId), so retries never move coins twice.
 */

/** Duel entries per player. 0 = free match. */
export const STAKE_OPTIONS = [0, 100, 500, 1000] as const;
/** Highest room entry per player. */
export const MAX_STAKE = 1000;
/** Share of the pot that leaves the economy (house fee). */
export const HOUSE_FEE = 0.10;
/** Room payouts by finishing place (sums to 1 - HOUSE_FEE). */
export const ROOM_PLACE_SHARES = [0.40, 0.30, 0.20];
/** Fewer correct words than this over a whole race = inactive (their stake is refunded). */
export const MIN_ACTIVE_WORDS = 5;
/** WPM above this over 3+ seconds can't be verified; a paid round with one is refunded. */
export const SUSPECT_WPM = 350;

/** Duels: only the four STAKE_OPTIONS; anything else is a free match. */
export function normalizeStake(value: unknown): number {
  const n = Math.floor(Number(value) || 0);
  return (STAKE_OPTIONS as readonly number[]).includes(n) ? n : 0;
}

/** Rooms: any entry from 0 to MAX_STAKE in steps of 10. */
export function normalizeRoomStake(value: unknown): number {
  const n = Math.round((Number(value) || 0) / 10) * 10;
  return Math.max(0, Math.min(MAX_STAKE, n));
}

export interface HoldResult {
  ok: boolean;
  reason?: string | null;
  balance?: number;
}

export interface PaidStatus {
  coins: number;
  level: number;
  minLevel: number;
}

function serviceHeaders(env: Env): Record<string, string> | null {
  const key = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!key) return null;
  return { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
}

async function rpc<T>(env: Env, fn: string, args: Record<string, unknown>): Promise<T> {
  const base = String(env.SUPABASE_URL || '').replace(/\/+$/, '');
  const headers = serviceHeaders(env);
  if (!base || !headers) throw new Error('coins_unavailable');
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const res = await fetch(`${base}/rest/v1/rpc/${fn}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(args),
      });
      if (res.ok) return await res.json() as T;
      // 4xx won't get better on retry.
      if (res.status < 500) throw new Error(`coins_rpc_${res.status}`);
      lastError = new Error(`coins_rpc_${res.status}`);
    } catch (err) {
      lastError = err;
      if (err instanceof Error && /^coins_rpc_4/.test(err.message)) break;
    }
    await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
  }
  throw lastError instanceof Error ? lastError : new Error('coins_rpc_failed');
}

export function paidStatus(env: Env, userId: string): Promise<PaidStatus> {
  return rpc<PaidStatus>(env, 'paid_match_status', { p_user_id: userId });
}

export function holdStake(env: Env, matchKey: string, userId: string, amount: number): Promise<HoldResult> {
  return rpc<HoldResult>(env, 'stake_hold', { p_match_key: matchKey, p_user_id: userId, p_amount: amount });
}

export function refundStake(env: Env, matchKey: string, userId: string): Promise<{ ok: boolean; refunded: number; balance?: number }> {
  return rpc(env, 'stake_refund', { p_match_key: matchKey, p_user_id: userId });
}

export function refundAll(env: Env, matchKey: string): Promise<{ ok: boolean; refunded: Record<string, number> }> {
  return rpc(env, 'stake_refund_all', { p_match_key: matchKey });
}

export function settleStakes(
  env: Env,
  matchKey: string,
  payouts: Record<string, number>,
  refunds: string[],
): Promise<{ ok: boolean; settled: boolean; paid?: Record<string, number>; pot?: number }> {
  return rpc(env, 'stake_settle', { p_match_key: matchKey, p_payouts: payouts, p_refunds: refunds });
}

/** Duel: winner takes the pot minus the house fee. */
export function duelPayout(pot: number): number {
  return Math.floor(pot * (1 - HOUSE_FEE));
}

/**
 * Room: places 1-3 get ROOM_PLACE_SHARES of the pot (rounded down). `ranking` is the
 * finishing order of everyone who counts (paying players and bots); a bot's share is
 * lost, like the fee. Places nobody filled go to 1st place.
 */
export function roomPayouts(pot: number, ranking: string[], paying: Set<string>): Record<string, number> {
  const out: Record<string, number> = {};
  if (pot <= 0 || !ranking.length) return out;
  let unfilled = 0;
  ROOM_PLACE_SHARES.forEach((share, place) => {
    const amount = Math.floor(pot * share);
    const who = ranking[place];
    if (who === undefined) { unfilled += amount; return; }
    if (paying.has(who)) out[who] = (out[who] || 0) + amount;
  });
  const first = ranking[0];
  if (unfilled > 0 && first !== undefined && paying.has(first)) out[first] = (out[first] || 0) + unfilled;
  return out;
}

// ---- Tournament entry locks (coins stay in the wallet but can't be spent) ----

export function lockEntry(env: Env, lockKey: string, userId: string, amount: number): Promise<HoldResult> {
  return rpc<HoldResult>(env, 'lock_set', { p_lock_key: lockKey, p_user_id: userId, p_amount: amount });
}

export function releaseEntry(env: Env, lockKey: string, userId: string): Promise<{ ok: boolean }> {
  return rpc(env, 'lock_release', { p_lock_key: lockKey, p_user_id: userId });
}

export function releaseAllEntries(env: Env, lockKey: string): Promise<{ ok: boolean }> {
  return rpc(env, 'lock_release_all', { p_lock_key: lockKey });
}

export function touchEntries(env: Env, lockKey: string): Promise<unknown> {
  return rpc(env, 'lock_touch', { p_lock_key: lockKey });
}

/** Bracket set: the locked entry becomes a held stake. */
export function entryToStake(env: Env, lockKey: string, userId: string, matchKey: string): Promise<HoldResult> {
  return rpc<HoldResult>(env, 'lock_to_stake', { p_lock_key: lockKey, p_user_id: userId, p_match_key: matchKey });
}
