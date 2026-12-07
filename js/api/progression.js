/**
 * Progression helpers — levels, XP, streaks
 * Public API: window.usertypoProgression
 *
 * Server is source of truth (award_session_xp trigger). Client only reads/displays.
 */
(function () {
    // Page scripts swap window.setTimeout for a tracked copy and clear every tracked timer
    // when you navigate away. Keep the real one so this module's waits can't be cancelled.
    var nativeSetTimeout = window.setTimeout ? window.setTimeout.bind(window) : setTimeout;
    var cached = null;
    var PUBLIC_CACHE_TTL_MS = 120000; // 2 min — avoids repeat RPCs on free tiers
    var PUBLIC_BATCH_LIMIT = 50;
    var publicCache = Object.create(null); // userId -> { at, data }

    // Level 1 is 5 passed tests (xp_into_level counts tests there); from level 2 on it's XP.
    // Must match public.xp_needed_for_level.
    var LEVEL_ONE_TESTS = 5;
    function xpNeededForLevel(level) {
        var L = Math.max(1, Math.floor(Number(level) || 1));
        if (L <= 1) return LEVEL_ONE_TESTS;
        return Math.max(1, Math.floor(500 * Math.pow(L, 1.45) * 2 / 3));
    }

    /** "3 / 5 tests" on level 1, "120 / 910 XP" after. */
    function formatLevelProgress(level, xpInto, xpToNext) {
        var L = Math.max(1, Math.floor(Number(level) || 1));
        var into = Math.max(0, Math.floor(Number(xpInto) || 0));
        if (L <= 1) return into + ' / ' + LEVEL_ONE_TESTS + ' tests';
        var need = Math.max(1, Math.floor(Number(xpToNext) || xpNeededForLevel(L)));
        return into + ' / ' + need + ' XP';
    }

    function levelTitle(level) {
        var L = Math.max(1, Math.floor(Number(level) || 1));
        if (L >= 100) return 'Legend';
        if (L >= 75) return 'Elite';
        if (L >= 50) return 'Sharp';
        if (L >= 25) return 'Fluent';
        if (L >= 10) return 'Typist';
        return 'Novice';
    }

    // Level from XP earned since reaching level 2 (mirrors public.compute_level_from_total_xp).
    function computeLevelFromTotalXp(totalXp) {
        var remaining = Math.max(0, Math.floor(Number(totalXp) || 0));
        var level = 2;
        var need;
        while (level < 10000) {
            need = xpNeededForLevel(level);
            if (remaining < need) break;
            remaining -= need;
            level += 1;
        }
        return {
            level: level,
            xpIntoLevel: remaining,
            xpToNext: xpNeededForLevel(level),
        };
    }

    function percentToNext(xpInto, xpToNext) {
        var into = Math.max(0, Number(xpInto) || 0);
        var need = Math.max(1, Number(xpToNext) || 1);
        return Math.round((into / need) * 1000) / 10;
    }

    function normalizeProgression(row) {
        if (!row || row.skipped) return null;
        var level = Math.max(1, Math.floor(Number(row.level) || 1));
        var xpInto = Math.max(0, Math.floor(Number(row.xp_into_level != null ? row.xp_into_level : row.xpIntoLevel) || 0));
        var xpToNext = row.xp_to_next != null
            ? Math.max(1, Math.floor(Number(row.xp_to_next)))
            : (row.xpToNext != null
                ? Math.max(1, Math.floor(Number(row.xpToNext)))
                : xpNeededForLevel(level));
        var pct = row.percent_to_next != null
            ? Number(row.percent_to_next)
            : (row.percentToNext != null ? Number(row.percentToNext) : percentToNext(xpInto, xpToNext));
        return {
            userId: row.user_id || row.userId || null,
            totalXp: Math.max(0, Math.floor(Number(row.total_xp != null ? row.total_xp : row.totalXp) || 0)),
            level: level,
            xpIntoLevel: xpInto,
            xpToNext: xpToNext,
            percentToNext: pct,
            currentStreak: Math.max(0, Math.floor(Number(row.current_streak != null ? row.current_streak : row.currentStreak) || 0)),
            longestStreak: Math.max(0, Math.floor(Number(row.longest_streak != null ? row.longest_streak : row.longestStreak) || 0)),
            lastPlayDate: row.last_play_date || row.lastPlayDate || null,
            dailyXp: Math.max(0, Math.floor(Number(row.daily_xp != null ? row.daily_xp : row.dailyXp) || 0)),
            dailyXpDate: row.daily_xp_date || row.dailyXpDate || null,
            title: row.title || levelTitle(level),
            updatedAt: row.updated_at || row.updatedAt || null,
        };
    }

    function normalizeAward(payload) {
        if (!payload || typeof payload !== 'object') return null;
        if (payload.skipped) {
            return {
                skipped: true,
                reason: payload.reason || 'skipped',
            };
        }
        var level = Math.max(1, Math.floor(Number(payload.newLevel) || 1));
        var xpInto = Math.max(0, Math.floor(Number(payload.xpIntoLevel) || 0));
        var xpToNext = Math.max(1, Math.floor(Number(payload.xpToNext) || xpNeededForLevel(level)));
        return {
            skipped: false,
            duplicate: !!payload.duplicate,
            xpGained: Math.max(0, Math.floor(Number(payload.xpGained) || 0)),
            leveledUp: !!payload.leveledUp,
            levelBefore: Math.max(1, Math.floor(Number(payload.levelBefore) || 1)),
            newLevel: level,
            totalXp: Math.max(0, Math.floor(Number(payload.totalXp) || 0)),
            xpIntoLevel: xpInto,
            xpToNext: xpToNext,
            percentToNext: payload.percentToNext != null
                ? Number(payload.percentToNext)
                : percentToNext(xpInto, xpToNext),
            streak: Math.max(0, Math.floor(Number(payload.streak) || 0)),
            longestStreak: Math.max(0, Math.floor(Number(payload.longestStreak) || 0)),
            levelRewardCoins: Math.max(0, Math.floor(Number(payload.levelRewardCoins) || 0)),
            title: payload.title || levelTitle(level),
            reason: payload.reason || null,
        };
    }

    function streakBonus(streak) {
        if (streak >= 14) return 0.5;
        if (streak >= 7) return 0.25;
        if (streak >= 3) return 0.1;
        return 0;
    }

    /**
     * Client-side XP estimate for a just-finished test (mirrors award_session_xp):
     * letters correct at the end × (1 + bonuses, max ×3). pb / wpm / average come from the
     * caller's local bests and pace history; the server award corrects any mismatch.
     * Failed tests: letters only. Daily soft cap is ignored (server applies it).
     */
    function estimateTestXp(input) {
        var o = input || {};
        var durationSeconds = Math.max(0, Math.round(Number(o.duration_seconds) || 0));
        var letters = Math.max(0, Math.floor(Number(o.letters) || 0));
        letters = Math.min(letters, Math.ceil(durationSeconds * 42));
        if (!o.failed && o.total_chars != null) letters = Math.min(letters, Math.max(0, Math.floor(Number(o.total_chars) || 0)));
        if (letters <= 0) return { xp: 0, letters: 0, multiplier: 1 };
        if (o.failed) return { xp: letters, letters: letters, multiplier: 1 };

        var b = { pb: 0, accuracy: 0, aboveAverage: 0, streak: 0, modifiers: 0 };
        if (o.pb) b.pb = 1.0;
        var acc = Number(o.accuracy) || 0;
        if (acc >= 100) b.accuracy = 0.5;
        else if (acc >= 98) b.accuracy = 0.2;
        var wpm = Number(o.wpm) || 0;
        var avg = o.average;
        if (avg && avg.count >= 5 && avg.average > 0 && wpm > 0) {
            if (wpm >= avg.average * 1.1) b.aboveAverage = 0.5;
            else if (wpm > avg.average) b.aboveAverage = 0.25;
        }
        if (o.punctuation || o.numbers) b.modifiers = 0.15;

        var prog = getCached();
        if (prog) {
            var today = new Date().toISOString().slice(0, 10);
            var yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
            var last = prog.lastPlayDate ? String(prog.lastPlayDate).slice(0, 10) : null;
            var streak = 1;
            if (last === today) streak = Math.max(1, prog.currentStreak || 0);
            else if (last === yesterday) streak = (prog.currentStreak || 0) + 1;
            b.streak = streakBonus(streak);
        }
        var mult = Math.min(3, 1 + b.pb + b.accuracy + b.aboveAverage + b.streak + b.modifiers);
        mult = Math.round(mult * 100) / 100;
        return { xp: Math.max(1, Math.floor(letters * mult)), letters: letters, multiplier: mult, bonuses: b };
    }

    // Kept for older callers: same estimate from a saved-session-like object.
    function estimateGuestXp(input) {
        var o = input || {};
        return estimateTestXp({
            letters: o.final_correct_letters != null ? o.final_correct_letters : Math.round((Number(o.correct_chars) || 0) * 5 / 6),
            duration_seconds: o.duration_seconds,
            total_chars: o.total_chars,
            accuracy: o.accuracy,
            punctuation: o.punctuation,
            numbers: o.numbers,
            failed: o.failed,
        }).xp;
    }

    /** Test just ended: let the header start the +XP count-up right away. */
    function expectAward(estimate) {
        var e = estimate || {};
        var xp = Math.max(0, Math.floor(Number(e.xp) || 0));
        if (xp <= 0) return;
        try {
            window.dispatchEvent(new CustomEvent('usertypo:xp-pending', { detail: { xp: xp, multiplier: e.multiplier || 1 } }));
        } catch (err) { /* ignore */ }
    }

    function notifyProgression(progression, award) {
        cached = progression || cached;
        window.__USERTYPO_PROGRESSION__ = cached;
        try {
            window.dispatchEvent(new CustomEvent('usertypo:progression-updated', {
                detail: { progression: cached, award: award || null },
            }));
        } catch (e) { /* ignore */ }
    }

    async function requireAuthClient() {
        if (!window.usertypoAuth || !window.usertypoDb) {
            return { skipped: true, reason: 'auth_or_db_missing' };
        }
        await window.usertypoAuth.ready();
        var state = window.usertypoAuth.getState();
        if (!state.isSignedIn || !state.user) {
            return { skipped: true, reason: 'guest' };
        }
        var client = await window.usertypoDb.getClient();
        return { skipped: false, client: client, userId: state.user.id };
    }

    // Loop guard: at most one network fetch of my progression every MINE_MIN_GAP_MS.
    // A forced call never gets stale data: it waits for the gap, then fetches fresh.
    // Forced calls made while one is already waiting share that single fetch.
    var inFlightMine = null;
    var pendingForcedMine = null;
    var lastMineFetchAt = 0;
    var MINE_MIN_GAP_MS = 2000;

    function startMineFetch() {
        lastMineFetchAt = Date.now();
        inFlightMine = fetchMine().finally(function () { inFlightMine = null; });
        return inFlightMine;
    }

    function getMine(options) {
        var force = !!(options && options.force);
        if (!force) {
            if (cached) return Promise.resolve(cached);
            if (inFlightMine) return inFlightMine;
            return startMineFetch();
        }
        if (pendingForcedMine) return pendingForcedMine;
        var prior = inFlightMine || Promise.resolve();
        pendingForcedMine = prior
            .catch(function () { /* the forced fetch below retries */ })
            .then(function () {
                var wait = lastMineFetchAt + MINE_MIN_GAP_MS - Date.now();
                if (wait <= 0) return null;
                return new Promise(function (resolve) { nativeSetTimeout(resolve, wait); });
            })
            .finally(function () {
                pendingForcedMine = null;
            })
            .then(function () {
                return startMineFetch();
            });
        return pendingForcedMine;
    }

    async function fetchMine() {
        var auth = await requireAuthClient();
        if (auth.skipped) return null;

        var rpc = await auth.client.rpc('get_my_progression');
        if (rpc.error) {
            // Fallback: direct table read (older deploys / local)
            console.warn('[usertypo progression] get_my_progression RPC failed, falling back', rpc.error);
            try {
                await auth.client.rpc('ensure_user_progression', { p_user_id: auth.userId });
            } catch (e) { /* ignore */ }
            var result = await auth.client
                .from('user_progression')
                .select('*')
                .eq('user_id', auth.userId)
                .maybeSingle();
            if (result.error) throw result.error;
            var fallback = normalizeProgression(result.data);
            if (!fallback) {
                fallback = {
                    userId: auth.userId,
                    totalXp: 0,
                    level: 1,
                    xpIntoLevel: 0,
                    xpToNext: xpNeededForLevel(1),
                    percentToNext: 0,
                    currentStreak: 0,
                    longestStreak: 0,
                    lastPlayDate: null,
                    dailyXp: 0,
                    dailyXpDate: null,
                    title: levelTitle(1),
                    updatedAt: null,
                };
            }
            notifyProgression(fallback, null);
            return fallback;
        }

        var progression = normalizeProgression(rpc.data);
        if (!progression) {
            progression = {
                userId: auth.userId,
                totalXp: 0,
                level: 1,
                xpIntoLevel: 0,
                xpToNext: xpNeededForLevel(1),
                percentToNext: 0,
                currentStreak: 0,
                longestStreak: 0,
                lastPlayDate: null,
                dailyXp: 0,
                dailyXpDate: null,
                title: levelTitle(1),
                updatedAt: null,
            };
        }

        notifyProgression(progression, null);
        return progression;
    }

    async function getAwardForSession(sessionId) {
        if (!sessionId) return { skipped: true, reason: 'missing_session' };
        var auth = await requireAuthClient();
        if (auth.skipped) return auth;

        var rpc = await auth.client.rpc('get_session_xp_award', {
            p_session_id: sessionId,
        });

        if (rpc.error) throw rpc.error;

        var award = normalizeAward(rpc.data);
        if (award && !award.skipped) {
            var progression = {
                userId: auth.userId,
                totalXp: award.totalXp,
                level: award.newLevel,
                xpIntoLevel: award.xpIntoLevel,
                xpToNext: award.xpToNext,
                percentToNext: award.percentToNext,
                currentStreak: award.streak,
                longestStreak: award.longestStreak,
                lastPlayDate: null,
                dailyXp: 0,
                dailyXpDate: null,
                title: award.title,
                updatedAt: new Date().toISOString(),
            };
            notifyProgression(progression, award);
        }
        return award;
    }

    function getCached() {
        return cached || window.__USERTYPO_PROGRESSION__ || null;
    }

    function clearCache() {
        cached = null;
        window.__USERTYPO_PROGRESSION__ = null;
    }

    function formatLevelLabel(level) {
        return 'LVL ' + Math.max(1, Math.floor(Number(level) || 1));
    }

    function xpRemaining(progression) {
        if (!progression) return 0;
        return Math.max(0, (progression.xpToNext || 0) - (progression.xpIntoLevel || 0));
    }

    function publicProgressStub(userId) {
        return {
            userId: userId || null,
            level: 1,
            xpIntoLevel: 0,
            xpToNext: xpNeededForLevel(1),
            percentToNext: 0,
            title: levelTitle(1),
        };
    }

    function normalizePublicRow(row) {
        if (!row) return null;
        var level = Math.max(1, Math.floor(Number(row.level) || 1));
        var xpInto = Math.max(0, Math.floor(Number(row.xp_into_level != null ? row.xp_into_level : row.xpIntoLevel) || 0));
        var xpToNext = xpNeededForLevel(level);
        return {
            userId: row.user_id || row.userId || null,
            level: level,
            xpIntoLevel: xpInto,
            xpToNext: xpToNext,
            percentToNext: percentToNext(xpInto, xpToNext),
            title: levelTitle(level),
        };
    }

    function readPublicCache(userId) {
        var hit = publicCache[userId];
        if (!hit) return null;
        if ((Date.now() - hit.at) > PUBLIC_CACHE_TTL_MS) {
            delete publicCache[userId];
            return null;
        }
        return hit.data;
    }

    function writePublicCache(userId, data) {
        if (!userId || !data) return;
        publicCache[userId] = { at: Date.now(), data: data };
    }

    function chunkIds(ids) {
        var chunks = [];
        for (var i = 0; i < ids.length; i += PUBLIC_BATCH_LIMIT) {
            chunks.push(ids.slice(i, i + PUBLIC_BATCH_LIMIT));
        }
        return chunks;
    }

    async function fetchPublicChunk(client, ids) {
        var out = {};
        // Prefer a raw anon RPC call so a mismatched Clerk↔Supabase JWT cannot
        // 401 the public level lookup (security definer + grant to anon).
        try {
            var cfg = (window.USERTYPO_CONFIG && window.USERTYPO_CONFIG.supabase) || {};
            var base = String(cfg.url || '').replace(/\/+$/, '');
            var anon = String(cfg.publishableKey || '').trim();
            if (base && anon) {
                var res = await fetch(base + '/rest/v1/rpc/get_public_progression_batch', {
                    method: 'POST',
                    headers: {
                        apikey: anon,
                        Authorization: 'Bearer ' + anon,
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ p_user_ids: ids }),
                });
                if (res.ok) {
                    var data = await res.json();
                    if (Array.isArray(data)) {
                        data.forEach(function (row) {
                            var normalized = normalizePublicRow(row);
                            if (normalized && normalized.userId) out[normalized.userId] = normalized;
                        });
                        if (Object.keys(out).length) return out;
                    }
                }
            }
        } catch (_) { /* fall through to supabase client */ }

        if (!client) return out;

        var rpc = await client.rpc('get_public_progression_batch', { p_user_ids: ids });
        if (!rpc.error && Array.isArray(rpc.data)) {
            rpc.data.forEach(function (row) {
                var normalized = normalizePublicRow(row);
                if (normalized && normalized.userId) out[normalized.userId] = normalized;
            });
            return out;
        }

        // Legacy fallback (friends/self only via RLS) — still lean columns only.
        var result = await client
            .from('user_progression')
            .select('user_id, level, xp_into_level')
            .in('user_id', ids);
        if (!result.error && Array.isArray(result.data)) {
            result.data.forEach(function (row) {
                var normalized = normalizePublicRow(row);
                if (normalized && normalized.userId) out[normalized.userId] = normalized;
            });
        }
        return out;
    }

    /**
     * Batch-fetch public level/XP ring data for any players (including strangers).
     * One small RPC (≤50 ids), 2‑minute memory cache, ring % computed client-side.
     */
    async function getPublicBatch(userIds, options) {
        var bypassCache = !!(options && options.bypassCache);
        var ids = Array.from(new Set((userIds || []).map(function (id) {
            return String(id || '').trim();
        }).filter(function (id) {
            return id && id.indexOf('guest_') !== 0;
        })));

        var out = {};
        var missing = [];
        ids.forEach(function (id) {
            var cachedRow = !bypassCache ? readPublicCache(id) : null;
            // Never reuse cached level-1 stubs — they stick for 2 minutes and pin strangers at L1.
            if (cachedRow && !(cachedRow.level <= 1 && !cachedRow.xpIntoLevel && !cachedRow.percentToNext)) {
                out[id] = cachedRow;
            } else {
                missing.push(id);
                out[id] = publicProgressStub(id);
            }
        });

        if (!missing.length) return out;

        try {
            var client = window.usertypoDb ? await window.usertypoDb.getClient().catch(function () { return null; }) : null;
            var chunks = chunkIds(missing);
            for (var c = 0; c < chunks.length; c += 1) {
                var fetched = await fetchPublicChunk(client, chunks[c]);
                Object.keys(fetched).forEach(function (userId) {
                    out[userId] = fetched[userId];
                    writePublicCache(userId, fetched[userId]);
                });
                // Do not cache stubs for misses — retry next paint/enrich.
            }
        } catch (err) {
            console.warn('[usertypo progression] getPublicBatch failed', err);
        }
        return out;
    }

    function needsPublicProgress(row, idKey, force) {
        if (!row || !row[idKey]) return false;
        if (String(row[idKey]).indexOf('guest_') === 0) return false;
        if (row.isBot || row.is_bot) return false;
        if (force) return true;
        return row.level == null || Number(row.level) <= 1
            || (row.percentToNext == null && row.percent_to_next == null);
    }

    function applyPublicProgress(row, prog, force) {
        if (!row || !prog) return;
        var incomingLevel = Math.max(1, Math.floor(Number(prog.level) || 1));
        var existingLevel = Math.max(1, Math.floor(Number(row.level) || 1));
        var prevLevel = row.level == null ? null : Number(row.level);
        var isStub = incomingLevel <= 1
            && !(Number(prog.percentToNext) > 0)
            && !(Number(prog.xpIntoLevel) > 0);
        // Never clobber a known real level with a stub placeholder.
        if (isStub && existingLevel > 1) return;
        if (force || row.level == null || Number(row.level) <= 1) row.level = prog.level;
        // Use prevLevel so updating level first doesn't skip percent enrichment.
        if (force || row.percentToNext == null || row.percent_to_next == null || prevLevel == null || prevLevel <= 1) {
            row.percentToNext = prog.percentToNext;
        }
        if (force || (row.xpIntoLevel == null && row.xp_into_level == null)) {
            row.xpIntoLevel = prog.xpIntoLevel;
        }
        if (force || (row.xpToNext == null && row.xp_to_next == null)) {
            row.xpToNext = prog.xpToNext;
        }
    }

    /** Mutate a list of user-like objects with level / percentToNext when missing. */
    async function attachToList(list, idKey, options) {
        var key = idKey || 'userId';
        var force = !!(options && options.force);
        var rows = Array.isArray(list) ? list : [];
        var missing = [];
        rows.forEach(function (row) {
            if (needsPublicProgress(row, key, force)) missing.push(row[key]);
        });
        if (!missing.length) return rows;

        var map = await getPublicBatch(missing, { bypassCache: force });
        rows.forEach(function (row) {
            if (!row || !row[key]) return;
            applyPublicProgress(row, map[row[key]], force);
        });
        return rows;
    }

    window.usertypoProgression = {
        xpNeededForLevel: xpNeededForLevel,
        levelTitle: levelTitle,
        computeLevelFromTotalXp: computeLevelFromTotalXp,
        formatLevelProgress: formatLevelProgress,
        percentToNext: percentToNext,
        normalizeProgression: normalizeProgression,
        normalizeAward: normalizeAward,
        estimateGuestXp: estimateGuestXp,
        estimateTestXp: estimateTestXp,
        expectAward: expectAward,
        getMine: getMine,
        getAwardForSession: getAwardForSession,
        getCached: getCached,
        clearCache: clearCache,
        formatLevelLabel: formatLevelLabel,
        xpRemaining: xpRemaining,
        getPublicBatch: getPublicBatch,
        attachToList: attachToList,
        publicProgressStub: publicProgressStub,
        normalizePublicRow: normalizePublicRow,
    };
})();
