/**
 * Tournament page — window.usertypoTournamentPage
 * Markup: pages/tournament.html. Server: workers/multiplayer (room type 'tournament').
 *
 * Waiting room: floating player orbs, invite (no bots), chat, host settings. It can be
 * minimized like a room (js/ui/room-dock.js). When the tournament is full the server
 * sets the bracket, takes the entries and starts a global 5-second countdown; then every
 * player goes to their own series on the duel page (/dual?room=…&tournament=…).
 * Later visits show the live bracket, and the winner screen at the end.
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

        // ---- Waiting room: floating orbs ----------------------------------------

        function arenaSize() {
            var el = $('tn-orbs');
            var r = el ? el.getBoundingClientRect() : { width: 800, height: 500 };
            return { w: Math.max(200, r.width), h: Math.max(200, r.height) };
        }

        function syncOrbs() {
            var host = $('tn-orbs');
            if (!host) return;
            var list = activePlayers();
            var keep = {};
            var size = arenaSize();
            list.forEach(function (p) {
                keep[p.userId] = true;
                var orb = orbs[p.userId];
                if (!orb) {
                    var el = document.createElement('div');
                    el.className = 'tn-orb';
                    host.appendChild(el);
                    var angle = Math.random() * Math.PI * 2;
                    var speed = 18 + Math.random() * 22; // px per second
                    orb = orbs[p.userId] = {
                        el: el,
                        x: 60 + Math.random() * Math.max(10, size.w - 200),
                        y: 140 + Math.random() * Math.max(10, size.h - 360),
                        vx: Math.cos(angle) * speed,
                        vy: Math.sin(angle) * speed,
                        key: '',
                    };
                }
                var key = [p.name, p.avatarUrl, p.level, state.hostUserId === p.userId, isHost(), p.userId === selfId].join('|');
                if (orb.key !== key) {
                    orb.key = key;
                    orb.el.classList.toggle('is-self', p.userId === selfId);
                    var kick = isHost() && p.userId !== selfId && state.phase === 'waiting'
                        ? '<button type="button" class="tn-orb__kick" data-kick="' + esc(p.userId) + '" title="Remove ' + esc(p.name) + '" aria-label="Remove ' + esc(p.name) + '">×</button>'
                        : '';
                    orb.el.innerHTML = '<div class="tn-orb__ring">' + avatarHtml(p, 'md') + kick + '</div>' +
                        '<div class="tn-orb__name">' + esc(p.name || 'Player') + '</div>' +
                        (state.hostUserId === p.userId ? '<div class="tn-orb__host">Host</div>' : '');
                }
            });
            Object.keys(orbs).forEach(function (uid) {
                if (keep[uid]) return;
                orbs[uid].el.remove();
                delete orbs[uid];
            });
            $('tn-waiting-count').textContent = list.length + ' / ' + (state ? state.size : 0);
            if (!rafId) rafId = requestAnimationFrame(tick);
        }

        function tick(now) {
            rafId = 0;
            if (signal.aborted || !state || state.phase !== 'waiting') return;
            var dt = lastFrame ? Math.min(0.05, (now - lastFrame) / 1000) : 0;
            lastFrame = now;
            var size = arenaSize();
            var minX = 16;
            var maxX = size.w - 104;
            var minY = 150; // keep clear of the title block
            var maxY = size.h - 250; // and of the counter + bottom bar
            if (maxY < minY + 40) maxY = minY + 40;
            Object.keys(orbs).forEach(function (uid) {
                var o = orbs[uid];
                // Small random drift so paths never repeat.
                o.vx += (Math.random() - 0.5) * 6 * dt;
                o.vy += (Math.random() - 0.5) * 6 * dt;
                var speed = Math.sqrt(o.vx * o.vx + o.vy * o.vy) || 1;
                if (speed > 45) { o.vx *= 45 / speed; o.vy *= 45 / speed; }
                if (speed < 12) { o.vx *= 12 / speed; o.vy *= 12 / speed; }
                o.x += o.vx * dt;
                o.y += o.vy * dt;
                if (o.x < minX) { o.x = minX; o.vx = Math.abs(o.vx); }
                if (o.x > maxX) { o.x = maxX; o.vx = -Math.abs(o.vx); }
                if (o.y < minY) { o.y = minY; o.vy = Math.abs(o.vy); }
                if (o.y > maxY) { o.y = maxY; o.vy = -Math.abs(o.vy); }
                o.el.style.transform = 'translate(' + o.x.toFixed(1) + 'px,' + o.y.toFixed(1) + 'px)';
            });
            rafId = requestAnimationFrame(tick);
        }

        // ---- Bracket, status, finish --------------------------------------------

        function myMatch() {
            return window.usertypoTournamentBracket ? window.usertypoTournamentBracket.findMatchFor(state, selfId) : null;
        }

        function paintBracket() {
            var bracket = window.usertypoTournamentBracket;
            if (bracket) {
                bracket.render($('tn-bracket'), state, selfId);
                $('tn-prizes').innerHTML = bracket.payoutsHtml(state);
            }
            var finished = state.phase === 'finished';
            var finishedEl = $('tn-finished');
            finishedEl.classList.toggle('hidden', !finished);
            finishedEl.classList.toggle('flex', finished);
            var status = '';
            var self = me();
            var match = myMatch();
            var nextBtn = $('tn-next-btn');
            nextBtn.classList.add('hidden');
            if (finished) {
                var winnerId = Object.keys(state.places || {}).find(function (uid) { return state.places[uid] === 1; });
                var winner = players().find(function (p) { return p.userId === winnerId; });
                $('tn-winner-name').textContent = winner ? winner.name : 'Winner';
                var won = state.payouts && winnerId ? Number(state.payouts[winnerId]) || 0 : 0;
                $('tn-winner-sub').innerHTML = winnerId === selfId
                    ? 'You won the tournament' + (won && window.usertypoStake ? ' · +' + window.usertypoStake.coin(won) : '')
                    : 'wins the tournament';
                status = 'Tournament finished.';
            } else if (state.phase === 'countdown') {
                status = 'The bracket is set. Your first match starts in a moment.';
            } else if (self && (self.out || self.forfeited)) {
                status = self.forfeited ? 'You left this tournament.' : 'You are out. You can keep watching the bracket or leave.';
            } else if (match && match.status === 'live' && match.roomId) {
                status = 'Your match is live.';
                nextBtn.classList.remove('hidden');
            } else if (match) {
                status = 'Waiting for your next opponent.';
            }
            $('tn-status').textContent = status;
        }

        function paintLeave() {
            var label = $('tn-leave-label');
            var self = me();
            if (!state || state.phase === 'waiting') label.textContent = 'Leave Tournament';
            else if (state.phase === 'finished' || !self || self.out || self.forfeited) label.textContent = 'Back to Multiplayer';
            else label.textContent = leaveArmed ? 'Click again to forfeit' : 'Forfeit & Leave';
        }

        function applyState(next) {
            if (!next || (tid && next.tournamentId && next.tournamentId !== tid)) return;
            var prevPhase = state ? state.phase : '';
            state = next;
            tid = next.tournamentId || tid;
            paintHeader();
            var waiting = state.phase === 'waiting';
            $('tn-view-waiting').classList.toggle('hidden', !waiting);
            $('tn-view-bracket').classList.toggle('hidden', waiting);
            $('tn-invite-container').classList.toggle('hidden', !waiting);
            if (!waiting) setInvitePanelOpen(false);
            if (waiting) syncOrbs();
            else paintBracket();
            paintLeave();
            // Bracket set while the waiting room is minimized: bring it back for the countdown.
            if (!waiting && minimized && window.usertypoRoomDock) window.usertypoRoomDock.expand();
            if (state.phase === 'countdown' && state.countdownEndsAt) showCountdown(state.countdownEndsAt);
            if (prevPhase === 'waiting' && !waiting) closeEditModal();
            // Running and our series is open (first visit after the countdown, or a reload).
            if (state.phase === 'running' && !countdownTimer) {
                var match = myMatch();
                if (match && match.status === 'live' && match.roomId && !seriesOpened[match.roomId]) {
                    var opened = Object.keys(seriesOpened).length;
                    // Auto-open only the first series from this page; later ones open from the duel page.
                    if (!opened && prevPhase === 'countdown') goToSeries(match.roomId);
                }
            }
        }

        // ---- Countdown + series ---------------------------------------------------

        function showCountdown(endsAt) {
            countdownEndsAt = Number(endsAt) || (Date.now() + 5000);
            var overlay = $('tn-countdown');
            var num = $('tn-countdown-num');
            overlay.hidden = false;
            if (countdownTimer) clearInterval(countdownTimer);
            function step() {
                var left = Math.ceil((countdownEndsAt - Date.now()) / 1000);
                if (left > 0) {
                    num.textContent = String(left);
                    return;
                }
                clearInterval(countdownTimer);
                countdownTimer = null;
                overlay.hidden = true;
                if (pendingSeries) {
                    var target = pendingSeries;
                    pendingSeries = null;
                    goToSeries(target);
                }
            }
            step();
            countdownTimer = setInterval(step, 200);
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
                showCountdown(d.countdownEndsAt);
            });
            listen('tournament-match-ready', function (e) {
                var d = e.detail || {};
                if (d.tournamentId !== tid || !d.roomId) return;
                if (countdownTimer) pendingSeries = d.roomId;
                else goToSeries(d.roomId);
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
            orbs = {};
            minimized = false;
        }

        return { init: init, cleanup: cleanup };
    }

    window.usertypoTournamentPage = { createController: createController };
})();
