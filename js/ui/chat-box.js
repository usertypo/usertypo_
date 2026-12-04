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

    var els = {};
    var isOpen = false;
    var bound = false;
    var current = COMMUNITY; // 'community' or a peer id
    var friends = [];        // from get_friends_dashboard
    var convs = {};          // peerId → {lastBody, lastAt, unread}
    var thread = { key: '', messages: [], oldestId: 0, hasMore: true, loading: false };
    var search = '';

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
        var header = document.querySelector('header') || document.getElementById('header-left');
        var bottom = header ? header.getBoundingClientRect().bottom : 0;
        if (bottom > 0 && bottom < window.innerHeight / 3) els.modal.style.setProperty('--chat-top', Math.round(bottom + 8) + 'px');
        else els.modal.style.removeProperty('--chat-top');
    }

    function close() {
        if (!els.modal) return;
        isOpen = false;
        els.modal.classList.remove('is-open');
        els.modal.setAttribute('aria-hidden', 'true');
        var btn = document.getElementById('header-chat-btn');
        if (btn) btn.classList.remove('is-active');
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
        if (current !== COMMUNITY) {
            renderThreadHeader();
            renderComposer();
        }
    }

    function listEntries() {
        var seen = {};
        var rows = friends.map(function (f) {
            seen[f.user_id] = true;
            var cv = convs[f.user_id] || {};
            return { id: f.user_id, friend: f, name: friendName(f), avatarUrl: f.avatar_url, online: !!f.is_online, lastBody: cv.lastBody || '', lastAt: cv.lastAt || 0, unread: cv.unread || 0 };
        });
        // Past conversations with people who are no longer friends (read-only).
        Object.keys(convs).forEach(function (id) {
            if (seen[id]) return;
            var cv = convs[id];
            rows.push({ id: id, name: 'Former friend', avatarUrl: '', online: false, lastBody: cv.lastBody, lastAt: cv.lastAt, unread: cv.unread });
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

    function renderList() {
        if (!els.list) return;
        var q = search.trim().toLowerCase();
        var html = '';
        if (!q || 'community'.indexOf(q) !== -1) {
            html += rowHtml(COMMUNITY, communityIcon(), 'Community', 'Everyone on usertypo_', 0);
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
                (r.online ? '<span class="chat-online-dot"></span>' : '') + '</span>';
            html += rowHtml(r.id, icon, r.name, r.lastBody || (r.online ? 'Online' : 'Offline'), r.unread);
        });
        els.list.innerHTML = html;
    }

    // ---------- thread ----------

    function select(target) {
        var c = chat();
        current = target;
        thread = { key: target, messages: [], oldestId: 0, hasMore: true, loading: false };
        els.messages.innerHTML = '';
        els.body.setAttribute('data-pane', 'thread');
        renderList();
        renderThreadHeader();
        renderComposer();

        if (target === COMMUNITY) {
            c.connectGlobal();
            if (c.getState().globalReady) loadOlder(true);
        } else {
            c.releaseGlobal();
            loadOlder(true);
            markRead(target);
        }
        if (window.matchMedia('(min-width: 761px)').matches && !els.composer.classList.contains('hidden')) {
            els.input.focus();
        }
    }

    function renderThreadHeader() {
        if (current === COMMUNITY) {
            els.threadName.textContent = 'Community';
            els.threadSub.textContent = 'Be kind. Messages are visible to everyone.';
            els.threadAvatar.innerHTML = communityIcon();
            return;
        }
        var f = friendById(current);
        els.threadName.textContent = friendName(f);
        els.threadSub.textContent = f ? (f.is_online ? 'Online' : 'Offline') : 'You are no longer friends';
        els.threadAvatar.innerHTML = avatar(friendAvatarData(f), 'sm', !!f);
    }

    function canSend() {
        var c = chat();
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

    /** One message line: others on the left (Community adds avatar + name), mine on the right. */
    function messageHtml(m, prev) {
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
        if (community) {
            var auth = chat().getState().globalAuth;
            if (!mine && signedIn()) actions += '<button type="button" class="chat-msg-action" data-chat-report="' + m.id + '" title="Report"><span class="material-symbols-outlined">flag</span></button>';
            if (auth.isAdmin) actions += '<button type="button" class="chat-msg-action" data-chat-delete="' + m.id + '" title="Delete"><span class="material-symbols-outlined">delete</span></button>';
        }
        return '<div class="chat-line' + (mine ? ' is-mine' : '') + (grouped ? ' is-grouped' : '') + '" data-msg-id="' + m.id + '">' +
            avatarHtml +
            '<div class="chat-line-stack">' + nameHtml +
            '<div class="chat-bubble">' + esc(m.body) + '</div>' +
            '<span class="chat-line-time">' + esc(timeLabel(m.at)) + '</span></div>' +
            (actions ? '<div class="chat-line-actions">' + actions + '</div>' : '') +
            '</div>';
    }

    function renderMessages(keepPosition) {
        var el = els.messages;
        var prevHeight = el.scrollHeight;
        var prevTop = el.scrollTop;
        var html = '';
        if (!thread.hasMore && thread.messages.length) html += '<div class="chat-start">Start of conversation</div>';
        if (!thread.messages.length && !thread.loading) {
            html += '<div class="chat-empty">' + (current === COMMUNITY ? 'No messages yet. Say hi!' : 'No messages yet. Say hi!') + '</div>';
        }
        thread.messages.forEach(function (m, i) { html += messageHtml(m, thread.messages[i - 1]); });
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
        if (thread.messages.length) thread.oldestId = thread.messages[0].id;
    }

    async function loadOlder(initial) {
        if (thread.loading || (!initial && !thread.hasMore)) return;
        var key = thread.key;
        var c = chat();
        thread.loading = true;
        try {
            var res = current === COMMUNITY
                ? await c.globalHistory(initial ? 0 : thread.oldestId)
                : await c.dmHistory(current, initial ? 0 : thread.oldestId);
            if (key !== thread.key) return;
            var list = (res && res.ok && res.messages) || [];
            if (list.length < 50) thread.hasMore = false;
            addMessages(list, !initial);
            thread.loading = false;
            renderMessages(!initial);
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

    async function submit(ev) {
        if (ev) ev.preventDefault();
        var body = els.input.value;
        if (!body.trim()) return;
        var c = chat();
        var target = current;
        els.send.disabled = true;
        try {
            var res = target === COMMUNITY ? await c.sendGlobal(body) : await c.sendDm(target, body);
            if (!res || !res.ok) {
                toast(ERRORS[(res && res.error) || ''] || 'Message didn’t send.');
                return;
            }
            els.input.value = '';
            if (target === current && res.message) {
                addMessages([res.message], false);
                renderMessages(false);
            }
            if (target !== COMMUNITY && res.message) {
                convs[target] = { peerId: target, lastBody: res.message.body.slice(0, 140), lastAt: res.message.at, unread: 0 };
                renderList();
            }
        } catch (err) {
            toast(ERRORS[err && err.message] || 'Message didn’t send.');
        } finally {
            updateCounter();
            els.input.focus();
        }
    }

    // ---------- moderation ----------

    async function report(messageId) {
        var m = thread.messages.find(function (x) { return x.id === messageId; });
        if (!m || !window.usertypoAdmin || typeof window.usertypoAdmin.createReport !== 'function') return;
        if (!window.confirm('Report this message from ' + m.name + '?')) return;
        try {
            await window.usertypoAdmin.createReport({
                reason: 'Chat message',
                reported_public_id: m.publicId || '',
                details: 'Community chat message #' + m.id + ' (' + new Date(m.at).toISOString() + '):\n' + m.body,
            });
            toast('Thanks — the message was reported.');
        } catch (_) {
            toast('Report failed. Please try again.');
        }
    }

    async function removeMessage(messageId) {
        if (!window.confirm('Delete this message for everyone?')) return;
        try {
            var res = await chat().deleteGlobal(messageId);
            if (!res || !res.ok) toast('Delete failed.');
        } catch (_) {
            toast('Delete failed.');
        }
    }

    // ---------- live events ----------

    function wireEvents() {
        var c = chat();
        c.on('global.init', function (p) {
            if (!isOpen || current !== COMMUNITY) return;
            thread.messages = [];
            thread.hasMore = (p.messages || []).length >= 50;
            addMessages(p.messages || [], false);
            renderMessages(false);
        });
        c.on('global.auth', function () {
            if (isOpen && current === COMMUNITY) {
                renderComposer();
                renderMessages(true);
            }
        });
        c.on('global.new', function (m) {
            if (!isOpen || current !== COMMUNITY) return;
            var stick = nearBottom();
            addMessages([m], false);
            renderMessages(!stick);
        });
        c.on('global.deleted', function (p) {
            if (current !== COMMUNITY) return;
            thread.messages = thread.messages.filter(function (m) { return m.id !== p.id; });
            if (isOpen) renderMessages(true);
        });
        c.on('dm.new', function (p) {
            var m = p.message;
            if (!m) return;
            var me = c.getState().userId;
            var peer = m.from === me ? m.to : m.from;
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
        document.addEventListener('keydown', function (ev) { if (isOpen && ev.key === 'Escape') close(); });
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
            if (del) removeMessage(Number(del.getAttribute('data-chat-delete')));
        });
        els.input.addEventListener('input', updateCounter);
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
        bind();
    }

    window.usertypoChatBox = { open: open, close: close, isOpen: function () { return isOpen; } };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
