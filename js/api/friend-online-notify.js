/**
 * Friend online alerts — one summary toast on first website load (friends on a visible
 * tab only), then (with the chat hub connected) a short toast when a friend becomes
 * actively online and you haven't been told since they were last offline. So a friend
 * who is away when you arrive is announced when they come back to their tab. Going
 * away never alerts.
 * Public API: window.usertypoFriendOnlineNotify
 */
(function () {
    var started = false;
    var sessionActive = false;
    var wasSignedIn = null;
    var summaryShownThisLoad = false;

    function friendLabel(friend) {
        if (window.usertypoProfiles && typeof window.usertypoProfiles.publicUsername === 'function') {
            return window.usertypoProfiles.publicUsername(friend, 'Player');
        }
        var display = String((friend && friend.display_name) || '').trim();
        if (display) return display;
        var username = String((friend && friend.username) || '').trim();
        if (username) return username;
        return 'Player';
    }

    /** English list: "A is online" / "A and B are online" / "A, B, and C are online" */
    function formatOnlineTitle(names) {
        var list = (names || []).map(function (n) { return String(n || '').trim(); }).filter(Boolean);
        if (!list.length) return '';
        if (list.length === 1) return list[0] + ' is online';
        if (list.length === 2) return list[0] + ' and ' + list[1] + ' are online';
        var head = list.slice(0, -1).join(', ');
        return head + ', and ' + list[list.length - 1] + ' are online';
    }

    async function persistOnlineNotice(title, data) {
        if (!title) return;
        if (!window.usertypoNotifications) return;
        if (typeof window.usertypoNotifications.emitFriendOnlineNotification === 'function') {
            await window.usertypoNotifications.emitFriendOnlineNotification({
                type: 'friend_online',
                title: title,
                body: '',
                data: data || {},
            });
            return;
        }
        if (typeof window.usertypoNotifications.addEphemeral === 'function') {
            window.usertypoNotifications.addEphemeral({
                type: 'friend_online',
                title: title,
                body: '',
                data: data || {},
            });
        }
    }

    // ---- live presence (chat hub) ----
    var LIVE_ALERT_GAP_MS = 10 * 60 * 1000;
    var friendNames = {};
    var lastLiveAlertAt = {};
    var liveBound = false;
    // Friends already announced as online since they were last offline. Away doesn't
    // count: an away friend is announced when they come back to a visible tab.
    var announced = {};
    var summaryReady = false;

    function chat() {
        var c = window.usertypoChat;
        return c && typeof c.isConfigured === 'function' && c.isConfigured() ? c : null;
    }

    function presenceOf(friend) {
        var c = chat();
        if (c && typeof c.presenceOf === 'function') return c.presenceOf(friend.user_id, !!friend.is_online);
        return friend.is_online ? 'online' : 'offline';
    }

    /** Resolves once live presence has arrived (or after a few seconds without it). */
    function waitForLivePresence() {
        var c = chat();
        if (!c || typeof c.isPresenceLive !== 'function' || c.isPresenceLive()) return Promise.resolve();
        return new Promise(function (resolve) {
            var off = null;
            var timer = setTimeout(done, 6000);
            function done() {
                clearTimeout(timer);
                if (off) off();
                resolve();
            }
            off = c.on('presence', function (e) { if (e && e.snapshot) done(); });
        });
    }

    function rememberNames(friends) {
        (friends || []).forEach(function (f) { if (f && f.user_id) friendNames[f.user_id] = friendLabel(f); });
    }

    /**
     * A friend became actively online (visible tab) and you haven't been told yet since
     * they were last offline: one short toast. Away → online after they were already
     * announced stays quiet; going away never alerts. At most every 10 minutes each.
     */
    async function onLivePresence(e) {
        if (e && e.snapshot) {
            // Fresh snapshot (e.g. after a reconnect): forget friends who went offline meanwhile.
            var c = chat();
            Object.keys(announced).forEach(function (id) {
                if (c && c.presenceOf(id, false) === 'offline') delete announced[id];
            });
            return;
        }
        if (!e || !e.userId) return;
        if (e.state === 'offline') {
            delete announced[e.userId];
            return;
        }
        if (e.state !== 'online' || !sessionActive || !summaryReady || announced[e.userId]) return;
        announced[e.userId] = true;
        var now = Date.now();
        var last = lastLiveAlertAt[e.userId];
        if (last != null && now - last < LIVE_ALERT_GAP_MS) return;
        lastLiveAlertAt[e.userId] = now;
        var name = friendNames[e.userId];
        if (!name && window.usertypoFriends) {
            try {
                rememberNames(((await window.usertypoFriends.loadDashboard()) || {}).friends);
                name = friendNames[e.userId];
            } catch (_) { /* ignore */ }
        }
        if (!name || !window.usertypoNotifications || typeof window.usertypoNotifications.addEphemeral !== 'function') return;
        // Local only: no inbox write for a passing "is online" notice.
        window.usertypoNotifications.addEphemeral({
            type: 'friend_online',
            title: formatOnlineTitle([name]),
            body: '',
            data: { kind: 'live', friend_user_ids: [e.userId], names: [name] },
        });
    }

    function bindLive() {
        var c = chat();
        if (liveBound || !c || typeof c.on !== 'function') return;
        liveBound = true;
        c.on('presence', onLivePresence);
    }

    /** Once per full page load: toast + save who's currently online. */
    async function showOnlineSummaryIfAny() {
        if (summaryShownThisLoad) return;
        summaryShownThisLoad = true;
        try {
            if (!window.usertypoFriends) return;
            var results = await Promise.all([window.usertypoFriends.loadDashboard(), waitForLivePresence()]);
            var dash = results[0];
            var friends = (dash && dash.friends) || [];
            rememberNames(friends);

            // Only friends on a visible tab; away friends are announced when they come back.
            var online = friends.filter(function (f) { return f && presenceOf(f) === 'online'; });
            online.forEach(function (f) { announced[f.user_id] = true; });
            summaryReady = true;
            if (!online.length) return;

            var names = online.map(friendLabel);
            var title = formatOnlineTitle(names);
            if (!title) return;

            await persistOnlineNotice(title, {
                kind: 'load_summary',
                friend_user_ids: online.map(function (f) { return f.user_id; }),
                names: names,
            });
        } catch (err) {
            console.warn('[usertypo friend-online] load summary failed', err);
        } finally {
            summaryReady = true;
        }
    }

    async function onSignedIn() {
        if (sessionActive) return;
        sessionActive = true;
        await showOnlineSummaryIfAny();
    }

    function onSignedOut() {
        sessionActive = false;
        announced = {};
    }

    function bindAuth() {
        if (!window.usertypoAuth) return;
        window.usertypoAuth.onChange(function (state) {
            var signedIn = !!(state && state.isSignedIn && state.user);
            if (wasSignedIn === null) {
                wasSignedIn = signedIn;
                if (signedIn) onSignedIn();
                return;
            }

            if (signedIn && !wasSignedIn) {
                // Fresh sign-in this page load (do not reset summary if already shown).
                sessionActive = false;
                onSignedIn();
            } else if (!signedIn && wasSignedIn) {
                onSignedOut();
            }
            wasSignedIn = signedIn;
        });
    }

    function start() {
        if (started) return;
        started = true;

        if (!window.usertypoAuth) return;
        // chat.js loads after this file.
        window.addEventListener('load', bindLive);
        window.usertypoAuth.ready().then(function () {
            bindLive();
            bindAuth();
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }

    window.usertypoFriendOnlineNotify = {
        start: start,
        formatOnlineTitle: formatOnlineTitle,
    };
})();
