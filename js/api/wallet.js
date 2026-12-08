/**
 * Coins wallet
 * Public API: window.usertypoWallet
 *
 * Server is source of truth (award_session_coins trigger on typing_sessions).
 * The client only reads the balance and the award for a just-saved test.
 * Event: window 'usertypo:wallet-updated' { detail: { balance, award } }
 */
(function () {
    var cached = null; // { coins, lifetimeEarned, locked } (locked = tournament entries waiting to start)
    var inFlight = null;

    function toInt(v) {
        var n = Math.floor(Number(v) || 0);
        return n > 0 ? n : 0;
    }

    function notify(award, animate) {
        try {
            window.dispatchEvent(new CustomEvent('usertypo:wallet-updated', {
                detail: { balance: cached ? cached.coins : 0, wallet: cached, award: award || null, animate: !!animate },
            }));
        } catch (e) { /* ignore */ }
    }

    /**
     * The multiplayer server moved coins (stake taken, pot won, stake refunded) and
     * sent the new balance: show it with the header count (green up, red down).
     */
    function setBalance(balance) {
        var n = toInt(balance);
        cached = { coins: n, lifetimeEarned: cached ? cached.lifetimeEarned : 0, locked: cached ? cached.locked || 0 : 0 };
        notify(null, true);
    }

    async function requireAuthClient() {
        if (!window.usertypoAuth || !window.usertypoDb) {
            return { skipped: true, reason: 'auth_or_db_missing' };
        }
        await window.usertypoAuth.ready();
        var state = window.usertypoAuth.getState();
        if (!state.isSignedIn || !state.user) {
            return { skipped: true, reason: 'guest' };
        }
        var client = await window.usertypoDb.getClient();
        return { skipped: false, client: client, userId: state.user.id };
    }

    async function fetchMine(animate) {
        var auth = await requireAuthClient();
        if (auth.skipped) return null;
        var rpc = await auth.client.rpc('get_my_wallet');
        if (rpc.error) throw rpc.error;
        var data = rpc.data || {};
        cached = { coins: toInt(data.coins), lifetimeEarned: toInt(data.lifetimeEarned), locked: toInt(data.locked) };
        notify(null, !!animate);
        return cached;
    }

    /** Re-read the balance after a payout or refund and animate the change. */
    var refreshTimer = null;
    function refreshAnimated() {
        // Several coin events often land together (payout + refunds): read once.
        if (refreshTimer) clearTimeout(refreshTimer);
        refreshTimer = setTimeout(function () {
            refreshTimer = null;
            fetchMine(true).catch(function () { /* ignore */ });
        }, 250);
    }

    function getMine(options) {
        var force = !!(options && options.force);
        if (!force && cached) return Promise.resolve(cached);
        if (inFlight) return inFlight;
        inFlight = fetchMine().finally(function () { inFlight = null; });
        return inFlight;
    }

    async function getAwardForSession(sessionId) {
        if (!sessionId) return { skipped: true, reason: 'missing_session' };
        var auth = await requireAuthClient();
        if (auth.skipped) return auth;
        var rpc = await auth.client.rpc('get_session_coin_award', { p_session_id: sessionId });
        if (rpc.error) throw rpc.error;
        var data = rpc.data || {};
        if (data.skipped) return { skipped: true, reason: data.reason || 'skipped' };
        var award = {
            skipped: false,
            duplicate: !!data.duplicate,
            coinsAwarded: toInt(data.coinsAwarded),
            balance: toInt(data.balance),
            lifetimeEarned: toInt(data.lifetimeEarned),
        };
        cached = { coins: award.balance, lifetimeEarned: award.lifetimeEarned, locked: cached ? cached.locked || 0 : 0 };
        notify(award);
        return award;
    }

    /**
     * Called at test end with the coins the test counted, so the header can start
     * the count-up right away. The server award then corrects the final number.
     * Event: 'usertypo:wallet-pending' { detail: { amount } }
     */
    function expectAward(amount) {
        var n = toInt(amount);
        if (n <= 0) return;
        try {
            window.dispatchEvent(new CustomEvent('usertypo:wallet-pending', { detail: { amount: n } }));
        } catch (e) { /* ignore */ }
    }

    function getCached() {
        return cached;
    }

    function clear() {
        cached = null;
        inFlight = null;
    }

    window.usertypoWallet = {
        getMine: getMine,
        getCached: getCached,
        getAwardForSession: getAwardForSession,
        expectAward: expectAward,
        setBalance: setBalance,
        refreshAnimated: refreshAnimated,
        clear: clear,
    };
})();
