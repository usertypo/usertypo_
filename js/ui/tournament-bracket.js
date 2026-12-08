/**
 * Tournament bracket — window.usertypoTournamentBracket
 * Used by the tournament page (js/pages/tournament.js) and the duel page in a tournament
 * (js/pages/dual-race.js). Styles: .utb* and .ut-bracket* in css/global.css.
 *
 *   render(container, state, selfId)  draw the live bracket (scrolls when large)
 *   payoutsHtml(state)                 prize list (places and coins)
 *   roundName(roundIndex, roundCount)  "Final", "Semi-finals", ...
 *   findMatchFor(state, userId)        the player's live/pending match, or null
 *
 * `state` is the server's tournament payload (workers/multiplayer tournamentPayload).
 */
(function () {
    'use strict';

    function esc(v) {
        if (window.usertypoEscape && typeof window.usertypoEscape.html === 'function') return window.usertypoEscape.html(v);
        return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function isGuest(id) { return !id || String(id).indexOf('guest_') === 0; }

    function playersById(state) {
        var map = {};
        (state && state.players || []).forEach(function (p) { map[p.userId] = p; });
        return map;
    }

    function avatar(p, size) {
        if (!p || !window.usertypoPlayerAvatar || typeof window.usertypoPlayerAvatar.render !== 'function') return '';
        return window.usertypoPlayerAvatar.render({
            avatarUrl: p.avatarUrl || '',
            name: p.name || 'Player',
            userId: p.userId || '',
            level: p.level || 1,
            percentToNext: p.percentToNext || 0,
            showLevel: !isGuest(p.userId),
            size: size || 'md',
            clickable: false,
        });
    }

    function roundName(index, count) {
        var fromEnd = count - 1 - index;
        if (fromEnd === 0) return 'Final';
        if (fromEnd === 1) return 'Semi-finals';
        if (fromEnd === 2) return 'Quarter-finals';
        return 'Round of ' + Math.pow(2, fromEnd + 1);
    }

    var NOTES = {
        forfeit: 'Walkover',
        no_show: 'No show',
        inactive: 'Opponent inactive',
        random: 'Drawn at random',
        ties: 'Drawn at random after 3 ties',
    };

    function slotHtml(state, match, side, map, selfId, round) {
        var uid = side === 'a' ? match.a : match.b;
        if (!uid) return '<div class="utb__cell"><span class="utb__slot is-empty"></span></div>';
        var p = map[uid] || { userId: uid, name: 'Player' };
        var cls = 'utb__slot';
        if (match.winner === uid) cls += ' is-winner';
        else if (match.winner) cls += ' is-loser';
        if (match.status === 'live') cls += ' is-live';
        if (uid === selfId) cls += ' is-self';
        var score = Array.isArray(match.score) ? Number(match.score[side === 'a' ? 0 : 1]) || 0 : 0;
        var title = (p.name || 'Player') + (match.status !== 'pending' && state.bestOf > 1 ? ' · ' + score + ' win' + (score === 1 ? '' : 's') : '');
        if (match.winner && match.winner !== uid && match.note && NOTES[match.note]) title += ' · ' + NOTES[match.note];
        return '<div class="utb__cell"><span class="' + cls + '" data-utb-uid="' + esc(uid) + '" data-utb-round="' + round + '" title="' + esc(title) + '">' +
            avatar(p, 'md') + '</span></div>';
    }

    /** Your current match (not decided yet): highlighted so you can still see everyone else's. */
    function isMine(match, selfId) {
        return !!(selfId && match && !match.winner && match.status !== 'done'
            && (match.a === selfId || match.b === selfId));
    }

    var MINE_MARK = '<span class="utb__mine" aria-hidden="true"></span>';

    function columnHtml(state, matches, round, map, selfId, side) {
        var html = '<div class="utb__col utb__col--' + side + '">';
        matches.forEach(function (match) {
            html += '<div class="utb__match' + (isMine(match, selfId) ? ' is-mine' : '') + '">' +
                (isMine(match, selfId) ? MINE_MARK : '') +
                slotHtml(state, match, 'a', map, selfId, round) +
                slotHtml(state, match, 'b', map, selfId, round) +
                '</div>';
        });
        return html + '</div>';
    }

    /**
     * Two halves meeting in the middle: the first half of every round on the left, the
     * second half on the right (mirrored), the final and the champion in the centre.
     */
    /**
     * opts.storageKey: remember what this player last saw (sessionStorage), so coming back
     *   to the page plays the slide for everyone who moved up since.
     * opts.animate === false: draw without moving anyone and without updating the memory.
     */
    function render(container, state, selfId, opts) {
        opts = opts || {};
        if (!container) return;
        var rounds = state && Array.isArray(state.rounds) ? state.rounds : [];
        if (!rounds.length) {
            container.innerHTML = '<p class="ut-bracket__empty">The bracket appears when the tournament is full.</p>';
            container._utbPrev = null;
            return;
        }
        var map = playersById(state);
        var last = rounds.length - 1;
        var left = '';
        var right = '';
        for (var r = 0; r < last; r += 1) {
            var half = rounds[r].length / 2;
            left += columnHtml(state, rounds[r].slice(0, half), r, map, selfId, 'left');
            right = columnHtml(state, rounds[r].slice(half), r, map, selfId, 'right') + right;
        }
        var final = rounds[last][0] || {};
        var champ = final.winner || '';
        var champP = champ ? (map[champ] || { userId: champ, name: 'Player' }) : null;
        var center = '<div class="utb__center">' +
            '<div class="utb__champion' + (champ ? ' has-winner' : '') + (champ && champ === selfId ? ' is-self' : '') + '">' +
                '<span class="material-symbols-outlined utb__trophy">emoji_events</span>' +
                (champP
                    ? '<span class="utb__slot is-champion' + (champ === selfId ? ' is-self' : '') + '" data-utb-uid="' + esc(champ) + '" data-utb-round="' + (last + 1) + '" title="' + esc((champP.name || 'Player') + ' · Champion') + '">' + avatar(champP, 'lg') + '</span>'
                    : '<span class="utb__slot is-empty is-champion"></span>') +
            '</div>' +
            '<div class="utb__final' + (isMine(final, selfId) ? ' is-mine' : '') + '">' +
                (isMine(final, selfId) ? MINE_MARK : '') +
                slotHtml(state, final, 'a', map, selfId, last) +
                '<span class="utb__vs">VS</span>' +
                slotHtml(state, final, 'b', map, selfId, last) +
            '</div>' +
            '<div class="utb__final-label">Final</div>' +
        '</div>';
        var rows = Math.max(1, rounds[0].length / 2);
        container.innerHTML = '<div class="utb" style="--utb-rows:' + rows + '">' +
            '<div class="utb__side utb__side--left">' + left + '</div>' + center +
            '<div class="utb__side utb__side--right">' + right + '</div></div>';
        if (opts.animate !== false) animateAdvances(container, opts.storageKey);
    }

    /** A player who moved up a round slides from their old spot to the new one. */
    function readSeen(key) {
        if (!key) return null;
        try { return JSON.parse(sessionStorage.getItem(key) || 'null'); } catch (_) { return null; }
    }

    function writeSeen(key, value) {
        if (!key) return;
        try { sessionStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* ignore */ }
    }

    function animateAdvances(container, storageKey) {
        var visible = container.offsetParent !== null && container.getBoundingClientRect().width > 0;
        var now = {};
        container.querySelectorAll('[data-utb-uid]').forEach(function (el) {
            var key = el.getAttribute('data-utb-uid');
            var round = Number(el.getAttribute('data-utb-round')) || 0;
            if (!now[key] || now[key].round < round) now[key] = { round: round, el: el };
        });
        var prev = container._utbPrev || readSeen(storageKey);
        if (!visible) return; // keep the old snapshot: the move plays when the bracket is shown
        container._utbPrev = {};
        Object.keys(now).forEach(function (uid) { container._utbPrev[uid] = now[uid].round; });
        writeSeen(storageKey, container._utbPrev);
        if (!prev) return;
        var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        Object.keys(now).forEach(function (uid) {
            var before = prev[uid];
            var target = now[uid];
            if (before == null || target.round <= before || reduce || typeof target.el.animate !== 'function') return;
            var from = container.querySelector('[data-utb-uid="' + cssEsc(uid) + '"][data-utb-round="' + before + '"]');
            if (!from || from === target.el) return;
            var a = from.getBoundingClientRect();
            var b = target.el.getBoundingClientRect();
            var dx = (a.left + a.width / 2) - (b.left + b.width / 2);
            var dy = (a.top + a.height / 2) - (b.top + b.height / 2);
            target.el.animate([
                { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + (a.width / Math.max(1, b.width)) + ')', opacity: 0.7 },
                { transform: 'translate(0,0) scale(1)', opacity: 1 },
            ], { duration: 1100, easing: 'cubic-bezier(0.65, 0, 0.35, 1)', fill: 'backwards' });
        });
    }

    function cssEsc(v) {
        return window.CSS && typeof window.CSS.escape === 'function' ? window.CSS.escape(String(v)) : String(v).replace(/"/g, '\\"');
    }

    function coin(n) {
        return window.usertypoStake && typeof window.usertypoStake.coin === 'function'
            ? window.usertypoStake.coin(n)
            : String(n);
    }

    /** Prize split for this tournament, with names once it has finished. */
    function payoutsHtml(state) {
        if (!state) return '';
        var stake = Number(state.stake) || 0;
        if (!stake) return '<p class="ut-bracket__prizes-free">Free tournament — no prizes.</p>';
        var pot = stake * (Number(state.size) || 0);
        var rows = Number(state.size) <= 4
            ? [['1st', 0.65], ['2nd', 0.25]]
            : [['1st', 0.50], ['2nd', 0.25], ['Semi-finalists', 0.075]];
        var map = playersById(state);
        var paid = state.payouts || null;
        var html = '<div class="ut-bracket__prizes">' +
            '<div class="ut-bracket__prizes-head">Prize pool ' + coin(pot) + '</div>';
        rows.forEach(function (row) {
            var place = row[0] === '1st' ? 1 : (row[0] === '2nd' ? 2 : 3);
            var who = '';
            if (paid && state.places) {
                who = Object.keys(state.places).filter(function (uid) { return state.places[uid] === place; })
                    .map(function (uid) { return esc((map[uid] && map[uid].name) || 'Player'); }).join(', ');
            }
            html += '<div class="ut-bracket__prize-row"><span>' + row[0] + (who ? ' · ' + who : '') + '</span>' +
                '<span>' + coin(Math.floor(pot * row[1])) + (place === 3 ? ' each' : '') + '</span></div>';
        });
        html += '<p class="ut-bracket__prizes-fee">10% house fee.</p></div>';
        return html;
    }

    function findMatchFor(state, userId) {
        var rounds = state && Array.isArray(state.rounds) ? state.rounds : [];
        for (var r = rounds.length - 1; r >= 0; r -= 1) {
            for (var i = 0; i < rounds[r].length; i += 1) {
                var m = rounds[r][i];
                if ((m.a === userId || m.b === userId) && m.status !== 'done') return m;
            }
        }
        return null;
    }

    window.usertypoTournamentBracket = {
        render: render,
        payoutsHtml: payoutsHtml,
        roundName: roundName,
        findMatchFor: findMatchFor,
    };
})();
