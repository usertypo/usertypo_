/**
 * Level-up screen: the original full-screen "Level up / number / title", with each
 * unlock (and the coin reward) popping in underneath. Clicking an unlock shows what it
 * is, where to find it and how to use it.
 * Public API: window.usertypoLevelUp.show({ levelBefore, newLevel, title, coins })
 *
 * It stays up at least MIN_MS whatever the user presses; then the X appears and Enter,
 * Tab or the X close it. While it is up, keys never reach the page behind it.
 */
(function () {
    // Page scripts swap window.setTimeout for a tracked one and clear it on SPA
    // navigation; keep the native timers so the close step always runs.
    var nativeSetTimeout = window.setTimeout.bind(window);
    var nativeClearTimeout = window.clearTimeout.bind(window);
    var MIN_MS = 3000;
    var FIRST_UNLOCK_MS = 700;
    var STEP_MS = 380;
    var BADGE_WAIT_MS = 2000; // longest the pills wait for the new-badge check
    var showToken = 0;
    var pendingAward = null;
    var root = null;
    var openedAt = 0;
    var closable = false;
    var timers = [];
    var items = [];

    function esc(text) {
        return String(text == null ? '' : text)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function later(fn, ms) { timers.push(nativeSetTimeout(fn, ms)); }
    function clearTimers() { timers.forEach(nativeClearTimeout); timers = []; }

    function coinIcon(size) {
        if (window.usertypoCoinIcon && typeof window.usertypoCoinIcon.render === 'function') {
            return window.usertypoCoinIcon.render({ size: size });
        }
        return '<span class="material-symbols-outlined">toll</span>';
    }

    function ensureRoot() {
        if (root) return root;
        root = document.createElement('div');
        root.id = 'level-up-overlay';
        root.className = 'lvlup fixed inset-0 flex items-center justify-center bg-black/70 backdrop-blur-sm';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.setAttribute('aria-labelledby', 'lvlup-heading');
        root.hidden = true;
        root.innerHTML =
            '<button type="button" class="lvlup__close" aria-label="Close">'
            + '<span class="material-symbols-outlined" aria-hidden="true">close</span></button>'
            + '<div class="lvlup__main text-center px-6">'
            + '<p id="lvlup-heading" class="text-[0.533rem] font-black uppercase tracking-[0.35em] text-primary mb-3">Level up</p>'
            + '<p id="level-up-number" class="lvlup__number font-headline text-7xl font-black text-white leading-none mb-2" style="text-shadow: 0 0 40px rgba(var(--theme-primary-rgb), var(--gi-55, 0.55));"></p>'
            + '<p id="level-up-title" class="text-lg font-bold text-slate-300"></p>'
            + '<div class="lvlup__unlocks"></div>'
            + '<p class="lvlup__tip">Click an unlock to learn more</p>'
            + '<p class="lvlup__hint">Press <kbd>Enter</kbd> or <kbd>Tab</kbd> to continue</p>'
            + '</div>'
            + '<div class="lvlup__detail" hidden></div>';
        document.body.appendChild(root);
        root.querySelector('.lvlup__close').addEventListener('click', function () { close(); });
        root.querySelector('.lvlup__unlocks').addEventListener('click', function (e) {
            var act = e.target.closest && e.target.closest('[data-lvlup-act]');
            if (act) { onAction(Number(act.getAttribute('data-lvlup-act'))); return; }
            var btn = e.target.closest && e.target.closest('[data-lvlup-info]');
            if (btn) openDetail(Number(btn.getAttribute('data-lvlup-info')));
        });
        root.querySelector('.lvlup__detail').addEventListener('click', function (e) {
            if (e.target.closest('[data-lvlup-act]')) onAction(Number(e.target.closest('[data-lvlup-act]').getAttribute('data-lvlup-act')));
            else if (e.target.closest('[data-lvlup-back]')) closeDetail();
            else if (e.target.closest('[data-lvlup-open]')) openInSettings(Number(e.target.closest('[data-lvlup-open]').getAttribute('data-lvlup-open')));
            else if (e.target === e.currentTarget) closeDetail();
        });
        return root;
    }

    function iconHtml(item, size) {
        if (item.coins) return '<span class="lvlup-unlock__icon lvlup-unlock__icon--coin" aria-hidden="true">' + coinIcon(size) + '</span>';
        if (item.badge) return '<span class="lvlup-unlock__icon lvlup-unlock__icon--badge" aria-hidden="true">' + badgeArt(item.badge, 'sm') + '</span>';
        if (item.thumb) return '<span class="lvlup-unlock__icon lvlup-unlock__icon--thumb" aria-hidden="true"><img src="' + esc(item.thumb) + '" alt="" decoding="async" /></span>';
        if (item.fontSample) {
            return '<span class="lvlup-unlock__icon lvlup-unlock__icon--font" aria-hidden="true" style="font-family:\'' + esc(item.fontSample) + '\', monospace !important">Aa</span>';
        }
        return '<span class="lvlup-unlock__icon material-symbols-outlined" aria-hidden="true">' + esc(item.icon) + '</span>';
    }

    // The thing a Use / Set button applies, as settings.js knows it.
    function useTarget(item) {
        if (item.use) return item.use;
        if (item.set) return { kind: 'bgImage', value: item.set };
        return null;
    }

    // Not in use: "Use" (or "Set" for a background, which opens the editor).
    // In use: "Unuse" (or "Remove") turns it off again.
    function useButtonHtml(item, i, extraClass) {
        if (!useTarget(item)) return '';
        var on = isInUse(item);
        var label = on ? (item.set ? 'Remove' : 'Unuse') : (item.set ? 'Set' : 'Use');
        var icon = on ? 'close' : (item.set ? 'tune' : '');
        var aria = on
            ? (item.set ? 'Remove ' + item.name + ' background' : 'Stop using ' + item.name)
            : (item.set ? 'Set ' + item.name + ' as your background' : 'Use ' + item.name);
        return '<button type="button" class="lvlup-use' + (extraClass ? ' ' + extraClass : '') + (on ? ' is-on' : '') + '" data-lvlup-act="' + i + '"'
            + ' aria-label="' + esc(aria) + '">'
            + (icon ? '<span class="material-symbols-outlined" aria-hidden="true">' + icon + '</span>' : '')
            + label + '</button>';
    }

    function tileHtml(item, i) {
        var name = item.coins
            ? '<span class="lvlup-coins" data-coins="' + item.coins + '">+0</span> coins'
            : esc(item.name);
        var hasAction = !!useTarget(item);
        return '<div class="lvlup-unlock' + (hasAction ? ' has-use' : '') + (hasAction && isInUse(item) ? ' is-in-use' : '') + '">'
            + '<button type="button" class="lvlup-unlock__body" data-lvlup-info="' + i + '" aria-label="' + esc(item.label + ': ' + (item.coins ? item.coins + ' coins' : item.name) + '. More info') + '">'
            + iconHtml(item, 22)
            + '<span class="lvlup-unlock__text"><span class="lvlup-unlock__label">' + esc(item.label) + '</span>'
            + '<span class="lvlup-unlock__name">' + name + '</span></span>'
            + (hasAction ? '' : '<span class="lvlup-unlock__more material-symbols-outlined" aria-hidden="true">info</span>')
            + '</button>'
            + useButtonHtml(item, i)
            + '</div>';
    }

    function isInUse(item) {
        var api = window.usertypo_settingsApi;
        var t = useTarget(item);
        if (!t || !api || typeof api.isUnlockedItemInUse !== 'function') return false;
        try { return !!api.isUnlockedItemInUse(t.kind, t.value); } catch (e) { return false; }
    }

    function refreshUseButtons(popIndex) {
        if (!root) return;
        root.querySelectorAll('[data-lvlup-act]').forEach(function (btn) {
            var i = Number(btn.getAttribute('data-lvlup-act'));
            var item = items[i];
            if (!item) return;
            var tmp = document.createElement('div');
            tmp.innerHTML = useButtonHtml(item, i, btn.classList.contains('lvlup-use--lg') ? 'lvlup-use--lg' : '');
            var next = tmp.firstChild;
            if (i === popIndex) next.classList.add('is-pop');
            var tile = btn.closest('.lvlup-unlock');
            if (tile) tile.classList.toggle('is-in-use', isInUse(item));
            var focused = document.activeElement === btn;
            btn.replaceWith(next);
            if (focused) next.focus({ preventScroll: true });
        });
    }

    function onAction(index) {
        var item = items[index];
        if (!item) return;
        if (isInUse(item)) unuseItem(index);
        else if (item.set) setItem(index);
        else useItem(index);
    }

    function failToast(result) {
        var toast = window.usertypoNotifications && window.usertypoNotifications.showToast;
        if (typeof toast === 'function') {
            toast(result === 'locked'
                ? 'Still unlocking. Try again in a moment.'
                : 'Could not change that here. You can do it in Settings.', 'info');
        }
    }

    function useItem(index) {
        var item = items[index];
        var api = window.usertypo_settingsApi;
        if (!item || !item.use || !api || typeof api.useUnlockedItem !== 'function') return;
        var result = 'unavailable';
        try { result = api.useUnlockedItem(item.use.kind, item.use.value); } catch (e) { console.error('[usertypo level-up] use failed', e); }
        if (result === 'ok') refreshUseButtons(index);
        else failToast(result);
    }

    function unuseItem(index) {
        var item = items[index];
        var api = window.usertypo_settingsApi;
        var t = item && useTarget(item);
        if (!t || !api || typeof api.unuseUnlockedItem !== 'function') return;
        var result = 'unavailable';
        try { result = api.unuseUnlockedItem(t.kind, t.value); } catch (e) { console.error('[usertypo level-up] unuse failed', e); }
        if (result === 'ok') refreshUseButtons(index);
        else failToast(result);
    }

    // Backgrounds: go straight to the image editor (opacity / zoom / position) in Settings.
    function setItem(index) {
        var item = items[index];
        if (!item || !item.set) return;
        var spec = { category: 'look-feel', subSetting: '', bgImage: item.set };
        try { sessionStorage.setItem('usertypo_settings_open', JSON.stringify(spec)); } catch (e) { /* ignore */ }
        forceClose();
        if (typeof window.navigateTo === 'function') window.navigateTo('/settings');
        else window.location.assign('/settings');
    }

    function badgeArt(id, size) {
        var b = window.usertypoBadges;
        return b && typeof b.renderOne === 'function' ? b.renderOne(id, { size: size, tip: false }) : '';
    }

    // A badge earned with this level-up (e.g. First 100 on reaching level 2).
    function badgeItem(id) {
        var defs = (window.usertypoBadges && window.usertypoBadges.DEFS) || {};
        var def = defs[id] || { name: 'Badge', description: '' };
        return {
            kind: 'badge',
            badge: id,
            label: 'New badge',
            name: def.name,
            about: def.description,
            where: 'Next to your name on your profile.',
            how: 'Nothing to do: badges show up on your profile automatically.',
        };
    }

    function previewHtml(item) {
        if (item.badge) return '<div class="lvlup-detail__badge">' + badgeArt(item.badge, 'lg') + '</div>';
        if (item.images) {
            return '<div class="lvlup-detail__thumbs' + (item.images.length === 1 ? ' is-single' : '') + '">' + item.images.map(function (img) {
                return '<figure><img src="' + esc(img.url) + '" alt="" decoding="async" /><figcaption>' + esc(img.name) + '</figcaption></figure>';
            }).join('') + '</div>';
        }
        if (item.fonts) {
            return '<div class="lvlup-detail__fonts">' + item.fonts.map(function (f) {
                if (typeof window.usertypoEnsureFontLoaded === 'function') window.usertypoEnsureFontLoaded(f);
                var fam = 'font-family:\'' + esc(f) + '\', monospace !important';
                return '<p><span>' + esc(f) + '</span><em style="' + fam + '">The quick brown fox jumps over the lazy dog</em></p>';
            }).join('') + '</div>';
        }
        return '';
    }

    function openDetail(index) {
        var item = items[index];
        if (!item || !root) return;
        var detail = root.querySelector('.lvlup__detail');
        var icon = iconHtml(item, 26);
        detail.innerHTML =
            '<div class="lvlup-detail__card glass-panel" role="document">'
            + '<button type="button" class="lvlup-detail__back" data-lvlup-back><span class="material-symbols-outlined" aria-hidden="true">arrow_back</span>Back</button>'
            + '<div class="lvlup-detail__head">' + icon
            + '<div><p class="lvlup-unlock__label">' + esc(item.label) + '</p><p class="lvlup-detail__title">'
            + esc(item.coins ? '+' + item.coins + ' coins' : item.name) + '</p></div></div>'
            + '<p class="lvlup-detail__about">' + esc(item.about) + '</p>'
            + previewHtml(item)
            + '<p class="lvlup-detail__h">Where to find it</p><p class="lvlup-detail__p">' + esc(item.where) + '</p>'
            + '<p class="lvlup-detail__h">How to use it</p><p class="lvlup-detail__p">' + esc(item.how) + '</p>'
            + '<div class="lvlup-detail__actions">'
            + useButtonHtml(item, index, 'lvlup-use--lg')
            + (item.open && !item.set ? '<button type="button" class="lvlup-detail__open" data-lvlup-open="' + index + '">Open in Settings<span class="material-symbols-outlined" aria-hidden="true">arrow_forward</span></button>' : '')
            + '</div>'
            + '</div>';
        detail.hidden = false;
        void detail.offsetWidth;
        detail.classList.add('is-open');
        root.classList.add('has-detail');
        var back = detail.querySelector('[data-lvlup-back]');
        if (back) back.focus({ preventScroll: true });
    }

    function closeDetail() {
        if (!root) return;
        var detail = root.querySelector('.lvlup__detail');
        detail.classList.remove('is-open');
        root.classList.remove('has-detail');
        nativeSetTimeout(function () { if (!detail.classList.contains('is-open')) detail.hidden = true; }, 200);
    }

    function openInSettings(index) {
        var item = items[index];
        if (!item || !item.open) return;
        try { sessionStorage.setItem('usertypo_settings_open', JSON.stringify(item.open)); } catch (e) { /* ignore */ }
        forceClose();
        if (typeof window.navigateTo === 'function') window.navigateTo('/settings');
        else window.location.assign('/settings');
    }

    // Window capture runs before any page key handler: nothing typed while the screen
    // is up reaches the test behind it.
    function onKey(e) {
        if (!root || root.hidden) return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        var key = e.key;
        if (key === 'Escape' && root.classList.contains('has-detail')) {
            e.preventDefault();
            e.stopImmediatePropagation();
            closeDetail();
            return;
        }
        // Let Enter/Space activate a focused unlock or detail button.
        var t = e.target;
        var onButton = t && t.closest && root.contains(t) && t.closest('button');
        if (onButton && (key === ' ' || (key === 'Enter' && !closable))) {
            e.stopImmediatePropagation();
            return;
        }
        e.preventDefault();
        e.stopImmediatePropagation();
        if ((key === 'Enter' || key === 'Tab') && closable && !e.repeat) close();
    }

    function countUp(el, to) {
        var start = null;
        var last = null;
        var dur = 900;
        function frame(now) {
            if (!root || root.hidden) return;
            if (start == null) start = now;
            if (last != null && now - last > 100) start += now - last - 16; // skip paint stalls
            last = now;
            var t = Math.min(1, (now - start) / dur);
            el.textContent = '+' + Math.round(to * (1 - Math.pow(1 - t, 3)));
            if (t < 1) requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
    }

    // One pill per thing you can use: each font and each background gets its own,
    // with a Use button. The details (about / where / how) come from the group.
    function expandUnlock(u) {
        if (u.kind === 'font' && u.fonts && u.fonts.length) {
            return u.fonts.map(function (f) {
                return Object.assign({}, u, {
                    label: 'New font', name: f, fonts: [f], fontSample: f,
                    use: { kind: 'font', value: f },
                });
            });
        }
        if (u.kind === 'bgImage' && u.images && u.images.length) {
            return u.images.map(function (img) {
                return Object.assign({}, u, {
                    label: 'Background', name: img.name, images: [img], thumb: img.url,
                    set: { id: 'default:' + (img.id || String(img.name).toLowerCase()), url: img.url },
                });
            });
        }
        if (u.kind === 'soundPack') return [Object.assign({}, u, { use: { kind: 'soundPack', value: u.name } })];
        return [u];
    }

    function buildItems(before, newLevel, coinsOverride) {
        var api = window.usertypoUnlocks;
        var groups = api && typeof api.rewardsForLevels === 'function' ? api.rewardsForLevels(before, newLevel) : [];
        var list = [];
        var configCoins = 0;
        groups.forEach(function (g) {
            (g.rewards.unlocks || []).forEach(function (u) { expandUnlock(u).forEach(function (x) { list.push(x); }); });
            configCoins += g.rewards.coins || 0;
        });
        var coins = coinsOverride != null ? Math.max(0, Math.floor(Number(coinsOverride) || 0)) : configCoins;
        if (coins > 0) {
            var info = (api && api.COIN_INFO) || {};
            list.push({
                coins: coins,
                label: info.label || 'Coins',
                about: info.about || '',
                where: info.where || '',
                how: info.how || '',
            });
        }
        list.forEach(function (u) {
            (u.fonts || []).forEach(function (f) {
                if (typeof window.usertypoEnsureFontLoaded === 'function') window.usertypoEnsureFontLoaded(f);
            });
        });
        return list;
    }

    // Draw the unlock pills and reveal them one by one, starting after `delay` ms.
    function renderTiles(el, delay) {
        el.querySelector('.lvlup__unlocks').innerHTML = items.map(tileHtml).join('');
        // A one-of-a-kind unlock (sound pack, coins) gets its own centred row; two fonts or
        // two backgrounds share one.
        var kindCount = {};
        items.forEach(function (it) { var k = it.coins ? 'coins' : (it.label || it.kind || ''); kindCount[k] = (kindCount[k] || 0) + 1; });
        el.querySelectorAll('.lvlup-unlock').forEach(function (tile, i) {
            var it = items[i];
            tile.classList.toggle('is-solo', kindCount[it.coins ? 'coins' : (it.label || it.kind || '')] % 2 === 1);
            later(function () {
                tile.classList.add('is-in');
                var coinEl = tile.querySelector('.lvlup-coins');
                if (coinEl) countUp(coinEl, Number(coinEl.getAttribute('data-coins')) || 0);
            }, delay + i * STEP_MS);
        });
        el.classList.toggle('has-unlocks', items.length > 0);
    }

    function show(opts) {
        var o = opts || {};
        var newLevel = Math.max(1, Math.floor(Number(o.newLevel) || 1));
        var before = Math.max(1, Math.floor(Number(o.levelBefore) || newLevel - 1));
        var el = ensureRoot();
        clearTimers();
        items = buildItems(before, newLevel, o.coins);
        var token = ++showToken;
        pendingAward = null;

        el.querySelector('#level-up-number').textContent = String(newLevel);
        el.querySelector('#level-up-title').textContent = o.title || '';
        el.querySelector('.lvlup__unlocks').innerHTML = '';
        el.classList.toggle('has-unlocks', items.length > 0);
        var detail = el.querySelector('.lvlup__detail');
        detail.hidden = true;
        detail.classList.remove('is-open');

        closable = false;
        el.classList.remove('is-closable', 'is-open', 'has-detail');
        el.hidden = false;
        openedAt = Date.now();
        window.addEventListener('keydown', onKey, true);
        void el.offsetWidth;
        el.classList.add('is-open');

        // Reaching level 2 can earn the First 100 / First 1K badge: claim it here and show
        // it as a pill (before the coins), instead of a separate popup after this screen.
        var badges = window.usertypoBadges;
        if (before < 2 && newLevel >= 2 && badges && typeof badges.claimForLevelUp === 'function') {
            var shown = false;
            var showTiles = function (ids) {
                if (shown || token !== showToken || !root || root.hidden) return;
                shown = true;
                var at = items.length && items[items.length - 1].coins ? items.length - 1 : items.length;
                (ids || []).forEach(function (id, k) { items.splice(at + k, 0, badgeItem(id)); });
                renderTiles(el, Math.max(0, FIRST_UNLOCK_MS - (Date.now() - openedAt)));
            };
            badges.claimForLevelUp().then(function (ids) {
                var open = token === showToken && root && !root.hidden;
                if (!shown && open) return showTiles(ids);
                if (!ids || !ids.length) return;
                // Too late for this screen: the usual popup, now or once the screen closes.
                if (open) pendingAward = ids;
                else badges.openAward(ids);
            }, function () { showTiles([]); });
            later(function () { showTiles([]); }, BADGE_WAIT_MS);
        } else {
            renderTiles(el, FIRST_UNLOCK_MS);
        }

        later(function () {
            closable = true;
            el.classList.add('is-closable');
        }, MIN_MS);
    }

    function forceClose() {
        if (!root || root.hidden) return;
        clearTimers();
        closable = false;
        window.removeEventListener('keydown', onKey, true);
        root.classList.remove('is-open', 'has-detail');
        nativeSetTimeout(function () {
            if (!root) return;
            root.hidden = true;
            root.classList.remove('is-closable');
            try { window.dispatchEvent(new CustomEvent('usertypo:level-up-closed')); } catch (e) { /* ignore */ }
            var late = pendingAward;
            pendingAward = null;
            if (late && window.usertypoBadges && typeof window.usertypoBadges.openAward === 'function') {
                window.usertypoBadges.openAward(late);
            }
        }, 300);
    }

    function close() {
        if (!root || root.hidden || !closable) return;
        if (Date.now() - openedAt < MIN_MS) return;
        forceClose();
    }

    window.usertypoLevelUp = {
        show: show,
        close: close,
        isOpen: function () { return !!(root && !root.hidden); },
        MIN_MS: MIN_MS,
    };
})();
