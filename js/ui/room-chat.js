/**
 * Room chat — window.usertypoRoomChat
 * Markup + styles: #room-chat-container in pages/room.html. Mounted by js/pages/room-race.js.
 *
 * One chat for everyone in a custom room (no DMs). Messages live on the room's race server
 * (workers/multiplayer, `race:chat-*` events) and are deleted when the room closes.
 * Bubbles reuse the site chat styles (.chat-line / .chat-bubble in index.html).
 */
(function () {
    'use strict';

    var MAX_CHARS = 500;
    var GROUP_MS = 5 * 60 * 1000;
    var TYPING_SHOW_MS = 5000;
    var TYPING_SEND_MS = 3000;

    function esc(v) {
        if (window.usertypoEscape && typeof window.usertypoEscape.html === 'function') return window.usertypoEscape.html(v);
        return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function timeLabel(ms) {
        return new Date(Number(ms) || 0).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    }

    function chatIcon(cls) {
        if (window.usertypoChat && window.usertypoChat.icons) return window.usertypoChat.icons.chat(cls || 'chat-icon');
        return '<span class="material-symbols-outlined">chat_bubble</span>';
    }

    function toast(text) {
        if (window.usertypoNotifications && typeof window.usertypoNotifications.showToast === 'function') {
            window.usertypoNotifications.showToast(text, 'chat');
        }
    }

    function isGuest(id) { return !id || String(id).indexOf('guest_') === 0; }

    function avatar(m) {
        if (!window.usertypoPlayerAvatar || typeof window.usertypoPlayerAvatar.render !== 'function') return '';
        return window.usertypoPlayerAvatar.render({
            avatarUrl: m.avatarUrl || '',
            name: m.name || 'Player',
            userId: m.userId || '',
            level: m.level || 1,
            percentToNext: m.percentToNext || 0,
            showLevel: !isGuest(m.userId),
            size: 'xs',
            clickable: !isGuest(m.userId),
        });
    }

    function mount(opts) {
        var container = document.getElementById('room-chat-container');
        var panel = document.getElementById('room-chat-panel');
        var toggle = document.getElementById('room-chat-toggle-btn');
        var list = document.getElementById('room-chat-messages');
        var form = document.getElementById('room-chat-form');
        var input = document.getElementById('room-chat-input');
        var send = document.getElementById('room-chat-send');
        var badge = document.getElementById('room-chat-badge');
        var count = document.getElementById('room-chat-count');
        var typingEl = document.getElementById('room-chat-typing');
        if (!container || !panel || !toggle || !list || !form || !input) return;

        var signal = opts.signal;
        var mp = window.usertypoMultiplayer;
        var messages = [];
        var loadedFor = '';
        var loading = false;
        var unread = 0;
        var isOpen = false;
        var pendingSeq = 0;
        var typers = {}; // userId → { name, until }
        var typingTimer = 0;
        var lastTypingSent = 0;
        var emoji = window.usertypoEmojiPicker
            ? window.usertypoEmojiPicker.attach({ button: document.getElementById('room-chat-emoji-btn'), input: input, host: form, signal: opts.signal })
            : null;

        document.getElementById('room-chat-toggle-icon').innerHTML = chatIcon('chat-icon');
        document.getElementById('room-chat-head-icon').innerHTML = chatIcon('chat-icon');

        function roomId() { return String(opts.getRoomId() || ''); }
        function selfId() { return String(opts.getSelfId() || ''); }

        function setUnread(n) {
            unread = n;
            badge.hidden = !n;
            badge.textContent = n > 9 ? '9+' : String(n);
        }

        function updateCount() {
            var players = (opts.getPlayers() || []).filter(function (p) { return !p.isBot && p.status !== 'left'; });
            count.textContent = players.length
                ? players.length + (players.length === 1 ? ' player' : ' players') + ' in this room'
                : 'Everyone in this room';
        }

        function lineHtml(m, prev) {
            var mine = m.userId === selfId();
            var grouped = !!prev && prev.userId === m.userId && (m.at - prev.at) < GROUP_MS;
            var avatarHtml = '';
            var nameHtml = '';
            if (!mine) {
                avatarHtml = '<span class="chat-line-avatar">' + (grouped ? '' : avatar(m)) + '</span>';
                if (!grouped) {
                    nameHtml = isGuest(m.userId)
                        ? '<span class="chat-line-name">' + esc(m.name) + '</span>'
                        : '<button type="button" class="chat-line-name" data-room-chat-profile="' + esc(m.userId) + '">' + esc(m.name) + '</button>';
                }
            }
            return '<div class="chat-line' + (mine ? ' is-mine' : '') + (grouped ? ' is-grouped' : '') + (m.pending ? ' is-pending' : '') + '">' +
                avatarHtml +
                '<div class="chat-line-stack">' + nameHtml +
                '<div class="chat-bubble">' + esc(m.body) + '</div>' +
                '<span class="chat-line-time">' + (m.pending ? 'Sending…' : esc(timeLabel(m.at))) + '</span></div></div>';
        }

        // ---- "X is typing…" ----
        function noteTyping() {
            var rid = roomId();
            if (!input.value.trim() || !rid || !mp || !mp.roomChatTyping) return;
            var now = Date.now();
            if (now - lastTypingSent < TYPING_SEND_MS) return;
            lastTypingSent = now;
            mp.roomChatTyping(rid);
        }

        function renderTyping() {
            if (!typingEl) return;
            clearTimeout(typingTimer);
            var now = Date.now();
            var names = [];
            var next = Infinity;
            Object.keys(typers).forEach(function (id) {
                if (typers[id].until <= now) { delete typers[id]; return; }
                names.push(typers[id].name);
                next = Math.min(next, typers[id].until);
            });
            if (!isOpen || !names.length) { typingEl.hidden = true; return; }
            var text = names.length === 1 ? names[0] + ' is typing'
                : names.length === 2 ? names[0] + ' and ' + names[1] + ' are typing'
                    : 'Several people are typing';
            typingEl.innerHTML = '<span class="chat-typing-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>' + esc(text) + '…</span>';
            typingEl.hidden = false;
            typingTimer = setTimeout(renderTyping, next - now + 50);
        }

        function nearBottom() { return list.scrollHeight - list.scrollTop - list.clientHeight < 60; }

        function render(stick) {
            var keep = stick === undefined ? nearBottom() : stick;
            var html = '';
            if (!messages.length) {
                html = '<p class="rc-empty">' + (loading ? 'Loading…' : 'No messages yet. Say hi to the room!') + '</p>';
            }
            messages.forEach(function (m, i) { html += lineHtml(m, messages[i - 1]); });
            list.innerHTML = html;
            if (keep) list.scrollTop = list.scrollHeight;
        }

        function add(m) {
            if (messages.some(function (x) { return x.id === m.id && !x.pending; })) return false;
            messages.push(m);
            if (messages.length > 150) messages.splice(0, messages.length - 150);
            return true;
        }

        async function loadHistory() {
            var rid = roomId();
            if (!rid || loadedFor === rid || loading || !mp || !mp.roomChatHistory) return;
            loading = true;
            if (isOpen) render(true);
            try {
                var res = await mp.roomChatHistory(rid);
                if (rid !== roomId()) return;
                var pending = messages.filter(function (m) { return m.pending; });
                messages = (res && res.messages) || [];
                pending.forEach(function (m) { messages.push(m); });
                loadedFor = rid;
            } catch (_) {
                /* room still connecting — retried on the next room-state update */
            } finally {
                loading = false;
                render(true);
            }
        }

        function setOpen(open) {
            isOpen = !!open;
            container.classList.toggle('is-open', isOpen);
            panel.setAttribute('aria-hidden', isOpen ? 'false' : 'true');
            toggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
            toggle.classList.toggle('scale-110', isOpen); // same as the invite button when open
            if (!isOpen && emoji) emoji.close();
            renderTyping();
            if (isOpen) {
                setUnread(0);
                updateCount();
                render(true);
                loadHistory();
                if (window.matchMedia('(min-width: 641px)').matches) input.focus();
            }
        }

        function autosize() {
            input.style.height = 'auto';
            var max = 104;
            input.style.height = Math.min(input.scrollHeight + 2, max) + 'px';
            input.style.overflowY = input.scrollHeight + 2 > max ? 'auto' : 'hidden';
            var n = Array.from(input.value || '').length;
            send.disabled = !input.value.trim() || n > MAX_CHARS;
        }

        async function submit(ev) {
            if (ev) ev.preventDefault();
            var body = input.value;
            var rid = roomId();
            if (!body.trim() || !rid || Array.from(body).length > MAX_CHARS) return;
            // Show it straight away; the server's copy replaces it.
            var temp = { id: 'p' + (++pendingSeq), pending: true, userId: selfId(), body: body.trim(), at: Date.now() };
            add(temp);
            input.value = '';
            autosize();
            lastTypingSent = 0;
            if (emoji) emoji.close();
            render(true);
            try {
                var res = await mp.sendRoomChat(rid, body);
                var idx = messages.indexOf(temp);
                var dup = res && res.message && messages.some(function (x) { return x.id === res.message.id && !x.pending; });
                if (idx !== -1) {
                    if (res && res.message && !dup) messages[idx] = res.message;
                    else messages.splice(idx, 1);
                }
                render();
            } catch (err) {
                var i = messages.indexOf(temp);
                if (i !== -1) messages.splice(i, 1);
                render();
                if (!input.value) { input.value = body; autosize(); }
                toast((err && err.message) || 'Message didn’t send.');
            }
        }

        // ---- wiring (all removed when the room controller aborts) ----
        var on = function (el, type, fn, capture) { el.addEventListener(type, fn, { signal: signal, capture: !!capture }); };

        on(toggle, 'click', function (ev) { ev.stopPropagation(); setOpen(!isOpen); });
        on(document.getElementById('room-chat-close-btn'), 'click', function () { setOpen(false); });
        // Room docked (js/ui/room-dock.js): close the panel so it isn't open in the mini window.
        if (typeof opts.onMinimize === 'function') opts.onMinimize(function () { setOpen(false); });
        on(document, 'pointerdown', function (ev) {
            if (!isOpen || container.contains(ev.target)) return;
            if (ev.target.closest && ev.target.closest('#player-profile-overlay')) return;
            setOpen(false);
        }, true);
        on(input, 'input', function () { autosize(); noteTyping(); });
        on(input, 'keydown', function (ev) {
            if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) submit(ev);
            if (ev.key === 'Escape') { setOpen(false); toggle.focus(); }
            ev.stopPropagation(); // keep room shortcuts (Enter = ready, Tab+Enter = leave) out of the chat
        });
        on(form, 'submit', submit);
        on(list, 'click', function (ev) {
            var prof = ev.target.closest('[data-room-chat-profile]');
            if (prof && window.usertypoPlayerProfileCard) window.usertypoPlayerProfileCard.open(prof.getAttribute('data-room-chat-profile'));
        });

        on(window, 'usertypo:multiplayer:race-chat-typing', function (ev) {
            var t = ev.detail || {};
            if (!t.userId || t.userId === selfId() || (t.roomId && String(t.roomId) !== roomId())) return;
            typers[t.userId] = { name: t.name || 'Someone', until: Date.now() + TYPING_SHOW_MS };
            renderTyping();
        });
        on(window, 'usertypo:multiplayer:race-chat', function (ev) {
            var m = ev.detail;
            if (!m || !m.id) return;
            if (typers[m.userId]) { delete typers[m.userId]; renderTyping(); }
            var stick = nearBottom();
            if (!add(m)) return;
            if (isOpen) render(stick);
            else if (m.userId !== selfId()) {
                setUnread(unread + 1);
                render(true);
                // Room docked in the mini window: the chat isn't on screen, so toast it.
                if (typeof opts.isMinimized === 'function' && opts.isMinimized()) {
                    var body = String(m.body || '');
                    if (body.length > 120) body = body.slice(0, 117) + '…';
                    toast((m.name || 'Someone') + ': ' + body);
                }
            }
        });
        function onRoomState() {
            updateCount();
            // A new room id (first join, or room recreated): start fresh.
            if (loadedFor && loadedFor !== roomId()) { messages = []; loadedFor = ''; render(true); }
            loadHistory();
        }
        on(window, 'usertypo:multiplayer:room-state', onRoomState);
        // Tournament waiting rooms use the same chat.
        on(window, 'usertypo:multiplayer:tournament-state', onRoomState);
        on(window, 'usertypo:multiplayer:room-closed', function () {
            messages = [];
            loadedFor = '';
            setUnread(0);
            setOpen(false);
        });

        signal.addEventListener('abort', function () {
            typers = {};
            setOpen(false);
            setUnread(0);
            list.innerHTML = '';
            input.value = '';
        });

        autosize();
        render(true);
        loadHistory();
    }

    window.usertypoRoomChat = { mount: mount };
})();
