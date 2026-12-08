/**
 * Tournament bracket — window.usertypoTournamentBracket
 * Used by the tournament page (js/pages/tournament.js) and the duel page in a tournament
 * (js/pages/dual-race.js). Styles: .ut-bracket* in css/global.css.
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

    function avatar(p) {
        if (!p || !window.usertypoPlayerAvatar || typeof window.usertypoPlayerAvatar.render !== 'function') return '';
        return window.usertypoPlayerAvatar.render({
            avatarUrl: p.avatarUrl || '',
            name: p.name || 'Player',
            userId: p.userId || '',
            level: p.level || 1,
            percentToNext: p.percentToNext || 0,
            showLevel: !isGuest(p.userId),
            size: 'xs',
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

    function slotRow(state, match, side, map, selfId) {
        var uid = side === 'a' ? match.a : match.b;
        var score = Array.isArray(match.score) ? match.score[side === 'a' ? 0 : 1] : 0;
        if (!uid) {
            return '<div class="ut-bracket__slot is-empty"><span class="ut-bracket__name">TBD</span></div>';
        }
        var p = map[uid] || { userId: uid, name: 'Player' };
        var cls = 'ut-bracket__slot';
        if (match.winner === uid) cls += ' is-winner';
        else if (match.winner) cls += ' is-loser';
        if (uid === selfId) cls += ' is-self';
        var showScore = match.status !== 'pending' && state.bestOf > 1;
        return '<div class="' + cls + '">' + avatar(p) +
            '<span class="ut-bracket__name" title="' + esc(p.name || 'Player') + '">' + esc(p.name || 'Player') + '</span>' +
            (showScore ? '<span class="ut-bracket__score">' + (Number(score) || 0) + '</span>' : '') +
            '</div>';
    }

    function render(container, state, selfId) {
        if (!container) return;
        var rounds = state && Array.isArray(state.rounds) ? state.rounds : [];
        if (!rounds.length) {
            container.innerHTML = '<p class="ut-bracket__empty">The bracket appears when the tournament is full.</p>';
            return;
        }
        var map = playersById(state);
        var html = '<div class="ut-bracket" style="--ut-bracket-rows:' + rounds[0].length + '">';
        rounds.forEach(function (round, ri) {
            html += '<div class="ut-bracket__round">' +
                '<div class="ut-bracket__round-title">' + esc(roundName(ri, rounds.length)) + '</div>' +
                '<div class="ut-bracket__matches">';
            round.forEach(function (match) {
                var mine = match.a === selfId || match.b === selfId;
                var cls = 'ut-bracket__match is-' + esc(match.status || 'pending') + (mine ? ' is-mine' : '');
                var badge = match.status === 'live'
                    ? '<span class="ut-bracket__badge">Live</span>'
                    : (match.note && NOTES[match.note] ? '<span class="ut-bracket__note">' + esc(NOTES[match.note]) + '</span>' : '');
                html += '<div class="ut-bracket__cell"><div class="' + cls + '">' +
                    slotRow(state, match, 'a', map, selfId) +
                    slotRow(state, match, 'b', map, selfId) +
                    badge +
                    '</div></div>';
            });
            html += '</div></div>';
        });
        html += '</div>';
        container.innerHTML = html;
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
