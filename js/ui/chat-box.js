/**
 * Chat box UI — window.usertypoChatBox
 * Markup: #chat-modal in index.html (styles: "Chat box" block in index.html).
 * Data/sockets: window.usertypoChat (js/api/chat.js).
 *
 * Layout: chat list on the left, conversation on the right (one pane at a time on phones).
 * open({view:'community'})  → Community thread
 * open({peerId:'<clerk id>'}) → that friend's DM thread
 */
(function () {
    'use strict';

    var MAX_CHARS = 500;
    var COMMUNITY = 'community';
    var ADMIN = 'admin';
    var REPORT_REASONS = ['Spam', 'Harassment', 'Hate speech', 'Inappropriate', 'Other'];

    var els = {};
    var isOpen = false;
    var bound = false;
    var current = COMMUNITY; // 'community' or a peer id
    var friends = [];        // from get_friends_dashboard
    var convs = {};          // peerId → {lastBody, lastAt, unread}
    var thread = { key: '', messages: [], oldestId: 0, hasMore: true, loading: false };
    var search = '';
    // Last messages per thread (memory; Community also in localStorage) so reopening is instant.
    var threadCache = {};
    var COMMUNITY_CACHE_KEY = 'usertypo.chat.community.v1';
    var pendingSeq = 0;
    // "X is typing…": threadKey → { userId: { name, until } }. Pings arrive about every 3 s while someone types.
    var typers = {};
    var TYPING_SHOW_MS = 5000;
    var TYPING_SEND_MS = 3000;
    var typingTimer = 0;
    var lastTypingSent = 0;
    var emoji = null; // emoji picker for the message field
    try {
        var savedCommunity = JSON.parse(localStorage.getItem(COMMUNITY_CACHE_KEY) || 'null');
        if (Array.isArray(savedCommunity)) threadCache[COMMUNITY] = savedCommunity;
    } catch (_) { /* private mode or bad JSON */ }

    function cacheThread() {
        if (!thread.key) return;
        var real = thread.messages.filter(function (m) { return !m.pending; }).slice(-50);
        threadCache[thread.key] = real;
        if (thread.key === COMMUNITY) {
            try { localStorage.setItem(COMMUNITY_CACHE_KEY, JSON.stringify(real)); } catch (_) { /* full or private */ }
        }
    }

    function chat() { return window.usertypoChat; }

    function esc(v) {
        if (window.usertypoEscape && typeof window.usertypoEscape.html === 'function') return window.usertypoEscape.html(v);
        return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function communityIcon() {
        return '<span class="chat-row-icon">' + chat().icons.community('chat-icon') + '</span>';
    }

    function adminIcon() {
        return '<span class="chat-row-icon">' + chat().icons.admin('chat-icon') + '</span>';
    }

    function isAdmin() {
        var c = chat();
        return !!(c && c.getState().globalAuth.isAdmin);
    }

    /** Admin + Community both ride on the Community socket. */
    function usesGlobal(target) { return target === COMMUNITY || target === ADMIN; }

    /**
     * Avatar with the level ring. `p` = {userId, name, avatarUrl, level, percentToNext}.
     * clickable: opens the profile box (player-profile-card.js listens for [data-user-id]).
     */
    function avatar(p, size, clickable) {
        p = p || {};
        if (window.usertypoPlayerAvatar && typeof window.usertypoPlayerAvatar.render === 'function') {
            return window.usertypoPlayerAvatar.render({
                avatarUrl: p.avatarUrl || '',
                name: p.name || 'Player',
                userId: p.userId || '',
                level: p.level,
                percentToNext: p.percentToNext,
                showLevel: p.level != null,
                size: size || 'sm',
                clickable: !!clickable,
            });
        }
        return '<span class="chat-row-icon"><span class="material-symbols-outlined">person</span></span>';
    }

    function friendAvatarData(f) {
        if (!f) return { name: 'Former friend' };
        return {
            userId: f.user_id,
            name: friendName(f),
            avatarUrl: f.avatar_url,
            level: f.level != null ? f.level : 1,
            percentToNext: f.percent_to_next != null ? f.percent_to_next : f.percentToNext,
        };
    }

    /** 12-hour clock, e.g. "8:14 PM", or "Dec 3, 8:14 PM" for older days. */
    function timeLabel(ms) {
        var d = new Date(Number(ms) || 0);
        var now = new Date();
        var sameDay = d.toDateString() === now.toDateString();
        var time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
        return sameDay ? time : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ', ' + time;
    }

    function signedIn() {
        var c = chat();
        return !!(c && c.getState().signedIn);
    }

    function friendById(id) {
        for (var i = 0; i < friends.length; i++) if (friends[i].user_id === id) return friends[i];
        return null;
    }

    function friendName(f) { return (f && (f.username || f.public_id)) || 'Former friend'; }

    var ERRORS = {
        rate_limited: 'Slow down — you can send 5 messages every 10 seconds.',
        too_long: 'Messages can be up to 500 characters.',
        empty: 'Type a message first.',
        not_friends: 'You can only message friends.',
        banned: 'Your account can’t send messages.',
        sign_in_required: 'Sign in to chat.',
        not_connected: 'Connecting… try again in a moment.',
        timeout: 'Message didn’t send. Check your connection.',
    };

    function toast(text) {
        if (window.usertypoNotifications && typeof window.usertypoNotifications.showToast === 'function') {
            window.usertypoNotifications.showToast(text, 'chat');
        }
    }

    // ---------- open / close ----------

    function open(opts) {
        bind();
        if (!els.modal) return;
        isOpen = true;
        placeBelowHeader();
        els.modal.classList.add('is-open');
        els.modal.setAttribute('aria-hidden', 'false');
        var btn = document.getElementById('header-chat-btn');
        if (btn) btn.classList.add('is-active');

        var target = opts && opts.peerId ? String(opts.peerId) : COMMUNITY;
        refreshList();
        select(target);
    }

    /** Keeps the whole header visible: the box starts just under it. */
    function placeBelowHeader() {
        // Use sizes, not positions: on scrolled pages (e.g. /admin) the header has moved up and the
        // footer sits far below the screen, which used to give a too-small top and a negative bottom.
        var header = document.querySelector('header') || document.getElementById('header-left');
        var top = header ? Math.max(header.getBoundingClientRect().bottom, header.offsetHeight) : 0;
        if (top > 0 && top < window.innerHeight / 3) els.modal.style.setProperty('--chat-top', Math.round(top + 8) + 'px');
        else els.modal.style.removeProperty('--chat-top');
        // Leave room under the box for the footer (CSS keeps a minimum when it's hidden).
        var footer = document.getElementById('spa-shell-footer');
        var fh = footer && footer.offsetParent !== null ? footer.offsetHeight : 0;
        if (fh > 0 && fh < window.innerHeight / 4) els.modal.style.setProperty('--chat-bottom', Math.round(Math.max(fh + 6, 40)) + 'px');
        else els.modal.style.removeProperty('--chat-bottom');
    }

    function close() {
        if (!els.modal) return;
        isOpen = false;
        els.modal.classList.remove('is-open');
        els.modal.setAttribute('aria-hidden', 'true');
        var btn = document.getElementById('header-chat-btn');
        if (btn) btn.classList.remove('is-active');
        closeDialog();
        if (emoji) emoji.close();
        renderTyping();
        if (chat()) chat().releaseGlobal();
    }

    // ---------- list ----------

    async function refreshList() {
        renderList();
        if (!signedIn()) return;
        var c = chat();
        try {
            if (window.usertypoFriends && typeof window.usertypoFriends.loadDashboard === 'function') {
                var dash = await window.usertypoFriends.loadDashboard();
                friends = dash.friends || [];
            }
        } catch (err) {
            console.warn('[usertypo chat] friends load failed', err);
        }
        try {
            var res = await c.listConversations();
            if (res && res.ok) {
                convs = {};
                (res.conversations || []).forEach(function (cv) { convs[cv.peerId] = cv; });
            }
        } catch (_) { /* socket may still be connecting */ }
        renderList();
        if (!usesGlobal(current)) {
            renderThreadHeader();
            renderComposer();
        }
    }

    function listEntries() {
        var seen = {};
        var rows = friends.map(function (f) {
            seen[f.user_id] = true;
            var cv = convs[f.user_id] || {};
            var presence = presenceOf(f);
            return { id: f.user_id, friend: f, name: friendName(f), avatarUrl: f.avatar_url, presence: presence, online: presence !== 'offline', lastBody: cv.lastBody || '', lastAt: cv.lastAt || 0, unread: cv.unread || 0 };
        });
        // Past conversations with people who are no longer friends (read-only).
        Object.keys(convs).forEach(function (id) {
            if (seen[id]) return;
            var cv = convs[id];
            rows.push({ id: id, name: 'Former friend', avatarUrl: '', presence: 'offline', online: false, lastBody: cv.lastBody, lastAt: cv.lastAt, unread: cv.unread });
        });
        rows.sort(function (a, b) {
            if (b.lastAt !== a.lastAt) return b.lastAt - a.lastAt;
            if (a.online !== b.online) return a.online ? -1 : 1;
            return a.name.localeCompare(b.name);
        });
        return rows;
    }

    function rowHtml(id, iconHtml, name, sub, unread) {
        return '<button type="button" class="chat-row' + (current === id ? ' is-active' : '') + '" data-chat-target="' + esc(id) + '">' +
            iconHtml +
            '<span class="chat-row-main"><span class="chat-row-name">' + esc(name) + '</span>' +
            '<span class="chat-row-sub">' + esc(sub) + '</span></span>' +
            (unread ? '<span class="chat-unread-badge">' + (unread > 99 ? '99+' : unread) + '</span>' : '') +
            '</button>';
    }

    var FRIENDS_IN_LIST_OFF = true;   // TEMPORARY (minigames-only launch)
    function renderList() {
        if (!els.list) return;
        var q = search.trim().toLowerCase();
        var html = '';
        if (isAdmin() && (!q || 'admin'.indexOf(q) !== -1)) {
            html += rowHtml(ADMIN, adminIcon(), 'Admin', 'Flags and contact messages', chat().adminUnread() ? 1 : 0);
        }
        if (!q || 'community'.indexOf(q) !== -1) {
            html += rowHtml(COMMUNITY, communityIcon(), 'Community', 'Everyone on usertypo_', 0);
        }
        // TEMPORARY (minigames-only launch): no friends section in the chat list.
        if (FRIENDS_IN_LIST_OFF) {
            els.list.innerHTML = html;
            return;
        }
        if (!signedIn()) {
            html += '<p class="chat-list-note">Sign in to chat with your friends.</p>';
            els.list.innerHTML = html;
            return;
        }
        var rows = listEntries().filter(function (r) { return !q || r.name.toLowerCase().indexOf(q) !== -1; });
        if (rows.length) html += '<div class="chat-list-label">Friends</div>';
        else if (!q) html += '<p class="chat-list-note">Add friends to start a private chat.</p>';
        rows.forEach(function (r) {
            var icon = '<span class="chat-row-avatar">' + avatar(r.friend ? friendAvatarData(r.friend) : { name: r.name }, 'sm', false) +
                (r.presence === 'away' ? '<span class="chat-online-dot is-away" title="Away"></span>'
                    : r.online ? '<span class="chat-online-dot"></span>' : '') + '</span>';
            html += rowHtml(r.id, icon, r.name, r.lastBody || presenceLabel(r.presence), r.unread);
        });
        els.list.innerHTML = html;
    }

    // ---------- thread ----------

    function select(target) {
        var c = chat();
        current = target;
        thread = { key: target, messages: [], oldestId: 0, hasMore: true, loading: false };
        lastTypingSent = 0;
        if (emoji) emoji.close();
        els.messages.innerHTML = '';
        els.body.setAttribute('data-pane', 'thread');
        renderList();
        renderThreadHeader();
        renderComposer();
        renderTyping();
        // Show what we had last time straight away; fresh messages merge in when they arrive.
        var cached = threadCache[target];
        if (cached && cached.length && (target !== ADMIN || isAdmin())) {
            addMessages(cached.slice(), false);
            renderMessages(false);
        }

        if (target === ADMIN) {
            c.connectGlobal();
            if (c.getState().globalReady && isAdmin()) loadOlder(true);
        } else if (target === COMMUNITY) {
            c.connectGlobal();
            if (c.getState().globalReady) loadOlder(true);
        } else {
            c.releaseGlobal();
            loadOlder(true);
            markRead(target);
        }
        closeDialog();
        if (window.matchMedia('(min-width: 761px)').matches && !els.composer.classList.contains('hidden')) {
            els.input.focus();
        }
    }

    function renderThreadHeader() {
        if (current === ADMIN) {
            els.threadName.textContent = 'Admin';
            els.threadSub.textContent = 'Flagged messages and contact-form messages. Only admins see this.';
            els.threadAvatar.innerHTML = adminIcon();
            return;
        }
        if (current === COMMUNITY) {
            els.threadName.textContent = 'Community';
            els.threadSub.textContent = 'Be kind. Messages are visible to everyone.';
            els.threadAvatar.innerHTML = communityIcon();
            return;
        }
        var f = friendById(current);
        els.threadName.textContent = friendName(f);
        els.threadSub.textContent = f ? presenceLabel(presenceOf(f)) : 'You are no longer friends';
        els.threadAvatar.innerHTML = avatar(friendAvatarData(f), 'sm', !!f);
    }

    function canSend() {
        var c = chat();
        if (current === ADMIN) return { ok: false, note: 'New flags and contact messages show up here live.' };
        if (!c || !signedIn()) return { ok: false, note: '<a href="/signin" data-spa-link>Sign in</a> to chat.' };
        if (current === COMMUNITY) {
            var auth = c.getState().globalAuth;
            if (!auth.canPost && c.getState().globalReady && auth.publicId) return { ok: false, note: 'Your account can’t post in Community.' };
            return { ok: true };
        }
        if (!friendById(current)) return { ok: false, note: 'You can only message friends.' };
        return { ok: true };
    }

    function renderComposer() {
        var s = canSend();
        els.composer.classList.toggle('hidden', !s.ok);
        els.composerNote.classList.toggle('hidden', s.ok);
        els.composerNote.innerHTML = s.ok ? '' : s.note;
        updateCounter();
    }

    var GROUP_MS = 5 * 60 * 1000;

    function isMine(m) {
        var st = chat().getState();
        if (current === COMMUNITY) {
            if (m.userId && st.userId) return m.userId === st.userId;
            return !!st.globalAuth.publicId && m.publicId === st.globalAuth.publicId;
        }
        return m.from === st.userId;
    }

    function senderKey(m) {
        return current === COMMUNITY ? (m.userId || m.publicId || m.name) : m.from;
    }

    function personLink(p) {
        if (!p || !p.name) return '<span class="chat-admin-person">Unknown</span>';
        var label = esc(p.name) + (p.publicId ? ' <span class="chat-admin-pid">#' + esc(p.publicId) + '</span>' : '');
        return p.userId
            ? '<button type="button" class="chat-admin-person" data-chat-profile="' + esc(p.userId) + '">' + label + '</button>'
            : '<span class="chat-admin-person">' + label + '</span>';
    }

    /** Admin channel card: a flagged Community message or a contact-form message. */
    function adminCardHtml(e) {
        var m = e.meta || {};
        var head, rows = '', actions = '';
        if (e.kind === 'report') {
            var dm = m.source === 'dm';
            head = '<span class="chat-admin-chips"><span class="chat-admin-chip is-report"><span class="material-symbols-outlined">flag</span>' + esc(m.reason || 'Flag') + '</span>' +
                '<span class="chat-admin-chip is-where"><span class="material-symbols-outlined">' + (dm ? 'mail' : 'forum') + '</span>' + (dm ? 'Direct message' : 'Community') + '</span></span>';
            rows += '<div class="chat-admin-row"><span>' + (dm ? 'Sent by' : 'Message by') + '</span>' + personLink(m.author) + '</div>';
            rows += '<div class="chat-admin-row"><span>Flagged by</span>' + personLink(m.reporter) + '</div>';
            if (m.messageAt) rows += '<div class="chat-admin-row"><span>Sent</span><span>' + esc(timeLabel(m.messageAt)) + '</span></div>';
            if (m.note) rows += '<div class="chat-admin-row"><span>Why</span><em>' + esc(m.note) + '</em></div>';
            if (m.messageId) {
                actions += '<button type="button" class="chat-admin-btn" data-chat-delete="' + Number(m.messageId) + '"' + (dm ? ' data-chat-kind="dm"' : '') +
                    '><span class="material-symbols-outlined">delete</span>Delete message</button>';
            }
        } else {
            head = '<span class="chat-admin-chip is-contact"><span class="material-symbols-outlined">mail</span>' + esc(m.problem || e.title || 'Contact') + '</span>';
            rows += '<div class="chat-admin-row"><span>From</span><span class="chat-admin-person">' + esc(m.name || '') + '</span></div>';
            if (m.email) rows += '<div class="chat-admin-row"><span>Email</span><a class="chat-admin-person" href="mailto:' + esc(m.email) + '">' + esc(m.email) + '</a></div>';
            if (m.sender) rows += '<div class="chat-admin-row"><span>Account</span>' + personLink(m.sender) + '</div>';
        }
        return '<div class="chat-admin-card" data-admin-id="' + e.id + '">' +
            '<div class="chat-admin-head">' + head + '<span class="chat-line-time">' + esc(timeLabel(e.at)) + '</span></div>' +
            '<div class="chat-admin-body">' + esc(e.body) + '</div>' +
            '<div class="chat-admin-rows">' + rows + '</div>' +
            (actions ? '<div class="chat-admin-actions">' + actions + '</div>' : '') +
            '</div>';
    }

    /** One message line: others on the left (Community adds avatar + name), mine on the right. */
    function messageHtml(m, prev) {
        if (current === ADMIN) return adminCardHtml(m);
        var mine = isMine(m);
        var grouped = !!prev && senderKey(prev) === senderKey(m) && (m.at - prev.at) < GROUP_MS;
        var community = current === COMMUNITY;
        var avatarHtml = '';
        var nameHtml = '';
        var actions = '';
        if (community && !mine) {
            var who = { userId: m.userId, name: m.name, avatarUrl: m.avatarUrl, level: m.level != null ? m.level : 1, percentToNext: m.percentToNext };
            avatarHtml = '<span class="chat-line-avatar">' + (grouped ? '' : avatar(who, 'xs', !!m.userId)) + '</span>';
            if (!grouped) {
                nameHtml = m.userId
                    ? '<button type="button" class="chat-line-name" data-chat-profile="' + esc(m.userId) + '">' + esc(m.name) + '</button>'
                    : '<span class="chat-line-name">' + esc(m.name) + '</span>';
            }
        }
        var flagBtn = '<button type="button" class="chat-msg-action" data-chat-report="' + m.id + '" title="Flag message" aria-label="Flag message"><span class="material-symbols-outlined">flag</span></button>';
        var deleteBtn = '<button type="button" class="chat-msg-action" data-chat-delete="' + m.id + '" title="Delete message" aria-label="Delete message"><span class="material-symbols-outlined">delete</span></button>';
        if (community) {
            var auth = chat().getState().globalAuth;
            if (!mine && signedIn()) actions += flagBtn;
            if (auth.isAdmin) actions += deleteBtn;
        } else {
            // DMs: delete your own messages (for both of you), flag theirs.
            actions += mine ? deleteBtn : flagBtn;
        }
        return '<div class="chat-line' + (mine ? ' is-mine' : '') + (grouped ? ' is-grouped' : '') + (m.pending ? ' is-pending' : '') + '" data-msg-id="' + m.id + '">' +
            avatarHtml +
            '<div class="chat-line-stack">' + nameHtml +
            '<div class="chat-bubble">' + esc(m.body) + '</div>' +
            '<span class="chat-line-time">' + (m.pending ? 'Sending…' : esc(timeLabel(m.at))) + '</span></div>' +
            (actions && !m.pending ? '<div class="chat-line-actions">' + actions + '</div>' : '') +
            '</div>';
    }

    function renderMessages(keepPosition) {
        var el = els.messages;
        var prevHeight = el.scrollHeight;
        var prevTop = el.scrollTop;
        var html = '';
        if (!thread.hasMore && thread.messages.length) html += '<div class="chat-start">' + (current === ADMIN ? 'Start of admin log' : 'Start of conversation') + '</div>';
        if (!thread.messages.length && !thread.loading) {
            html += '<div class="chat-empty">' + (current === ADMIN ? 'Nothing flagged yet.' : 'No messages yet. Say hi!') + '</div>';
        }
        thread.messages.forEach(function (m, i) { html += messageHtml(m, thread.messages[i - 1]); });
        cacheThread();
        el.innerHTML = html;
        if (keepPosition) el.scrollTop = el.scrollHeight - prevHeight + prevTop;
        else el.scrollTop = el.scrollHeight;
    }

    function nearBottom() {
        var el = els.messages;
        return el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    }

    function addMessages(list, prepend) {
        var known = {};
        thread.messages.forEach(function (m) { known[m.id] = true; });
        var fresh = (list || []).filter(function (m) { return !known[m.id]; });
        thread.messages = prepend ? fresh.concat(thread.messages) : thread.messages.concat(fresh);
        for (var i = 0; i < thread.messages.length; i++) {
            if (!thread.messages[i].pending) { thread.oldestId = thread.messages[i].id; break; }
        }
    }

    async function loadOlder(initial) {
        if (thread.loading || (!initial && !thread.hasMore)) return;
        var key = thread.key;
        var c = chat();
        thread.loading = true;
        try {
            var before = initial ? 0 : thread.oldestId;
            var res = current === ADMIN ? await c.adminHistory(before)
                : current === COMMUNITY ? await c.globalHistory(before)
                    : await c.dmHistory(current, before);
            if (key !== thread.key) return;
            var list = (res && res.ok && (res.messages || res.entries)) || [];
            if (list.length < 50) thread.hasMore = false;
            addMessages(list, !initial);
            thread.loading = false;
            renderMessages(!initial);
            if (current === ADMIN && thread.messages.length) seeAdmin();
        } catch (_) {
            if (key === thread.key) {
                thread.loading = false;
                renderMessages(!initial);
            }
        }
    }

    async function markRead(peerId) {
        if (convs[peerId]) convs[peerId].unread = 0;
        renderList();
        try { await chat().markRead(peerId); } catch (_) { /* retried next open */ }
    }

    // ---------- sending ----------

    function autosize() {
        var el = els.input;
        el.style.height = 'auto';
        var max = 128;
        var h = Math.min(el.scrollHeight + 2, max);
        el.style.height = h + 'px';
        // Only show a scrollbar once the box has hit its max height.
        el.style.overflowY = el.scrollHeight + 2 > max ? 'auto' : 'hidden';
    }

    function updateCounter() {
        var n = Array.from(els.input.value || '').length;
        els.counter.textContent = n + '/' + MAX_CHARS;
        els.counter.classList.toggle('is-over', n > MAX_CHARS);
        els.send.disabled = !els.input.value.trim() || n > MAX_CHARS;
        autosize();
    }

    // ---------- typing ----------

    /** Tells the other side we're typing (at most every TYPING_SEND_MS). */
    function noteTyping() {
        if (!els.input.value.trim() || !signedIn() || !canSend().ok) return;
        var now = Date.now();
        if (now - lastTypingSent < TYPING_SEND_MS) return;
        lastTypingSent = now;
        if (current === COMMUNITY) chat().typingGlobal();
        else if (current !== ADMIN) chat().typingDm(current);
    }

    function setTyper(key, userId, name) {
        (typers[key] = typers[key] || {})[userId] = { name: name, until: Date.now() + TYPING_SHOW_MS };
        renderTyping();
    }

    function clearTyper(key, userId) {
        if (typers[key] && typers[key][userId]) {
            delete typers[key][userId];
            renderTyping();
        }
    }

    function renderTyping() {
        if (!els.typing) return;
        clearTimeout(typingTimer);
        var now = Date.now();
        var map = typers[current] || {};
        var names = [];
        var next = Infinity;
        Object.keys(map).forEach(function (id) {
            if (map[id].until <= now) { delete map[id]; return; }
            names.push(map[id].name);
            next = Math.min(next, map[id].until);
        });
        if (!isOpen || !names.length) {
            els.typing.hidden = true;
            return;
        }
        var text = names.length === 1 ? names[0] + ' is typing'
            : names.length === 2 ? names[0] + ' and ' + names[1] + ' are typing'
                : 'Several people are typing';
        els.typing.innerHTML = '<span class="chat-typing-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>' + esc(text) + '…</span>';
        els.typing.hidden = false;
        typingTimer = setTimeout(renderTyping, next - now + 50);
    }

    /** Sends right away on screen; the server's copy replaces it when the ack arrives. */
    async function submit(ev) {
        if (ev) ev.preventDefault();
        var body = els.input.value;
        if (!body.trim() || Array.from(body).length > MAX_CHARS) return;
        var c = chat();
        var target = current;
        var st = c.getState();
        var temp = {
            id: -(++pendingSeq), pending: true, body: body.trim(), at: Date.now(),
            userId: st.userId, publicId: st.globalAuth.publicId, from: st.userId, to: target,
        };
        els.input.value = '';
        updateCounter();
        lastTypingSent = 0;
        if (emoji) emoji.close();
        els.input.focus();
        if (target === current) {
            addMessages([temp], false);
            renderMessages(false);
        }

        function dropTemp(restoreText) {
            if (thread.key === target) {
                thread.messages = thread.messages.filter(function (m) { return m.id !== temp.id; });
                renderMessages(true);
            }
            if (restoreText && !els.input.value) {
                els.input.value = body;
                updateCounter();
            }
        }

        try {
            var res = target === COMMUNITY ? await c.sendGlobal(body) : await c.sendDm(target, body);
            if (!res || !res.ok) {
                dropTemp(true);
                toast(ERRORS[(res && res.error) || ''] || 'Message didn’t send.');
                return;
            }
            if (thread.key === target && res.message) {
                var idx = -1;
                for (var i = 0; i < thread.messages.length; i++) if (thread.messages[i].id === temp.id) { idx = i; break; }
                var already = thread.messages.some(function (m) { return m.id === res.message.id; });
                if (idx !== -1 && !already) thread.messages[idx] = res.message;
                else if (idx !== -1) thread.messages.splice(idx, 1);
                else if (!already) thread.messages.push(res.message);
                renderMessages(!nearBottom());
            }
            if (target !== COMMUNITY && res.message) {
                convs[target] = { peerId: target, lastBody: res.message.body.slice(0, 140), lastAt: res.message.at, unread: 0 };
                renderList();
            }
        } catch (err) {
            dropTemp(true);
            toast(ERRORS[err && err.message] || 'Message didn’t send.');
        }
    }

    // ---------- moderation ----------

    function seeAdmin() {
        var last = thread.messages.length ? thread.messages[thread.messages.length - 1].id : 0;
        chat().markAdminSeen(last);
        renderList();
    }

    // In-box popup (replaces window.confirm / alert). opts: {title, text, html, confirm, danger, onConfirm(dialogEl) → Promise<bool|void>}
    function openDialog(opts) {
        closeDialog();
        var wrap = document.createElement('div');
        wrap.id = 'chat-dialog';
        wrap.innerHTML = '<div class="chat-dialog-card" role="dialog" aria-modal="true" aria-labelledby="chat-dialog-title">' +
            '<div id="chat-dialog-title" class="chat-dialog-title">' + esc(opts.title) + '</div>' +
            (opts.text ? '<p class="chat-dialog-text">' + esc(opts.text) + '</p>' : '') +
            (opts.html || '') +
            '<p class="chat-dialog-error" hidden></p>' +
            '<div class="chat-dialog-actions">' +
            '<button type="button" class="chat-dialog-btn" data-dialog-cancel>Cancel</button>' +
            '<button type="button" class="chat-dialog-btn is-primary' + (opts.danger ? ' is-danger' : '') + '" data-dialog-ok>' + esc(opts.confirm || 'OK') + '</button>' +
            '</div></div>';
        els.box.appendChild(wrap);
        var ok = wrap.querySelector('[data-dialog-ok]');
        var err = wrap.querySelector('.chat-dialog-error');
        wrap.addEventListener('click', function (ev) {
            if (ev.target === wrap || ev.target.closest('[data-dialog-cancel]')) closeDialog();
        });
        wrap.addEventListener('keydown', function (ev) {
            ev.stopPropagation();
            if (ev.key === 'Escape') closeDialog();
        });
        ok.addEventListener('click', async function () {
            ok.disabled = true;
            err.hidden = true;
            try {
                var msg = await opts.onConfirm(wrap);
                if (typeof msg === 'string') { err.textContent = msg; err.hidden = false; ok.disabled = false; return; }
                closeDialog();
            } catch (_) {
                err.textContent = 'Something went wrong. Please try again.';
                err.hidden = false;
                ok.disabled = false;
            }
        });
        var first = wrap.querySelector('input, textarea, [data-dialog-ok]');
        if (first) first.focus();
        return wrap;
    }

    function closeDialog() {
        var d = document.getElementById('chat-dialog');
        if (d) d.remove();
    }

    var REPORT_ERRORS = {
        report_failed: 'Couldn’t flag the message. Please try again.',
        reason_required: 'Tell us why you’re flagging this message.',
        rate_limited: 'You’ve flagged a lot of messages. Try again in a few minutes.',
        own_message: 'You can’t flag your own message.',
        not_found: 'That message was already removed.',
        sign_in_required: 'Sign in to flag messages.',
    };

    function report(messageId) {
        var m = thread.messages.find(function (x) { return x.id === messageId; });
        if (!m) return;
        var dmPeer = current !== COMMUNITY && current !== ADMIN ? current : '';
        var authorName = dmPeer ? friendName(friendById(dmPeer)) : m.name;
        var chips = REPORT_REASONS.map(function (r, i) {
            return '<label class="chat-reason"><input type="radio" name="chat-reason" value="' + esc(r) + '"' + (i === 0 ? ' checked' : '') + '><span>' + esc(r) + '</span></label>';
        }).join('');
        openDialog({
            title: 'Flag message',
            text: 'Why are you flagging this message from ' + authorName + '? Admins will see it and who sent it.',
            html: '<blockquote class="chat-dialog-quote">' + esc(m.body.length > 160 ? m.body.slice(0, 160) + '…' : m.body) + '</blockquote>' +
                '<div class="chat-reasons">' + chips + '</div>' +
                '<textarea class="chat-dialog-input" rows="3" maxlength="300" placeholder="Add details (optional, required for Other)"></textarea>',
            confirm: 'Flag',
            danger: true,
            onConfirm: async function (dlg) {
                var picked = dlg.querySelector('input[name="chat-reason"]:checked');
                var reason = picked ? picked.value : 'Other';
                var note = dlg.querySelector('.chat-dialog-input').value.trim();
                if (reason === 'Other' && !note) return REPORT_ERRORS.reason_required;
                var res = dmPeer ? await chat().reportDm(dmPeer, messageId, reason, note) : await chat().reportGlobal(messageId, reason, note);
                if (!res || !res.ok) return REPORT_ERRORS[(res && res.error) || ''] || 'Couldn’t flag the message. Please try again.';
                toast('Thanks — the message was flagged for review.');
            },
        });
    }

    function removeMessage(messageId, kind) {
        if (current === ADMIN && kind === 'dm') {
            openDialog({
                title: 'Delete direct message?',
                text: 'This removes the flagged message for both people in the chat.',
                confirm: 'Delete',
                danger: true,
                onConfirm: async function () {
                    var res = await chat().adminDeleteDm(messageId);
                    if (!res || !res.ok) return 'Delete failed. Please try again.';
                    markAdminDeleted(messageId, 'dm');
                    toast('Message deleted.');
                },
            });
            return;
        }
        if (current !== COMMUNITY && current !== ADMIN) {
            var peer = current;
            openDialog({
                title: 'Delete message?',
                text: 'This removes the message for you and ' + friendName(friendById(peer)) + '.',
                confirm: 'Delete',
                danger: true,
                onConfirm: async function () {
                    var res = await chat().deleteDm(peer, messageId);
                    if (!res || !res.ok) return res && res.error === 'not_found' ? 'That message was already deleted.' : 'Delete failed. Please try again.';
                    dropDm(peer, messageId, res.last);
                },
            });
            return;
        }
        openDialog({
            title: 'Delete message?',
            text: 'This removes the message from Community for everyone.',
            confirm: 'Delete',
            danger: true,
            onConfirm: async function () {
                var res = await chat().deleteGlobal(messageId);
                if (!res || !res.ok) return 'Delete failed. Please try again.';
                toast('Message deleted.');
            },
        });
    }

    /** A DM is gone (deleted by its sender or an admin): drop it from the thread, cache and list preview. */
    function dropDm(peer, messageId, last) {
        if (threadCache[peer]) threadCache[peer] = threadCache[peer].filter(function (m) { return m.id !== messageId; });
        if (convs[peer]) {
            convs[peer].lastBody = last && last.body ? last.body : '';
            if (last && last.at) convs[peer].lastAt = last.at;
        }
        if (thread.key === peer) {
            thread.messages = thread.messages.filter(function (m) { return m.id !== messageId; });
            if (isOpen) renderMessages(true);
        }
        if (isOpen) renderList();
    }

    /** Admin channel: the card's Delete button becomes "Message deleted". */
    function markAdminDeleted(messageId, kind) {
        if (!isOpen || current !== ADMIN) return;
        var sel = '[data-chat-delete="' + Number(messageId) + '"]' + (kind === 'dm' ? '[data-chat-kind="dm"]' : ':not([data-chat-kind="dm"])');
        els.messages.querySelectorAll(sel).forEach(function (btn) { btn.outerHTML = '<span class="chat-admin-done">Message deleted</span>'; });
    }

    // ---------- live events ----------

    function wireEvents() {
        var c = chat();
        c.on('global.init', function (p) {
            var fresh = p.messages || [];
            threadCache[COMMUNITY] = fresh.slice(-50);
            try { localStorage.setItem(COMMUNITY_CACHE_KEY, JSON.stringify(threadCache[COMMUNITY])); } catch (_) { /* ignore */ }
            if (!isOpen || current !== COMMUNITY) return;
            // Replace the cached copy (messages may have been deleted) but keep anything still sending.
            var pending = thread.messages.filter(function (m) { return m.pending; });
            thread.messages = [];
            thread.hasMore = fresh.length >= 50;
            addMessages(fresh.concat(pending), false);
            renderMessages(false);
        });
        c.on('global.auth', function () {
            if (!isOpen) return;
            renderList();
            if (current === COMMUNITY) {
                renderComposer();
                renderMessages(true);
            } else if (current === ADMIN) {
                if (isAdmin()) loadOlder(true);
                else select(COMMUNITY);
            }
        });
        c.on('admin.new', function (e) {
            if (isOpen && current === ADMIN) {
                var stick = nearBottom();
                addMessages([e], false);
                renderMessages(!stick);
                if (document.visibilityState === 'visible') seeAdmin();
                return;
            }
            if (isOpen) renderList();
            else toast((e.kind === 'report' ? 'Message flagged: ' : 'Contact: ') + String(e.body || '').slice(0, 60));
        });
        c.on('global.new', function (m) {
            if (m && m.userId) clearTyper(COMMUNITY, m.userId);
            if (!isOpen || current !== COMMUNITY) return;
            var stick = nearBottom();
            addMessages([m], false);
            renderMessages(!stick);
        });
        c.on('admin.dm-deleted', function (p) { markAdminDeleted(p.id, 'dm'); });
        c.on('dm.deleted', function (p) {
            if (p && p.id && p.peerId) dropDm(p.peerId, Number(p.id), p.last);
        });
        c.on('global.typing', function (p) {
            if (!p || !p.userId || p.userId === c.getState().userId) return;
            setTyper(COMMUNITY, p.userId, p.name || 'Someone');
        });
        c.on('dm.typing', function (p) {
            if (!p || !p.from) return;
            var f = friendById(p.from);
            setTyper(p.from, p.from, f ? friendName(f) : 'Your friend');
        });
        c.on('global.deleted', function (p) {
            if (current === ADMIN && isOpen) {
                markAdminDeleted(p.id, 'community');
                return;
            }
            if (current !== COMMUNITY) return;
            thread.messages = thread.messages.filter(function (m) { return m.id !== p.id; });
            if (isOpen) renderMessages(true);
        });
        c.on('dm.new', function (p) {
            var m = p.message;
            if (!m) return;
            var me = c.getState().userId;
            var peer = m.from === me ? m.to : m.from;
            if (m.from !== me) clearTyper(peer, peer);
            var cv = convs[peer] || { peerId: peer, unread: 0 };
            cv.lastBody = m.body.slice(0, 140);
            cv.lastAt = m.at;
            var viewing = isOpen && current === peer && document.visibilityState === 'visible';
            if (m.from !== me && !viewing) cv.unread = (cv.unread || 0) + 1;
            convs[peer] = cv;
            if (viewing) {
                var stick = nearBottom();
                addMessages([m], false);
                renderMessages(!stick);
                if (m.from !== me) markRead(peer);
            } else if (m.from !== me && !isOpen) {
                var f = friendById(peer);
                toast((f ? friendName(f) : 'New message') + ': ' + m.body.slice(0, 80));
            }
            if (isOpen) renderList();
        });
        c.on('auth', function () {
            friends = [];
            convs = {};
            if (isOpen) {
                refreshList();
                select(COMMUNITY);
            }
        });
        c.on('hub.ready', function () {
            if (isOpen) refreshList();
        });
        c.on('presence', function () {
            if (!isOpen) return;
            renderList();
            if (current !== ADMIN && current !== COMMUNITY) renderThreadHeader();
        });
        c.on('friends.changed', function () {
            if (isOpen) refreshList();
        });
    }

    /** 'online' | 'away' | 'offline' for a friend row (live when the hub is connected). */
    function presenceOf(f) {
        if (!f) return 'offline';
        var c = chat();
        if (c && typeof c.presenceOf === 'function') return c.presenceOf(f.user_id, !!f.is_online);
        return f.is_online ? 'online' : 'offline';
    }

    function presenceLabel(p) {
        return p === 'away' ? 'Away' : (p === 'online' ? 'Online' : 'Offline');
    }

    // ---------- setup ----------

    function bind() {
        if (bound) return;
        els = {
            modal: document.getElementById('chat-modal'),
            box: document.getElementById('chat-box'),
            body: document.getElementById('chat-body'),
            list: document.getElementById('chat-list'),
            search: document.getElementById('chat-search'),
            messages: document.getElementById('chat-messages'),
            threadName: document.getElementById('chat-thread-name'),
            threadSub: document.getElementById('chat-thread-sub'),
            threadAvatar: document.getElementById('chat-thread-avatar'),
            composer: document.getElementById('chat-composer'),
            composerNote: document.getElementById('chat-composer-note'),
            input: document.getElementById('chat-input'),
            counter: document.getElementById('chat-counter'),
            send: document.getElementById('chat-send-btn'),
            emojiBtn: document.getElementById('chat-emoji-btn'),
            typing: document.getElementById('chat-typing'),
        };
        if (!els.modal || !chat()) return;
        bound = true;

        document.getElementById('chat-close-btn').addEventListener('click', close);
        document.getElementById('chat-back-btn').addEventListener('click', function () {
            els.body.setAttribute('data-pane', 'list');
        });
        // No backdrop: close on a click outside the box (not on the profile box it opened or the chat buttons).
        document.addEventListener('pointerdown', function (ev) {
            if (!isOpen) return;
            var t = ev.target;
            if (!t || !t.closest || els.box.contains(t)) return;
            if (t.closest('#header-chat-btn, .friend-chat-btn, #player-profile-overlay, #toast-container, .usertypo-toast')) return;
            close();
        }, true);
        document.addEventListener('keydown', function (ev) {
            if (!isOpen || ev.key !== 'Escape') return;
            // Esc closes the popup or the profile box first, not the whole chat.
            if (document.getElementById('chat-dialog')) { closeDialog(); return; }
            var prof = document.getElementById('player-profile-overlay');
            if (prof && prof.getAttribute('aria-hidden') === 'false') return;
            close();
        });
        window.addEventListener('resize', function () { if (isOpen) placeBelowHeader(); });

        els.list.addEventListener('click', function (ev) {
            var row = ev.target.closest('[data-chat-target]');
            if (row) select(row.getAttribute('data-chat-target'));
        });
        els.search.addEventListener('input', function () {
            search = els.search.value || '';
            renderList();
        });
        els.messages.addEventListener('scroll', function () {
            if (els.messages.scrollTop < 40) loadOlder(false);
        });
        els.messages.addEventListener('click', function (ev) {
            var prof = ev.target.closest('[data-chat-profile]');
            if (prof) {
                if (window.usertypoPlayerProfileCard) window.usertypoPlayerProfileCard.open(prof.getAttribute('data-chat-profile'));
                return;
            }
            var rep = ev.target.closest('[data-chat-report]');
            if (rep) { report(Number(rep.getAttribute('data-chat-report'))); return; }
            var del = ev.target.closest('[data-chat-delete]');
            if (del) removeMessage(Number(del.getAttribute('data-chat-delete')), del.getAttribute('data-chat-kind') || '');
        });
        els.input.addEventListener('input', function () {
            updateCounter();
            noteTyping();
        });
        if (window.usertypoEmojiPicker && els.emojiBtn) {
            emoji = window.usertypoEmojiPicker.attach({ button: els.emojiBtn, input: els.input, host: els.composer });
        }
        els.input.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) submit(ev);
            // Keep typing-test shortcuts from firing while composing.
            ev.stopPropagation();
        });
        els.composer.addEventListener('submit', submit);
        wireEvents();
    }

    function init() {
        var btn = document.getElementById('header-chat-btn');
        if (!btn) return;
        if (!chat() || !chat().isConfigured()) {
            btn.classList.add('hidden');
            return;
        }
        btn.addEventListener('click', function () {
            if (isOpen) close();
            else open({ view: COMMUNITY });
        });
        // Start connecting to Community as soon as the pointer heads for the button.
        var warm = function () { if (!isOpen) { chat().connectGlobal(); chat().releaseGlobal(); } };
        btn.addEventListener('pointerenter', warm);
        btn.addEventListener('focus', warm);
        bind();
    }

    window.usertypoChatBox = { open: open, close: close, isOpen: function () { return isOpen; } };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
