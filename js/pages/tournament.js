/**
 * Tournament page — window.usertypoTournamentPage
 * Markup: pages/tournament.html. Server: workers/multiplayer (room type 'tournament').
 *
 * Waiting room: floating player orbs, invite (no bots), chat, host settings. It can be
 * minimized like a room (js/ui/room-dock.js). When the tournament is full the server
 * sets the bracket and takes the entries; the orbs glide into their bracket places in this
 * same view and a global 5-second countdown runs; then every player goes to their own
 * series on the duel page (/dual?room=…&tournament=…). Players come back here after each
 * series: winners see themselves slide into the next round, then a short "next match"
 * countdown shows who they play.
 */
(function () {
    'use strict';

    var OPT_ON = ['bg-primary', 'text-background-dark', 'font-bold'];
    var OPT_OFF = ['bg-white/10', 'text-slate-200', 'font-semibold'];

    function esc(v) {
        if (window.usertypoEscape && typeof window.usertypoEscape.html === 'function') return window.usertypoEscape.html(v);
        return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function isGuest(id) { return !id || String(id).indexOf('guest_') === 0; }

    function toast(text, icon) {
        if (window.usertypoNotifications && typeof window.usertypoNotifications.showToast === 'function') {
            window.usertypoNotifications.showToast(text, icon || 'info');
        }
    }

    function avatarHtml(p, size) {
        if (!window.usertypoPlayerAvatar || typeof window.usertypoPlayerAvatar.render !== 'function') return '';
        return window.usertypoPlayerAvatar.render({
            avatarUrl: p.avatarUrl || p.avatar_url || '',
            name: p.name || p.username || 'Player',
            userId: p.userId || p.user_id || '',
            level: p.level || 1,
            percentToNext: p.percentToNext || p.percent_to_next || 0,
            showLevel: !isGuest(p.userId || p.user_id),
            size: size || 'md',
            clickable: !isGuest(p.userId || p.user_id),
        });
    }

    function createController() {
        var abort = new AbortController();
        var signal = abort.signal;
        var mp = window.usertypoMultiplayer;
        var params = new URLSearchParams(window.location.search);
        var tid = String(params.get('t') || '');
        var code = String(params.get('code') || '');
        var selfId = '';
        var state = null;
        var minimized = false;
        var intentionalLeave = false;
        var closed = false;
        var leaveArmed = false;
        var invitePanelOpen = false;
        var invitedIds = {};
        var closeChatPanel = null;
        var countdownTimer = null;
        var countdownEndsAt = 0;
        var pendingSeries = null;
        var seriesOpened = {};
        var orbs = {};
        var rafId = 0;
        var lastFrame = 0;
        var editStake = null;

        function $(id) { return document.getElementById(id); }
        function listen(name, fn) { window.addEventListener('usertypo:multiplayer:' + name, fn, { signal: signal }); }
        function on(el, type, fn) { if (el) el.addEventListener(type, fn, { signal: signal }); }

        function players() {
            return state && Array.isArray(state.players) ? state.players : [];
        }
        function activePlayers() {
            return players().filter(function (p) { return !p.left; });
        }
        function me() {
            return players().find(function (p) { return p.userId === selfId; }) || null;
        }
        function isHost() { return !!state && state.hostUserId === selfId; }

        function describeConfig(s) {
            var c = s.config || {};
            var parts = [(Number(c.amount) || 30) + ' seconds'];
            if (c.punct) parts.push('punctuation');
            if (c.nums) parts.push('numbers');
            parts.push('Best of ' + (Number(s.bestOf) || 1));
            parts.push(s.size + ' players');
            return parts.join(' · ');
        }

        // ---- Header -------------------------------------------------------------

        function paintHeader() {
            if (!state) return;
            $('tn-name').textContent = state.roomName || 'Tournament';
            code = state.roomCode || code;
            $('tn-code').textContent = code ? 'Tournament code: ' + code : '';
            $('tn-copy-code-btn').classList.toggle('hidden', !code);
            $('tn-invite-code').textContent = code || '0000';
            $('tn-config-text').textContent = describeConfig(state);
            var entry = $('tn-entry');
            var stake = Number(state.stake) || 0;
            if (stake && window.usertypoStake) {
                entry.innerHTML = 'Entry ' + window.usertypoStake.coin(stake) + ' · Pool ' +
                    window.usertypoStake.coin(stake * (Number(state.size) || 0));
                entry.style.display = '';
            } else {
                entry.style.display = 'none';
            }
            $('tn-edit-config-btn').classList.toggle('hidden', !(isHost() && state.phase === 'waiting'));
            if (minimized && window.usertypoRoomDock) window.usertypoRoomDock.syncTitle();
        }

        // ---- Waiting room: floating orbs (room-lobby look) -------------------------

        var ORB_GAP = 40;          // px kept between two orbs
        var tooltipNode = null;
        var tooltipRaf = 0;
        var forming = false;       // orbs flying into the bracket
        var bracketShown = false;
        var previewing = '';       // roomId whose "next match" countdown is showing
        var countdownKind = '';

        function orbPx() {
            var any = Object.keys(orbs)[0];
            var el = any && orbs[any].el;
            if (el && el.offsetWidth) return el.offsetWidth;
            return parseFloat(getComputedStyle(document.documentElement).fontSize || '16') * 4.75;
        }

        /** Where orbs may float: clear of the edges, the title block and the counter. */
        function orbBounds() {
            var arena = $('tn-orbs').getBoundingClientRect();
            var info = $('tn-info') ? $('tn-info').getBoundingClientRect() : null;
            var status = $('tn-status-block') ? $('tn-status-block').getBoundingClientRect() : null;
            var s = orbPx();
            var padX = Math.max(56, arena.width * 0.09);
            var minY = Math.max(arena.height * 0.1, info ? info.bottom - arena.top + 36 : 180);
            var maxY = (status && status.top > arena.top ? status.top - arena.top : arena.height - 220) - 36 - s;
            var b = { minX: padX, maxX: arena.width - padX - s, minY: minY, maxY: maxY };
            if (b.maxX < b.minX) b.maxX = b.minX;
            if (b.maxY < b.minY) b.maxY = b.minY;
            return b;
        }

        function spawnPoint(b, s) {
            var best = null;
            for (var tries = 0; tries < 24; tries += 1) {
                var x = b.minX + Math.random() * (b.maxX - b.minX);
                var y = b.minY + Math.random() * (b.maxY - b.minY);
                var clear = Object.keys(orbs).every(function (uid) {
                    var o = orbs[uid];
                    var dx = o.x - x;
                    var dy = o.y - y;
                    return Math.sqrt(dx * dx + dy * dy) > s + ORB_GAP;
                });
                best = { x: x, y: y };
                if (clear) break;
            }
            return best;
        }

        function syncOrbs() {
            var host = $('tn-orbs');
            if (!host || forming || bracketShown) return;
            var list = activePlayers();
            var keep = {};
            var b = orbBounds();
            var s = orbPx();
            list.forEach(function (p, i) {
                keep[p.userId] = true;
                var orb = orbs[p.userId];
                if (!orb) {
                    var el = document.createElement('div');
                    el.className = 'tn-orb';
                    el.setAttribute('data-orb-id', p.userId);
                    el.style.setProperty('--tn-bob', (-(i * 0.9)) + 's');
                    host.appendChild(el);
                    var at = spawnPoint(b, s);
                    var angle = Math.random() * Math.PI * 2;
                    var speed = 14 + Math.random() * 14; // px per second
                    orb = orbs[p.userId] = { el: el, x: at.x, y: at.y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, key: '' };
                    el.style.transform = 'translate(' + at.x.toFixed(1) + 'px,' + at.y.toFixed(1) + 'px)';
                    requestAnimationFrame(function () { el.classList.add('is-in'); });
                }
                var hostMark = state.hostUserId === p.userId;
                var canKick = isHost() && p.userId !== selfId && state.phase === 'waiting';
                var key = [p.name, p.avatarUrl, p.level, hostMark, canKick, p.userId === selfId].join('|');
                if (orb.key !== key) {
                    orb.key = key;
                    orb.el.classList.toggle('is-self', p.userId === selfId);
                    orb.el.setAttribute('data-orb-name', (p.name || 'Player') + (hostMark ? ' · Host' : '') + (p.userId === selfId ? ' (you)' : ''));
                    orb.el.innerHTML = '<div class="tn-orb__float">' + avatarHtml(p, 'xl') + '</div>' +
                        (hostMark ? '<span class="tn-orb__host material-symbols-outlined" aria-hidden="true">workspace_premium</span>' : '') +
                        (canKick ? '<button type="button" class="tn-orb__kick" data-kick="' + esc(p.userId) + '" title="Remove ' + esc(p.name) + '" aria-label="Remove ' + esc(p.name) + '">×</button>' : '');
                }
            });
            Object.keys(orbs).forEach(function (uid) {
                if (keep[uid]) return;
                var gone = orbs[uid];
                delete orbs[uid];
                gone.el.classList.add('is-leaving');
                setTimeout(function () { gone.el.remove(); }, 400);
            });
            if (!rafId) rafId = requestAnimationFrame(tick);
        }

        function tick(now) {
            rafId = 0;
            if (signal.aborted || !state || state.phase !== 'waiting' || forming) { lastFrame = 0; return; }
            var dt = lastFrame ? Math.min(0.05, (now - lastFrame) / 1000) : 0;
            lastFrame = now;
            var b = orbBounds();
            var s = orbPx();
            var ids = Object.keys(orbs);
            ids.forEach(function (uid) {
                var o = orbs[uid];
                o.vx += (Math.random() - 0.5) * 5 * dt;
                o.vy += (Math.random() - 0.5) * 5 * dt;
                var speed = Math.sqrt(o.vx * o.vx + o.vy * o.vy) || 1;
                if (speed > 32) { o.vx *= 32 / speed; o.vy *= 32 / speed; }
                if (speed < 10) { o.vx *= 10 / speed; o.vy *= 10 / speed; }
                o.x += o.vx * dt;
                o.y += o.vy * dt;
                if (o.x < b.minX) { o.x += (b.minX - o.x) * 0.2; o.vx = Math.abs(o.vx); }
                if (o.x > b.maxX) { o.x -= (o.x - b.maxX) * 0.2; o.vx = -Math.abs(o.vx); }
                if (o.y < b.minY) { o.y += (b.minY - o.y) * 0.2; o.vy = Math.abs(o.vy); }
                if (o.y > b.maxY) { o.y -= (o.y - b.maxY) * 0.2; o.vy = -Math.abs(o.vy); }
            });
            // Keep a gap between orbs: push overlapping pairs apart and bounce them softly.
            var minDist = s + ORB_GAP;
            for (var i = 0; i < ids.length; i += 1) {
                for (var j = i + 1; j < ids.length; j += 1) {
                    var p = orbs[ids[i]];
                    var q = orbs[ids[j]];
                    var dx = q.x - p.x;
                    var dy = q.y - p.y;
                    var d = Math.sqrt(dx * dx + dy * dy) || 0.01;
                    if (d >= minDist) continue;
                    var nx = dx / d;
                    var ny = dy / d;
                    var push = (minDist - d) * 0.08;
                    p.x -= nx * push; p.y -= ny * push;
                    q.x += nx * push; q.y += ny * push;
                    var rel = (q.vx - p.vx) * nx + (q.vy - p.vy) * ny;
                    if (rel < 0) {
                        p.vx += rel * nx; p.vy += rel * ny;
                        q.vx -= rel * nx; q.vy -= rel * ny;
                    }
                }
            }
            ids.forEach(function (uid) {
                var o = orbs[uid];
                o.el.style.transform = 'translate(' + o.x.toFixed(1) + 'px,' + o.y.toFixed(1) + 'px)';
            });
            rafId = requestAnimationFrame(tick);
        }

        function hideTooltip() {
            tooltipNode = null;
            if (tooltipRaf) cancelAnimationFrame(tooltipRaf);
            tooltipRaf = 0;
            var tip = $('tn-orb-tooltip');
            if (tip) tip.classList.remove('visible');
        }

        function showTooltip(node) {
            var tip = $('tn-orb-tooltip');
            if (!tip || !node) return;
            tooltipNode = node;
            tip.textContent = node.getAttribute('data-orb-name') || '';
            tip.classList.add('visible');
            function follow() {
                if (!tooltipNode || !tooltipNode.isConnected) { hideTooltip(); return; }
                var r = tooltipNode.getBoundingClientRect();
                tip.style.left = (r.left + r.width / 2) + 'px';
                tip.style.top = r.top + 'px';
                tooltipRaf = requestAnimationFrame(follow);
            }
            if (tooltipRaf) cancelAnimationFrame(tooltipRaf);
            follow();
        }

        // ---- Bracket: formed in place from the orbs, then live -------------------------

        function bracketApi() { return window.usertypoTournamentBracket || null; }

        function cssEsc(v) {
            return window.CSS && typeof window.CSS.escape === 'function' ? window.CSS.escape(String(v)) : String(v);
        }

        function renderBracket(animate) {
            var api = bracketApi();
            if (!api) return;
            api.render($('tn-bracket'), state, selfId, { storageKey: 'usertypo:tn-bracket:' + tid, animate: animate !== false });
        }

        /** Orbs glide to their first-round places, then the bracket lines fade in under them. */
        function formBracketFromOrbs() {
            var box = $('tn-bracket');
            var layer = $('tn-bracket-layer');
            forming = true;
            hideTooltip();
            if (rafId) cancelAnimationFrame(rafId);
            rafId = 0;
            box.classList.add('is-forming');
            renderBracket(false);
            layer.classList.add('is-shown');
            bracketShown = true;
            requestAnimationFrame(function () {
                var arena = $('tn-orbs').getBoundingClientRect();
                var n = 0;
                Object.keys(orbs).forEach(function (uid) {
                    var o = orbs[uid];
                    var slot = box.querySelector('[data-utb-uid="' + cssEsc(uid) + '"][data-utb-round="0"]');
                    o.el.classList.add('is-forming');
                    var kick = o.el.querySelector('.tn-orb__kick');
                    if (kick) kick.remove();
                    if (!slot) {
                        o.el.classList.add('is-leaving');
                        return;
                    }
                    var r = slot.getBoundingClientRect();
                    var size = o.el.offsetWidth || 1;
                    var tx = r.left - arena.left + r.width / 2 - size / 2;
                    var ty = r.top - arena.top + r.height / 2 - size / 2;
                    o.el.style.transition = 'transform 1.2s cubic-bezier(0.65, 0, 0.35, 1) ' + (n * 80) + 'ms, opacity 0.4s ease';
                    o.el.style.transform = 'translate(' + tx.toFixed(1) + 'px,' + ty.toFixed(1) + 'px) scale(' + (r.width / size).toFixed(3) + ')';
                    n += 1;
                });
                setTimeout(function () {
                    if (signal.aborted) return;
                    box.classList.remove('is-forming');
                    Object.keys(orbs).forEach(function (uid) { orbs[uid].el.classList.add('is-leaving'); });
                    setTimeout(function () {
                        Object.keys(orbs).forEach(function (uid) { orbs[uid].el.remove(); });
                        orbs = {};
                        forming = false;
                        renderBracket(true); // remembers this as what the player has seen
                    }, 450);
                }, 1250 + n * 80);
            });
        }

        function showBracket() {
            if (bracketShown) {
                if (!forming) renderBracket(true);
                return;
            }
            if (Object.keys(orbs).length && state.phase === 'countdown') {
                formBracketFromOrbs();
                return;
            }
            // Arrived with the bracket already set (back from a match, or a reload):
            // draw it as it was last seen here, then let winners slide on.
            Object.keys(orbs).forEach(function (uid) { orbs[uid].el.remove(); });
            orbs = {};
            bracketShown = true;
            renderBracket(false);
            $('tn-bracket-layer').classList.add('is-shown');
            setTimeout(function () { if (!signal.aborted && !forming) renderBracket(true); }, 650);
        }

        function myMatch() {
            return bracketApi() ? bracketApi().findMatchFor(state, selfId) : null;
        }

        function playerById(uid) {
            return players().find(function (p) { return p.userId === uid; }) || null;
        }

        function currentRoundName() {
            var rounds = state && state.rounds || [];
            for (var r = 0; r < rounds.length; r += 1) {
                if (rounds[r].some(function (m) { return m.status !== 'done'; })) {
                    return bracketApi() ? bracketApi().roundName(r, rounds.length) : '';
                }
            }
            return '';
        }

        var statusKey = '';
        function setStatus(title, html) {
            var key = title + '\u0000' + html;
            if (key === statusKey) return;
            var first = !statusKey;
            statusKey = key;
            var block = $('tn-status-block');
            function write() {
                $('tn-waiting-count').innerHTML = title;
                $('tn-waiting-hint').innerHTML = html;
                block.style.opacity = '1';
            }
            if (first) { write(); return; }
            block.style.opacity = '0';
            setTimeout(write, 220);
        }

        function coinText(n) {
            return window.usertypoStake ? window.usertypoStake.coin(n) : String(n);
        }

        function paintStatus() {
            var self = me();
            var match = myMatch();
            var nextBtn = $('tn-next-btn');
            var showNext = false;
            if (state.phase === 'waiting') {
                setStatus(activePlayers().length + ' / ' + state.size, 'Waiting for players. The bracket is drawn when the tournament is full.');
            } else if (state.phase === 'finished') {
                var winnerId = Object.keys(state.places || {}).find(function (uid) { return state.places[uid] === 1; });
                var winner = playerById(winnerId);
                var mine = state.payouts ? Number(state.payouts[selfId]) || 0 : 0;
                setStatus(winnerId === selfId ? 'You won the tournament!' : esc(winner ? winner.name : 'The winner') + ' wins!',
                    mine > 0 ? 'You won ' + coinText(mine) + '.' : 'The tournament is over.');
            } else if (state.phase === 'countdown') {
                setStatus(esc(currentRoundName() || 'Bracket'), 'The bracket is set.');
            } else if (self && (self.out || self.forfeited)) {
                setStatus(esc(currentRoundName()), self.forfeited ? 'You left this tournament.' : 'You are out. You can keep watching or leave.');
            } else if (match && match.status === 'live' && match.roomId) {
                setStatus(esc(currentRoundName()), 'Your match is ready.');
                showNext = !previewing && !countdownTimer;
            } else if (match) {
                setStatus(esc(currentRoundName()), 'You are through. Waiting for your next opponent.');
            } else {
                setStatus(esc(currentRoundName()), '');
            }
            nextBtn.classList.toggle('hidden', !showNext);
        }

        function paintLeave() {
            var label = $('tn-leave-label');
            var self = me();
            if (!state || state.phase === 'waiting') label.textContent = 'Leave Tournament';
            else if (state.phase === 'finished' || !self || self.out || self.forfeited) label.textContent = 'Back to Multiplayer';
            else label.textContent = leaveArmed ? 'Click again to forfeit' : 'Forfeit & Leave';
        }

        function setInviteVisible(visible) {
            var box = $('tn-invite-container');
            if (!box) return;
            box.style.transition = 'opacity 0.4s ease';
            box.style.opacity = visible ? '' : '0';
            box.style.visibility = visible ? '' : 'hidden';
        }

        function applyState(next) {
            if (!next || (tid && next.tournamentId && next.tournamentId !== tid)) return;
            var prevPhase = state ? state.phase : '';
            state = next;
            tid = next.tournamentId || tid;
            paintHeader();
            var waiting = state.phase === 'waiting';
            setInviteVisible(waiting);
            if (!waiting) setInvitePanelOpen(false);
            if (waiting) syncOrbs();
            else showBracket();
            paintStatus();
            paintLeave();
            // Bracket set while the waiting room is minimized: bring it back for the countdown.
            if (!waiting && minimized && window.usertypoRoomDock) window.usertypoRoomDock.expand();
            if (state.phase === 'countdown' && state.countdownEndsAt) startCountdown(state.countdownEndsAt);
            if (prevPhase === 'waiting' && !waiting) closeEditModal();
            if (state.phase === 'running') maybePreviewNextMatch();
        }

        // ---- Countdowns: the global start, and "next match" ------------------------------

        function vsHtml(match) {
            if (!match) return '';
            var a = playerById(match.a);
            var b = playerById(match.b);
            if (!a || !b) return '';
            if (b.userId === selfId) { var t = a; a = b; b = t; }
            function side(p) {
                return '<div class="tn-countdown__player' + (p.userId === selfId ? ' is-self' : '') + '">' +
                    avatarHtml(p, 'lg') + '<span>' + esc(p.userId === selfId ? 'You' : p.name) + '</span></div>';
            }
            return side(a) + '<span class="tn-countdown__vs-word">VS</span>' + side(b);
        }

        function runCountdown(endsAt, opts, done) {
            countdownEndsAt = Number(endsAt) || (Date.now() + 5000);
            countdownKind = opts.kind;
            var overlay = $('tn-countdown');
            var num = $('tn-countdown-num');
            $('tn-countdown-title').textContent = opts.title || '';
            $('tn-countdown-sub').textContent = opts.sub || '';
            $('tn-countdown-vs').innerHTML = opts.vs || '';
            // Let the orbs land in the bracket first, then fade the bracket back and count.
            (function reveal() {
                if (!countdownKind) return;
                if (forming) { setTimeout(reveal, 100); return; }
                overlay.classList.add('is-visible');
                $('tn-bracket').classList.add('is-counting');
            })();
            if (countdownTimer) clearInterval(countdownTimer);
            var shown = '';
            function step() {
                var left = Math.ceil((countdownEndsAt - Date.now()) / 1000);
                if (left > 0) {
                    if (String(left) !== shown) {
                        shown = String(left);
                        num.textContent = shown;
                        num.classList.remove('is-tick');
                        void num.offsetWidth;
                        num.classList.add('is-tick');
                    }
                    return;
                }
                clearInterval(countdownTimer);
                countdownTimer = null;
                countdownKind = '';
                overlay.classList.remove('is-visible');
                $('tn-bracket').classList.remove('is-counting');
                if (done) done();
            }
            step();
            countdownTimer = setInterval(step, 100);
        }

        function startCountdown(endsAt) {
            if (countdownKind === 'start') return;
            var match = myMatch();
            runCountdown(endsAt, {
                kind: 'start',
                title: 'The bracket is set',
                vs: vsHtml(match),
                sub: match ? 'Your first match' : 'Get ready',
            }, function () {
                if (pendingSeries) {
                    var target = pendingSeries;
                    pendingSeries = null;
                    goToSeries(target);
                } else {
                    maybePreviewNextMatch(true);
                }
            });
        }

        /** Back on the bracket with a match ready: show who it is against, then go. */
        function maybePreviewNextMatch(now) {
            if (countdownTimer || previewing) return;
            var match = myMatch();
            if (!match || match.status !== 'live' || !match.roomId || seriesOpened[match.roomId]) return;
            var self = me();
            if (!self || self.out || self.forfeited) return;
            previewing = match.roomId;
            paintStatus();
            setTimeout(function () {
                if (signal.aborted) return;
                var fresh = myMatch();
                if (!fresh || fresh.roomId !== previewing) { previewing = ''; paintStatus(); return; }
                runCountdown(Date.now() + (now ? 3000 : 5000), {
                    kind: 'next',
                    title: 'Next match',
                    vs: vsHtml(fresh),
                    sub: bracketApi() ? bracketApi().roundName(fresh.round, (state.rounds || []).length) : '',
                }, function () {
                    var target = previewing;
                    previewing = '';
                    goToSeries(target);
                });
            }, now ? 0 : 1600);
        }

        function goToSeries(roomId) {
            if (!roomId || seriesOpened[roomId]) return;
            seriesOpened[roomId] = true;
            intentionalLeave = true;
            mp.navigateToSeries(roomId, tid);
        }

        // ---- Invite -----------------------------------------------------------------

        function setInvitePanelOpen(open) {
            invitePanelOpen = !!open;
            var panel = $('tn-invite-options');
            var icon = $('tn-invite-toggle-icon');
            if (!panel) return;
            panel.classList.toggle('opacity-100', invitePanelOpen);
            panel.classList.toggle('pointer-events-auto', invitePanelOpen);
            panel.classList.toggle('translate-y-0', invitePanelOpen);
            panel.classList.toggle('opacity-0', !invitePanelOpen);
            panel.classList.toggle('pointer-events-none', !invitePanelOpen);
            panel.classList.toggle('translate-y-4', !invitePanelOpen);
            if (icon) icon.classList.toggle('is-open', invitePanelOpen);
            if (invitePanelOpen) renderInviteFriends();
        }

        async function renderInviteFriends() {
            var list = $('tn-invite-friends');
            if (!list) return;
            if (!window.usertypoFriends || isGuest(selfId)) {
                list.innerHTML = '<p class="text-xs text-slate-500 italic px-2 py-3">Sign in to invite friends.</p>';
                return;
            }
            try {
                var data = await window.usertypoFriends.loadDashboard();
                var inside = {};
                players().forEach(function (p) { inside[p.userId] = true; });
                var chat = window.usertypoChat;
                var friends = (data.friends || []).filter(function (f) {
                    if (!f || !f.user_id || inside[f.user_id]) return false;
                    var presence = chat && typeof chat.presenceOf === 'function'
                        ? chat.presenceOf(f.user_id, !!f.is_online)
                        : (f.is_online ? 'online' : 'offline');
                    return presence !== 'offline';
                });
                if (window.usertypoProgression && typeof window.usertypoProgression.attachToList === 'function') {
                    await window.usertypoProgression.attachToList(friends, 'user_id');
                }
                if (!friends.length) {
                    list.innerHTML = '<p class="text-xs text-slate-500 italic px-2 py-3">No friends online right now.</p>';
                    return;
                }
                list.innerHTML = friends.map(function (f) {
                    var invited = !!invitedIds[f.user_id];
                    return '<div class="flex items-center gap-3 p-2 rounded-xl hover:bg-white/5 transition-colors">' +
                        avatarHtml(f, 'sm') +
                        '<span class="flex-1 min-w-0 text-sm font-semibold text-on-surface truncate">' + esc(f.username || 'Friend') + '</span>' +
                        '<button type="button" class="tn-invite-friend text-xs font-bold uppercase tracking-wider px-3 py-1.5 rounded-lg border transition-all ' +
                        (invited ? 'bg-white/5 text-slate-500 border-white/10 cursor-default' : 'bg-primary/10 text-primary border-primary/20 hover:bg-primary hover:text-on-primary') +
                        '" data-friend-id="' + esc(f.user_id) + '"' + (invited ? ' disabled' : '') + '>' + (invited ? 'Invited' : 'Invite') + '</button>' +
                        '</div>';
                }).join('');
            } catch (_) {
                list.innerHTML = '<p class="text-xs text-slate-500 italic px-2 py-3">Could not load friends.</p>';
            }
        }

        async function inviteFriend(friendId, button) {
            if (!friendId || !tid) return;
            try {
                await mp.inviteToRoom(tid, friendId);
                invitedIds[friendId] = true;
                if (button) {
                    button.disabled = true;
                    button.textContent = 'Invited';
                }
                toast('Invite sent.', 'send');
            } catch (error) {
                toast(error.message || 'Could not send the invite', 'error');
            }
        }

        function copyCode() {
            if (!code || !navigator.clipboard) return;
            navigator.clipboard.writeText(code).then(function () {
                toast('Copied to clipboard.', 'content_copy');
            }).catch(function () { toast('Could not copy.', 'error'); });
        }

        // ---- Host settings ------------------------------------------------------------

        function selectOpt(group, value) {
            group.querySelectorAll('.tn-opt').forEach(function (b) {
                var on = String(b.dataset.value) === String(value);
                b.classList.remove.apply(b.classList, on ? OPT_OFF : OPT_ON);
                b.classList.add.apply(b.classList, on ? OPT_ON : OPT_OFF);
            });
        }
        function groupValue(name) {
            var group = document.querySelector('[data-tn-group="' + name + '"]');
            var on = group && group.querySelector('.tn-opt.bg-primary');
            return on ? Number(on.dataset.value) : 0;
        }
        function setToggle(btn, on) {
            btn.dataset.on = on ? '1' : '';
            btn.classList.remove.apply(btn.classList, on ? OPT_OFF : OPT_ON);
            btn.classList.add.apply(btn.classList, on ? OPT_ON : OPT_OFF);
        }

        function updateEditWarning() {
            var warn = $('tn-edit-warning');
            if (!warn || !editStake || !state) return;
            var changed = editStake.get() !== (Number(state.stake) || 0);
            warn.classList.toggle('hidden', !(changed && editStake.get() > 0 && activePlayers().length > 1));
        }

        function openEditModal() {
            if (!isHost() || !state || state.phase !== 'waiting') return;
            var c = state.config || {};
            document.querySelectorAll('[data-tn-group]').forEach(function (group) {
                var name = group.getAttribute('data-tn-group');
                selectOpt(group, name === 'size' ? state.size : name === 'bestOf' ? state.bestOf : c.amount);
            });
            document.querySelectorAll('[data-tn-toggle]').forEach(function (btn) {
                setToggle(btn, !!c[btn.getAttribute('data-tn-toggle')]);
            });
            if (window.usertypoStake) {
                editStake = window.usertypoStake.mount($('tn-edit-stake'), {
                    kind: 'tournament',
                    value: Number(state.stake) || 0,
                    // The host's own entry is already locked for this tournament.
                    allowance: Number(state.stake) || 0,
                    onChange: updateEditWarning,
                });
            }
            updateEditWarning();
            var modal = $('tn-edit-modal');
            modal.classList.remove('opacity-0', 'pointer-events-none');
            $('tn-edit-content').classList.replace('scale-95', 'scale-100');
        }

        function closeEditModal() {
            var modal = $('tn-edit-modal');
            if (!modal) return;
            modal.classList.add('opacity-0', 'pointer-events-none');
            $('tn-edit-content').classList.replace('scale-100', 'scale-95');
        }

        async function saveSettings() {
            var btn = $('tn-edit-save-btn');
            var punct = document.querySelector('[data-tn-toggle="punct"]');
            var nums = document.querySelector('[data-tn-toggle="nums"]');
            btn.disabled = true;
            try {
                var res = await mp.updateTournamentConfig(tid, {
                    size: groupValue('size'),
                    bestOf: groupValue('bestOf'),
                    config: {
                        mode: 'time',
                        amount: groupValue('amount'),
                        lang: 'english',
                        punct: punct && punct.dataset.on ? 1 : 0,
                        nums: nums && nums.dataset.on ? 1 : 0,
                        stake: editStake ? editStake.get() : 0,
                    },
                });
                closeEditModal();
                var removed = res && Array.isArray(res.removed) ? res.removed : [];
                if (removed.length) {
                    toast('Removed (could not afford the new entry): ' + removed.join(', '), 'person_remove');
                } else {
                    toast('Settings saved.', 'check_circle');
                }
            } catch (error) {
                toast(error.message || 'Could not save settings', 'error');
            } finally {
                btn.disabled = false;
            }
        }

        // ---- Leaving -------------------------------------------------------------------

        function exitToMultiplayer() {
            closed = true;
            if (minimized && window.usertypoRoomDock && window.usertypoRoomDock.isActive()) {
                window.usertypoRoomDock.dispose();
                return;
            }
            if (typeof window.navigateTo === 'function') window.navigateTo('/multiplayer');
        }

        function onLeaveClick() {
            if (!state || state.phase === 'waiting') {
                intentionalLeave = true;
                closed = true;
                mp.leaveRace(tid);
                exitToMultiplayer();
                return;
            }
            var self = me();
            if (state.phase === 'finished' || !self || self.out || self.forfeited) {
                exitToMultiplayer();
                return;
            }
            if (!leaveArmed) {
                leaveArmed = true;
                paintLeave();
                setTimeout(function () { leaveArmed = false; paintLeave(); }, 4000);
                return;
            }
            intentionalLeave = true;
            mp.forfeitTournament(tid);
            exitToMultiplayer();
        }

        // ---- Wiring -----------------------------------------------------------------------

        function bindUI() {
            on($('tn-copy-code-btn'), 'click', copyCode);
            on($('tn-invite-copy-btn'), 'click', copyCode);
            on($('tn-invite-toggle-btn'), 'click', function (e) { e.stopPropagation(); setInvitePanelOpen(!invitePanelOpen); });
            on(document, 'pointerdown', function (e) {
                if (!invitePanelOpen) return;
                var box = $('tn-invite-container');
                if (box && !box.contains(e.target)) setInvitePanelOpen(false);
            });
            on($('tn-invite-friends'), 'click', function (e) {
                var b = e.target.closest('.tn-invite-friend');
                if (b && !b.disabled) inviteFriend(b.getAttribute('data-friend-id'), b);
            });
            on($('tn-orbs'), 'mouseover', function (e) {
                var node = e.target.closest && e.target.closest('.tn-orb');
                if (node && node !== tooltipNode && !forming) showTooltip(node);
            });
            on($('tn-orbs'), 'mouseout', function (e) {
                var node = e.target.closest && e.target.closest('.tn-orb');
                if (!node || (e.relatedTarget && node.contains(e.relatedTarget))) return;
                if (tooltipNode === node) hideTooltip();
            });
            on($('tn-orbs'), 'click', function (e) {
                var b = e.target.closest('[data-kick]');
                if (!b) return;
                e.stopPropagation();
                mp.removeRoomPlayer(tid, b.getAttribute('data-kick')).catch(function (error) {
                    toast(error.message || 'Could not remove that player', 'error');
                });
            });
            on($('tn-leave-btn'), 'click', onLeaveClick);
            on($('tn-next-btn'), 'click', function () {
                var match = myMatch();
                if (match && match.roomId) {
                    seriesOpened[match.roomId] = false;
                    goToSeries(match.roomId);
                }
            });
            on($('tn-edit-config-btn'), 'click', openEditModal);
            on($('tn-edit-close-btn'), 'click', closeEditModal);
            on($('tn-edit-backdrop'), 'click', closeEditModal);
            on($('tn-edit-save-btn'), 'click', saveSettings);
            document.querySelectorAll('[data-tn-group]').forEach(function (group) {
                on(group, 'click', function (e) {
                    var b = e.target.closest('.tn-opt');
                    if (b) selectOpt(group, b.dataset.value);
                });
            });
            document.querySelectorAll('[data-tn-toggle]').forEach(function (btn) {
                on(btn, 'click', function () { setToggle(btn, !btn.dataset.on); });
            });

            listen('tournament-state', function (e) { applyState(e.detail); });
            listen('tournament-finished', function (e) { applyState(e.detail); });
            listen('tournament-countdown', function (e) {
                var d = e.detail || {};
                if (d.tournamentId !== tid) return;
                if (minimized && window.usertypoRoomDock) window.usertypoRoomDock.expand();
                startCountdown(d.countdownEndsAt);
            });
            listen('tournament-match-ready', function (e) {
                var d = e.detail || {};
                if (d.tournamentId !== tid || !d.roomId) return;
                if (countdownKind === 'start') { pendingSeries = d.roomId; return; }
                // The state with this match follows; preview it on the bracket first.
                if (state && state.phase === 'running') setTimeout(maybePreviewNextMatch, 300);
            });
            listen('match-resumed', function (e) {
                var d = e.detail || {};
                if (d.tournament) applyState(d.tournament);
            });
            listen('tournament-removed', function (e) {
                var d = e.detail || {};
                if (d.tournamentId !== tid) return;
                toast(d.reason === 'entry'
                    ? 'You were removed: you can’t afford the new entry fee.'
                    : 'You were removed from the tournament.', 'person_remove');
                closed = true;
                intentionalLeave = true;
                exitToMultiplayer();
            });
            listen('room-kicked', function (e) {
                var d = e.detail || {};
                if (String(d.roomId || '') !== tid) return;
                toast('The host removed you from the tournament.', 'person_remove');
                closed = true;
                intentionalLeave = true;
                exitToMultiplayer();
            });
            listen('room-closed', function (e) {
                var payload = e.detail;
                if (!Array.isArray(payload) || String(payload[0] || '') !== tid) return;
                closed = true;
                intentionalLeave = true;
                exitToMultiplayer();
            });
            on(window, 'resize', function () { if (state && state.phase === 'waiting') syncOrbs(); });
            on(window, 'scroll', hideTooltip);

            if (window.usertypoRoomChat) {
                window.usertypoRoomChat.mount({
                    signal: signal,
                    getRoomId: function () { return tid; },
                    getSelfId: function () { return selfId; },
                    getPlayers: function () {
                        return activePlayers().map(function (p) { return { userId: p.userId, status: 'waiting' }; });
                    },
                    isMinimized: function () { return minimized; },
                    onMinimize: function (fn) { closeChatPanel = fn; },
                });
            }
        }

        function setMinimized(next) {
            minimized = !!next;
            if (minimized) {
                setInvitePanelOpen(false);
                closeEditModal();
                if (typeof closeChatPanel === 'function') {
                    try { closeChatPanel(); } catch (_) { /* ignore */ }
                }
            } else if (state && state.phase === 'waiting') {
                syncOrbs();
            }
        }

        var dockApi = {
            isMinimizable: function () { return !!tid && !closed && !!state && state.phase === 'waiting'; },
            setMinimized: setMinimized,
            getRoomName: function () { return (state && state.roomName) || 'Tournament'; },
            getRoomCode: function () { return code || ''; },
            leave: function () {
                intentionalLeave = true;
                closed = true;
                return tid ? mp.leaveRace(tid) : Promise.resolve();
            },
            cleanup: function () { cleanup(); },
        };

        async function init() {
            if (!mp) {
                window.navigateTo?.('/multiplayer');
                return;
            }
            bindUI();
            if (window.usertypoRoomDock) window.usertypoRoomDock.attach(dockApi);
            try {
                await mp.connect();
                selfId = (mp.getReadyState() || {}).userId || '';
                if (!selfId) throw new Error('Could not connect to multiplayer. Refresh and try again.');
                if (!tid && code) {
                    var joined = await mp.joinTournamentCode(code);
                    tid = joined.roomId;
                }
                if (!tid) throw new Error('Tournament not found.');
                window.usertypoTournamentFocus = tid;
                var res = await mp.syncTournament(tid);
                applyState(res.tournament);
            } catch (error) {
                toast(String(error && error.message || 'Tournament not found'), 'error');
                closed = true;
                setTimeout(function () { window.navigateTo?.('/multiplayer'); }, 1600);
            }
        }

        function cleanup() {
            if (rafId) cancelAnimationFrame(rafId);
            rafId = 0;
            if (countdownTimer) clearInterval(countdownTimer);
            countdownTimer = null;
            hideTooltip();
            var overlay = $('tn-countdown');
            if (overlay) overlay.classList.remove('is-visible');
            if (window.usertypoRoomDock) window.usertypoRoomDock.detach(dockApi);
            if (window.usertypoTournamentFocus === tid && !intentionalLeave) window.usertypoTournamentFocus = '';
            if (tid && mp) {
                if (!intentionalLeave && !closed && state && state.phase === 'waiting') {
                    // Navigated away from the waiting room without minimizing: leave it.
                    try { mp.leaveRace(tid); } catch (_) { /* ignore */ }
                } else if (!state || state.phase !== 'waiting') {
                    // Bracket set: keep our place, just close this page's connection.
                    mp.releaseTournamentSocket(tid);
                }
            }
            abort.abort();
            Object.keys(orbs).forEach(function (uid) { orbs[uid].el.remove(); });
            orbs = {};
            minimized = false;
        }

        return { init: init, cleanup: cleanup };
    }

    window.usertypoTournamentPage = { createController: createController };
})();
