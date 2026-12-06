/**
 * Emoji picker — window.usertypoEmojiPicker
 * Used by the header chat box (js/ui/chat-box.js) and room chat (js/ui/room-chat.js).
 * Styles: "Emoji picker" block in index.html.
 *
 * attach({ button, input, host, signal }) → { close(), isOpen() }
 *   button: the smiley button in the corner of the message field
 *   input:  the textarea emojis are typed into (at the caret)
 *   host:   positioned element the popover is placed in, above its bottom edge. Keeping the
 *           popover inside the chat panel means the panels' "click outside closes" logic leaves it alone.
 *   signal: optional AbortSignal; aborting removes the popover and its listeners (room page remounts).
 */
(function () {
    'use strict';

    var RECENT_KEY = 'usertypo.emoji.recent.v1';
    var RECENT_MAX = 24;

    var CATEGORIES = [
        { id: 'smileys', label: 'Smileys', list: '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😮‍💨 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 💩 🤡 👻 👽 🤖' },
        { id: 'hands', label: 'Hands and people', list: '👋 🤚 ✋ 🖖 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 ✍️ 💪 🫡 🫶 👀 🧠 🫠 🤷 🤦 🙋 🙇 🕺 💃' },
        { id: 'hearts', label: 'Hearts and symbols', list: '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💯 💢 💥 💫 💦 💨 🔥 ✨ ⭐ 🌟 ⚡ 💤 ✅ ❌ ❓ ❗ ‼️ ⁉️ 🆗 🆒 🆕 🔝' },
        { id: 'typing', label: 'Typing and games', list: '⌨️ 🖥️ 💻 🖱️ 🎮 🕹️ 🏆 🥇 🥈 🥉 🏅 🎯 🏁 ⏱️ ⏰ ⌛ 🚀 📈 📉 🎉 🎊 🎁 🎈 🎂 ♟️ 🎲 🧩' },
        { id: 'animals', label: 'Animals and nature', list: '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🙈 🙉 🙊 🐔 🐧 🐦 🦆 🦉 🐴 🦄 🐝 🦋 🐌 🐢 🐍 🐙 🦀 🐬 🐳 🦈 🌸 🌹 🌻 🌲 🍀 🌈 ☀️ 🌙 ⛄' },
        { id: 'food', label: 'Food and drink', list: '🍎 🍊 🍋 🍌 🍉 🍇 🍓 🍒 🥭 🍍 🥥 🥑 🌶️ 🌽 🥕 🍞 🧀 🍳 🍔 🍟 🍕 🌭 🌮 🍜 🍛 🍣 🍩 🍪 🍫 🍿 🍰 ☕ 🍵 🧃 🥤' },
        { id: 'things', label: 'Activities and things', list: '⚽ 🏀 🏈 ⚾ 🎾 🏐 🏏 🏸 🎵 🎶 🎧 🎤 🎸 🎹 📚 ✏️ 📝 💡 🔔 📌 🔒 🔑 💰 💎 🎓 🌍 ✈️ 🚗 🏠' },
    ];
    CATEGORIES.forEach(function (c) { c.emojis = c.list.split(' '); });

    function recent() {
        try {
            var list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
            return Array.isArray(list) ? list.filter(function (e) { return typeof e === 'string' && e.length <= 16; }) : [];
        } catch (_) { return []; }
    }

    function remember(emoji) {
        var list = recent().filter(function (e) { return e !== emoji; });
        list.unshift(emoji);
        try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX))); } catch (_) { /* full or private */ }
    }

    /** Types `text` at the caret, like a keystroke (fires `input`, so counters and typing pings update). */
    function insertAtCaret(input, text) {
        var max = input.maxLength > 0 ? input.maxLength : Infinity;
        if (input.value.length + text.length > max) return false;
        var start = typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length;
        var end = typeof input.selectionEnd === 'number' ? input.selectionEnd : start;
        if (typeof input.setRangeText === 'function') input.setRangeText(text, start, end, 'end');
        else input.value = input.value.slice(0, start) + text + input.value.slice(end);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
    }

    function attach(opts) {
        var button = opts.button;
        var input = opts.input;
        var host = opts.host;
        var signal = opts.signal;
        if (!button || !input || !host) return { close: function () {}, isOpen: function () { return false; } };

        var pop = document.createElement('div');
        pop.className = 'emoji-picker';
        pop.setAttribute('role', 'dialog');
        pop.setAttribute('aria-label', 'Emoji');
        pop.hidden = true;
        pop.innerHTML = '<div class="emoji-tabs" role="tablist"></div><div class="emoji-grid"></div>';
        host.appendChild(pop);
        var tabs = pop.querySelector('.emoji-tabs');
        var grid = pop.querySelector('.emoji-grid');
        var active = '';
        var open = false;

        function tabsHtml() {
            var html = '';
            var cats = (recent().length ? [{ id: 'recent', label: 'Recently used', icon: '🕘' }] : []).concat(CATEGORIES);
            cats.forEach(function (c) {
                html += '<button type="button" class="emoji-tab' + (c.id === active ? ' is-active' : '') + '" role="tab" aria-selected="' +
                    (c.id === active) + '" data-emoji-tab="' + c.id + '" title="' + c.label + '" aria-label="' + c.label + '">' +
                    (c.icon || c.emojis[0]) + '</button>';
            });
            tabs.innerHTML = html;
        }

        function show(catId) {
            var list = catId === 'recent' ? recent() : null;
            if (!list) {
                var cat = CATEGORIES.filter(function (c) { return c.id === catId; })[0] || CATEGORIES[0];
                catId = cat.id;
                list = cat.emojis;
            }
            active = catId;
            tabsHtml();
            grid.innerHTML = list.map(function (e) {
                return '<button type="button" class="emoji-cell" data-emoji="' + e + '">' + e + '</button>';
            }).join('');
            grid.scrollTop = 0;
        }

        function setOpen(next) {
            open = !!next;
            pop.hidden = !open;
            button.classList.toggle('is-active', open);
            button.setAttribute('aria-expanded', open ? 'true' : 'false');
            if (open) show(recent().length ? 'recent' : (active && active !== 'recent' ? active : CATEGORIES[0].id));
        }

        button.setAttribute('aria-haspopup', 'dialog');
        button.setAttribute('aria-expanded', 'false');
        button.addEventListener('click', function (ev) {
            ev.preventDefault();
            ev.stopPropagation();
            setOpen(!open);
            if (!open) input.focus();
        }, { signal: signal });
        // Keep the caret where it was in the message field.
        pop.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
        pop.addEventListener('click', function (ev) {
            ev.stopPropagation();
            var tab = ev.target.closest('[data-emoji-tab]');
            if (tab) { show(tab.getAttribute('data-emoji-tab')); return; }
            var cell = ev.target.closest('[data-emoji]');
            if (!cell) return;
            var emoji = cell.getAttribute('data-emoji');
            if (insertAtCaret(input, emoji)) remember(emoji);
            if (window.matchMedia('(pointer: fine)').matches) input.focus();
        });
        pop.addEventListener('keydown', function (ev) { ev.stopPropagation(); });
        document.addEventListener('pointerdown', function (ev) {
            if (!open || pop.contains(ev.target) || button.contains(ev.target)) return;
            setOpen(false);
        }, { capture: true, signal: signal });
        // Esc closes the picker first (before the chat panel's own Esc handling).
        document.addEventListener('keydown', function (ev) {
            if (!open || ev.key !== 'Escape') return;
            ev.preventDefault();
            ev.stopImmediatePropagation();
            setOpen(false);
            input.focus();
        }, { capture: true, signal: signal });
        if (signal) signal.addEventListener('abort', function () { pop.remove(); });

        return {
            close: function () { if (open) setOpen(false); },
            isOpen: function () { return open; },
        };
    }

    window.usertypoEmojiPicker = { attach: attach, insertAtCaret: insertAtCaret };
})();
