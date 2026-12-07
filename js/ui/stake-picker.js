/**
 * Stake picker for paid duels and rooms (coins each player puts in).
 * Public API: window.usertypoStake
 *   mount(container, { kind: 'duel'|'room', value, onChange }) -> { get, set, refresh }
 *   coin(amount, size)   -> HTML: coin icon + amount
 *   message(code)        -> friendly text for a server stake_* error, or ''
 *   eligibility()        -> { ok, reason: ''|'guest'|'level', level, coins }
 *
 * The server checks everything again (multiplayer worker, coins.ts); this only
 * keeps people from picking what they can't play.
 */
(function () {
    var MIN_LEVEL = 3;
    var DUEL_OPTIONS = [0, 100, 500, 1000];
    var ROOM_OPTIONS = [0, 100, 250, 500, 1000];
    var ROOM_MAX = 1000;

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
        var coins = wallet ? toInt(wallet.coins) : 0;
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

    function mount(container, opts) {
        if (!container) return null;
        var o = opts || {};
        var kind = o.kind === 'room' ? 'room' : 'duel';
        var options = kind === 'room' ? ROOM_OPTIONS : DUEL_OPTIONS;
        var value = toInt(o.value);
        if (container.__utStake) container.__utStake.destroy();
        container.innerHTML = '';
        container.classList.add('ut-stake');

        var label = document.createElement('label');
        label.className = 'block text-slate-400 text-xs font-bold mb-2 uppercase tracking-wide';
        label.textContent = 'Entry (coins per player)';

        var row = document.createElement('div');
        row.className = 'flex flex-wrap gap-2';

        var customInput = null;
        if (kind === 'room') {
            customInput = document.createElement('input');
            customInput.type = 'number';
            customInput.min = '0';
            customInput.max = String(ROOM_MAX);
            customInput.step = '10';
            customInput.placeholder = 'Custom';
            customInput.setAttribute('aria-label', 'Custom entry in coins');
            customInput.className = 'ut-stake__custom w-24 bg-black/20 border border-white/10 rounded-lg px-2 py-2 text-sm text-white text-center focus:outline-none focus:border-primary/60';
        }

        var hint = document.createElement('p');
        hint.className = 'ut-stake__hint text-xs text-slate-500 mt-2';

        container.append(label, row, hint);

        function buttonLabel(n) {
            return n ? coin(n) : 'Free';
        }

        function render() {
            var el = eligibility();
            row.innerHTML = '';
            options.forEach(function (n) {
                var btn = document.createElement('button');
                btn.type = 'button';
                btn.dataset.stake = String(n);
                var tooPoor = n > 0 && el.ok && n > el.coins;
                var locked = n > 0 && !el.ok;
                var selected = n === value;
                btn.disabled = locked || tooPoor;
                btn.className = 'ut-stake__btn flex-1 py-2 rounded-lg text-sm transition-colors border '
                    + (selected
                        ? 'bg-primary text-background-dark font-bold border-transparent'
                        : 'bg-white/10 hover:bg-white/20 text-slate-200 font-semibold border-transparent')
                    + (btn.disabled ? ' opacity-40 cursor-not-allowed' : '');
                btn.innerHTML = buttonLabel(n);
                if (locked) btn.title = message(el.reason === 'guest' ? 'stake_guest' : 'stake_level');
                else if (tooPoor) btn.title = 'Not enough coins';
                btn.addEventListener('click', function () {
                    if (btn.disabled) return;
                    set(n);
                });
                row.appendChild(btn);
            });
            if (customInput) {
                customInput.disabled = !el.ok;
                if (options.indexOf(value) === -1 && value > 0) customInput.value = String(value);
                else if (document.activeElement !== customInput) customInput.value = '';
                row.appendChild(customInput);
            }
            if (!el.ok) {
                hint.textContent = message(el.reason === 'guest' ? 'stake_guest' : 'stake_level');
            } else if (!value) {
                hint.textContent = kind === 'room'
                    ? 'Free room. With an entry, the pool pays 1st 40%, 2nd 30%, 3rd 20%.'
                    : 'Free match. With an entry, the winner takes the pot minus 10%.';
            } else if (kind === 'room') {
                hint.textContent = 'Paid when you press Ready. The pool pays 1st 40%, 2nd 30%, 3rd 20%; 10% fee.';
            } else {
                hint.textContent = 'Taken when the match starts. Winner gets ' + Math.floor(value * 2 * 0.9).toLocaleString() + ' coins.';
            }
        }

        function clamp(n) {
            n = toInt(n);
            if (kind === 'room') return Math.min(ROOM_MAX, Math.round(n / 10) * 10);
            return options.indexOf(n) === -1 ? 0 : n;
        }

        function set(n) {
            var next = clamp(n);
            var el = eligibility();
            if (next > 0 && (!el.ok || next > el.coins)) next = 0;
            var changed = next !== value;
            value = next;
            render();
            if (changed && typeof o.onChange === 'function') o.onChange(value);
        }

        if (customInput) {
            customInput.addEventListener('change', function () {
                set(customInput.value);
            });
        }

        function onWallet() { render(); }
        window.addEventListener('usertypo:wallet-updated', onWallet);
        // Make sure the balance is loaded so "not enough coins" is right.
        if (window.usertypoWallet && window.usertypoWallet.getMine) {
            window.usertypoWallet.getMine().then(render, function () { /* ignore */ });
        }
        render();

        var api = {
            get: function () { return value; },
            set: set,
            refresh: render,
            destroy: function () { window.removeEventListener('usertypo:wallet-updated', onWallet); },
        };
        container.__utStake = api;
        return api;
    }

    window.usertypoStake = {
        MIN_LEVEL: MIN_LEVEL,
        DUEL_OPTIONS: DUEL_OPTIONS,
        mount: mount,
        coin: coin,
        message: message,
        eligibility: eligibility,
    };
})();
