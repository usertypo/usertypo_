/**
 * Coins wallet (session only)
 * Public API: window.usertypoWallet
 *
 * Coins live in memory for this page load: the balance starts at 0, every game
 * and typing test adds what it earned, and a reload resets it to 0. Nothing is
 * read from or written to the server, for guests and signed-in players alike.
 * Event: window 'usertypo:wallet-updated' { detail: { balance, award, animate } }
 */
(function () {
    var cached = { coins: 0, lifetimeEarned: 0, locked: 0 };

    function toInt(v) {
        var n = Math.floor(Number(v) || 0);
        return n > 0 ? n : 0;
    }

    function notify(award, animate) {
        try {
            window.dispatchEvent(new CustomEvent('usertypo:wallet-updated', {
                detail: { balance: cached.coins, wallet: cached, award: award || null, animate: !!animate },
            }));
        } catch (e) { /* ignore */ }
    }

    /** Add coins a game or test just earned; the header counts up to the new balance. */
    function add(amount) {
        var n = toInt(amount);
        if (n <= 0) return cached.coins;
        cached.coins += n;
        cached.lifetimeEarned += n;
        notify({ skipped: false, coinsAwarded: n, balance: cached.coins }, true);
        return cached.coins;
    }

    function getMine() {
        return Promise.resolve(cached);
    }

    function getCached() {
        return cached;
    }

    /** Solo typing test: the test counted these coins when it ended. */
    function expectAward(amount) {
        add(amount);
    }

    // Server-side coin moves no longer touch the session balance.
    function getAwardForSession() {
        return Promise.resolve({ skipped: true, reason: 'session_wallet' });
    }
    function setBalance() { /* ignore: session wallet */ }
    function refreshAnimated() { /* ignore: session wallet */ }

    // Signing in or out keeps this page load's coins.
    function clear() { /* ignore: session wallet */ }

    window.usertypoWallet = {
        add: add,
        getMine: getMine,
        getCached: getCached,
        getAwardForSession: getAwardForSession,
        expectAward: expectAward,
        setBalance: setBalance,
        refreshAnimated: refreshAnimated,
        clear: clear,
    };
})();
