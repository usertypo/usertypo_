/**
 * Level-up screen: big level number, then each unlock and the coin reward animate in.
 * Public API: window.usertypoLevelUp.show({ levelBefore, newLevel, title, coins })
 *
 * Stays up at least MIN_MS whatever the user presses. After that it closes on
 * Enter, Tab or the X button. While it is up, Enter/Tab/Esc never reach the page
 * (so the test behind it doesn't restart).
 */
(function () {
    var MIN_MS = 3000;
    var STEP_MS = 420;
    var root = null;
    var openedAt = 0;
    var closable = false;
    var timers = [];

    function esc(text) {
        return String(text == null ? '' : text)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function later(fn, ms) {
        timers.push(setTimeout(fn, ms));
    }

    function clearTimers() {
        timers.forEach(clearTimeout);
        timers = [];
    }

    function coinIcon(size) {
        if (window.usertypoCoinIcon && typeof window.usertypoCoinIcon.render === 'function') {
            return window.usertypoCoinIcon.render({ size: size });
        }
        return '<span class="material-symbols-outlined">toll</span>';
    }

    function itemsHtml(unlock) {
        if (unlock.kind === 'bgImage') {
            return '<div class="lvlup-thumbs">' + unlock.items.map(function (it) {
                return '<figure class="lvlup-thumb"><img src="' + esc(it.image) + '" alt="" decoding="async" />'
                    + '<figcaption>' + esc(it.name) + '</figcaption></figure>';
            }).join('') + '</div>';
        }
        return '<div class="lvlup-chips">' + unlock.items.map(function (it) {
            var style = it.font ? ' style="font-family:\'' + esc(it.font) + '\', monospace"' : '';
            return '<span class="lvlup-chip"' + style + '>' + esc(it.name) + '</span>';
        }).join('') + '</div>';
    }

    function cardHtml(unlock) {
        return '<li class="lvlup-card">'
            + '<span class="lvlup-card__icon material-symbols-outlined" aria-hidden="true">' + esc(unlock.icon || 'lock_open') + '</span>'
            + '<div class="lvlup-card__body">'
            + '<p class="lvlup-card__title">' + esc(unlock.title) + '</p>'
            + (unlock.detail ? '<p class="lvlup-card__detail">' + esc(unlock.detail) + '</p>' : '')
            + itemsHtml(unlock)
            + '</div></li>';
    }

    function ensureRoot() {
        if (root) return root;
        root = document.createElement('div');
        root.id = 'level-up-screen';
        root.className = 'lvlup';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.setAttribute('aria-labelledby', 'lvlup-heading');
        root.hidden = true;
        root.innerHTML =
            '<div class="lvlup__panel">'
            + '<button type="button" class="lvlup__close" aria-label="Close" disabled>'
            + '<svg class="lvlup__close-ring" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="16"></circle></svg>'
            + '<span class="material-symbols-outlined" aria-hidden="true">close</span></button>'
            + '<p class="lvlup__eyebrow" id="lvlup-heading">Level up</p>'
            + '<p class="lvlup__level"></p>'
            + '<p class="lvlup__title"></p>'
            + '<ul class="lvlup__list"></ul>'
            + '<p class="lvlup__hint">Press <kbd>Enter</kbd> or <kbd>Tab</kbd> to continue</p>'
            + '</div>';
        document.body.appendChild(root);
        root.querySelector('.lvlup__close').addEventListener('click', function () { close(); });
        return root;
    }

    // Window capture runs before any document/page key handler: nothing typed while the
    // screen is up reaches the test behind it.
    function onKey(e) {
        if (!root || root.hidden) return;
        if (e.ctrlKey || e.metaKey || e.altKey) return; // leave browser shortcuts alone
        e.preventDefault();
        e.stopImmediatePropagation();
        if ((e.key === 'Enter' || e.key === 'Tab') && closable && !e.repeat) close();
    }

    function countUp(el, to) {
        var start = null;
        var dur = 900;
        function frame(now) {
            if (!root || root.hidden) return;
            if (start == null) start = now;
            var t = Math.min(1, (now - start) / dur);
            var eased = 1 - Math.pow(1 - t, 3);
            el.textContent = '+' + Math.round(to * eased);
            if (t < 1) requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
    }

    function show(opts) {
        var o = opts || {};
        var newLevel = Math.max(1, Math.floor(Number(o.newLevel) || 1));
        var before = Math.max(1, Math.floor(Number(o.levelBefore) || newLevel - 1));
        var el = ensureRoot();
        clearTimers();

        var groups = window.usertypoUnlocks && typeof window.usertypoUnlocks.rewardsForLevels === 'function'
            ? window.usertypoUnlocks.rewardsForLevels(before, newLevel)
            : [];
        var unlocks = [];
        var configCoins = 0;
        groups.forEach(function (g) {
            unlocks = unlocks.concat(g.rewards.unlocks || []);
            configCoins += g.rewards.coins || 0;
        });
        var coins = o.coins != null ? Math.max(0, Math.floor(Number(o.coins) || 0)) : configCoins;

        unlocks.forEach(function (u) {
            if (u.kind !== 'font') return;
            u.items.forEach(function (it) {
                if (it.font && typeof window.usertypoEnsureFontLoaded === 'function') window.usertypoEnsureFontLoaded(it.font);
            });
        });

        el.querySelector('.lvlup__level').textContent = String(newLevel);
        el.querySelector('.lvlup__title').textContent = o.title || '';
        var list = el.querySelector('.lvlup__list');
        var html = unlocks.map(cardHtml).join('');
        if (coins > 0) {
            html += '<li class="lvlup-card lvlup-card--coins">'
                + '<span class="lvlup-card__icon lvlup-card__icon--coin" aria-hidden="true">' + coinIcon(28) + '</span>'
                + '<div class="lvlup-card__body"><p class="lvlup-card__title"><span class="lvlup-coins" data-coins="' + coins + '">+0</span> coins</p>'
                + '<p class="lvlup-card__detail">Added to your balance.</p></div></li>';
        }
        if (!html) {
            html = '<li class="lvlup-card lvlup-card--plain"><div class="lvlup-card__body"><p class="lvlup-card__detail">Keep typing to unlock more.</p></div></li>';
        }
        list.innerHTML = html;

        closable = false;
        var closeBtn = el.querySelector('.lvlup__close');
        closeBtn.disabled = true;
        el.classList.remove('is-closable', 'is-open', 'is-leaving');
        el.hidden = false;
        openedAt = Date.now();
        window.addEventListener('keydown', onKey, true);
        void el.offsetWidth;
        el.classList.add('is-open');

        var cards = list.querySelectorAll('.lvlup-card');
        cards.forEach(function (card, i) {
            later(function () {
                card.classList.add('is-in');
                var coinEl = card.querySelector('.lvlup-coins');
                if (coinEl) countUp(coinEl, Number(coinEl.getAttribute('data-coins')) || 0);
            }, 650 + i * STEP_MS);
        });

        later(function () {
            closable = true;
            closeBtn.disabled = false;
            el.classList.add('is-closable');
        }, MIN_MS);
    }

    function close() {
        if (!root || root.hidden || !closable) return;
        if (Date.now() - openedAt < MIN_MS) return;
        clearTimers();
        closable = false;
        window.removeEventListener('keydown', onKey, true);
        root.classList.add('is-leaving');
        root.classList.remove('is-open');
        setTimeout(function () {
            if (!root) return;
            root.hidden = true;
            root.classList.remove('is-leaving', 'is-closable');
            try {
                window.dispatchEvent(new CustomEvent('usertypo:level-up-closed'));
            } catch (e) { /* ignore */ }
        }, 280);
    }

    window.usertypoLevelUp = {
        show: show,
        close: close,
        isOpen: function () { return !!(root && !root.hidden); },
        MIN_MS: MIN_MS,
    };
})();
