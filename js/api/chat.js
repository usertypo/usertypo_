/**
 * Chat client — window.usertypoChat
 *
 * Two sockets to the chat Worker (workers/chat):
 *  - user socket  (/user/ws): signed-in users only, open while signed in. Carries DMs and unread counts.
 *  - global socket (/global/ws): Community chat, opened only while the chat box shows Community.
 *
 * Wire format: client → {t:'req'|'auth', e, p, id}; server → {t:'ack', id, ok, ...} | {t:'ev', e, p}.
 */
(function () {
    'use strict';

    var REQUEST_TIMEOUT_MS = 10000;
    var HEARTBEAT_MS = 30000;
    // Hibernated sockets cost almost nothing, and reconnecting is the slow part, so keep it a while.
    var GLOBAL_IDLE_CLOSE_MS = 15 * 60 * 1000;

    var handlers = {};
    var nextId = 1;

    var user = { ws: null, pending: {}, timer: null, heartbeat: null, attempt: 0, wanted: false, ready: false };
    var global = { ws: null, pending: {}, timer: null, heartbeat: null, attempt: 0, wanted: false, ready: false, idleTimer: null };

    var state = {
        unread: 0,
        globalAuth: { canPost: false, isAdmin: false, publicId: '' },
        adminLatestId: 0,
        signedIn: false,
        userId: '',
    };

    // ---- Presence (rides on the user socket) ----
    // friend user id -> 'online' | 'away' | 'offline'. Trusted only while presenceReady.
    var presence = {};
    var presenceReady = false;
    var snapshotTimer = null;

    function tabState() {
        return document.visibilityState === 'hidden' ? 'away' : 'online';
    }

    function cleanPresence(value) {
        return value === 'online' || value === 'away' ? value : 'offline';
    }

    async function loadPresenceSnapshot() {
        try {
            var res = await request(user, 'presence.snapshot', {});
            if (!res || !res.ok) return;
            var next = {};
            Object.keys(res.presence || {}).forEach(function (id) { next[id] = cleanPresence(res.presence[id]); });
            presence = next;
            presenceReady = true;
            emit('presence', { snapshot: true });
        } catch (_) { /* socket closed; the next hub.ready retries */ }
    }

    /** Friend list changed: refresh the snapshot once things settle. */
    function scheduleSnapshot() {
        if (snapshotTimer) clearTimeout(snapshotTimer);
        snapshotTimer = setTimeout(function () {
            snapshotTimer = null;
            if (user.ready) loadPresenceSnapshot();
        }, 1000);
    }

    function resetPresence() {
        if (snapshotTimer) clearTimeout(snapshotTimer);
        snapshotTimer = null;
        var had = presenceReady;
        presence = {};
        presenceReady = false;
        if (had) emit('presence', { reset: true });
    }

    function sendTabState() {
        if (!user.ws || user.ws.readyState !== 1) return;
        request(user, 'presence.set', { state: tabState() }).catch(function () { /* reconnect resends it */ });
    }

    function baseUrl() {
        var cfg = window.USERTYPO_CONFIG || {};
        var url = cfg.chat && cfg.chat.url ? String(cfg.chat.url) : '';
        return url.replace(/\/+$/, '').replace(/^http/i, 'ws');
    }

    function isConfigured() {
        var cfg = window.USERTYPO_CONFIG || {};
        if (cfg.features && cfg.features.chat === false) return false;
        return !!baseUrl();
    }

    function on(event, fn) {
        if (!handlers[event]) handlers[event] = [];
        handlers[event].push(fn);
        return function () { off(event, fn); };
    }

    function off(event, fn) {
        if (!handlers[event]) return;
        handlers[event] = handlers[event].filter(function (f) { return f !== fn; });
    }

    function emit(event, payload) {
        (handlers[event] || []).slice().forEach(function (fn) {
            try { fn(payload); } catch (e) { console.warn('[usertypo chat]', event, e); }
        });
    }

    function setUnread(total) {
        var n = Math.max(0, Number(total) || 0);
        state.unread = n;
        updateDot();
        emit('unread', n);
    }

    // ---- Admin channel (admins only; rides on the Community socket) ----
    var ADMIN_FLAG_KEY = 'usertypo.chat.admin';
    var ADMIN_SEEN_KEY = 'usertypo.chat.adminSeen';

    function adminSeenId() {
        try { return Number(localStorage.getItem(ADMIN_SEEN_KEY + ':' + state.userId)) || 0; } catch (_) { return 0; }
    }

    function adminUnread() {
        return state.globalAuth.isAdmin && state.adminLatestId > adminSeenId() ? 1 : 0;
    }

    function markAdminSeen(id) {
        var n = Math.max(Number(id) || 0, state.adminLatestId);
        try { localStorage.setItem(ADMIN_SEEN_KEY + ':' + state.userId, String(n)); } catch (_) { /* private mode */ }
        updateDot();
    }

    function rememberAdmin(isAdmin) {
        try {
            if (isAdmin) localStorage.setItem(ADMIN_FLAG_KEY, state.userId);
            else if (localStorage.getItem(ADMIN_FLAG_KEY) === state.userId) localStorage.removeItem(ADMIN_FLAG_KEY);
        } catch (_) { /* private mode */ }
    }

    function knownAdmin() {
        try { return !!state.userId && localStorage.getItem(ADMIN_FLAG_KEY) === state.userId; } catch (_) { return false; }
    }

    function updateDot() {
        var dot = document.getElementById('chat-unread-dot');
        if (dot) dot.classList.toggle('hidden', state.unread === 0 && !adminUnread());
    }

    async function getToken() {
        var auth = window.usertypoAuth && window.usertypoAuth.getState ? window.usertypoAuth.getState() : null;
        var clerk = auth && auth.clerk;
        if (!clerk || !clerk.session) return '';
        try { return (await clerk.session.getToken()) || ''; } catch (_) { return ''; }
    }

    function backoff(attempt) {
        return Math.min(30000, 1000 * Math.pow(2, Math.min(attempt, 5))) + Math.floor(Math.random() * 500);
    }

    function rejectPending(conn, reason) {
        Object.keys(conn.pending).forEach(function (id) {
            var p = conn.pending[id];
            clearTimeout(p.timer);
            p.reject(new Error(reason));
        });
        conn.pending = {};
    }

    function request(conn, e, p) {
        return new Promise(function (resolve, reject) {
            if (!conn.ws || conn.ws.readyState !== 1) {
                reject(new Error('not_connected'));
                return;
            }
            var id = String(nextId++);
            var timer = setTimeout(function () {
                delete conn.pending[id];
                reject(new Error('timeout'));
            }, REQUEST_TIMEOUT_MS);
            conn.pending[id] = { resolve: resolve, reject: reject, timer: timer };
            conn.ws.send(JSON.stringify({ t: 'req', e: e, p: p || {}, id: id }));
        });
    }

    /** Resolves once the user socket is ready (it connects by itself when signed in). */
    function whenUserReady(timeoutMs) {
        return new Promise(function (resolve, reject) {
            if (user.ready && user.ws && user.ws.readyState === 1) { resolve(); return; }
            if (!isConfigured() || !state.signedIn) { reject(new Error('not_signed_in')); return; }
            var off = null;
            var timer = setTimeout(function () {
                if (off) off();
                reject(new Error('not_connected'));
            }, timeoutMs || 8000);
            off = on('hub.ready', function () {
                clearTimeout(timer);
                off();
                resolve();
            });
        });
    }

    function userRequest(e, p) {
        return whenUserReady().then(function () { return request(user, e, p); });
    }

    function sendAuth(conn, token) {
        return new Promise(function (resolve) {
            if (!conn.ws || conn.ws.readyState !== 1) { resolve(null); return; }
            var id = String(nextId++);
            var timer = setTimeout(function () { delete conn.pending[id]; resolve(null); }, REQUEST_TIMEOUT_MS);
            conn.pending[id] = { resolve: resolve, reject: function () { resolve(null); }, timer: timer };
            conn.ws.send(JSON.stringify({ t: 'auth', p: { token: token }, id: id }));
        });
    }

    function handleRaw(conn, raw) {
        if (raw === 'pong' || raw === 'ping') return;
        var msg;
        try { msg = JSON.parse(raw); } catch (_) { return; }
        if (msg.t === 'ack' && msg.id) {
            var pending = conn.pending[msg.id];
            if (!pending) return;
            delete conn.pending[msg.id];
            clearTimeout(pending.timer);
            pending.resolve(msg);
            return;
        }
        if (msg.t !== 'ev' || !msg.e) return;
        var p = msg.p || {};
        if (msg.e === 'hub.ready') {
            user.ready = true;
            setUnread(p.unread);
            // The tab may have been switched while connecting.
            sendTabState();
            loadPresenceSnapshot();
        } else if (msg.e === 'presence.update' && p.userId) {
            var prev = presence[p.userId] || 'offline';
            var next = cleanPresence(p.state);
            presence[p.userId] = next;
            if (presenceReady && prev !== next) emit('presence', { userId: p.userId, state: next, prev: prev });
        } else if (msg.e === 'friends.changed') {
            scheduleSnapshot();
        } else if (msg.e === 'dm.new' && p.unread != null) {
            setUnread(p.unread);
        } else if ((msg.e === 'dm.read' || msg.e === 'dm.deleted') && p.unread != null) {
            setUnread(p.unread);
        } else if (msg.e === 'admin.new' && p && p.id) {
            state.adminLatestId = Math.max(state.adminLatestId, Number(p.id) || 0);
            updateDot();
        } else if (msg.e === 'global.init') {
            global.ready = true;
        }
        emit(msg.e, p);
    }

    function startHeartbeat(conn) {
        stopHeartbeat(conn);
        conn.heartbeat = setInterval(function () {
            if (conn.ws && conn.ws.readyState === 1) {
                try { conn.ws.send('ping'); } catch (_) { /* ignore */ }
            }
        }, HEARTBEAT_MS);
    }

    function stopHeartbeat(conn) {
        if (conn.heartbeat) clearInterval(conn.heartbeat);
        conn.heartbeat = null;
    }

    function closeConn(conn) {
        conn.wanted = false;
        conn.ready = false;
        if (conn.timer) clearTimeout(conn.timer);
        conn.timer = null;
        stopHeartbeat(conn);
        rejectPending(conn, 'closed');
        if (conn.ws) {
            try { conn.ws.close(1000, 'bye'); } catch (_) { /* ignore */ }
        }
        conn.ws = null;
    }

    function scheduleReconnect(conn, connectFn) {
        if (!conn.wanted || conn.timer) return;
        var delay = backoff(conn.attempt++);
        conn.timer = setTimeout(function () {
            conn.timer = null;
            if (conn.wanted) connectFn();
        }, delay);
    }

    // ---- user socket (DMs) ----

    async function connectUser() {
        if (!isConfigured() || !state.signedIn) return;
        if (user.ws && user.ws.readyState <= 1) return;
        user.wanted = true;
        var token = await getToken();
        if (!token || !user.wanted) {
            scheduleReconnect(user, connectUser);
            return;
        }
        var ws;
        try {
            ws = new WebSocket(baseUrl() + '/user/ws?state=' + tabState(), ['usertypo-chat', token]);
        } catch (_) {
            scheduleReconnect(user, connectUser);
            return;
        }
        user.ws = ws;
        ws.addEventListener('open', function () {
            user.attempt = 0;
            startHeartbeat(user);
            emit('status', { user: 'open' });
        });
        ws.addEventListener('message', function (ev) { handleRaw(user, String(ev.data || '')); });
        ws.addEventListener('close', function () {
            if (user.ws === ws) user.ws = null;
            user.ready = false;
            stopHeartbeat(user);
            rejectPending(user, 'closed');
            resetPresence();
            emit('status', { user: 'closed' });
            scheduleReconnect(user, connectUser);
        });
    }

    // ---- global socket (Community) ----

    function connectGlobal() {
        if (!isConfigured()) return;
        global.wanted = true;
        if (global.idleTimer) { clearTimeout(global.idleTimer); global.idleTimer = null; }
        if (global.ws && global.ws.readyState <= 1) return;
        var ws;
        try {
            ws = new WebSocket(baseUrl() + '/global/ws');
        } catch (_) {
            scheduleReconnect(global, connectGlobal);
            return;
        }
        global.ws = ws;
        ws.addEventListener('open', function () {
            global.attempt = 0;
            startHeartbeat(global);
            authGlobal();
        });
        ws.addEventListener('message', function (ev) { handleRaw(global, String(ev.data || '')); });
        ws.addEventListener('close', function () {
            if (global.ws === ws) global.ws = null;
            global.ready = false;
            stopHeartbeat(global);
            rejectPending(global, 'closed');
            emit('status', { global: 'closed' });
            scheduleReconnect(global, connectGlobal);
        });
    }

    async function authGlobal() {
        state.globalAuth = { canPost: false, isAdmin: false, publicId: '' };
        if (state.signedIn) {
            var token = await getToken();
            var res = token ? await sendAuth(global, token) : null;
            if (res && res.ok) {
                state.globalAuth = { canPost: !!res.canPost, isAdmin: !!res.isAdmin, publicId: String(res.publicId || '') };
                state.adminLatestId = Number(res.adminLatestId) || 0;
                rememberAdmin(!!res.isAdmin);
            }
        }
        updateDot();
        emit('global.auth', state.globalAuth);
    }

    /** Keep Community connected briefly after leaving it, so quick tab switches don't reconnect. */
    function releaseGlobal() {
        if (state.globalAuth.isAdmin || knownAdmin()) return;
        if (global.idleTimer) clearTimeout(global.idleTimer);
        global.idleTimer = setTimeout(function () {
            global.idleTimer = null;
            closeConn(global);
        }, GLOBAL_IDLE_CLOSE_MS);
    }

    // ---- auth lifecycle ----

    function onAuthChange(authState) {
        var signedIn = !!(authState && authState.isSignedIn);
        var userId = signedIn && authState.user ? String(authState.user.id || '') : '';
        if (signedIn === state.signedIn && userId === state.userId) return;
        state.signedIn = signedIn;
        state.userId = userId;
        closeConn(user);
        resetPresence();
        setUnread(0);
        if (signedIn) connectUser();
        if (global.ws) authGlobal();
        else if (signedIn && knownAdmin()) connectGlobal();
        emit('auth', { signedIn: signedIn, userId: userId });
    }

    function init() {
        if (!isConfigured()) return;
        if (window.usertypoAuth && typeof window.usertypoAuth.onChange === 'function') {
            window.usertypoAuth.onChange(onAuthChange);
        }
        document.addEventListener('visibilitychange', function () {
            if (document.visibilityState === 'visible' && state.signedIn && !user.ws) {
                user.attempt = 0;
                connectUser();
                return;
            }
            // One message per tab switch: friends see "away" while this tab is in the background.
            sendTabState();
        });
    }

    // One icon set for every chat entry point (header, chat box, friend rows).
    var ICON_ATTRS = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"';
    var CHAT_PATH = 'M7 4.5h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-6.2L7 19.5v-3a3 3 0 0 1-3-3v-6a3 3 0 0 1 3-3z';
    var COMMUNITY_PATHS = [
        'M10 9.5h8.5a2.5 2.5 0 0 1 2.5 2.5v4a2.5 2.5 0 0 1-2.5 2.5H18v2.5l-3.3-2.5H10A2.5 2.5 0 0 1 7.5 16v-4A2.5 2.5 0 0 1 10 9.5z',
        'M15.5 6.5V6A2.5 2.5 0 0 0 13 3.5H5.5A2.5 2.5 0 0 0 3 6v4a2.5 2.5 0 0 0 2.5 2.5H6v2',
    ];
    // Outline shield with a check: same stroke style as the chat icons.
    var ADMIN_PATHS = ['M12 3.5l7 2.7v5.3c0 4.3-2.9 7.9-7 9-4.1-1.1-7-4.7-7-9V6.2z', 'M9 12l2.1 2.1L15.2 10'];

    function iconSvg(paths, cls) {
        return '<svg class="' + (cls || 'chat-icon') + '" ' + ICON_ATTRS + '>' +
            paths.map(function (d) { return '<path d="' + d + '"></path>'; }).join('') + '</svg>';
    }

    window.usertypoChat = {
        isConfigured: isConfigured,
        icons: {
            chat: function (cls) { return iconSvg([CHAT_PATH], cls); },
            community: function (cls) { return iconSvg(COMMUNITY_PATHS, cls); },
            admin: function (cls) { return iconSvg(ADMIN_PATHS, cls); },
        },
        on: on,
        off: off,
        getState: function () {
            return {
                signedIn: state.signedIn,
                userId: state.userId,
                unread: state.unread,
                globalAuth: Object.assign({}, state.globalAuth),
                adminLatestId: state.adminLatestId,
                userReady: user.ready,
                globalReady: global.ready,
            };
        },
        /** True while the user socket is up, so live presence and pushes are flowing. */
        isLive: function () { return user.ready; },
        /**
         * A friend's presence: 'online' | 'away' | 'offline'. Uses live presence when it is
         * available, otherwise the server's is_online flag passed as the fallback.
         */
        presenceOf: function (userId, fallbackOnline) {
            if (presenceReady) return presence[userId] || 'offline';
            return fallbackOnline ? 'online' : 'offline';
        },
        isPresenceLive: function () { return presenceReady; },
        /** Tell the other user's open tabs that our friendship or a request changed. Best effort. */
        friendsChanged: function (peerId) {
            if (!peerId || !user.ws || user.ws.readyState !== 1) return;
            request(user, 'friends.changed', { peerId: String(peerId) }).catch(function () { /* ignore */ });
            scheduleSnapshot();
        },
        // ---- follows and friend/follow activity (all over the existing user socket) ----
        /** Follow (on=true) or unfollow a player. Resolves { ok, following } or { ok:false, error }. */
        follow: function (peerId, on) {
            return userRequest('follow.set', { peerId: String(peerId || ''), on: on !== false });
        },
        /** Ids of players the signed-in user follows. */
        following: function () {
            return userRequest('follow.list', {}).then(function (res) {
                return res && res.ok && Array.isArray(res.following) ? res.following : [];
            });
        },
        /** After a block: removes follows both ways between the two players. */
        dropFollow: function (peerId) {
            return userRequest('follow.drop', { peerId: String(peerId || '') });
        },
        /** Tell friends and followers about a test the database marked as a PB. */
        sharePb: function (sessionId) {
            return userRequest('pb.share', { sessionId: String(sessionId || '') });
        },
        /** Whether friends' / followed players' PB and chat notifications are on. */
        getActivityPref: function () {
            return userRequest('prefs.get', {}).then(function (res) { return !(res && res.ok && res.activity === false); });
        },
        setActivityPref: function (enabled) {
            return userRequest('prefs.set', { activity: enabled !== false });
        },
        connectGlobal: connectGlobal,
        releaseGlobal: releaseGlobal,
        globalHistory: function (before) { return request(global, 'global.history', { before: before || 0 }); },
        sendGlobal: function (body) { return request(global, 'global.send', { body: body }); },
        deleteGlobal: function (id) { return request(global, 'global.delete', { id: id }); },
        /** Flag a Community message. reason: Spam | Harassment | Hate speech | Inappropriate | Other. */
        reportGlobal: function (id, reason, note) { return request(global, 'global.report', { id: id, reason: reason, note: note || '' }); },
        adminHistory: function (before) { return request(global, 'admin.history', { before: before || 0 }); },
        /** Admin: delete a flagged DM (gone for both people). */
        adminDeleteDm: function (id) { return request(global, 'global.delete', { id: id, kind: 'dm' }); },
        /** "Typing..." pings (best effort; chat-box.js sends at most one every ~3 s). */
        typingGlobal: function () { return request(global, 'global.typing', {}).catch(function () { return null; }); },
        typingDm: function (peerId) { return request(user, 'dm.typing', { peerId: peerId }).catch(function () { return null; }); },
        markAdminSeen: markAdminSeen,
        adminUnread: adminUnread,
        /** Copy of a contact-form message for the Admin channel. Best effort; never throws. */
        sendContactCopy: async function (payload) {
            try {
                if (!isConfigured()) return false;
                var base = baseUrl().replace(/^ws/i, 'http');
                var token = state.signedIn ? await getToken() : '';
                var res = await fetch(base + '/contact', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        name: payload.name, email: payload.email, problem: payload.problem,
                        description: payload.description, token: token || '',
                    }),
                });
                return res.ok;
            } catch (_) {
                return false;
            }
        },
        listConversations: function () { return request(user, 'conv.list', {}); },
        dmHistory: function (peerId, before) { return request(user, 'dm.history', { peerId: peerId, before: before || 0 }); },
        sendDm: function (peerId, body) { return request(user, 'dm.send', { peerId: peerId, body: body }); },
        /** Delete one of your own DMs (removed for both people). */
        deleteDm: function (peerId, id) { return request(user, 'dm.delete', { peerId: peerId, id: id }); },
        /** Flag a DM someone sent you. Same reasons as Community flags. */
        reportDm: function (peerId, id, reason, note) {
            return request(user, 'dm.report', { peerId: peerId, id: id, reason: reason, note: note || '' });
        },
        // The hub only broadcasts dm.read to *other* tabs, so take the new total from the ack here.
        markRead: function (peerId) {
            return request(user, 'dm.read', { peerId: peerId }).then(function (res) {
                if (res && res.ok && res.unread != null) setUnread(res.unread);
                return res;
            });
        },
        /** Opens the chat box: {view:'community'} or {peerId}. */
        open: function (opts) {
            if (window.usertypoChatBox && typeof window.usertypoChatBox.open === 'function') {
                window.usertypoChatBox.open(opts || { view: 'community' });
            }
        },
        close: function () {
            if (window.usertypoChatBox) window.usertypoChatBox.close();
        },
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
