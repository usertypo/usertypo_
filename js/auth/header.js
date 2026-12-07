/**
 * Shell header ↔ auth state binding.
 * Account bubble: shared player-level-avatar (photo + XP ring + level) + transient +XP toast.
 *
 * Important: do NOT remount the avatar DOM on every XP tick — replacing <img> makes the
 * photo disappear until it reloads (noticeable after finishing a test).
 */
(function () {
    var xpToastTimer = null;
    var lastAccountOpts = null;
    var chillBootToastShown = false;

    function displayName(user, profile) {
        if (window.usertypoProfiles && typeof window.usertypoProfiles.publicUsername === 'function') {
            var fromProfile = window.usertypoProfiles.publicUsername(profile, '');
            if (fromProfile) return fromProfile;
            if (user && user.username) return String(user.username).trim();
            return user ? 'Player' : 'Guest';
        }
        if (profile && profile.username) return profile.username;
        if (!user) return 'Guest';
        if (user.username) return user.username;
        return 'Player';
    }

    function initialFor(name) {
        var clean = String(name || '?').trim();
        return (clean.charAt(0) || '?').toUpperCase();
    }

    function avatarUrl(user, profile) {
        if (profile && profile.avatar_url) return profile.avatar_url;
        // Only use Clerk URL when the user actually uploaded / OAuth-provided a real image.
        if (user && user.hasImage === true && user.imageUrl) return user.imageUrl;
        return null;
    }

    function setText(id, text) {
        var el = document.getElementById(id);
        if (el) el.textContent = text;
    }

    function isChillMode() {
        try {
            var settings = window.usertypo_settings
                || (typeof loadSettings === 'function' ? loadSettings() : null)
                || {};
            return !!(settings.systemData && settings.systemData.saveTestStats === false);
        } catch (e) {
            return false;
        }
    }

    function setChillMode(on) {
        var settings = (typeof loadSettings === 'function')
            ? loadSettings()
            : (window.usertypo_settings || {});
        if (!settings.systemData) settings.systemData = {};
        settings.systemData.saveTestStats = !on;
        if (typeof saveSettings === 'function') saveSettings(settings);
        else window.usertypo_settings = settings;
        syncChillBtn(true);
        try {
            window.dispatchEvent(new CustomEvent('usertypo:chill-changed', {
                detail: { chill: !!on, saveTestStats: !on },
            }));
        } catch (e) { /* ignore */ }
    }

    function syncChillBtn(isSignedIn) {
        var btn = document.getElementById('header-chill-btn');
        if (!btn) return;
        var tip = document.getElementById('header-chill-tip');
        var show = !!isSignedIn;
        btn.classList.toggle('hidden', !show);
        btn.setAttribute('aria-hidden', show ? 'false' : 'true');
        if (!show) {
            btn.classList.remove('info-active');
            btn.setAttribute('aria-pressed', 'false');
            btn.removeAttribute('title');
            return;
        }
        var chill = isChillMode();
        var label = chill
            ? 'Chill on — tests are not being saved'
            : 'Chill — pause saving tests';
        btn.classList.toggle('info-active', chill);
        btn.setAttribute('aria-pressed', chill ? 'true' : 'false');
        btn.removeAttribute('title');
        btn.setAttribute('aria-label', chill ? 'Chill mode on' : 'Chill mode');
        if (tip) tip.textContent = label;
        if (btn.matches(':hover')) alignChillTip();
    }

    function alignChillTip() {
        var btn = document.getElementById('header-chill-btn');
        var tip = document.getElementById('header-chill-tip');
        if (!btn || !tip || btn.classList.contains('hidden')) return;

        // Reset to centered, measure against the viewport, then pin to an edge if needed.
        btn.classList.remove('tip-edge-start', 'tip-edge-end');

        var tipRect = tip.getBoundingClientRect();
        var tipW = tipRect.width || tip.offsetWidth || tip.scrollWidth || 0;
        var pad = 8;
        var vw = window.innerWidth || document.documentElement.clientWidth || 0;
        if (!vw || !tipW) return;

        var btnRect = btn.getBoundingClientRect();
        var centeredLeft = btnRect.left + (btnRect.width / 2) - (tipW / 2);
        var centeredRight = centeredLeft + tipW;

        if (centeredRight > vw - pad) {
            btn.classList.add('tip-edge-end');
        } else if (centeredLeft < pad) {
            btn.classList.add('tip-edge-start');
        }
    }

    function wireChillBtn() {
        var btn = document.getElementById('header-chill-btn');
        if (!btn || btn.dataset.wired === '1') return;
        btn.dataset.wired = '1';
        btn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            setChillMode(!isChillMode());
            try { btn.blur(); } catch (err) { /* ignore */ }
        });
        btn.addEventListener('mouseenter', function () {
            requestAnimationFrame(alignChillTip);
        });
        btn.addEventListener('focus', function () {
            requestAnimationFrame(alignChillTip);
        });
        window.addEventListener('resize', function () {
            if (btn.matches(':hover') || document.activeElement === btn) alignChillTip();
        });
    }

    function wireAccountFocus() {
        var accountBtn = document.getElementById('header-account-btn');
        if (!accountBtn || accountBtn.dataset.focusWired === '1') return;
        accountBtn.dataset.focusWired = '1';
        // Click-then-type keeps :focus-visible on the link; drop it after the click.
        accountBtn.addEventListener('mouseup', function () {
            setTimeout(function () {
                try { accountBtn.blur(); } catch (err) { /* ignore */ }
            }, 0);
        });
    }

    function maybeNotifyChillOnLoad(isSignedIn) {
        if (chillBootToastShown || !isSignedIn || !isChillMode()) return;
        chillBootToastShown = true;
        // Wait for toast stack / boot overlay so the notice isn't missed.
        setTimeout(function () {
            if (!isChillMode()) return;
            if (window.usertypoNotifications && typeof window.usertypoNotifications.showToast === 'function') {
                window.usertypoNotifications.showToast(
                    'Chill mode is on — tests are not being saved',
                    'spa'
                );
            }
        }, 700);
    }

    function sameAvatarSrc(a, b) {
        return String(a || '') === String(b || '');
    }

    function applyEagerHeaderImg(root) {
        if (!root) return;
        var img = root.querySelector('img.player-level-avatar__img, img');
        if (!img) return;
        img.loading = 'eager';
        img.removeAttribute('loading');
        img.decoding = 'async';
        img.fetchPriority = 'high';
    }

    function updateAccountInPlace(root, opts) {
        var pla = root.querySelector('.player-level-avatar');
        if (!pla) return false;

        var showLevel = !!opts.showLevel;
        var level = Math.max(1, Math.floor(Number(opts.level) || 1));
        var pct = Number(opts.percentToNext) || 0;

        if (window.usertypoPlayerAvatar && typeof window.usertypoPlayerAvatar.ringOffset === 'function') {
            var offset = window.usertypoPlayerAvatar.ringOffset(showLevel ? pct : 0);
            var progress = pla.querySelector('.player-level-avatar__progress');
            var track = pla.querySelector('.player-level-avatar__track');
            if (progress) {
                progress.style.strokeDashoffset = String(offset);
                progress.classList.toggle('opacity-0', !showLevel);
            }
            if (track) track.classList.toggle('opacity-0', !showLevel);
        }

        var levelEl = pla.querySelector('.player-level-avatar__level');
        if (showLevel) {
            if (levelEl) {
                levelEl.textContent = String(level);
            } else {
                return false; // need remount to add badge
            }
        } else if (levelEl) {
            levelEl.remove();
        }

        pla.setAttribute('data-level', String(level));
        pla.setAttribute('data-xp-percent', String(pct));
        if (opts.name) {
            pla.setAttribute('title', opts.name);
            pla.setAttribute('aria-label', opts.name + (showLevel ? (', level ' + level) : ''));
        }

        var img = pla.querySelector('img.player-level-avatar__img');
        var nextSrc = opts.avatarUrl || '';
        if (img && nextSrc && img.getAttribute('src') !== nextSrc) {
            img.src = nextSrc;
            img.alt = (opts.name || 'Profile') + ' avatar';
            applyEagerHeaderImg(pla);
        } else if (img && !nextSrc) {
            // Switching to default — remount so default SVG renders cleanly
            return false;
        } else if (!img && nextSrc) {
            return false; // need remount to add photo
        }

        return true;
    }

    function mountAccountAvatar(opts) {
        var mount = document.getElementById('header-account-btn');
        if (!mount) return;

        var merged = Object.assign({}, lastAccountOpts || {
            avatarUrl: '',
            name: 'Guest',
            level: 1,
            percentToNext: 0,
            showLevel: false,
        }, opts || {});

        var prev = lastAccountOpts;
        lastAccountOpts = merged;

        var existing = mount.querySelector('.player-level-avatar');
        var canInPlace = !!(existing && prev
            && sameAvatarSrc(prev.avatarUrl, merged.avatarUrl)
            && !!prev.showLevel === !!merged.showLevel
            && (merged.avatarUrl || !prev.avatarUrl) // both empty or both set
        );

        // Prefer in-place ring/level updates when the photo identity is unchanged
        if (canInPlace && updateAccountInPlace(mount, merged)) {
            return;
        }

        if (window.usertypoPlayerAvatar && typeof window.usertypoPlayerAvatar.render === 'function') {
            mount.innerHTML = window.usertypoPlayerAvatar.render({
                id: 'header-account-pla',
                avatarUrl: merged.avatarUrl || '',
                name: merged.name || 'Guest',
                level: merged.level || 1,
                percentToNext: merged.percentToNext || 0,
                size: 'md',
                showLevel: !!merged.showLevel,
                clickable: false,
                className: 'header-account-pla',
            });
            applyEagerHeaderImg(mount);
            return;
        }

        // Fallback before player-avatar.js loads
        var src = merged.avatarUrl || '';
        mount.innerHTML =
            '<span class="header-account-fallback" aria-hidden="true">' +
            (src
                ? '<img src="' + String(src).replace(/"/g, '&quot;') + '" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:9999px;display:block;" />'
                : '<span class="material-symbols-outlined" style="font-size:1rem;color:var(--theme-primary,#fff);">person</span>') +
            '</span>';
    }

    function setXpRingPercent(percent) {
        if (!lastAccountOpts) return;
        mountAccountAvatar({ percentToNext: percent });
    }

    function setAccountLevel(level, visible) {
        if (!lastAccountOpts) return;
        mountAccountAvatar({
            level: level,
            showLevel: !!visible,
        });
    }

    /**
     * The results screen can stall painting for a second or more right after a test.
     * Count-ups are time-based, so push their clock forward by any long gap between
     * frames: they pause and then resume, instead of finishing unseen and jumping.
     */
    function pauseOnStall(start, now, lastFrame) {
        if (lastFrame != null && now - lastFrame > 100) return start + (now - lastFrame) - 16;
        return start;
    }

    // ── +XP toast: counts up from 0 at test end, then follows the server award ──
    var xpShown = 0;
    var xpTarget = 0;
    var xpMult = 1;
    var xpRaf = 0;
    var xpPending = false;

    function paintXpToast() {
        var toast = document.getElementById('header-xp-toast');
        if (!toast) return;
        var m = Math.round(xpMult * 100) / 100;
        toast.innerHTML = '+' + xpShown + ' XP' +
            (m > 1 ? ' <span class="header-xp-mult">×' + m + '</span>' : '');
    }

    function revealXpToast() {
        var toast = document.getElementById('header-xp-toast');
        if (!toast) return null;
        toast.classList.remove('hidden', 'opacity-0', 'translate-y-1');
        toast.classList.add('opacity-100');
        return toast;
    }

    function scheduleXpToastHide() {
        var toast = document.getElementById('header-xp-toast');
        if (!toast) return;
        if (xpToastTimer) clearTimeout(xpToastTimer);
        xpToastTimer = setTimeout(function () {
            toast.classList.remove('opacity-100');
            toast.classList.add('opacity-0', 'translate-y-1');
            setTimeout(function () {
                if (!toast.classList.contains('opacity-0')) return;
                toast.classList.add('hidden');
                xpShown = 0;
                xpMult = 1;
            }, 300);
            xpToastTimer = null;
        }, 5000);
    }

    /** Count the toast to xpTarget (≈1s max). A target change mid-count is followed. */
    function runXpCount() {
        if (xpRaf) return;
        var reduce = false;
        try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { /* ignore */ }
        if (reduce || xpTarget <= xpShown) {
            xpShown = xpTarget;
            paintXpToast();
            scheduleXpToastHide();
            return;
        }
        var from = xpShown;
        var start = null;
        var lastXpFrame = null;
        var tick = function (now) {
            if (start == null) start = now + 150;
            start = pauseOnStall(start, now, lastXpFrame); lastXpFrame = now;
            var steps = Math.max(0, xpTarget - from);
            var duration = Math.min(1000, Math.max(300, steps * 4));
            var t = Math.max(0, Math.min(1, (now - start) / duration));
            var eased = 1 - Math.pow(1 - t, 3);
            xpShown = from + Math.round(steps * eased);
            paintXpToast();
            if (t < 1 || xpShown !== xpTarget) {
                xpRaf = requestAnimationFrame(tick);
            } else {
                xpRaf = 0;
                scheduleXpToastHide();
            }
        };
        xpRaf = requestAnimationFrame(tick);
    }

    /** Test just ended: start the count with the client's estimate. */
    function onXpPending(detail) {
        var state = window.usertypoAuth && window.usertypoAuth.getState ? window.usertypoAuth.getState() : null;
        if (!(state && state.isSignedIn && state.user)) return;
        var xp = Math.max(0, Math.floor(Number(detail && detail.xp) || 0));
        if (xp <= 0) return;
        if (xpToastTimer) { clearTimeout(xpToastTimer); xpToastTimer = null; }
        if (xpRaf) { cancelAnimationFrame(xpRaf); xpRaf = 0; }
        xpShown = 0;
        xpTarget = xp;
        xpMult = Number(detail && detail.multiplier) || 1;
        xpPending = true;
        revealXpToast();
        paintXpToast();
        runXpCount();
    }

    function showXpGain(amount, award) {
        var toast = document.getElementById('header-xp-toast');
        var xp = Math.max(0, Math.floor(Number(amount) || 0));
        if (!toast || xp <= 0) return;

        // Server award: correct the running count (or start one if the test didn't).
        if (!xpPending) xpShown = 0;
        xpPending = false;
        xpTarget = xp;
        var reasonMult = award && award.reason && award.reason.multiplier;
        if (reasonMult != null) xpMult = Number(reasonMult) || 1;
        if (xpToastTimer) { clearTimeout(xpToastTimer); xpToastTimer = null; }
        revealXpToast();
        if (xpRaf) {
            // running count follows the new target
        } else if (xp < xpShown) {
            xpShown = xp;
            paintXpToast();
            scheduleXpToastHide();
        } else {
            runXpCount();
        }

        var patch = {};
        if (award && award.percentToNext != null) patch.percentToNext = award.percentToNext;
        if (award && award.newLevel != null) {
            patch.level = award.newLevel;
            patch.showLevel = true;
        }
        if (Object.keys(patch).length) mountAccountAvatar(patch);
    }

    // ── Coins (header pill) ──────────────────────────────────────────
    var coinShown = null;      // number currently painted in the header
    var coinTarget = 0;        // balance the count-up is heading to
    var coinRaf = 0;
    var coinSettleTimer = null;
    var coinStartTimer = null;
    var coinPending = false;   // count-up started from the test; waiting for the server award

    function formatCoins(n) {
        var v = Math.max(0, Math.floor(Number(n) || 0));
        if (v < 10000) return String(v);
        if (v < 1000000) return (Math.floor(v / 100) / 10).toFixed(1).replace(/\.0$/, '') + 'k';
        return (Math.floor(v / 100000) / 10).toFixed(1).replace(/\.0$/, '') + 'M';
    }

    function paintCoins(n) {
        coinShown = Math.max(0, Math.floor(Number(n) || 0));
        var valueEl = document.getElementById('header-coins-value');
        var wrap = document.getElementById('header-coins');
        if (valueEl) valueEl.textContent = formatCoins(coinShown);
        if (wrap) {
            var label = coinShown.toLocaleString() + ' coins';
            wrap.title = label;
            wrap.setAttribute('aria-label', label);
        }
    }

    function setCoinsVisible(visible) {
        var pill = document.getElementById('header-account-pill');
        if (pill) pill.classList.toggle('has-coins', !!visible);
    }

    function mountCoinIcon() {
        var mount = document.getElementById('header-coins-icon');
        if (!mount || mount.firstChild || !window.usertypoCoinIcon) return;
        mount.innerHTML = window.usertypoCoinIcon.render();
    }

    function coinAnimating() {
        return !!(coinRaf || coinStartTimer);
    }

    function stopCoinAnimation() {
        if (coinRaf) cancelAnimationFrame(coinRaf);
        coinRaf = 0;
        if (coinStartTimer) clearTimeout(coinStartTimer);
        coinStartTimer = null;
        if (coinSettleTimer) clearTimeout(coinSettleTimer);
        coinSettleTimer = null;
        coinPending = false;
        var wrap = document.getElementById('header-coins');
        if (wrap) wrap.classList.remove('is-earning', 'is-spending');
    }

    var COIN_GROW_MS = 240;   // matches the CSS size transition
    var COIN_START_DELAY = 150; // header fades back in after the test

    /**
     * Icon + number grow and the number turns green with a "+" (coins added) or red
     * with a "−" (coins taken), then the balance ticks one coin at a time (fast) to
     * the target, then everything settles back.
     * If the target changes mid-count (server correction), the count follows it.
     */
    function animateCoinsTo(target) {
        var wrap = document.getElementById('header-coins');
        target = Math.max(0, Math.floor(Number(target) || 0));
        coinTarget = target;
        if (!wrap || coinShown == null) {
            paintCoins(target);
            return;
        }
        if (coinAnimating()) return; // running count picks up the new coinTarget
        if (target === coinShown) {
            paintCoins(target);
            return;
        }
        var cls = target > coinShown ? 'is-earning' : 'is-spending';
        var sign = document.getElementById('header-coins-plus');
        if (sign) sign.textContent = target > coinShown ? '+' : '−';
        if (coinSettleTimer) clearTimeout(coinSettleTimer);
        coinSettleTimer = null;

        var reduce = false;
        try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { /* ignore */ }

        var settle = function () {
            coinRaf = 0;
            coinSettleTimer = setTimeout(function () {
                coinSettleTimer = null;
                if (coinAnimating()) return;
                wrap.classList.remove('is-earning', 'is-spending');
                coinPending = false;
            }, 350);
        };

        coinStartTimer = setTimeout(function () {
            coinStartTimer = null;
            wrap.classList.remove('is-earning', 'is-spending');
            wrap.classList.add(cls);
            if (reduce) {
                paintCoins(coinTarget);
                settle();
                return;
            }
            var from = coinShown;
            var start = null;
            var lastCoinFrame = null;
            var tick = function (now) {
                if (start == null) start = now + COIN_GROW_MS * 0.5; // count as the grow lands
                start = pauseOnStall(start, now, lastCoinFrame); lastCoinFrame = now;
                var steps = coinTarget - from;
                // ~16ms per coin (about one per frame), kept between 0.3s and 1s.
                var duration = Math.min(1000, Math.max(300, Math.abs(steps) * 16));
                var t = Math.max(0, Math.min(1, (now - start) / duration));
                var next = from + Math.round(steps * t);
                if (next !== coinShown) paintCoins(next);
                if (t < 1 || coinShown !== coinTarget) {
                    coinRaf = requestAnimationFrame(tick);
                } else {
                    settle();
                }
            };
            coinRaf = requestAnimationFrame(tick);
        }, COIN_START_DELAY);
    }

    /** Test just ended: start counting up right away with the coins the test counted. */
    function onWalletPending(detail) {
        var state = window.usertypoAuth && window.usertypoAuth.getState ? window.usertypoAuth.getState() : null;
        if (!(state && state.isSignedIn && state.user) || coinShown == null) return;
        var amount = Math.max(0, Math.floor(Number(detail && detail.amount) || 0));
        if (amount <= 0) return;
        coinPending = true;
        var base = coinAnimating() ? coinTarget : coinShown;
        animateCoinsTo(base + amount);
    }

    function onWalletUpdated(detail) {
        var state = window.usertypoAuth && window.usertypoAuth.getState ? window.usertypoAuth.getState() : null;
        if (!(state && state.isSignedIn && state.user)) return;
        var balance = Math.max(0, Math.floor(Number(detail && detail.balance) || 0));
        var award = detail && detail.award;
        mountCoinIcon();
        setCoinsVisible(true);
        if ((award && !award.skipped) || (detail && detail.animate)) {
            // Server's word on this test (or a stake / payout / refund): count to it
            // (or correct a running count). Up is green "+", down is red "−".
            coinPending = false;
            animateCoinsTo(balance);
            return;
        }
        // Plain balance refresh: don't disturb a count-up that is still waiting on the server.
        if (coinPending || coinAnimating()) return;
        paintCoins(balance);
    }

    function syncCoins(isSignedIn) {
        if (!isSignedIn) {
            stopCoinAnimation();
            coinShown = null;
            setCoinsVisible(false);
            if (window.usertypoWallet && typeof window.usertypoWallet.clear === 'function') {
                window.usertypoWallet.clear();
            }
            return;
        }
        if (!window.usertypoWallet) return;
        var cached = window.usertypoWallet.getCached();
        if (cached) {
            onWalletUpdated({ balance: cached.coins, award: null });
        } else {
            window.usertypoWallet.getMine().catch(function () { /* ignore */ });
        }
    }

    function updateHeader(state) {
        var isSignedIn = !!(state && state.isSignedIn && state.user);
        syncCoins(isSignedIn);
        var profile = window.__USERTYPO_PROFILE__ || null;
        var progression = (window.usertypoProgression && window.usertypoProgression.getCached)
            ? window.usertypoProgression.getCached()
            : (window.__USERTYPO_PROGRESSION__ || null);
        var name = isSignedIn ? displayName(state.user, profile) : 'Guest';
        var photo = isSignedIn ? avatarUrl(state.user, profile) : null;
        var tier = 'Not signed in';
        if (isSignedIn) {
            if (progression && progression.level) {
                var title = progression.title || '';
                tier = 'LVL ' + progression.level + (title ? ' · ' + title : '');
            } else {
                tier = 'Signed in';
            }
        }

        setText('shell-user-name', name);
        setText('shell-user-tier', tier);

        var shellAvatar = document.getElementById('shell-user-avatar');
        if (shellAvatar && window.usertypoPlayerAvatar) {
            if (isSignedIn) {
                shellAvatar.outerHTML = window.usertypoPlayerAvatar.render({
                    id: 'shell-user-avatar',
                    avatarUrl: photo,
                    name: name,
                    level: progression && progression.level || 1,
                    percentToNext: progression && progression.percentToNext || 0,
                    size: 'sm',
                    showLevel: true,
                    className: 'shrink-0',
                });
            } else {
                shellAvatar.outerHTML = window.usertypoPlayerAvatar.render({
                    id: 'shell-user-avatar',
                    name: 'Guest',
                    size: 'sm',
                    showLevel: false,
                    className: 'shrink-0',
                    initial: '?',
                });
            }
        } else {
            setText('shell-user-avatar', initialFor(name));
        }

        var authAction = document.getElementById('shell-auth-action');
        var authIcon = document.getElementById('shell-auth-action-icon');
        var accountBtn = document.getElementById('header-account-btn');
        var userStatsLink = document.getElementById('nav-userstats');

        if (isSignedIn) {
            if (authAction) {
                authAction.setAttribute('href', '#');
                authAction.removeAttribute('data-spa-link');
                authAction.title = 'Sign out';
                authAction.setAttribute('aria-label', 'Sign out');
                authAction.onclick = function (e) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!window.usertypoAuth) return;
                    window.usertypoAuth.signOut().then(function () {
                        window.__USERTYPO_PROFILE__ = null;
                        if (window.usertypoProgression && typeof window.usertypoProgression.clearCache === 'function') {
                            window.usertypoProgression.clearCache();
                        }
                        if (window.navigateTo) window.navigateTo('/signin');
                        else window.location.href = '/signin';
                    }).catch(function (err) {
                        console.error('[usertypo auth] sign out failed', err);
                    });
                };
            }
            if (authIcon) authIcon.textContent = 'logout';
            if (accountBtn) {
                accountBtn.setAttribute('href', '/userstats');
                accountBtn.title = name;
                accountBtn.setAttribute('aria-label', 'Your profile');
            }
            // Keep last known photo if this update somehow has no URL (avoids blank flash mid-sync)
            var nextPhoto = photo || (lastAccountOpts && lastAccountOpts.avatarUrl) || '';
            mountAccountAvatar({
                avatarUrl: nextPhoto,
                name: name,
                level: progression && progression.level || 1,
                percentToNext: progression && progression.percentToNext || 0,
                showLevel: true,
            });
            if (userStatsLink) userStatsLink.setAttribute('href', '/userstats');
            syncChillBtn(true);
        } else {
            if (authAction) {
                authAction.setAttribute('href', '/signin');
                authAction.setAttribute('data-spa-link', '');
                authAction.title = 'Sign in';
                authAction.setAttribute('aria-label', 'Sign in');
                authAction.onclick = null;
            }
            if (authIcon) authIcon.textContent = 'login';
            if (accountBtn) {
                accountBtn.setAttribute('href', '/signin');
                accountBtn.title = 'Sign in';
                accountBtn.setAttribute('aria-label', 'Sign in');
            }
            mountAccountAvatar({
                avatarUrl: '',
                name: 'Guest',
                level: 1,
                percentToNext: 0,
                showLevel: false,
            });
            if (userStatsLink) userStatsLink.setAttribute('href', '/signin');
            syncChillBtn(false);
        }
    }

    function boot() {
        // Paint a correct avatar shell immediately (before auth resolves)
        mountAccountAvatar({
            avatarUrl: '',
            name: 'Guest',
            level: 1,
            percentToNext: 0,
            showLevel: false,
        });
        wireChillBtn();
        wireAccountFocus();
        syncChillBtn(false);

        if (!window.usertypoAuth) {
            updateHeader({ isSignedIn: false, user: null });
            return;
        }
        window.usertypoAuth.onChange(function (state) {
            updateHeader(state);
        });

        window.addEventListener('usertypo:profile-synced', function () {
            try { updateHeader(window.usertypoAuth.getState()); } catch (e) { /* ignore */ }
        });

        window.addEventListener('usertypo:wallet-updated', function (ev) {
            try { onWalletUpdated(ev && ev.detail); } catch (e) { /* ignore */ }
        });
        window.addEventListener('usertypo:wallet-pending', function (ev) {
            try { onWalletPending(ev && ev.detail); } catch (e) { /* ignore */ }
        });
        window.addEventListener('usertypo:xp-pending', function (ev) {
            try { onXpPending(ev && ev.detail); } catch (e) { /* ignore */ }
        });

        window.addEventListener('usertypo:progression-updated', function (ev) {
            try {
                // In-place ring/level updates — does not recreate the photo <img>
                updateHeader(window.usertypoAuth.getState());
                var award = ev && ev.detail && ev.detail.award;
                if (award && !award.skipped && award.xpGained > 0) {
                    showXpGain(award.xpGained, award);
                }
            } catch (e) { /* ignore */ }
        });

        window.usertypoAuth.ready().then(function () {
            var state = window.usertypoAuth.getState();
            updateHeader(state);
            maybeNotifyChillOnLoad(!!(state && state.isSignedIn && state.user));
            if (
                state.isSignedIn &&
                window.usertypoProgression &&
                typeof window.usertypoProgression.getMine === 'function'
            ) {
                window.usertypoProgression.getMine().catch(function () { /* ignore */ });
            }
        }).catch(function () {
            updateHeader({ isSignedIn: false, user: null });
        });
    }

    window.usertypoHeader = {
        showXpGain: showXpGain,
        setXpRingPercent: setXpRingPercent,
        isChillMode: isChillMode,
        setChillMode: setChillMode,
        syncChillBtn: function () {
            var signedIn = false;
            try {
                var state = window.usertypoAuth && window.usertypoAuth.getState
                    ? window.usertypoAuth.getState()
                    : null;
                signedIn = !!(state && state.isSignedIn && state.user);
            } catch (e) { /* ignore */ }
            syncChillBtn(signedIn);
        },
        updateHeader: function () {
            if (!window.usertypoAuth) return;
            try { updateHeader(window.usertypoAuth.getState()); } catch (e) { /* ignore */ }
        },
        _cancelXpTimer: function () {
            if (xpToastTimer) { clearTimeout(xpToastTimer); xpToastTimer = null; }
        },
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
