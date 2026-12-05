/**
 * Signed-in dwell tracking (time on site) via the admin Worker.
 * Public API: window.usertypoDwell
 *
 * The browser times the visit itself and sends ONE report when the tab is hidden or
 * closed, instead of a heartbeat every 30s. Only visible time counts. Coming back within
 * VISIT_IDLE_MS continues the same visit (same id, the server updates that row);
 * a longer gap starts a new visit, matching the server's 3-minute idle rule.
 */
(function () {
    var VISIT_IDLE_MS = 3 * 60 * 1000;
    // { id, startedAt, visibleMs, visibleSince, hiddenAt }; visibleSince/hiddenAt are null when unset.
    var visit = null;
    var bound = false;

    function adminUrl() {
        var cfg = (window.USERTYPO_CONFIG && window.USERTYPO_CONFIG.admin) || {};
        return String(cfg.url || '').replace(/\/+$/, '');
    }

    function analyticsAllowed() {
        try {
            if (window.usertypoConsent && typeof window.usertypoConsent.get === 'function') {
                var c = window.usertypoConsent.get();
                if (c && c.analytics === false) return false;
            }
        } catch (e) { /* ignore */ }
        return true;
    }

    function currentUserId() {
        var state = window.usertypoAuth && window.usertypoAuth.getState();
        return state && state.isSignedIn && state.user ? String(state.user.id || '') : '';
    }

    function isSignedIn() {
        return !!currentUserId();
    }

    function isTabVisible() {
        return document.visibilityState !== 'hidden';
    }

    // The visit survives reloads in this tab (sessionStorage is per tab), so a reload
    // within VISIT_IDLE_MS continues the same visit instead of starting a new one.
    var STORE_KEY = 'usertypo_dwell_visit';

    function saveVisit() {
        try {
            if (visit) window.sessionStorage.setItem(STORE_KEY, JSON.stringify(visit));
            else window.sessionStorage.removeItem(STORE_KEY);
        } catch (e) { /* storage blocked: visits just do not survive reloads */ }
    }

    function restoreVisit() {
        try {
            var saved = JSON.parse(window.sessionStorage.getItem(STORE_KEY) || 'null');
            if (saved && typeof saved.id === 'string' && saved.userId === currentUserId()
                && typeof saved.startedAt === 'number'
                && typeof saved.visibleMs === 'number' && typeof saved.hiddenAt === 'number') {
                saved.visibleSince = null; // it was paused when the old page went away
                return saved;
            }
        } catch (e) { /* ignore */ }
        return null;
    }

    function newVisitId() {
        if (window.crypto && typeof window.crypto.randomUUID === 'function') {
            return window.crypto.randomUUID();
        }
        // RFC 4122 v4 fallback for older browsers.
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (ch) {
            var r = Math.floor(Math.random() * 16);
            return (ch === 'x' ? r : ((r & 0x3) | 0x8)).toString(16);
        });
    }

    /** Begin (or resume) counting visible time. */
    function resume() {
        if (!adminUrl() || !isSignedIn() || !isTabVisible()) return;
        var now = Date.now();
        if (!visit) visit = restoreVisit();
        if (!visit || (visit.hiddenAt !== null && now - visit.hiddenAt >= VISIT_IDLE_MS)) {
            visit = {
                id: newVisitId(),
                userId: currentUserId(),
                startedAt: now,
                visibleMs: 0,
                visibleSince: now,
                hiddenAt: null,
            };
            return;
        }
        if (visit.visibleSince === null) {
            visit.visibleSince = now;
            visit.hiddenAt = null;
        }
    }

    /** Stop counting and send one report for this visit. */
    function pauseAndReport() {
        if (!visit || visit.visibleSince === null) return;
        var now = Date.now();
        visit.visibleMs += Math.max(0, now - visit.visibleSince);
        visit.visibleSince = null;
        visit.hiddenAt = now;
        saveVisit();
        report(visit);
    }

    function report(v) {
        var base = adminUrl();
        var seconds = Math.floor(v.visibleMs / 1000);
        if (!base || seconds < 1 || !analyticsAllowed()) return;
        if (!window.usertypoDb || typeof window.usertypoDb.getClerkToken !== 'function') return;
        var body = JSON.stringify({
            visit_id: v.id,
            started_at: new Date(v.startedAt).toISOString(),
            duration_seconds: seconds,
        });
        window.usertypoDb.getClerkToken().then(function (token) {
            if (!token) return;
            try {
                fetch(base + '/presence/visit', {
                    method: 'POST',
                    headers: {
                        Authorization: 'Bearer ' + token,
                        'Content-Type': 'application/json',
                        Accept: 'application/json',
                    },
                    body: body,
                    keepalive: true, // lets the request finish while the page unloads
                }).catch(function () { /* ignore */ });
            } catch (e) { /* ignore */ }
        }).catch(function () { /* ignore */ });
    }

    function onVisibility() {
        if (isTabVisible()) resume();
        else pauseAndReport();
    }

    function bind() {
        if (bound || !window.usertypoAuth) return;
        bound = true;
        window.usertypoAuth.onChange(function (state) {
            if (state && state.isSignedIn && state.user) {
                resume();
            } else {
                pauseAndReport(); // best effort: the token may already be gone on sign-out
                visit = null;
                saveVisit(); // clears it, so the next account does not continue this visit
            }
        });
        document.addEventListener('visibilitychange', onVisibility);
        // pagehide covers closes and navigations that skip the hidden state.
        window.addEventListener('pagehide', pauseAndReport);
        window.addEventListener('pageshow', resume);
        if (typeof window.usertypoAuth.ready === 'function') {
            window.usertypoAuth.ready().then(resume).catch(function () { /* ignore */ });
        }
    }

    window.usertypoDwell = {
        start: resume,
        stop: pauseAndReport,
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bind);
    } else {
        bind();
    }
})();
