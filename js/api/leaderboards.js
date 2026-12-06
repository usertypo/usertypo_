/**
 * Leaderboard helpers — Cloudflare Worker (Postgres), with RPC fallback.
 * Public API: window.usertypoLeaderboards
 */
(function () {
    var AVATAR_COLOR_CLASSES = [
        'bg-primary/20 text-primary border-primary/30',
        'bg-purple-500/20 text-purple-400 border-purple-500/30',
        'bg-green-500/20 text-green-400 border-green-500/30',
        'bg-yellow-500/20 text-yellow-400 border-yellow-500/30',
        'bg-slate-500/20 text-slate-400 border-slate-500/30',
        'bg-orange-500/20 text-orange-400 border-orange-500/30',
        'bg-pink-500/20 text-pink-400 border-pink-500/30',
        'bg-indigo-500/20 text-indigo-400 border-indigo-500/30',
        'bg-cyan-500/20 text-cyan-400 border-cyan-500/30',
        'bg-teal-500/20 text-teal-400 border-teal-500/30',
    ];

    function leaderboardsFeatureEnabled() {
        var features = window.USERTYPO_CONFIG && window.USERTYPO_CONFIG.features;
        return !(features && features.leaderboards === false);
    }

    function normalizeTimeframe(value) {
        var allowed = { alltime: true, weekly: true, daily: true };
        // Legacy "monthly" clients fall back to all-time.
        if (value === 'monthly') return 'alltime';
        return allowed[value] ? value : 'alltime';
    }

    function normalizeMode(value) {
        return value === 'words' ? 'words' : 'time';
    }

    function initialFor(name) {
        var clean = String(name || '?').trim();
        return (clean.charAt(0) || '?').toUpperCase();
    }

    function colorClassForIndex(index) {
        return AVATAR_COLOR_CLASSES[Math.abs(Number(index) || 0) % AVATAR_COLOR_CLASSES.length];
    }

    function formatAccuracy(value) {
        if (value == null || !isFinite(Number(value))) return '—';
        var n = Number(value);
        return (n % 1 === 0 ? String(n) : n.toFixed(1)) + '%';
    }

    function formatConsistency(value) {
        return formatAccuracy(value);
    }

    function formatWpm(value) {
        if (value == null || !isFinite(Number(value))) return '—';
        return String(Math.round(Number(value)));
    }

    function formatRelativeTime(iso) {
        if (!iso) return '—';
        var then = new Date(iso).getTime();
        if (!isFinite(then)) return '—';

        var diffMs = Date.now() - then;
        var seconds = Math.max(0, Math.floor(diffMs / 1000));
        if (seconds < 60) return seconds <= 1 ? 'just now' : seconds + ' secs ago';
        var minutes = Math.floor(seconds / 60);
        if (minutes < 60) return minutes + (minutes === 1 ? ' min ago' : ' mins ago');
        var hours = Math.floor(minutes / 60);
        if (hours < 24) return hours + (hours === 1 ? ' hour ago' : ' hours ago');
        var days = Math.floor(hours / 24);
        if (days === 1) return 'Yesterday';
        if (days < 7) return days + ' days ago';
        return new Date(iso).toLocaleDateString();
    }

    function formatRank(rank) {
        var n = Number(rank) || 0;
        return n < 10 ? String(n).padStart(2, '0') : String(n);
    }

    function formatGlobalRankLabel(rank) {
        if (rank == null || !isFinite(Number(rank)) || Number(rank) <= 0) {
            return '—';
        }
        return '#' + Number(rank).toLocaleString();
    }

    function formatModeAmountLabel(mode, amount) {
        if (mode === 'words') return amount + ' words';
        return 'timed ' + amount + 's';
    }

    function renderRankStat(displayEl, tooltipEl, result, context) {
        var mode = normalizeMode(context && context.mode);
        var amount = Math.max(1, Math.round(Number(context && context.amount) || 30));
        var timeframe = normalizeTimeframe(context && context.timeframe);
        var modeLabel = formatModeAmountLabel(mode, amount);
        var timeframeLabel = timeframe === 'alltime' ? 'all-time' : timeframe;

        if (displayEl) {
            if (result && result.error === 'guest') {
                displayEl.textContent = '—';
            } else {
                displayEl.textContent = formatGlobalRankLabel(result && result.rank);
            }
        }

        if (!tooltipEl) return;

        if (result && result.error === 'guest') {
            tooltipEl.textContent = 'Sign in to see your global rank';
            return;
        }
        if (result && result.error === 'auth_missing') {
            tooltipEl.textContent = 'Global rank unavailable';
            return;
        }
        if (!result || result.rank == null) {
            var reason = result && result.reason;
            var completed = result && result.completedTests != null
                ? Number(result.completedTests)
                : null;
            var bestWpm = result && result.bestWpm != null ? Number(result.bestWpm) : null;

            if (reason === 'opted_out') {
                tooltipEl.textContent = 'Turn on leaderboard visibility in settings to show your rank';
                return;
            }
            if (timeframe === 'alltime') {
                if (reason === 'below_tests' || (completed != null && completed < 50)) {
                    tooltipEl.textContent =
                        'All-time ' + modeLabel + ' rank needs ≥50 completed tests' +
                        (completed != null ? ' (you have ' + completed + ')' : '');
                    return;
                }
                if (reason === 'no_mode_score' || bestWpm == null || !isFinite(bestWpm)) {
                    tooltipEl.textContent =
                        'Complete a ' + modeLabel + ' test at ≥30 WPM to earn an all-time rank';
                    return;
                }
                if (reason === 'below_wpm' || bestWpm < 30) {
                    tooltipEl.textContent =
                        'All-time ' + modeLabel + ' rank needs a best of ≥30 WPM' +
                        (isFinite(bestWpm) ? ' (yours is ' + Math.round(bestWpm) + ')' : '');
                    return;
                }
                tooltipEl.textContent =
                    'All-time ' + modeLabel + ' rank needs ≥50 completed tests and ≥30 WPM';
                return;
            }
            tooltipEl.textContent =
                'Complete a ranked ' + modeLabel + ' test to appear on the ' + timeframeLabel + ' leaderboard';
            return;
        }

        var totalPlayers = Number(result.totalPlayers) || 0;
        tooltipEl.textContent =
            'Global rank #' +
            Number(result.rank).toLocaleString() +
            (totalPlayers > 0 ? ' of ' + totalPlayers.toLocaleString() + ' players' : '') +
            ' (' +
            modeLabel +
            ', ' +
            timeframeLabel +
            ')';
    }

    function getSignedInUserId() {
        if (!window.usertypoAuth) return null;
        try {
            var state = window.usertypoAuth.getState();
            if (!state || !state.isSignedIn || !state.user) return null;
            return state.user.id || state.user.userId || null;
        } catch (e) {
            return null;
        }
    }

    function entryMatchesUser(entry, userId) {
        if (!entry || !userId) return false;
        return String(entry.userId) === String(userId);
    }

    function normalizeCountryCode(value) {
        var code = String(value || '').trim().toUpperCase();
        return /^[A-Z]{2}$/.test(code) ? code : null;
    }

    function countryName(code) {
        var normalized = normalizeCountryCode(code);
        if (!normalized) return '';
        try {
            if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
                var names = new Intl.DisplayNames(['en'], { type: 'region' });
                var label = names.of(normalized);
                if (label) return label;
            }
        } catch (e) { /* fall through */ }
        return normalized;
    }

    /** ISO 3166-1 alpha-2 → regional-indicator flag emoji (e.g. US → 🇺🇸). */
    function flagEmoji(code) {
        var normalized = normalizeCountryCode(code);
        if (!normalized) return '';
        var a = normalized.charCodeAt(0) - 65 + 0x1F1E6;
        var b = normalized.charCodeAt(1) - 65 + 0x1F1E6;
        return String.fromCodePoint(a, b);
    }

    function flagImageUrl(code) {
        var normalized = normalizeCountryCode(code);
        if (!normalized) return '';
        return 'https://flagcdn.com/w40/' + normalized.toLowerCase() + '.png';
    }

    /**
     * Reliable flag markup (CDN image). Prefer this over emoji — Windows often
     * renders regional-indicator pairs as letters instead of a flag.
     */
    function flagHtml(code, options) {
        var normalized = normalizeCountryCode(code);
        if (!normalized) return '';
        var opts = options || {};
        var label = countryName(normalized) || normalized;
        var cls = opts.className || 'lb-user-flag';
        var url = flagImageUrl(normalized);
        function esc(value) {
            if (window.usertypoEscape && typeof window.usertypoEscape.html === 'function') {
                return window.usertypoEscape.html(value);
            }
            return String(value == null ? '' : value)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;');
        }
        return '<img class="' + esc(cls) + '" src="' + esc(url) + '" alt="' + esc(label) +
            '" title="' + esc(label) + '" width="20" height="15" loading="lazy" decoding="async" />';
    }

    function mapEntry(row) {
        var rawWpm = row.raw_wpm != null ? row.raw_wpm : row.rawWpm;
        var consistency = row.consistency;
        var country = normalizeCountryCode(row.country_code || row.countryCode);
        return {
            rank: Number(row.rank) || 0,
            userId: row.user_id,
            username: row.username || 'Player',
            avatarUrl: row.avatar_url || null,
            level: row.level != null ? Math.max(1, Math.floor(Number(row.level) || 1)) : null,
            percentToNext: row.percent_to_next != null
                ? Number(row.percent_to_next)
                : (row.percentToNext != null ? Number(row.percentToNext) : null),
            wpm: Number(row.wpm) || 0,
            rawWpm: rawWpm == null || rawWpm === '' ? null : Number(rawWpm),
            accuracy: row.accuracy == null ? null : Number(row.accuracy),
            consistency: consistency == null || consistency === '' || consistency === '--'
                ? null
                : Number(consistency),
            createdAt: row.session_created_at || null,
            countryCode: country,
            countryName: country ? countryName(country) : '',
            flagEmoji: country ? flagEmoji(country) : '',
            flagUrl: country ? flagImageUrl(country) : '',
        };
    }

    async function finalizeEntries(entries) {
        var list = entries || [];
        await blankBlockedAvatars(list);
        await Promise.all([
            enrichMissingCountryCodes(list),
            enrichBadges(list),
        ]);
        if (window.usertypoProgression && typeof window.usertypoProgression.attachToList === 'function') {
            await window.usertypoProgression.attachToList(list, 'userId');
        }
        return list;
    }

    /** Attach profile badge ids (entry.badges) to board rows. */
    async function enrichBadges(entries) {
        if (!entries || !entries.length || !window.usertypoBadges) return;
        try {
            var byId = await window.usertypoBadges.fetchFor(entries.map(function (entry) {
                return entry && entry.userId;
            }));
            entries.forEach(function (entry) {
                if (!entry) return;
                entry.badges = (entry.userId && byId[entry.userId]) || [];
            });
        } catch (e) { /* ignore — badges optional */ }
    }

    /** Fill country_code when a board row omits it. */
    async function enrichMissingCountryCodes(entries) {
        if (!entries || !entries.length || !window.usertypoDb) return;
        var missingIds = [];
        var seen = Object.create(null);
        entries.forEach(function (entry) {
            if (!entry || !entry.userId || entry.countryCode || seen[entry.userId]) return;
            seen[entry.userId] = true;
            missingIds.push(entry.userId);
        });
        if (!missingIds.length) return;
        try {
            var client = await getClient();
            var result = await client.rpc('get_profile_country_codes', {
                p_ids: missingIds,
            });
            if (result.error || !Array.isArray(result.data)) return;
            var byId = Object.create(null);
            result.data.forEach(function (row) {
                var code = normalizeCountryCode(row.country_code);
                if (code) byId[row.user_id] = code;
            });
            entries.forEach(function (entry) {
                if (!entry || entry.countryCode || !byId[entry.userId]) return;
                var code = byId[entry.userId];
                entry.countryCode = code;
                entry.countryName = countryName(code);
                entry.flagEmoji = flagEmoji(code);
                entry.flagUrl = flagImageUrl(code);
            });
        } catch (e) { /* ignore — flags optional */ }
    }

    async function blankBlockedAvatars(entries) {
        if (!entries || !entries.length) return entries;
        if (!window.usertypoAuth || !window.usertypoDb) return entries;
        try {
            var state = window.usertypoAuth.getState && window.usertypoAuth.getState();
            if (!state || !state.isSignedIn) return entries;
            var ids = [];
            var seen = Object.create(null);
            entries.forEach(function (entry) {
                var id = entry && entry.userId;
                if (!id || seen[id]) return;
                seen[id] = true;
                ids.push(id);
            });
            if (!ids.length) return entries;
            var client = await getClient();
            var result = await client.rpc('ids_who_blocked_me', { p_ids: ids });
            if (result.error || !Array.isArray(result.data) || !result.data.length) return entries;
            var blockedBy = Object.create(null);
            result.data.forEach(function (id) { blockedBy[id] = true; });
            entries.forEach(function (entry) {
                if (entry && entry.userId && blockedBy[entry.userId]) entry.avatarUrl = null;
            });
        } catch (e) { /* ignore — keep avatars */ }
        return entries;
    }

    async function getClient() {
        if (!window.usertypoDb) {
            throw new Error('usertypoDb is not loaded');
        }
        return window.usertypoDb.getClient();
    }

    function getLeaderboardApiUrl() {
        var cfg = (window.USERTYPO_CONFIG && window.USERTYPO_CONFIG.leaderboards) || {};
        return String(cfg.url || '').replace(/\/+$/, '');
    }

    async function callLeaderboardFunction(payload, requireAuth) {
        if (!leaderboardsFeatureEnabled()) {
            return { ok: false, status: 503, data: { error: 'LEADERBOARDS_DISABLED' } };
        }

        var workerUrl = getLeaderboardApiUrl();
        if (!workerUrl) {
            return { ok: false, status: 503, data: { error: 'LEADERBOARDS_NOT_CONFIGURED' } };
        }

        var headers = {
            'Content-Type': 'application/json',
        };

        if (requireAuth) {
            if (!window.usertypoDb || typeof window.usertypoDb.getClerkToken !== 'function') {
                return { ok: false, status: 401, data: { error: 'missing_auth' } };
            }
            var token = await window.usertypoDb.getClerkToken();
            if (!token) {
                return { ok: false, status: 401, data: { error: 'missing_auth' } };
            }
            headers.Authorization = 'Bearer ' + token;
        } else if (window.usertypoDb && typeof window.usertypoDb.getClerkToken === 'function') {
            try {
                var maybeToken = await window.usertypoDb.getClerkToken();
                if (maybeToken) headers.Authorization = 'Bearer ' + maybeToken;
            } catch (e) { /* ignore */ }
        }

        var res = await fetch(workerUrl, {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(payload),
        });

        var data = null;
        try {
            data = await res.json();
        } catch (e) {
            data = { error: 'invalid_response' };
        }

        return { ok: res.ok, status: res.status, data: data };
    }

    async function getLeaderboardFromPostgres(options) {
        var client = await getClient();
        var mode = normalizeMode(options && options.mode);
        var amount = Math.max(1, Math.round(Number(options && options.amount) || 30));
        var timeframe = normalizeTimeframe(options && options.timeframe);
        var limit = Math.max(1, Math.min(100, Number(options && options.limit) || 50));

        var result = await client.rpc('get_leaderboard', {
            p_mode: mode,
            p_amount: amount,
            p_timeframe: timeframe,
            p_limit: limit,
        });

        if (result.error) throw result.error;

        var entries = await finalizeEntries((result.data || []).map(mapEntry));

        return {
            entries: entries,
            mode: mode,
            amount: amount,
            timeframe: timeframe,
            limit: limit,
            scope: 'global',
            source: 'postgres',
        };
    }

    async function getMyRankFromPostgres(options) {
        var client = await getClient();
        var mode = normalizeMode(options && options.mode);
        var amount = Math.max(1, Math.round(Number(options && options.amount) || 30));
        var timeframe = normalizeTimeframe(options && options.timeframe);

        var result = await client.rpc('get_my_leaderboard_rank', {
            p_mode: mode,
            p_amount: amount,
            p_timeframe: timeframe,
        });

        if (result.error) throw result.error;

        var row = null;
        if (Array.isArray(result.data)) {
            row = result.data[0] || null;
        } else if (result.data && typeof result.data === 'object') {
            row = result.data;
        }
        if (!row || row.rank == null) {
            return {
                rank: null,
                wpm: null,
                accuracy: null,
                totalPlayers: 0,
                source: 'postgres',
            };
        }

        return {
            rank: Number(row.rank),
            wpm: row.wpm == null ? null : Number(row.wpm),
            accuracy: row.accuracy == null ? null : Number(row.accuracy),
            totalPlayers: row.total_players == null ? 0 : Number(row.total_players),
            source: 'postgres',
        };
    }

    async function getLeaderboard(options) {
        var mode = normalizeMode(options && options.mode);
        var amount = Math.max(1, Math.round(Number(options && options.amount) || 30));
        var timeframe = normalizeTimeframe(options && options.timeframe);
        var limit = Math.max(1, Math.min(100, Number(options && options.limit) || 50));
        var scope = String((options && options.scope) || 'global').toLowerCase();

        if (scope === 'country') {
            return getCountryLeaderboard(options);
        }
        if (scope === 'friends') {
            return getFriendsLeaderboard(options);
        }

        try {
            var workerResult = await callLeaderboardFunction({
                action: 'top',
                mode: mode,
                amount: amount,
                timeframe: timeframe,
                limit: limit,
            }, false);

            if (workerResult.ok && workerResult.data && Array.isArray(workerResult.data.entries)) {
                var entries = await finalizeEntries(workerResult.data.entries.map(mapEntry));
                return {
                    entries: entries,
                    mode: mode,
                    amount: amount,
                    timeframe: timeframe,
                    limit: limit,
                    scope: 'global',
                    source: workerResult.data.source || 'postgres',
                };
            }
        } catch (err) {
            console.warn('[usertypo leaderboards] worker top failed, using postgres', err);
        }

        return getLeaderboardFromPostgres({ mode: mode, amount: amount, timeframe: timeframe, limit: limit });
    }

    async function listLeaderboardCountries() {
        var client = await getClient();
        var result = await client.rpc('list_leaderboard_countries');
        if (result.error) throw result.error;
        return (result.data || []).map(function (row) {
            var code = normalizeCountryCode(row.code);
            return {
                code: code,
                users: Number(row.users) || 0,
                name: code ? countryName(code) : '',
                flagEmoji: code ? flagEmoji(code) : '',
                flagUrl: code ? flagImageUrl(code) : '',
            };
        }).filter(function (row) { return !!row.code; });
    }

    async function getCountryLeaderboard(options) {
        var client = await getClient();
        var country = normalizeCountryCode(options && (options.countryCode || options.country));
        if (!country) {
            throw new Error('country_required');
        }
        var mode = normalizeMode(options && options.mode);
        var amount = Math.max(1, Math.round(Number(options && options.amount) || 30));
        var timeframe = normalizeTimeframe(options && options.timeframe);
        var limit = Math.max(1, Math.min(100, Number(options && options.limit) || 50));

        var result = await client.rpc('get_country_leaderboard', {
            p_country_code: country,
            p_mode: mode,
            p_amount: amount,
            p_timeframe: timeframe,
            p_limit: limit,
        });
        if (result.error) throw result.error;

        var entries = await finalizeEntries((result.data || []).map(mapEntry));
        return {
            entries: entries,
            mode: mode,
            amount: amount,
            timeframe: timeframe,
            limit: limit,
            scope: 'country',
            countryCode: country,
            countryName: countryName(country),
            source: 'postgres',
        };
    }

    async function getFriendsLeaderboard(options) {
        var client = await getClient();
        var mode = normalizeMode(options && options.mode);
        var amount = Math.max(1, Math.round(Number(options && options.amount) || 30));
        var timeframe = normalizeTimeframe(options && options.timeframe);
        var limit = Math.max(1, Math.min(100, Number(options && options.limit) || 50));

        if (!getSignedInUserId()) {
            var guestErr = new Error('guest');
            guestErr.code = 'guest';
            throw guestErr;
        }

        var result = await client.rpc('get_friends_leaderboard', {
            p_mode: mode,
            p_amount: amount,
            p_timeframe: timeframe,
            p_limit: limit,
        });
        if (result.error) throw result.error;

        var entries = await finalizeEntries((result.data || []).map(mapEntry));
        return {
            entries: entries,
            mode: mode,
            amount: amount,
            timeframe: timeframe,
            limit: limit,
            scope: 'friends',
            source: 'postgres',
        };
    }

    // ── Stat boards: XP, streak, time typed (get_stat_leaderboard) ──
    var STAT_BOARDS = ['xp', 'streak', 'time'];

    function mapStatEntry(row) {
        var e = mapEntry(row);
        e.value = Number(row.value) || 0;
        e.totalXp = Number(row.total_xp) || 0;
        e.currentStreak = Number(row.current_streak) || 0;
        e.longestStreak = Number(row.longest_streak) || 0;
        e.tests = Number(row.tests) || 0;
        e.seconds = Number(row.seconds) || 0;
        return e;
    }

    /**
     * options: { stat: 'xp'|'streak'|'time', timeframe, scope: 'global'|'country'|'friends', countryCode, limit }
     * Global and country boards come from the leaderboards worker (cached for a minute);
     * friends boards depend on who's asking, so they go straight to Postgres.
     */
    async function getStatLeaderboard(options) {
        var o = options || {};
        var stat = STAT_BOARDS.indexOf(String(o.stat)) !== -1 ? String(o.stat) : 'xp';
        var timeframe = stat === 'streak' ? 'alltime' : normalizeTimeframe(o.timeframe);
        var scope = o.scope === 'friends' ? 'friends' : o.scope === 'country' ? 'country' : 'global';
        var country = scope === 'country' ? normalizeCountryCode(o.countryCode) : null;
        var limit = Math.max(1, Math.min(100, Number(o.limit) || 100));
        var base = { stat: stat, timeframe: timeframe, scope: scope, countryCode: country, limit: limit };

        if (scope === 'friends' && !getSignedInUserId()) {
            var guestErr = new Error('guest');
            guestErr.code = 'guest';
            throw guestErr;
        }

        if (scope !== 'friends') {
            try {
                var worker = await callLeaderboardFunction({
                    action: 'stat',
                    stat: stat,
                    timeframe: timeframe,
                    scope: scope,
                    country_code: country,
                    limit: limit,
                }, false);
                if (worker.ok && worker.data && Array.isArray(worker.data.entries)) {
                    var wEntries = await finalizeEntries(worker.data.entries.map(mapStatEntry));
                    return Object.assign({ entries: wEntries, source: 'worker' }, base);
                }
            } catch (err) {
                console.warn('[usertypo leaderboards] worker stat failed, using postgres', err);
            }
        }

        var client = await getClient();
        var result = await client.rpc('get_stat_leaderboard', {
            p_stat: stat,
            p_timeframe: timeframe,
            p_scope: scope,
            p_country_code: country,
            p_limit: limit,
        });
        if (result.error) throw result.error;
        var entries = await finalizeEntries((result.data || []).map(mapStatEntry));
        return Object.assign({ entries: entries, source: 'postgres' }, base);
    }

    /** "3h 05m", "42m 10s", "38s" */
    function formatDuration(seconds) {
        var s = Math.max(0, Math.floor(Number(seconds) || 0));
        var h = Math.floor(s / 3600);
        var m = Math.floor((s % 3600) / 60);
        var sec = s % 60;
        if (h > 0) return h + 'h ' + (m < 10 ? '0' : '') + m + 'm';
        if (m > 0) return m + 'm ' + (sec < 10 ? '0' : '') + sec + 's';
        return sec + 's';
    }

    function formatNumber(n) {
        var v = Math.max(0, Math.round(Number(n) || 0));
        try { return v.toLocaleString(); } catch (_) { return String(v); }
    }

    /**
     * Resolve rank by scanning the same top list the leaderboards page renders.
     * Tries the worker first, then Postgres RPC.
     */
    async function findMyRankOnBoard(options) {
        var mode = normalizeMode(options && options.mode);
        var amount = Math.max(1, Math.round(Number(options && options.amount) || 30));
        var timeframe = normalizeTimeframe(options && options.timeframe);
        var myId = getSignedInUserId();
        if (!myId) return null;

        async function scan(board) {
            var entries = (board && board.entries) || [];
            var mine = entries.find(function (entry) {
                return entryMatchesUser(entry, myId);
            });
            if (!mine || mine.rank == null) return null;
            return {
                rank: Number(mine.rank),
                wpm: mine.wpm == null ? null : Number(mine.wpm),
                accuracy: mine.accuracy == null ? null : Number(mine.accuracy),
                totalPlayers: Math.max(entries.length, Number(mine.rank) || 0),
                source: (board && board.source) || 'board-scan',
            };
        }

        try {
            var workerBoard = await getLeaderboard({
                mode: mode,
                amount: amount,
                timeframe: timeframe,
                limit: 100,
            });
            var fromWorker = await scan(workerBoard);
            if (fromWorker) return fromWorker;
        } catch (err) {
            console.warn('[usertypo leaderboards] worker board-scan failed', err);
        }

        try {
            var pgBoard = await getLeaderboardFromPostgres({
                mode: mode,
                amount: amount,
                timeframe: timeframe,
                limit: 100,
            });
            var fromPg = await scan(pgBoard);
            if (fromPg) return fromPg;
        } catch (err) {
            console.warn('[usertypo leaderboards] postgres board-scan failed', err);
        }

        return null;
    }

    async function getRankEligibility(options) {
        var mode = normalizeMode(options && options.mode);
        var amount = Math.max(1, Math.round(Number(options && options.amount) || 30));
        var myId = getSignedInUserId();
        if (!myId || !window.usertypoDb) {
            return {
                completedTests: null,
                bestWpm: null,
                showOnLeaderboard: true,
                reason: 'auth_missing',
            };
        }

        try {
            var client = await getClient();
            var countResult = await client
                .from('typing_sessions')
                .select('id', { count: 'exact', head: true })
                .eq('user_id', myId)
                .eq('failed', false);

            var bestResult = await client
                .from('typing_sessions')
                .select('wpm')
                .eq('user_id', myId)
                .eq('mode', mode)
                .eq('amount', amount)
                .eq('failed', false)
                .eq('adapt_refine', false)
                .or('language.is.null,language.eq.english')
                .gt('wpm', 0)
                .order('wpm', { ascending: false })
                .limit(1);

            var profileResult = await client
                .from('profiles')
                .select('show_on_leaderboard')
                .eq('user_id', myId)
                .maybeSingle();

            var completedTests = countResult.error ? null : (Number(countResult.count) || 0);
            var bestRow = (!bestResult.error && Array.isArray(bestResult.data) && bestResult.data[0])
                ? bestResult.data[0]
                : null;
            var bestWpm = bestRow && bestRow.wpm != null ? Number(bestRow.wpm) : null;
            var showOnLeaderboard = !(
                profileResult &&
                profileResult.data &&
                profileResult.data.show_on_leaderboard === false
            );

            var reason = 'not_ranked';
            if (!showOnLeaderboard) reason = 'opted_out';
            else if (completedTests != null && completedTests < 50) reason = 'below_tests';
            else if (bestWpm == null || !isFinite(bestWpm)) reason = 'no_mode_score';
            else if (bestWpm < 30) reason = 'below_wpm';

            return {
                completedTests: completedTests,
                bestWpm: bestWpm,
                showOnLeaderboard: showOnLeaderboard,
                reason: reason,
            };
        } catch (err) {
            console.warn('[usertypo leaderboards] eligibility lookup failed', err);
            return {
                completedTests: null,
                bestWpm: null,
                showOnLeaderboard: true,
                reason: 'not_ranked',
            };
        }
    }

    async function getMyRank(options) {
        if (!window.usertypoAuth) {
            return { error: 'auth_missing' };
        }

        await window.usertypoAuth.ready();
        var state = window.usertypoAuth.getState();
        if (!state.isSignedIn || !state.user) {
            return { error: 'guest' };
        }

        var mode = normalizeMode(options && options.mode);
        var amount = Math.max(1, Math.round(Number(options && options.amount) || 30));
        var timeframe = normalizeTimeframe(options && options.timeframe);

        // 1) Same source as /leaderboards page — if you're visible there, we find you here.
        try {
            var fromBoard = await findMyRankOnBoard({ mode: mode, amount: amount, timeframe: timeframe });
            if (fromBoard && fromBoard.rank != null && fromBoard.rank > 0) {
                return fromBoard;
            }
        } catch (err) {
            console.warn('[usertypo leaderboards] board-scan rank failed', err);
        }

        // 2) Dedicated worker rank endpoint (works beyond the visible top list).
        try {
            var workerResult = await callLeaderboardFunction({
                action: 'rank',
                mode: mode,
                amount: amount,
                timeframe: timeframe,
            }, true);

            if (workerResult.ok && workerResult.data) {
                var workerRank = workerResult.data.rank == null ? null : Number(workerResult.data.rank);
                if (workerRank != null && isFinite(workerRank) && workerRank > 0) {
                    return {
                        rank: workerRank,
                        wpm: workerResult.data.wpm == null ? null : Number(workerResult.data.wpm),
                        accuracy: workerResult.data.accuracy == null ? null : Number(workerResult.data.accuracy),
                        totalPlayers: workerResult.data.totalPlayers == null ? 0 : Number(workerResult.data.totalPlayers),
                        source: workerResult.data.source || 'postgres',
                    };
                }
            }
        } catch (err) {
            console.warn('[usertypo leaderboards] worker rank failed, using postgres', err);
        }

        // 3) Postgres RPC — full board, not capped at top 100.
        try {
            var pg = await getMyRankFromPostgres({ mode: mode, amount: amount, timeframe: timeframe });
            if (pg && pg.rank != null && isFinite(Number(pg.rank)) && Number(pg.rank) > 0) {
                return pg;
            }
        } catch (err) {
            console.warn('[usertypo leaderboards] postgres rank failed', err);
        }

        var eligibility = timeframe === 'alltime'
            ? await getRankEligibility({ mode: mode, amount: amount })
            : { reason: 'not_ranked', completedTests: null, bestWpm: null };

        return {
            rank: null,
            wpm: null,
            accuracy: null,
            totalPlayers: 0,
            source: 'none',
            reason: eligibility.reason || 'not_ranked',
            completedTests: eligibility.completedTests,
            bestWpm: eligibility.bestWpm,
        };
    }

    /**
     * Push a qualifying score into the leaderboard worker (non-blocking helper for sessions.js).
     */
    async function ingestScore(session) {
        if (!leaderboardsFeatureEnabled()) {
            return { skipped: true, reason: 'leaderboards_disabled' };
        }
        if (!session || session.failed) {
            return { skipped: true, reason: 'failed_or_missing' };
        }
        if (!session.id) {
            return { skipped: true, reason: 'missing_session_id' };
        }
        if (!(Number(session.wpm) > 0)) {
            return { skipped: true, reason: 'invalid_wpm' };
        }
        if (session.adapt_refine) {
            return { skipped: true, reason: 'adapt_refine' };
        }
        var lang = String(session.language || 'english').trim().toLowerCase() || 'english';
        if (lang !== 'english') {
            return { skipped: true, reason: 'non_english' };
        }

        try {
            var result = await callLeaderboardFunction({
                action: 'ingest',
                // Server loads mode/wpm/etc from this row — client fields are not trusted.
                session_id: session.id,
            }, true);

            if (!result.ok) {
                if (result.data && result.data.error === 'LEADERBOARDS_NOT_CONFIGURED') {
                    return { skipped: true, reason: 'leaderboards_not_configured' };
                }
                console.warn('[usertypo leaderboards] ingest failed', result.data);
                return { skipped: true, reason: 'ingest_failed', details: result.data };
            }

            return result.data || { skipped: false };
        } catch (err) {
            console.warn('[usertypo leaderboards] ingest error', err);
            return { skipped: true, reason: 'ingest_error' };
        }
    }

    /**
     * After profiles.show_on_leaderboard changes, sync leaderboard membership.
     * Opt-out removes the user from boards; opt-in reseeds bests from Postgres.
     */
    async function syncVisibility(showOnLeaderboard) {
        try {
            var result = await callLeaderboardFunction({
                action: 'set_visibility',
                show_on_leaderboard: !!showOnLeaderboard,
            }, true);

            if (!result.ok) {
                console.warn('[usertypo leaderboards] visibility sync failed', result.data);
                return { ok: false, details: result.data };
            }
            return { ok: true, data: result.data };
        } catch (err) {
            console.warn('[usertypo leaderboards] visibility sync error', err);
            return { ok: false, error: err };
        }
    }

    window.usertypoLeaderboards = {
        getLeaderboard: getLeaderboard,
        getCountryLeaderboard: getCountryLeaderboard,
        getFriendsLeaderboard: getFriendsLeaderboard,
        getStatLeaderboard: getStatLeaderboard,
        formatDuration: formatDuration,
        formatNumber: formatNumber,
        listLeaderboardCountries: listLeaderboardCountries,
        getMyRank: getMyRank,
        ingestScore: ingestScore,
        syncVisibility: syncVisibility,
        initialFor: initialFor,
        colorClassForIndex: colorClassForIndex,
        formatAccuracy: formatAccuracy,
        formatConsistency: formatConsistency,
        formatWpm: formatWpm,
        formatRelativeTime: formatRelativeTime,
        formatRank: formatRank,
        formatGlobalRankLabel: formatGlobalRankLabel,
        renderRankStat: renderRankStat,
        normalizeCountryCode: normalizeCountryCode,
        countryName: countryName,
        flagEmoji: flagEmoji,
        flagImageUrl: flagImageUrl,
        flagHtml: flagHtml,
    };
})();
