/**
 * Room dock — window.usertypoRoomDock
 *
 * Lets a custom room keep running while the user browses the rest of the site.
 * When the user leaves /room from the lobby or results screen, the router hands the
 * room's live DOM (and its page <style>) to this module instead of tearing it down.
 * The room is shown, scaled down, in a mini window in the bottom-right corner. Clicking
 * it navigates back to /room, and the router moves the same DOM back into the page.
 *
 * Room markup shares a few ids with home / dual (#caret, #test-view, ...). While the
 * room is docked those ids are renamed (and the room's page CSS rewritten to match), so
 * the page underneath never picks up the room's elements, and the room's CSS never
 * styles that page.
 *
 * The room controller (js/pages/room-race.js) registers itself with attach(); the
 * router (js/router.js) calls canMinimize / minimize / restore / dispose.
 */
(function () {
    'use strict';

    var SHARED_IDS = [
        'app-views', 'caret', 'test-view', 'stats-view',
        'stats-capture-area', 'stats-action-buttons', 'screenshot-btn',
    ];
    var ID_PREFIX = 'room-dock--';
    var DOCK_WIDTH = 320;
    var SHARED_ID_RE = new RegExp('#(' + SHARED_IDS.join('|').replace(/-/g, '\\-') + ')(?![\\w-])', 'g');

    var controller = null;   // room controller API (see room-race.js attach call)
    var pageCleanup = null;  // the room page's __spaPageCleanup
    var active = false;
    var nodes = [];
    var styleEl = null;
    var styleText = '';
    var roomUrl = '';
    var stageW = 0;
    var stageH = 0;
    var leaveArmTimer = 0;

    var dockEl = null;
    var stageEl = null;
    var leaveBtn = null;

    function ensureDom() {
        if (dockEl) return;
        dockEl = document.createElement('div');
        dockEl.id = 'room-dock';
        dockEl.className = 'room-dock';
        dockEl.hidden = true;
        dockEl.innerHTML =
            '<div class="room-dock__frame">' +
                '<div class="room-dock__viewport"><div class="room-dock__stage"></div></div>' +
                '<button type="button" class="room-dock__hit" aria-label="Return to room" title="Return to room"></button>' +
                // Top-right controls, shown on hover. Inline SVGs: the icon font is a subset.
                '<div class="room-dock__controls">' +
                    '<button type="button" class="room-dock__btn room-dock__max" aria-label="Maximize room" title="Maximize">' +
                        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
                            '<path d="M14 4h6v6"/><path d="M20 4l-7 7"/><path d="M10 20H4v-6"/><path d="M4 20l7-7"/></svg>' +
                    '</button>' +
                    '<button type="button" class="room-dock__btn room-dock__leave" aria-label="Leave room" title="Leave room">' +
                        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true" focusable="false">' +
                            '<path d="M6 6l12 12"/><path d="M18 6L6 18"/></svg>' +
                        '<span class="room-dock__leave-label">Leave?</span>' +
                    '</button>' +
                '</div>' +
            '</div>';
        document.body.appendChild(dockEl);
        stageEl = dockEl.querySelector('.room-dock__stage');
        leaveBtn = dockEl.querySelector('.room-dock__leave');

        // The scaled room is a picture: keep keyboard focus out of it. The router clears every
        // [inert] on navigation, so put it back while docked.
        stageEl.inert = true;
        if (typeof MutationObserver === 'function') {
            new MutationObserver(function () {
                if (!stageEl.inert) stageEl.inert = true;
            }).observe(stageEl, { attributes: true, attributeFilter: ['inert'] });
        }

        dockEl.querySelector('.room-dock__hit').addEventListener('click', function () { expand(); });
        dockEl.querySelector('.room-dock__max').addEventListener('click', function (event) {
            event.stopPropagation();
            expand();
        });
        leaveBtn.addEventListener('click', function (event) {
            event.stopPropagation();
            // Two clicks: the first arms the button, the second leaves.
            if (!leaveBtn.classList.contains('is-armed')) {
                leaveBtn.classList.add('is-armed');
                clearTimeout(leaveArmTimer);
                leaveArmTimer = setTimeout(function () { leaveBtn.classList.remove('is-armed'); }, 3000);
                return;
            }
            clearTimeout(leaveArmTimer);
            leaveBtn.classList.remove('is-armed');
            leave();
        });
        window.addEventListener('resize', function () { if (active) layout(); });
    }

    function layout() {
        if (!dockEl || !stageW || !stageH) return;
        var width = Math.round(Math.min(DOCK_WIDTH, Math.max(200, window.innerWidth * 0.3)));
        var scale = width / stageW;
        var height = Math.round(stageH * scale);
        // On <html> so the toast stack / back-to-top rules (css/global.css) can use them too.
        var rootStyle = document.documentElement.style;
        rootStyle.setProperty('--room-dock-w', Math.round(width) + 'px');
        rootStyle.setProperty('--room-dock-h', height + 'px');
        rootStyle.setProperty('--room-dock-total-h', height + 'px');
        stageEl.style.width = stageW + 'px';
        stageEl.style.height = stageH + 'px';
        stageEl.style.transform = 'scale(' + scale + ')';
    }

    function renameIds(root, toDocked) {
        SHARED_IDS.forEach(function (id) {
            var el = toDocked
                ? root.querySelector('[id="' + id + '"]')
                : root.querySelector('[id="' + ID_PREFIX + id + '"]');
            if (!el) return;
            if (toDocked) {
                el.id = ID_PREFIX + id;
                el.setAttribute('data-dock-id', id);
            } else {
                el.id = id;
                el.removeAttribute('data-dock-id');
            }
        });
    }

    function syncTitle() {
        if (!dockEl) return;
        var name = controller && typeof controller.getRoomName === 'function' ? controller.getRoomName() : '';
        var hit = dockEl.querySelector('.room-dock__hit');
        if (hit) hit.setAttribute('aria-label', 'Return to ' + (name || 'the room'));
    }

    /** Room controller registers here on init. */
    function attach(api, cleanup) {
        controller = api || null;
        pageCleanup = typeof cleanup === 'function' ? cleanup : null;
    }

    function detach(api) {
        if (api && controller && api !== controller) return;
        controller = null;
        pageCleanup = null;
    }

    function canMinimize() {
        return !active && !!controller && typeof controller.isMinimizable === 'function' && controller.isMinimizable();
    }

    /**
     * Router: move the room out of the page container into the dock.
     * opts: { container, styleEl, url }
     */
    function minimize(opts) {
        if (!canMinimize() || !opts || !opts.container) return false;
        ensureDom();
        var container = opts.container;
        var rect = container.getBoundingClientRect();
        // What is on screen now. The results view can be taller than the window (it
        // scrolls), so cap the height at the visible part.
        var visibleH = window.innerHeight - Math.max(0, rect.top);
        stageW = Math.max(320, Math.round(rect.width || window.innerWidth));
        stageH = Math.max(240, Math.round(Math.min(rect.height || visibleH, visibleH)));
        roomUrl = opts.url || '/room';

        try { controller.setMinimized(true); } catch (e) { console.warn('[room-dock] setMinimized', e); }

        nodes = Array.prototype.slice.call(container.childNodes);
        stageEl.replaceChildren.apply(stageEl, nodes);
        renameIds(stageEl, true);

        styleEl = opts.styleEl || null;
        if (styleEl) {
            styleText = styleEl.innerHTML;
            styleEl.innerHTML = styleText.replace(SHARED_ID_RE, function (_, id) { return '#' + ID_PREFIX + id; });
            styleEl.setAttribute('data-room-dock', '1');
        }

        // The router must not run the room's cleanup (that leaves the match). Keep it for
        // when the room is back on /room.
        if (typeof window.__spaPageCleanup === 'function') pageCleanup = window.__spaPageCleanup;
        window.__spaPageCleanup = null;
        window.__spaPageInit = null;

        active = true;
        syncTitle();
        layout();
        dockEl.hidden = false;
        document.body.classList.add('room-docked');
        requestAnimationFrame(function () { if (active) dockEl.classList.add('is-visible'); });
        return true;
    }

    /** True when a /room URL with this search string means the docked room. */
    function matchesSearch(search) {
        if (!active) return false;
        var next = new URLSearchParams(search || '');
        var current = new URLSearchParams((roomUrl.split('?')[1]) || '');
        var nextCode = next.get('code');
        var nextRoom = next.get('room') || next.get('t');
        if (!nextCode && !nextRoom) return true;
        if (next.get('t') && current.get('t') && next.get('t') !== current.get('t')) return false;
        if (nextCode && current.get('code') && nextCode !== current.get('code')) return false;
        if (nextRoom && current.get('room') && nextRoom !== current.get('room')) return false;
        if (nextCode && !current.get('code') && !nextRoom) {
            var code = controller && typeof controller.getRoomCode === 'function' ? controller.getRoomCode() : '';
            return !!code && String(code) === String(nextCode);
        }
        return true;
    }

    function hideDock() {
        active = false;
        document.body.classList.remove('room-docked');
        if (dockEl) {
            dockEl.classList.remove('is-visible');
            dockEl.hidden = true;
        }
        if (leaveBtn) leaveBtn.classList.remove('is-armed');
    }

    /**
     * Router: put the docked room back into the page container.
     * Returns the room's page style element so the router owns it again.
     */
    function restore(opts) {
        if (!active || !opts || !opts.container) return null;
        var container = opts.container;
        renameIds(stageEl, false);
        container.replaceChildren.apply(container, Array.prototype.slice.call(stageEl.childNodes));
        nodes = [];
        var restoredStyle = styleEl;
        if (styleEl) {
            styleEl.innerHTML = styleText;
            styleEl.removeAttribute('data-room-dock');
        }
        styleEl = null;
        styleText = '';
        window.__spaPageCleanup = pageCleanup;
        hideDock();
        return restoredStyle;
    }

    /** Router: route chrome for /room is applied — let the room re-apply its own shell state. */
    function completeRestore() {
        try { controller && controller.setMinimized(false); } catch (e) { console.warn('[room-dock] restore', e); }
    }

    /** Leave the docked room for good (room closed, kicked, left, or another room opened). */
    function dispose() {
        if (!active) return;
        // Controller cleanup only: the room page's own cleanup also unlocks page scroll,
        // which belongs to whatever page is open now. While minimized, the controller's
        // cleanup leaves the shell (header, scrollbar) alone.
        var api = controller;
        hideDock();
        if (stageEl) stageEl.replaceChildren();
        nodes = [];
        if (styleEl) styleEl.remove();
        styleEl = null;
        styleText = '';
        controller = null;
        pageCleanup = null;
        if (api && typeof api.cleanup === 'function') {
            try { api.cleanup(); } catch (e) { console.warn('[room-dock] cleanup', e); }
        }
    }

    function leave() {
        if (!active) return;
        var api = controller;
        if (api && typeof api.leave === 'function') {
            // leave() marks the leave as intentional; dispose then tears the room down.
            Promise.resolve(api.leave()).catch(function () { /* ignore */ });
        }
        dispose();
    }

    /** Go back to the full room view (mini window click, or a match starting). */
    function expand() {
        if (!active) return;
        if (typeof window.navigateTo === 'function') window.navigateTo(roomUrl || '/room');
    }

    window.usertypoRoomDock = {
        attach: attach,
        detach: detach,
        canMinimize: canMinimize,
        minimize: minimize,
        restore: restore,
        completeRestore: completeRestore,
        dispose: dispose,
        expand: expand,
        leave: leave,
        matchesSearch: matchesSearch,
        /** Route of the docked page ('/room' or '/tournament'). */
        getPath: function () { return String(roomUrl || '/room').split('?')[0] || '/room'; },
        syncTitle: syncTitle,
        isActive: function () { return active; },
        getUrl: function () { return roomUrl; },
    };
})();
