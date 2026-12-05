// Pure chat rules shared by the chat worker and `test/chat.test.js`.
// Keep this file dependency-free plain JS.

export const MAX_BODY_CHARS = 500;
export const RATE_LIMIT_COUNT = 5;
export const RATE_LIMIT_WINDOW_MS = 10_000;
export const HISTORY_PAGE = 50;
export const GLOBAL_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;

// C0/C1 control characters except \n, plus bidi override/isolate characters.
const STRIP_RE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F‪-‮⁦-⁩]/g;

/**
 * Normalise a message body.
 * @param {unknown} input
 * @returns {{ ok: true, body: string } | { ok: false, error: 'empty' | 'too_long' }}
 */
export function cleanBody(input) {
  let body = typeof input === 'string' ? input : '';
  body = body.normalize('NFC').replace(/\r\n?/g, '\n').replace(STRIP_RE, '');
  body = body.replace(/\n{3,}/g, '\n\n').trim();
  if (!body) return { ok: false, error: 'empty' };
  if ([...body].length > MAX_BODY_CHARS) return { ok: false, error: 'too_long' };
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
