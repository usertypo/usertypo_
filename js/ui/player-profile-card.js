/**
 * Mid-page player profile box (userstats hero layout, menu-bubble glass).
 * Opens on .player-level-avatar[data-user-id] click. No page dim/blur.
 * Public API: window.usertypoPlayerProfileCard
 */
(function () {
    var openUserId = null;
    var sending = false;
    var blocking = false;

    function $(id) {
        return document.getElementById(id);
    }

    function formatAccuracy(value) {
        if (window.usertypoSessions && window.usertypoSessions.formatAccuracy) {
            return window.usertypoSessions.formatAccuracy(value);
        }
        if (value == null || !isFinite(Number(value))) return '—';
        var n = Number(value);
        return (n % 1 === 0 ? String(n) : n.toFixed(1)) + '%';
    }

    function formatCompact(value) {
        if (window.usertypoSessions && window.usertypoSessions.formatCompactNumber) {
            return window.usertypoSessions.formatCompactNumber(value);
        }
        return String(value || 0);
    }

    function formatDuration(seconds) {
        if (window.usertypoSessions && window.usertypoSessions.formatDurationShort) {
            return window.usertypoSessions.formatDurationShort(seconds);
        }
        return String(seconds || 0) + 's';
    }

    function ensureDom() {
        return !!($('player-profile-overlay') && $('player-profile-box'));
    }

    function setOpen(isOpen) {
        var overlay = $('player-profile-overlay');
        var box = $('player-profile-box');
        if (!overlay || !box) return;
        if (isOpen) {
            overlay.classList.remove('pointer-events-none', 'opacity-0');
            overlay.classList.add('pointer-events-auto', 'opacity-100');
            box.classList.remove('scale-95', 'opacity-0');
            box.classList.add('scale-100', 'opacity-100');
            overlay.setAttribute('aria-hidden', 'false');
            try { box.scrollTop = 0; } catch (_) { /* ignore */ }
            try { overlay.scrollTop = 0; } catch (_) { /* ignore */ }
        } else {
            overlay.classList.add('pointer-events-none', 'opacity-0');
            overlay.classList.remove('pointer-events-auto', 'opacity-100');
            box.classList.add('scale-95', 'opacity-0');
            box.classList.remove('scale-100', 'opacity-100');
            overlay.setAttribute('aria-hidden', 'true');
            openUserId = null;
            sending = false;
            blocking = false;
        }
    }

    function fillBest(mode, amount, best) {
        var card = document.querySelector(
            '#player-profile-box [data-ppc-best="' + mode + ':' + amount + '"]'
        );
        if (!card) return;
        var wpmEl = card.querySelector('[data-ppc-wpm]');
        var accEl = card.querySelector('[data-ppc-acc]');
        if (!best) {
            if (wpmEl) wpmEl.textContent = '—';
            if (accEl) accEl.textContent = '—';
            return;
        }
        if (wpmEl) wpmEl.textContent = String(Math.round(best.wpm));
        if (accEl) accEl.textContent = formatAccuracy(best.accuracy);
    }

    var unbindActions = null;
    var joinedFormat = (function () {
        try { return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); }
        catch (_) { return null; }
    })();

    function setJoined(iso) {
        var el = $('ppc-joined');
        if (!el) return;
        var d = iso ? new Date(iso) : null;
        if (!d || isNaN(d.getTime())) { el.hidden = true; el.textContent = ''; return; }
        el.textContent = 'Joined ' + (joinedFormat ? joinedFormat.format(d) : d.toDateString());
        el.hidden = false;
    }

    // Online / away / offline dot on the avatar, friends only (live presence is friends-only).
    function setPresenceDot(card) {
        var host = $('ppc-avatar-host');
        if (!host) return;
        var old = host.querySelector('.ppc-presence');
        if (old) old.remove();
        var chat = window.usertypoChat;
        if (!card || card.relationship !== 'friends' || !chat || typeof chat.isPresenceLive !== 'function' || !chat.isPresenceLive()) return;
        var state = chat.presenceOf(card.userId, false);
        if (!state) return;
        var dot = document.createElement('span');
        dot.className = 'ppc-presence' + (state === 'away' ? ' presence-away-dot' : state === 'online' ? ' is-online' : ' is-offline');
        var label = state === 'away' ? 'Away' : state === 'online' ? 'Online' : 'Offline';
        dot.title = label;
        dot.setAttribute('role', 'img');
        dot.setAttribute('aria-label', label);
        host.appendChild(dot);
    }

    function relationState(card) {
        var rel = card.relationship;
        return {
            userId: card.userId,
            name: card.username,
            self: false,
            friend: rel === 'friends' ? 'friends' : rel === 'pending_sent' ? 'out' : rel === 'pending_received' ? 'in' : 'none',
            requestId: null,
            blocked: !!card.iBlocked,
            following: false,
        };
    }

    function setFollowersText(n) {
        var el = $('ppc-followers');
        if (!el) return;
        var PA = window.usertypoPlayerActions;
        if (n == null || !PA) { el.hidden = true; return; }
        el.dataset.count = String(n);
        el.innerHTML = '<strong>' + PA.formatCount(n) + '</strong>' + (Number(n) === 1 ? ' follower' : ' followers');
        el.hidden = false;
    }

    function fillFollowers(card) {
        var PA = window.usertypoPlayerActions;
        setFollowersText(null);
        if (!PA || !card || !card.userId) return;
        var id = card.userId;
        PA.followers([id]).then(function (counts) {
            if (openUserId === id) setFollowersText(counts[id]);
        });
    }

    // Round friend / block / follow buttons, same as the Community tiles (player-actions.js).
    function setFriendSlot(card) {
        var slot = $('ppc-friend-slot');
        if (!slot) return;
        if (typeof unbindActions === 'function') unbindActions();
        unbindActions = null;
        slot.innerHTML = '';
        var PA = window.usertypoPlayerActions;
        if (!PA || !card || card.isSelf || card.relationship === 'self') return;

        var state = relationState(card);
        var host = document.createElement('div');
        host.className = 'mt-5 w-full flex justify-center';
        host.innerHTML = PA.html(state);
        slot.appendChild(host);
        var wasFollowing = false;
        unbindActions = PA.bind(host, state, {
            onChange: function (st) {
                if (st.following !== wasFollowing) {
                    var el = $('ppc-followers');
                    var n = el && el.dataset.count != null ? Number(el.dataset.count) : null;
                    if (n != null) setFollowersText(Math.max(0, n + (st.following ? 1 : -1)));
                }
                wasFollowing = st.following;
            },
        });
        PA.followingSet().then(function (set) {
            if (openUserId !== card.userId || !set.has(card.userId) || state.following) return;
            state.following = true;
            wasFollowing = true;
            PA.refresh(host, state);
        });
    }

    function fillCard(card) {
        var nameEl = $('ppc-username');
        var publicIdEl = $('ppc-public-id');
        var titleEl = $('ppc-level-title');
        var xpEl = $('ppc-xp-progress');
        var streakEl = $('ppc-streak');
        var avatarHost = $('ppc-avatar-host');
        var testsEl = $('ppc-stat-tests');
        var timeEl = $('ppc-stat-time');
        var wordsEl = $('ppc-stat-words');
        var rankEl = $('ppc-stat-rank');
        var statusEl = $('ppc-status');

        if (statusEl) statusEl.textContent = '';
        if (nameEl) nameEl.textContent = card.username || 'Player';
        if (publicIdEl) {
            publicIdEl.textContent = card.publicId
                ? String(card.publicId).toUpperCase()
                : '—';
        }
        if (titleEl) titleEl.textContent = card.title || 'Novice';
        if (xpEl) {
            xpEl.textContent = window.usertypoProgression && window.usertypoProgression.formatLevelProgress
                ? window.usertypoProgression.formatLevelProgress(card.level, card.xpIntoLevel, card.xpToNext)
                : (card.xpIntoLevel || 0) + ' / ' + (card.xpToNext || 100) + ' XP';
        }
        if (streakEl) streakEl.textContent = String(card.currentStreak || 0);

        if (window.usertypoBadges) {
            window.usertypoBadges.mountRow($('ppc-badges'), card.badges, {
                max: 5,
                size: 'md',
                username: card.username,
            });
        }

        if (avatarHost && window.usertypoPlayerAvatar) {
            avatarHost.innerHTML = window.usertypoPlayerAvatar.render({
                avatarUrl: card.avatarUrl,
                name: card.username,
                level: card.level,
                percentToNext: card.percentToNext,
                size: 'host',
                userId: null, // don't nest open-on-click
                className: 'ppc-hero-avatar',
            });
        }

        if (testsEl) testsEl.textContent = formatCompact(card.summary && card.summary.tests);
        if (timeEl) timeEl.textContent = formatDuration(card.summary && card.summary.totalSeconds);
        if (wordsEl) wordsEl.textContent = formatCompact(card.summary && card.summary.totalWords);
        if (rankEl) {
            if (window.usertypoLeaderboards && typeof window.usertypoLeaderboards.formatGlobalRankLabel === 'function') {
                rankEl.textContent = window.usertypoLeaderboards.formatGlobalRankLabel(card.rank);
            } else {
                rankEl.textContent = card.rank != null && Number(card.rank) > 0
                    ? '#' + Number(card.rank).toLocaleString()
                    : '—';
            }
        }

        fillBest('time', 15, card.bests['time:15']);
        fillBest('time', 30, card.bests['time:30']);
        fillBest('time', 60, card.bests['time:60']);
        fillBest('time', 120, card.bests['time:120']);
        fillBest('words', 10, card.bests['words:10']);
        fillBest('words', 25, card.bests['words:25']);
        fillBest('words', 50, card.bests['words:50']);
        fillBest('words', 100, card.bests['words:100']);

        setFriendSlot(card);
        fillFollowers(card);
        setJoined(card.joinedAt);
        setPresenceDot(card);
    }

    function showLoading() {
        var statusEl = $('ppc-status');
        if (statusEl) statusEl.textContent = 'Loading…';
        var nameEl = $('ppc-username');
        if (nameEl) nameEl.textContent = 'Loading…';
        var publicIdEl = $('ppc-public-id');
        if (publicIdEl) publicIdEl.textContent = '—';
        var slot = $('ppc-friend-slot');
        if (slot) slot.innerHTML = '';
        setFollowersText(null);
        setJoined(null);
        setPresenceDot(null);
        var badgesEl = $('ppc-badges');
        if (badgesEl) {
            badgesEl.innerHTML = '';
            badgesEl.hidden = true;
        }
    }

    function showError(message) {
        var statusEl = $('ppc-status');
        if (statusEl) statusEl.textContent = message || 'Could not load profile.';
    }

    function notifyProfileDenied() {
        var message = 'You are not allowed to see this players profile.';
        if (window.usertypoNotifications && typeof window.usertypoNotifications.showToast === 'function') {
            window.usertypoNotifications.showToast(message, 'lock');
            return;
        }
        try {
            window.alert(message);
        } catch (e) { /* ignore */ }
    }

    function notifyBlockedByUser() {
        var message = 'This player has blocked you.';
        if (window.usertypoNotifications && typeof window.usertypoNotifications.showToast === 'function') {
            window.usertypoNotifications.showToast(message, 'block');
            return;
        }
        try {
            window.alert(message);
        } catch (e) { /* ignore */ }
    }

    async function open(userId) {
        if (!ensureDom()) return;
        var id = String(userId || '').trim();
        if (!id || id.indexOf('guest_') === 0) return;

        if (!window.usertypoPublicProfile) {
            openUserId = id;
            showLoading();
            setOpen(true);
            showError('Profile unavailable.');
            return;
        }

        try {
            var card = await window.usertypoPublicProfile.getCard(id, { force: true });
            if (!card || card.error) {
                if (card && card.error === 'blocked_by_user') {
                    notifyBlockedByUser();
                    return;
                }
                if (card && card.error === 'profile_not_allowed') {
                    notifyProfileDenied();
                    return;
                }
                openUserId = id;
                showLoading();
                setOpen(true);
                var msg = {
                    guest: 'Sign in to view profiles.',
                    not_authenticated: 'Sign in to view profiles.',
                    user_not_found: 'Player not found.',
                    invalid_user: 'Player not found.',
                }[card && card.error] || 'Could not load profile.';
                showError(msg);
                return;
            }
            openUserId = id;
            showLoading();
            setOpen(true);
            fillCard(card);
        } catch (err) {
            console.warn('[usertypo profile card]', err);
            openUserId = id;
            showLoading();
            setOpen(true);
            showError('Could not load profile.');
        }
    }

    function close() {
        setOpen(false);
    }

    function onDocumentClick(event) {
        var avatar = event.target && event.target.closest
            ? event.target.closest('.player-level-avatar[data-user-id]')
            : null;
        if (avatar) {
            var uid = avatar.getAttribute('data-user-id');
            if (!uid) return;
            // Own shell / dual bubble avatars keep their parent navigation.
            if (avatar.id === 'shell-user-avatar' || avatar.id === 'dual-stats-user-avatar') return;
            event.preventDefault();
            event.stopPropagation();
            open(uid);
            return;
        }

        var overlay = $('player-profile-overlay');
        var box = $('player-profile-box');
        if (!overlay || overlay.classList.contains('pointer-events-none')) return;
        if (box && box.contains(event.target)) return;
        if (overlay.contains(event.target)) close();
    }

    function onKeyDown(event) {
        if (event.key === 'Escape' && openUserId) close();
    }

    function boot() {
        if (!ensureDom()) return;
        document.addEventListener('click', onDocumentClick, true);
        document.addEventListener('keydown', onKeyDown);
        var closeBtn = $('ppc-close-btn');
        if (closeBtn) closeBtn.addEventListener('click', close);
    }

    window.usertypoPlayerProfileCard = {
        open: open,
        close: close,
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
