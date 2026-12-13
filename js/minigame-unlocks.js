/**
 * TEMPORARY: minigames unlock one at a time.
 * Public API: window.usertypoMinigameUnlocks
 *
 *   Tile Type     open from the start
 *   Type Bomb     finish a song in Tile Type
 *   Tug of Type   win a match against the bot in Type Bomb
 *   Type Shooter  win a match against the bot in Tug of Type
 *   Type Fighter  complete level 6 in Type Shooter
 *
 * Progress is kept in this browser (localStorage). The games call record()
 * when a goal is met; the hub and the router ask isUnlocked(). To undo,
 * revert the commit that added this file.
 */
(function () {
    var KEY = 'usertypo:minigame-unlocks:v1';

    // Each game after the first opens when the game before it records `goal`.
    var CHAIN = [
        { slug: 'tile-type' },
        { slug: 'type-bomb', after: 'tile-type', goal: 'song-complete',
          hint: 'Finish your first song in Tile Type to unlock' },
        { slug: 'tug-of-type', after: 'type-bomb', goal: 'bot-win',
          hint: 'Win a match against the bot in Type Bomb to unlock' },
        { slug: 'type-shooter', after: 'tug-of-type', goal: 'bot-win',
          hint: 'Win a match against the bot in Tug of Type to unlock' },
        { slug: 'type-fighter', after: 'type-shooter', goal: 'level-6',
          hint: 'Complete level 6 in Type Shooter to unlock' },
    ];

    function read() {
        try {
            var v = JSON.parse(localStorage.getItem(KEY) || '{}');
            return v && typeof v === 'object' ? v : {};
        } catch (e) { return {}; }
    }

    function write(v) {
        try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) { /* ignore */ }
    }

    function step(slug) {
        for (var i = 0; i < CHAIN.length; i++) if (CHAIN[i].slug === slug) return { i: i, s: CHAIN[i] };
        return null;
    }

    // TEMPORARY: every game is open; the hub shows them as levels 1 to 5
    // instead. Set to false to bring the unlock chain back.
    var ALL_OPEN = true;

    function isUnlocked(slug) {
        if (ALL_OPEN) return true;
        var f = step(slug);
        if (!f) return true; // not part of the chain
        var done = read();
        for (var i = 1; i <= f.i; i++) {
            var s = CHAIN[i];
            if (!(done[s.after] && done[s.after][s.goal])) return false;
        }
        return true;
    }

    function hint(slug) {
        var f = step(slug);
        return f && f.s.hint ? f.s.hint : '';
    }

    function record(game, goal) {
        if (!game || !goal || !isUnlocked(game)) return;
        var done = read();
        if (done[game] && done[game][goal]) return;
        var before = CHAIN.filter(function (s) { return isUnlocked(s.slug); }).length;
        done[game] = done[game] || {};
        done[game][goal] = Date.now();
        write(done);
        var after = CHAIN.filter(function (s) { return isUnlocked(s.slug); }).length;
        if (after > before) {
            try {
                window.dispatchEvent(new CustomEvent('usertypo:minigame-unlocked', {
                    detail: { slug: CHAIN[after - 1].slug },
                }));
            } catch (e) { /* ignore */ }
        }
    }

    /** Router: a locked game's page goes back to the hub. */
    function redirectFor(path) {
        var m = /^\/minigames\/([^/?#]+)/.exec(String(path || ''));
        if (!m || isUnlocked(m[1])) return null;
        return '/minigames';
    }

    window.usertypoMinigameUnlocks = {
        order: CHAIN.map(function (s) { return s.slug; }),
        isUnlocked: isUnlocked,
        hint: hint,
        record: record,
        redirectFor: redirectFor,
    };
})();
