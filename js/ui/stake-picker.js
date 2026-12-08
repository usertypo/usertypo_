/**
 * Entry slider for paid duels and rooms (coins each player puts in), 0 to 1000.
 * Same look as the Settings sliders. It locks onto 0 / 100 / 500 / 1000 when you
 * drag near them; rooms also get a number box on the right for an exact amount.
 *
 * Public API: window.usertypoStake
 *   mount(container, { kind: 'duel'|'room'|'tournament', value, onChange, allowance })
 *     -> { get, set, refresh, destroy }
 *     tournament: slider to 1000, number box up to 10000. allowance = coins of the
 *     player's own entry lock to count as spendable (host editing their tournament).
 *   coin(amount, size)   -> HTML: coin icon + amount
 *   message(code)        -> friendly text for a server stake_* error, or ''
 *   eligibility()        -> { ok, reason: ''|'guest'|'level', level, coins }
 *
 * The server checks everything again (multiplayer worker, coins.ts); this only
 * keeps people from picking what they can't play.
 */
(function () {
    var MIN_LEVEL = 3;
    var MAX = 1000;
    /** Tournaments: the box goes past the slider, up to this. */
    var TOURNAMENT_MAX = 10000;
    var STEP = 10;
    var SNAPS = [0, 100, 500, 1000];
    /** Within this many coins of a snap point, the slider locks onto it. */
    var SNAP_RANGE = 30;

    function toInt(v) {
        var n = Math.floor(Number(v) || 0);
        return n > 0 ? n : 0;
    }

    function coinSvg(size) {
        return window.usertypoCoinIcon && typeof window.usertypoCoinIcon.render === 'function'
            ? window.usertypoCoinIcon.render({ size: size || '0.95em' })
            : '';
    }

    function coin(amount, size) {
        return '<span class="ut-stake-coin">' + coinSvg(size) + '<span>' + toInt(amount).toLocaleString() + '</span></span>';
    }

    function eligibility() {
        var auth = window.usertypoAuth && window.usertypoAuth.getState ? window.usertypoAuth.getState() : null;
        if (!auth || !auth.isSignedIn) return { ok: false, reason: 'guest', level: 0, coins: 0 };
        var prog = window.usertypoProgression && window.usertypoProgression.getCached
            ? window.usertypoProgression.getCached()
            : null;
        var level = prog && prog.level ? Number(prog.level) : 1;
        var wallet = window.usertypoWallet && window.usertypoWallet.getCached ? window.usertypoWallet.getCached() : null;
        // Coins locked for a tournament waiting room can't be staked anywhere else.
        var coins = wallet ? Math.max(0, toInt(wallet.coins) - toInt(wallet.locked)) : 0;
        if (level < MIN_LEVEL) return { ok: false, reason: 'level', level: level, coins: coins };
        return { ok: true, reason: '', level: level, coins: coins };
    }

    var MESSAGES = {
        stake_guest: 'Sign in to play for coins.',
        stake_level: 'Paid matches unlock at level ' + MIN_LEVEL + '.',
        stake_insufficient: 'Not enough coins for this match.',
        stake_unavailable: 'Coins are unavailable right now. Try again in a moment.',
        room_changed: 'The room changed. Press Ready again.',
    };

    function message(code) {
        return MESSAGES[String(code || '')] || '';
    }

    /** Nearest of 0 / 100 / 500 / 1000 (duels only allow these). */
    function nearestSnap(n) {
        var best = SNAPS[0];
        SNAPS.forEach(function (s) { if (Math.abs(n - s) < Math.abs(n - best)) best = s; });
        return best;
    }

    /**
     * Duels: always one of 0 / 100 / 500 / 1000. Rooms: round to the step, keep in
     * 0..MAX, and lock onto a nearby snap point while dragging.
     */
    function normalize(n, snap, duel, max) {
        n = Math.max(0, Math.min(max || MAX, Math.round(toInt(n) / STEP) * STEP));
        if (duel) return nearestSnap(n);
        if (snap) {
            for (var i = 0; i < SNAPS.length; i += 1) {
                if (Math.abs(n - SNAPS[i]) <= SNAP_RANGE) return SNAPS[i];
            }
        }
        return n;
    }

    function mount(container, opts) {
        if (!container) return null;
        var o = opts || {};
        var kind = o.kind === 'room' || o.kind === 'tournament' ? o.kind : 'duel';
        var isDuel = kind === 'duel';
        var hasBox = kind !== 'duel';
        var boxMax = kind === 'tournament' ? TOURNAMENT_MAX : MAX;
        var allowance = toInt(o.allowance);
        var value = normalize(o.value, false, isDuel, boxMax);
        if (container.__utStake) container.__utStake.destroy();
        container.innerHTML = '';
        container.classList.add('ut-stake');

        var head = document.createElement('div');
        head.className = 'flex items-center justify-between mb-2';
        var label = document.createElement('label');
        label.className = 'ut-stake__label text-slate-400 text-xs font-bold uppercase tracking-wide';
        label.innerHTML = '<span>Entry</span>' + coinSvg('1.1em') + '<span>(coins per player)</span>';
        head.appendChild(label);

        var row = document.createElement('div');
        row.className = 'ut-stake__row';

        var sliderWrap = document.createElement('div');
        sliderWrap.className = 'ut-stake__slider-wrap';
        var slider = document.createElement('input');
        slider.type = 'range';
        slider.min = '0';
        slider.max = String(MAX);
        slider.step = String(STEP);
        slider.className = 'ut-stake__slider';
        slider.setAttribute('aria-label', 'Entry in coins');

        var ticks = document.createElement('div');
        ticks.className = 'ut-stake__ticks';
        SNAPS.forEach(function (n) {
            var t = document.createElement('button');
            t.type = 'button';
            t.className = 'ut-stake__tick';
            t.style.left = (n / MAX * 100) + '%';
            t.textContent = n.toLocaleString();
            t.title = n ? n.toLocaleString() + ' coins' : 'Free';
            t.addEventListener('click', function () { set(n); });
            ticks.appendChild(t);
        });
        sliderWrap.append(slider, ticks);

        // Right side: an exact-amount box for rooms, the amount itself for duels.
        var right;
        if (hasBox) {
            right = document.createElement('input');
            right.type = 'number';
            right.min = '0';
            right.max = String(boxMax);
            right.step = String(STEP);
            right.setAttribute('aria-label', 'Entry in coins');
            right.className = 'ut-stake__custom bg-black/20 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-white text-center focus:outline-none focus:border-primary/60';
        } else {
            right = document.createElement('span');
            right.className = 'ut-stake__value';
        }
        row.append(sliderWrap, right);

        var hint = document.createElement('p');
        hint.className = 'ut-stake__hint text-xs text-slate-500 mt-2';

        container.append(head, row, hint);

        /** Highest entry this player can pick right now. */
        function cap() {
            var el = eligibility();
            if (!el.ok) return 0;
            el.coins += allowance;
            if (isDuel) {
                // Highest of the four values this player can afford.
                return SNAPS.filter(function (s) { return s <= el.coins; }).pop() || 0;
            }
            return Math.min(boxMax, Math.floor(el.coins / STEP) * STEP);
        }

        function paintFill() {
            var fraction = Math.min(1, value / MAX);
            // Same fill math as the Settings sliders (thumb-centred).
            slider.style.backgroundSize = 'calc(6px + ' + (fraction * 100) + '% - ' + (fraction * 12) + 'px) 4px, 100% 4px';
        }

        function render() {
            var el = eligibility();
            var limit = cap();
            if (value > limit) value = limit;
            slider.disabled = !el.ok;
            slider.value = String(Math.min(MAX, value));
            paintFill();
            ticks.querySelectorAll('.ut-stake__tick').forEach(function (t, i) {
                var n = SNAPS[i];
                t.classList.toggle('is-active', n === value);
                t.disabled = !el.ok || n > limit;
            });
            if (hasBox) {
                right.disabled = !el.ok;
                if (document.activeElement !== right) right.value = String(value);
            } else {
                right.innerHTML = value ? coin(value) : 'Free';
            }
            if (!el.ok) {
                hint.textContent = message(el.reason === 'guest' ? 'stake_guest' : 'stake_level');
            } else if (kind === 'tournament') {
                hint.textContent = !value
                    ? 'Free tournament. With an entry: 4 players pay 1st 65%, 2nd 25%; 8 or 16 pay 1st 50%, 2nd 25%, semi-finalists 7.5% each.'
                    : 'Locked in your wallet while you wait, taken when the bracket is set. 10% fee.';
            } else if (!value) {
                hint.textContent = kind === 'room'
                    ? 'Free room. With an entry, the pool pays 1st 40%, 2nd 30%, 3rd 20%.'
                    : 'Free match. With an entry, the winner takes the pot minus 10%.';
            } else if (kind === 'room') {
                hint.textContent = 'Paid when you press Ready. The pool pays 1st 40%, 2nd 30%, 3rd 20%; 10% fee.';
            } else {
                hint.textContent = 'Taken when the match starts. Winner gets ' + Math.floor(value * 2 * 0.9).toLocaleString() + ' coins.';
            }
            if (el.ok && limit < boxMax) hint.textContent += ' You can spend ' + (el.coins + allowance).toLocaleString() + ' coins.';
        }

        function set(n, snap) {
            var next = normalize(n, !!snap, isDuel, boxMax);
            next = Math.min(next, cap());
            var changed = next !== value;
            value = next;
            render();
            if (changed && typeof o.onChange === 'function') o.onChange(value);
        }

        slider.addEventListener('input', function () {
            set(slider.value, true);
        });
        if (hasBox) {
            right.addEventListener('change', function () { set(right.value, false); });
            right.addEventListener('keydown', function (e) {
                if (e.key === 'Enter') {
                    // Don't submit the form: just take the amount.
                    e.preventDefault();
                    e.stopPropagation();
                    set(right.value, false);
                    right.blur();
                }
            });
        }

        function onWallet() { render(); }
        window.addEventListener('usertypo:wallet-updated', onWallet);
        // Make sure the balance is loaded so the cap is right.
        if (window.usertypoWallet && window.usertypoWallet.getMine) {
            window.usertypoWallet.getMine().then(render, function () { /* ignore */ });
        }
        render();

        var api = {
            get: function () { return value; },
            set: function (n) { set(n, false); },
            setAllowance: function (n) { allowance = toInt(n); render(); },
            refresh: render,
            destroy: function () { window.removeEventListener('usertypo:wallet-updated', onWallet); },
        };
        container.__utStake = api;
        return api;
    }

    window.usertypoStake = {
        MIN_LEVEL: MIN_LEVEL,
        MAX: MAX,
        TOURNAMENT_MAX: TOURNAMENT_MAX,
        SNAPS: SNAPS,
        mount: mount,
        coin: coin,
        message: message,
        eligibility: eligibility,
    };
})();
