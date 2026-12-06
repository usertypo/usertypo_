// Pure chat rules shared by the chat worker and `test/chat.test.js`.
// Keep this file dependency-free plain JS.

import { maskProfanity } from './profanity.mjs';

export const MAX_BODY_CHARS = 500;
export const RATE_LIMIT_COUNT = 5;
export const RATE_LIMIT_WINDOW_MS = 10_000;
export const HISTORY_PAGE = 50;
export const GLOBAL_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;

// C0/C1 control characters except \n, plus bidi override/isolate characters.
const STRIP_RE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F‪-‮⁦-⁩]/g;

/**
 * Normalise a message body (and mask filtered words).
 * @param {unknown} input
 * @returns {{ ok: true, body: string } | { ok: false, error: 'empty' | 'too_long' }}
 */
export function cleanBody(input) {
  let body = typeof input === 'string' ? input : '';
  body = body.normalize('NFC').replace(/\r\n?/g, '\n').replace(STRIP_RE, '');
  body = body.replace(/\n{3,}/g, '\n\n').trim();
  if (!body) return { ok: false, error: 'empty' };
  if ([...body].length > MAX_BODY_CHARS) return { ok: false, error: 'too_long' };
  // Bad words (English, Hindi, Telugu) become asterisks; see profanity.mjs.
  body = maskProfanity(body);
  return { ok: true, body };
}

/**
 * Stable conversation key for two user ids (order-independent).
 * @param {string} a
 * @param {string} b
 */
export function convKey(a, b) {
  const x = String(a);
  const y = String(b);
  return x < y ? `${x}|${y}` : `${y}|${x}`;
}

/**
 * Sliding-window rate limiter: at most `count` hits per `windowMs` per key.
 * @param {{ count?: number, windowMs?: number }} [opts]
 */
export function createRateLimiter(opts = {}) {
  const count = opts.count ?? RATE_LIMIT_COUNT;
  const windowMs = opts.windowMs ?? RATE_LIMIT_WINDOW_MS;
  /** @type {Map<string, number[]>} */
  const hits = new Map();
  return {
    /**
     * Records a hit and returns true when it is allowed.
     * @param {string} key
     * @param {number} [now]
     */
    hit(key, now = Date.now()) {
      const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
      if (recent.length >= count) {
        hits.set(key, recent);
        return false;
      }
      recent.push(now);
      hits.set(key, recent);
      if (hits.size > 5000) {
        for (const [k, list] of hits) {
          if (!list.length || now - list[list.length - 1] >= windowMs) hits.delete(k);
        }
      }
      return true;
    },
  };
}

/**
 * Parse a `before` cursor (message id) for history paging.
 * @param {unknown} value
 * @returns {number} positive integer, or 0 for "latest page"
 */
export function parseCursor(value) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// ---- Presence ----

/** How long a user with no open sockets still counts as present (covers reloads and page changes). */
export const PRESENCE_GRACE_MS = 10_000;

/**
 * A tab's own state as reported by the client. Anything unexpected counts as online.
 * @param {unknown} value
 * @returns {'online' | 'away'}
 */
export function cleanTabState(value) {
  return value === 'away' ? 'away' : 'online';
}

/**
 * A user's presence from their open tabs: online if any tab is visible,
 * away if every tab is in the background, offline with no tabs.
 * @param {Array<'online' | 'away'>} tabStates
 * @returns {'online' | 'away' | 'offline'}
 */
export function aggregatePresence(tabStates) {
  if (!tabStates.length) return 'offline';
  return tabStates.some((s) => s !== 'away') ? 'online' : 'away';
}

// ---- friend / follow activity (PBs and Community chat posts) ----

/** One "X is chatting in Community" notice per poster per this window. */
export const CHAT_ACTIVITY_COOLDOWN_MS = 30 * 60_000;
/** At most this many PB announcements per player per hour (every PB counts, even in the same test). */
export const PB_PER_HOUR = 12;
/** A PB is only shared if the test was saved this recently. */
export const PB_MAX_AGE_MS = 15 * 60_000;
/** Live pushes to followers per event; the rest see it when their inbox next loads. */
export const MAX_FOLLOWER_PUSHES = 300;
/** Most players one user can follow. */
export const MAX_FOLLOWING = 1000;

/**
 * Human label for a test, e.g. "30 seconds", "25 words".
 * @param {unknown} mode
 * @param {unknown} amount
 */
export function testLabel(mode, amount) {
  const m = String(mode || '').toLowerCase();
  const n = Math.floor(Number(amount));
  const has = Number.isFinite(n) && n > 0;
  if (m === 'time' && has) return `${n} second${n === 1 ? '' : 's'}`;
  if (m === 'words' && has) return `${n} word${n === 1 ? '' : 's'}`;
  const name = m ? m.charAt(0).toUpperCase() + m.slice(1) : 'Test';
  return has ? `${name} ${n}` : name;
}

/**
 * Short test name for a sentence, e.g. "30-sec test", "25-word test", "quote test".
 * @param {unknown} mode
 * @param {unknown} amount
 */
export function testShortLabel(mode, amount) {
  const m = String(mode || '').toLowerCase();
  const n = Math.floor(Number(amount));
  const has = Number.isFinite(n) && n > 0;
  if (m === 'time' && has) return `${n}-sec test`;
  if (m === 'words' && has) return `${n}-word test`;
  return `${m || 'typing'} test`;
}

/**
 * Notification text for a new personal best.
 * @param {string} name
 * @param {{ mode: unknown, amount: unknown, wpm: unknown, accuracy?: unknown }} session
 */
export function pbText(name, session) {
  const wpm = Math.round(Number(session.wpm) || 0);
  const acc = Number(session.accuracy);
  const label = testShortLabel(session.mode, session.amount);
  const article = /^[aeiou8]|^1[18]-/.test(label) ? 'an' : 'a';
  return {
    title: `${name} set a new PB in ${article} ${label} at ${wpm} WPM!`,
    body: Number.isFinite(acc) && acc > 0 ? `${Math.round(acc)}% accuracy` : '',
  };
}

/**
 * Notification text for a Community chat post (body is a short preview).
 * @param {string} name
 * @param {string} body
 */
export function chatText(name, body) {
  const flat = String(body || '').replace(/\s+/g, ' ').trim();
  const chars = [...flat];
  const preview = chars.length > 120 ? `${chars.slice(0, 119).join('')}…` : flat;
  return { title: `${name} posted in Community chat`, body: preview };
}

/**
 * Who hears about an activity, given the actor's profile visibility.
 * Chat posts are public anyway; PBs follow the profile setting.
 * @param {'pb' | 'chat'} kind
 * @param {unknown} visibility 'public' | 'friends' | 'private'
 * @returns {{ friends: boolean, followers: boolean }}
 */
export function activityAudience(kind, visibility) {
  if (kind === 'chat') return { friends: true, followers: true };
  const v = String(visibility || 'public').trim().toLowerCase() || 'public';
  if (v === 'private') return { friends: false, followers: false };
  if (v === 'friends') return { friends: true, followers: false };
  return { friends: true, followers: true };
}

/**
 * PB throttle: decides whether to announce, given recent announcements.
 * @param {{ key: string, at: number }[]} recent announcements so far (any age)
 * @param {string} key `${mode}:${amount}`
 * @param {number} now
 * @returns {{ ok: boolean, recent: { key: string, at: number }[] }} recent pruned (+ this one when ok)
 */
export function pbThrottle(recent, key, now) {
  const kept = (Array.isArray(recent) ? recent : []).filter((r) => r && now - Number(r.at) < 60 * 60_000);
  if (kept.length >= PB_PER_HOUR) return { ok: false, recent: kept };
  return { ok: true, recent: kept.concat({ key, at: now }) };
}
