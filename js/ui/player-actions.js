/**
 * The three round player buttons (friend, block, follow) used on Community tiles and
 * in the profile box, plus follower counts.
 *
 *   usertypoPlayerActions.html(state)        → markup for the buttons
 *   usertypoPlayerActions.bind(host, state, opts) → wires clicks inside host (state is updated in place)
 *   usertypoPlayerActions.followers(ids)     → Promise<{ [userId]: count }> (public, no Supabase)
 *   usertypoPlayerActions.followingSet()     → Promise<Set> of ids you follow (chat socket)
 *
 * state: { userId, name, self, friend: 'none'|'friends'|'out'|'in', requestId, blocked, following }
 * Unfriend and block ask for a second click to confirm.
 * Fires window event 'usertypo:player-relation' { userId, state } after every change.
 */
(function () {
    var ARM_MS = 3000;
    var followingPromise = null;
    var followingIds = null;
    var countCache = {}; // userId -> { n, at }
    var COUNT_TTL_MS = 60000;

    function esc(value) {
        if (window.usertypoEscape && typeof window.usertypoEscape.html === 'function') {
            return window.usertypoEscape.html(value);
        }
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function toast(message, icon) {
        if (window.usertypoNotifications && typeof window.usertypoNotifications.showToast === 'function') {
            window.usertypoNotifications.showToast(message, icon || 'info');
        }
    }

    function signedIn() {
        var auth = window.usertypoAuth && window.usertypoAuth.getState ? window.usertypoAuth.getState() : null;
        return !!(auth && auth.isSignedIn);
    }

    // ── what each button shows for a state ──
    function friendSpec(s) {
        if (s.blocked) return { icon: 'person_add', label: 'Unblock to add as a friend', disabled: true };
        if (s.friend === 'friends') return { icon: 'person_remove', label: 'Unfriend', danger: true, confirm: 'Click again to unfriend' };
        if (s.friend === 'out') return { icon: 'person_cancel', label: 'Cancel friend request', on: true };
        if (s.friend === 'in') return { icon: 'person_add', label: 'Accept friend request', on: true, pulse: true };
        return { icon: 'person_add', label: 'Add friend' };
    }

    function blockSpec(s) {
        if (s.blocked) return { icon: 'lock_open_right', label: 'Unblock', on: true };
        if (s.friend === 'friends') return { icon: 'block', label: 'Unfriend first to block', disabled: true };
        return { icon: 'block', label: 'Block', danger: true, confirm: 'Click again to block' };
    }

    function followSpec(s) {
        if (s.blocked) return { icon: 'bookmark_add', label: 'Unblock to follow', disabled: true };
        if (s.following) return { icon: 'bookmark_remove', label: 'Unfollow', on: true };
        return { icon: 'bookmark_add', label: 'Follow' };
    }

    var SPECS = { friend: friendSpec, block: blockSpec, follow: followSpec };

    function buttonHtml(action, spec) {
        var cls = 'player-action-btn' +
            (spec.on ? ' is-on' : '') +
            (spec.danger ? ' is-danger' : '') +
            (spec.pulse ? ' is-pulse' : '');
        return '<button type="button" class="' + cls + '" data-player-action="' + action + '"' +
            (spec.disabled ? ' disabled aria-disabled="true"' : '') +
            ' title="' + esc(spec.label) + '" aria-label="' + esc(spec.label) + '">' +
            '<span class="material-symbols-outlined" aria-hidden="true">' + spec.icon + '</span></button>';
    }

    function html(state) {
        var s = state || {};
        return '<div class="player-actions' + (s.self ? ' is-self' : '') + '">' +
            buttonHtml('friend', friendSpec(s)) +
            buttonHtml('block', blockSpec(s)) +
            buttonHtml('follow', followSpec(s)) +
            '</div>';
    }

    function refresh(host, state) {
        var wrap = host.querySelector('.player-actions');
        if (!wrap) return;
        ['friend', 'block', 'follow'].forEach(function (action) {
            var old = wrap.querySelector('[data-player-action="' + action + '"]');
            if (!old) return;
            var tmp = document.createElement('div');
            tmp.innerHTML = buttonHtml(action, SPECS[action](state));
            old.replaceWith(tmp.firstChild);
        });
    }

    function announce(state) {
        try {
            window.dispatchEvent(new CustomEvent('usertypo:player-relation', {
                detail: { userId: state.userId, state: Object.assign({}, state) },
            }));
        } catch (_) { /* old browsers */ }
    }

    function friendError(err, fallback) {
        var friends = window.usertypoFriends;
        var mapped = friends && friends.mapRpcError ? friends.mapRpcError(err) : null;
        return (mapped && mapped.message) || (err && err.message) || fallback;
    }

    var FOLLOW_ERRORS = {
        blocked: "You can't follow this player.",
        follow_limit: 'You are following the maximum number of players.',
        rate_limited: 'Slow down a little and try again.',
        not_connected: 'Not connected right now. Try again in a moment.',
        timeout: 'Not connected right now. Try again in a moment.',
    };

    // Request id for a pending request with this player (the profile box doesn't carry it).
    async function findRequestId(userId, dir) {
        var dash = await window.usertypoFriends.loadDashboard();
        var list = dir === 'in' ? dash.incoming : dash.outgoing;
        var hit = (list || []).find(function (r) { return r && r.user_id === userId; });
        return hit ? hit.request_id : null;
    }

    async function runAction(action, state) {
        var friends = window.usertypoFriends;
        var name = state.name || 'this player';
        if (action === 'follow') {
            var chat = window.usertypoChat;
            if (!chat || typeof chat.follow !== 'function') throw new Error('not_connected');
            var on = !state.following;
            var res = await chat.follow(state.userId, on);
            if (!res || !res.ok) throw Object.assign(new Error((res && res.error) || 'failed'), { follow: true });
            state.following = on;
            if (followingIds) { if (on) followingIds.add(state.userId); else followingIds.delete(state.userId); }
            var c = countCache[state.userId];
            if (c) c.n = Math.max(0, c.n + (on ? 1 : -1));
            toast(on ? 'Following ' + name : 'Unfollowed ' + name, on ? 'bookmark_added' : 'bookmark_remove');
            return;
        }
        if (!friends) throw new Error('Friends unavailable');
        if (action === 'block') {
            if (state.blocked) {
                await friends.unblockUser(state.userId);
                state.blocked = false;
                toast('Unblocked ' + name, 'lock_open_right');
            } else {
                await friends.blockUser(state.userId); // also drops follows both ways
                state.blocked = true;
                state.friend = 'none';
                state.requestId = null;
                if (state.following) {
                    state.following = false;
                    if (followingIds) followingIds.delete(state.userId);
                }
                toast('Blocked ' + name, 'block');
            }
            return;
        }
        // friend button
        if (state.friend === 'friends') {
            await friends.removeFriend(state.userId);
            state.friend = 'none';
            toast('Removed ' + name + ' from friends', 'person_remove');
        } else if (state.friend === 'out') {
            var outId = state.requestId || await findRequestId(state.userId, 'out');
            if (outId) await friends.cancelRequest(outId);
            state.friend = 'none';
            state.requestId = null;
            toast('Friend request cancelled', 'person_cancel');
        } else if (state.friend === 'in') {
            var inId = state.requestId || await findRequestId(state.userId, 'in');
            if (inId) await friends.acceptRequest(inId, state.userId);
            else await friends.sendRequest(state.userId); // accepts their pending request
            state.friend = 'friends';
            state.requestId = null;
            toast('You and ' + name + ' are now friends', 'group');
        } else {
            var sent = await friends.sendRequest(state.userId);
            state.friend = 'out';
            state.requestId = (sent && sent.requestId) || null;
            toast('Friend request sent to ' + name, 'person_add');
        }
        if (window.usertypoPublicProfile && typeof window.usertypoPublicProfile.invalidate === 'function') {
            window.usertypoPublicProfile.invalidate(state.userId);
        }
    }

    /**
     * Wire the buttons inside host. opts.onChange(state) runs after a change.
     * Returns an unbind function.
     */
    function bind(host, state, opts) {
        var o = opts || {};
        var busy = false;
        var armed = null;
        var armTimer = null;

        function disarm() {
            clearTimeout(armTimer);
            if (armed) {
                armed.classList.remove('is-armed');
                var spec = SPECS[armed.dataset.playerAction](state);
                armed.title = spec.label;
                armed.setAttribute('aria-label', spec.label);
            }
            armed = null;
        }

        async function onClick(event) {
            var btn = event.target.closest('[data-player-action]');
            if (!btn || !host.contains(btn)) return;
            event.preventDefault();
            event.stopPropagation();
            if (btn.disabled || busy) return;
            if (!signedIn()) {
                toast('Sign in to add, block or follow players', 'login');
                return;
            }
            var action = btn.dataset.playerAction;
            var spec = SPECS[action](state);
            if (spec.confirm && armed !== btn) {
                disarm();
                armed = btn;
                btn.classList.add('is-armed');
                btn.title = spec.confirm;
                btn.setAttribute('aria-label', spec.confirm);
                armTimer = setTimeout(disarm, ARM_MS);
                return;
            }
            disarm();
            busy = true;
            btn.classList.add('is-busy');
            try {
                await runAction(action, state);
                refresh(host, state);
                announce(state);
                if (typeof o.onChange === 'function') o.onChange(state);
            } catch (err) {
                var code = err && (err.code || err.message);
                var msg = action === 'follow'
                    ? (FOLLOW_ERRORS[code] || 'Could not update follow.')
                    : friendError(err, 'Something went wrong. Try again.');
                toast(msg, 'error');
                btn.classList.remove('is-busy');
            } finally {
                busy = false;
            }
        }

        host.addEventListener('click', onClick);
        return function unbind() {
            disarm();
            host.removeEventListener('click', onClick);
        };
    }

    /** Ids you follow, loaded once per page load over the chat socket (no Supabase). */
    function followingSet() {
        if (!signedIn() || !window.usertypoChat || typeof window.usertypoChat.following !== 'function') {
            return Promise.resolve(new Set());
        }
        if (followingIds) return Promise.resolve(followingIds);
        if (!followingPromise) {
            followingPromise = window.usertypoChat.following().then(function (ids) {
                followingIds = new Set(ids || []);
                return followingIds;
            }).catch(function () {
                followingPromise = null;
                return new Set();
            });
        }
        return followingPromise;
    }

    function notifyBase() {
        var cfg = (window.USERTYPO_CONFIG && window.USERTYPO_CONFIG.notifications) || {};
        return String(cfg.url || '').replace(/\/+$/, '');
    }

    /** Follower counts for up to 60 players: { userId: n }. Cached for a minute. */
    async function followers(ids) {
        var now = Date.now();
        var out = {};
        var missing = [];
        (ids || []).forEach(function (id) {
            if (!id) return;
            var c = countCache[id];
            if (c && now - c.at < COUNT_TTL_MS) out[id] = c.n;
            else if (missing.indexOf(id) === -1) missing.push(id);
        });
        var base = notifyBase();
        if (!missing.length || !base) return out;
        for (var i = 0; i < missing.length; i += 60) {
            var chunk = missing.slice(i, i + 60);
            try {
                var res = await fetch(base + '/follows/counts?ids=' + encodeURIComponent(chunk.join(',')));
                if (!res.ok) continue;
                var data = await res.json();
                var counts = (data && data.counts) || {};
                chunk.forEach(function (id) {
                    var n = Math.max(0, Number(counts[id]) || 0);
                    countCache[id] = { n: n, at: now };
                    out[id] = n;
                });
            } catch (_) { /* counts are optional */ }
        }
        return out;
    }

    function formatCount(n) {
        var v = Math.max(0, Number(n) || 0);
        if (v < 1000) return String(v);
        if (v < 1e6) return (Math.round(v / 100) / 10).toString().replace(/\.0$/, '') + 'K';
        return (Math.round(v / 1e5) / 10).toString().replace(/\.0$/, '') + 'M';
    }

    /** "1 follower" / "1.2K followers" */
    function followersLabel(n) {
        return formatCount(n) + (Number(n) === 1 ? ' follower' : ' followers');
    }

    // Keep the cached set in step with follow changes from other tabs.
    if (window.usertypoChat && typeof window.usertypoChat.on === 'function') {
        window.usertypoChat.on('follow.changed', function (p) {
            if (!p || !p.peerId || !followingIds) return;
            if (p.following) followingIds.add(p.peerId); else followingIds.delete(p.peerId);
        });
    }

    window.usertypoPlayerActions = {
        html: html,
        bind: bind,
        refresh: refresh,
        followingSet: followingSet,
        followers: followers,
        formatCount: formatCount,
        followersLabel: followersLabel,
    };
})();
