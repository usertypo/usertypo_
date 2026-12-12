/**
 * Multiplayer client (Cloudflare Workers + Durable Objects).
 * Public API: window.usertypoMultiplayer
 */
(function () {
    'use strict';

    var nativeSetTimeout = window.setTimeout.bind(window);
    var nativeSetInterval = window.setInterval.bind(window);
    var socket = null;
    var connectPromise = null;
    var readyState = null;
    var listings = [];
    var roomListings = [];
    var tournamentListings = [];
    /** Series already announced (match-ready arrives on both sockets). */
    var handledSeriesIds = {};
    var handledClosedRoomId = '';
    var pendingMatches = {};
    var activeRoomId = '';
    var activeRoomIsBot = false;
    var pendingLeaveRoomId = null;
    var lastAuthIdentity = null;
    var pendingDuelFlowId = '';

    var availabilityStatus = 'unknown';
    var availabilityEvalTimer = null;
    var availabilityPollId = null;
    var unavailableSince = 0;
    var AVAILABILITY_DEBOUNCE_MS = 10000;
    var AVAILABILITY_OFFLINE_DEBOUNCE_MS = 2000;
    var AVAILABILITY_POLL_MS = 30000;
    var AVAILABILITY_MESSAGES = {
        offline: 'You appear to be offline. Check your internet connection and try again.',
        maintenance: 'Multiplayer is currently unavailable. Try reloading the page, or try again later.',
    };

    function setAvailabilityStatus(status) {
        if (status !== 'up' && status !== 'offline' && status !== 'maintenance' && status !== 'unknown') return;
        if (availabilityStatus === status) return;
        availabilityStatus = status;
        dispatch('availability', {
            status: status,
            message: status === 'offline'
                ? AVAILABILITY_MESSAGES.offline
                : status === 'maintenance'
                    ? AVAILABILITY_MESSAGES.maintenance
                    : '',
        });
    }

    function getAvailability() {
        return {
            status: availabilityStatus,
            message: availabilityStatus === 'offline'
                ? AVAILABILITY_MESSAGES.offline
                : availabilityStatus === 'maintenance'
                    ? AVAILABILITY_MESSAGES.maintenance
                    : '',
        };
    }

    function scheduleAvailabilityEval(delayMs) {
        if (availabilityEvalTimer) clearTimeout(availabilityEvalTimer);
        availabilityEvalTimer = nativeSetTimeout(function () {
            availabilityEvalTimer = null;
            evaluateAvailability();
        }, typeof delayMs === 'number' ? delayMs : 500);
    }

    function probeSiteReachable() {
        var origin = window.location.origin || '';
        if (!origin) return Promise.resolve(true);
        var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        var timeoutId = null;
        if (controller) {
            timeoutId = nativeSetTimeout(function () {
                try { controller.abort(); } catch (_) { /* ignore */ }
            }, 5000);
        }
        return fetch(origin + '/', {
            method: 'HEAD',
            cache: 'no-store',
            credentials: 'same-origin',
            signal: controller ? controller.signal : undefined,
        }).then(function (res) {
            if (timeoutId) clearTimeout(timeoutId);
            return !!(res && (res.ok || res.status === 304));
        }).catch(function () {
            if (timeoutId) clearTimeout(timeoutId);
            return false;
        });
    }

    function evaluateAvailability() {
        // Browser offline is authoritative — do not wait on a stale readyState/socket.
        if (navigator.onLine === false) {
            if (!unavailableSince) unavailableSince = Date.now();
            setAvailabilityStatus('offline');
            return Promise.resolve();
        }

        var lobbyAlive = !!(socket && readyState && (
            typeof socket.isLobbyReady === 'function'
                ? socket.isLobbyReady()
                : !!(socket.connected && socket.active)
        ));
        if (lobbyAlive) {
            unavailableSince = 0;
            setAvailabilityStatus('up');
            return Promise.resolve();
        }

        return probeSiteReachable().then(function (siteUp) {
            if (navigator.onLine === false) {
                if (!unavailableSince) unavailableSince = Date.now();
                setAvailabilityStatus('offline');
                return;
            }

            var lobbyAliveNow = !!(socket && readyState && (
                typeof socket.isLobbyReady === 'function'
                    ? socket.isLobbyReady()
                    : !!(socket.connected && socket.active)
            ));
            if (lobbyAliveNow) {
                unavailableSince = 0;
                setAvailabilityStatus('up');
                return;
            }

            var now = Date.now();

            if (!siteUp) {
                if (!unavailableSince) unavailableSince = now;
                if (now - unavailableSince >= AVAILABILITY_OFFLINE_DEBOUNCE_MS) {
                    setAvailabilityStatus('offline');
                } else {
                    scheduleAvailabilityEval(AVAILABILITY_OFFLINE_DEBOUNCE_MS - (now - unavailableSince) + 100);
                }
                return;
            }

            if (!unavailableSince) unavailableSince = now;
            if (now - unavailableSince < AVAILABILITY_DEBOUNCE_MS) {
                scheduleAvailabilityEval(AVAILABILITY_DEBOUNCE_MS - (now - unavailableSince) + 100);
                return;
            }

            if (socket && socket.connected && !readyState) {
                scheduleAvailabilityEval(3000);
                return;
            }

            setAvailabilityStatus('maintenance');
        });
    }

    function startAvailabilityMonitor() {
        window.addEventListener('online', function () {
            unavailableSince = 0;
            setAvailabilityStatus('unknown');
            scheduleAvailabilityEval(500);
        });
        window.addEventListener('offline', function () {
            unavailableSince = Date.now();
            setAvailabilityStatus('offline');
        });
        scheduleAvailabilityEval(1500);
        if (!availabilityPollId) {
            availabilityPollId = nativeSetInterval(function () {
                if (navigator.onLine === false) {
                    setAvailabilityStatus('offline');
                    return;
                }
                if (availabilityStatus === 'up') {
                    var lobbyAlive = !!(socket && readyState && (
                        typeof socket.isLobbyReady === 'function'
                            ? socket.isLobbyReady()
                            : !!(socket.connected && socket.active)
                    ));
                    if (!lobbyAlive) evaluateAvailability();
                    return;
                }
                evaluateAvailability();
            }, AVAILABILITY_POLL_MS);
        }
    }

    function duelFlowNotify(partial) {
        var row = Object.assign({
            type: 'duel_notice',
            title: 'Duel accepted',
            body: '',
            data: {},
        }, partial || {});
        if (!row.id) row.id = pendingDuelFlowId || ('duel-flow:' + Date.now());
        pendingDuelFlowId = row.id;
        return notify(row);
    }

    function dispatch(name, detail) {
        try {
            window.dispatchEvent(new CustomEvent('usertypo:multiplayer:' + name, { detail: detail }));
        } catch (_) { /* ignore */ }
    }

    function notify(note, options) {
        if (window.usertypoNotifications && window.usertypoNotifications.addEphemeral) {
            return window.usertypoNotifications.addEphemeral(note, options);
        }
        if (window.usertypoNotifications && window.usertypoNotifications.showToast) {
            window.usertypoNotifications.showToast(note.title || note.body || 'Multiplayer notification', 'swords');
        }
        return null;
    }

    function navigateToRoom(roomId, roomCode) {
        if (!roomId) return;
        var params = { room: roomId };
        if (roomCode) params.code = String(roomCode);
        var url = '/room?' + new URLSearchParams(params).toString();
        if (typeof window.navigateTo === 'function') {
            window.navigateTo(url);
            return;
        }
        if (window.usertypoMobile && typeof window.usertypoMobile.blockMultiplayerIfMobile === 'function'
            && window.usertypoMobile.blockMultiplayerIfMobile()) {
            return;
        }
        window.location.href = url;
    }

    function navigateToTournament(tournamentId, code) {
        if (!tournamentId) return;
        var params = { t: tournamentId };
        if (code) params.code = String(code);
        var url = '/tournament?' + new URLSearchParams(params).toString();
        if (typeof window.navigateTo === 'function') {
            window.navigateTo(url);
            return;
        }
        window.location.href = url;
    }

    /** A tournament series is a duel on its own server; the page knows it belongs to tournament `tournamentId`. */
    function navigateToSeries(roomId, tournamentId) {
        if (!roomId) return;
        var url = '/dual?' + new URLSearchParams({ room: roomId, tournament: String(tournamentId || '') }).toString();
        if (typeof window.navigateTo === 'function') {
            window.navigateTo(url);
            return;
        }
        window.location.href = url;
    }

    function navigateToMatch(roomId) {
        if (!roomId) return;
        var url = '/dual?' + new URLSearchParams({ room: roomId }).toString();
        if (typeof window.navigateTo === 'function') {
            window.navigateTo(url);
            return;
        }
        if (window.usertypoMobile && typeof window.usertypoMobile.blockMultiplayerIfMobile === 'function'
            && window.usertypoMobile.blockMultiplayerIfMobile()) {
            return;
        }
        window.location.href = url;
    }

    function friendlyError(code) {
        var messages = {
            unauthorized: 'Sign in to challenge friends.',
            friend_offline: 'That friend is no longer online.',
            not_friends: 'You can only challenge friends.',
            blocked: 'This player has blocked you.',
            invite_not_found: 'That duel request has expired.',
            listing_unavailable: 'That duel is no longer available.',
            already_searching: 'You cannot create a duel while already looking for a duel.',
            own_listing: 'You cannot join your own duel.',
            stake_guest: 'Sign in to play for coins.',
            stake_level: 'Paid matches unlock at level 3.',
            stake_insufficient: 'Not enough coins for this match.',
            stake_unavailable: 'Coins are unavailable right now. Try again in a moment.',
            room_changed: 'The room changed. Press Ready again.',
            already_in_match: 'You are already in a match.',
            friend_in_match: 'That player is in a match.',
            room_not_found: 'Room not found. Check the Room ID and try again.',
            room_full: 'This room is full.',
            race_not_active: 'This race is no longer active.',
            race_not_found: 'Race not found.',
            early_progress: 'Race has not started yet.',
            player_not_active: 'You are not in this race.',
            room_unavailable: 'Room not found. Check the Room ID and try again.',
            not_enough_ready: 'At least 3 players must be ready to start.',
            players_not_ready: 'Some players are still not ready.',
            already_in_room: 'That player is already in the room.',
            forbidden: 'You do not have permission to do that.',
            server_capacity: 'The multiplayer server is currently full.',
            rate_limited: 'Too many multiplayer actions. Please wait a moment.',
            timeout: 'Multiplayer server did not respond.',
            offline: 'Could not reach the multiplayer server.',
            race_connect_failed: 'Could not connect to the race server.',
            rematch_unavailable: 'Rematch is no longer available for this match.',
            connect_race_socket: 'Lost connection to the race. Reconnecting — try again.',
            missing_room: 'Room not found. Check the Room ID and try again.',
            chat_rate_limited: 'Slow down — you can send 5 messages every 10 seconds.',
            chat_too_long: 'Messages can be up to 500 characters.',
            chat_empty: 'Type a message first.',
            tournament_not_found: 'Tournament not found. Check the code and try again.',
            tournament_started: 'This tournament has already started.',
            tournament_locked: 'Settings are locked once the bracket is set.',
            tournament_too_small: 'More players have joined than that size allows.',
            not_in_room: 'You’re no longer in this room.',
        };
        return messages[code] || String(code || 'Multiplayer request failed.');
    }

    function isRaceBoundEvent(event) {
        if (String(event || '') === 'race:rematch') return false;
        if (window.usertypoMultiplayerCf && typeof window.usertypoMultiplayerCf.isRaceEvent === 'function') {
            return window.usertypoMultiplayerCf.isRaceEvent(event);
        }
        var e = String(event || '');
        if (e.indexOf('match:') === 0 || e.indexOf('race:') === 0) return true;
        return e === 'room:ready'
            || e === 'room:update-config'
            || e === 'room:add-bot'
            || e === 'room:remove-player'
            || e === 'room:start'
            || e === 'room:return-lobby';
    }

    function roomIdForRaceEvent(event, payload) {
        if (activeRoomId) return String(activeRoomId);
        if (
            event === 'match:join'
            || event === 'match:resume'
            || event === 'race:leave'
            || event === 'race:rematch'
            || event === 'room:ready'
            || event === 'room:return-lobby'
            || event === 'room:add-bot'
        ) {
            return String(payload || '');
        }
        if (Array.isArray(payload) && payload[0]) return String(payload[0]);
        if (payload && typeof payload === 'object' && payload.roomId) return String(payload.roomId);
        return '';
    }

    /** Type Shooter requests. In-match ones carry {roomId} and go to that match's socket. */
    function shooterRequest(event, payload, timeoutMs) {
        return ensureConnected().then(function (activeSocket) {
            var prepare = Promise.resolve();
            var rid = payload && payload.roomId ? String(payload.roomId) : '';
            if (rid && isRaceBoundEvent(event) && typeof activeSocket.ensureRaceConnected === 'function') {
                prepare = activeSocket.ensureRaceConnected(rid);
            }
            return prepare.then(function () {
                return new Promise(function (resolve, reject) {
                    var done = false;
                    var timer = nativeSetTimeout(function () {
                        if (done) return;
                        done = true;
                        reject(new Error('Multiplayer server did not respond.'));
                    }, timeoutMs || 10000);
                    activeSocket.emit(event, payload, function (res) {
                        if (done) return;
                        done = true;
                        clearTimeout(timer);
                        if (!res || res.ok === false) {
                            var err = new Error(friendlyError(res && res.error));
                            err.code = res && res.error;
                            reject(err);
                            return;
                        }
                        resolve(res);
                    });
                });
            });
        });
    }

    /** One correct letter in a Type Shooter match (no ack; the result comes back as shooter:prog). */
    function shooterKey(roomId, shapeId, count) {
        if (!socket || !roomId) return;
        socket.emit('shooter:key', [String(roomId), shapeId, count]);
    }

    /** Use the held power-up (the result comes back as shooter:used). */
    function shooterUse(roomId) {
        if (!socket || !roomId) return;
        socket.emit('shooter:use', [String(roomId)]);
    }

    /** One correct letter in a Tug of Type match (the result comes back as tug:prog / tug:pull). */
    function tugKey(roomId, idx, count) {
        if (!socket || !roomId) return;
        socket.emit('tug:key', [String(roomId), idx, count]);
    }

    /** Type Fighter: one correct letter (results: fighter:prog / fighter:ko / fighter:reject). */
    function fighterKey(roomId, round, idx, count) {
        if (!socket || !roomId) return;
        socket.emit('fighter:key', [String(roomId), round, idx, count]);
    }
    /** Type Fighter: a wrong letter (it breaks your clean streak on the server). */
    function fighterMiss(roomId, round) {
        if (!socket || !roomId) return;
        socket.emit('fighter:miss', [String(roomId), round]);
    }
    /** Type Fighter: spend a full EX meter (the result comes back as fighter:ex). */
    function fighterEx(roomId, round) {
        if (!socket || !roomId) return;
        socket.emit('fighter:ex', [String(roomId), round]);
    }

    /** One correct letter from the Type Bomb holder (results: bomb:prog / bomb:pass / bomb:reject). */
    function bombKey(roomId, round, wordIdx, count) {
        if (!socket || !roomId) return;
        socket.emit('bomb:key', [String(roomId), round, wordIdx, count]);
    }

    function shooterLeaveSocket() {
        if (socket && typeof socket.closeRace === 'function') socket.closeRace();
    }

    function emitAck(event, payload, timeoutMs) {
        return ensureConnected().then(function (activeSocket) {
            var prepare = Promise.resolve();
            // Connect the race DO before starting the ack timer — otherwise Ready/bot/progress
            // time out while the race WebSocket is still authenticating.
            if (isRaceBoundEvent(event) && typeof activeSocket.ensureRaceConnected === 'function') {
                var rid = roomIdForRaceEvent(event, payload);
                if (rid) prepare = activeSocket.ensureRaceConnected(rid);
            }
            return prepare.then(function () {
                return new Promise(function (resolve, reject) {
                    var settled = false;
                    var timeout = nativeSetTimeout(function () {
                        if (settled) return;
                        settled = true;
                        reject(new Error('Multiplayer server did not respond.'));
                    }, timeoutMs || 8000);
                    activeSocket.emit(event, payload, function (response) {
                        if (settled) return;
                        settled = true;
                        clearTimeout(timeout);
                        if (!response || response.ok === false) {
                            reject(new Error(friendlyError(response && response.error)));
                            return;
                        }
                        resolve(response);
                    });
                });
            });
        });
    }

    function resumeActiveRoom(activeSocket) {
        var resumeRoomId = activeRoomId;
        if (!resumeRoomId || !activeSocket) return;
        activeSocket.emit('match:resume', resumeRoomId, function (response) {
            if (!response || response.ok === false) {
                if (response && response.error === 'room_unavailable' && activeRoomId === resumeRoomId) {
                    activeRoomId = '';
                }
                return;
            }
            dispatch('match-resumed', response);
            // Replay finished results after reconnect so dual/room stats can paint.
            if (response.state === 'finished' && Array.isArray(response.results)) {
                dispatch('race-finished', [
                    resumeRoomId,
                    response.finishReason || 'complete',
                    response.results,
                    response.opponentLeft ? 1 : 0,
                    (response.room && (response.room.reason || response.room.type)) || '',
                ]);
            }
            // Only replay live race-start when the server says the race is still active.
            // Never invent a new race UI after the room has finished.
            if (response.race && response.state === 'racing') {
                dispatch('race-start', response.race);
            } else if (response.state === 'countdown' && response.countdown != null) {
                dispatch('race-countdown', [
                    resumeRoomId,
                    response.countdown,
                    response.countdownEndsAt || null,
                ]);
            }
        });
    }

    function bindSocketEvents(activeSocket) {
        activeSocket.on('connect', function () {
            unavailableSince = 0;
            if (!readyState) setAvailabilityStatus('unknown');
            scheduleAvailabilityEval(5000);
            dispatch('connected', { socketId: activeSocket.id });
        });
        activeSocket.on('disconnect', function (reason) {
            readyState = null;
            if (navigator.onLine === false) {
                unavailableSince = Date.now();
                setAvailabilityStatus('offline');
            } else {
                scheduleAvailabilityEval(1500);
            }
            dispatch('disconnected', { reason: reason });
            // Heal in the background so create/join/ready do not wait for a full page reload.
            nativeSetTimeout(healConnection, 250);
        });
        activeSocket.on('connect_error', function (error) {
            scheduleAvailabilityEval(2000);
            dispatch('error', { code: 'connection_failed', message: error && error.message });
        });
        activeSocket.on('multiplayer:ready', function (state) {
            unavailableSince = 0;
            setAvailabilityStatus('up');
            readyState = state;
            if (state && state.userId) {
                lastAuthIdentity = String(state.userId);
            }
            listings = Array.isArray(state.listings) ? state.listings : [];
            roomListings = Array.isArray(state.roomListings) ? state.roomListings : [];
            tournamentListings = Array.isArray(state.tournamentListings) ? state.tournamentListings : tournamentListings;
            dispatch('ready', state);
            dispatch('listings', listings.slice());
            dispatch('roomListings', roomListings.slice());
            dispatch('tournamentListings', tournamentListings.slice());
            if (activeRoomId) {
                resumeActiveRoom(activeSocket);
                if (pendingLeaveRoomId) {
                    var leaveTarget = pendingLeaveRoomId;
                    pendingLeaveRoomId = null;
                    activeSocket.emit('race:leave', leaveTarget, function () { /* best-effort */ });
                }
            } else if (pendingLeaveRoomId) {
                var leaveOnly = pendingLeaveRoomId;
                pendingLeaveRoomId = null;
                activeSocket.emit('race:leave', leaveOnly, function () { /* best-effort */ });
            }
        });
        activeSocket.on('multiplayer:error', function (payload) {
            dispatch('error', { code: payload && payload[0] || 'server_error' });
        });
        activeSocket.on('multiplayer:presence', function (payload) {
            dispatch('presence', payload);
        });
        activeSocket.on('duel:listings', function (rows) {
            listings = Array.isArray(rows) ? rows : [];
            dispatch('listings', listings.slice());
        });
        activeSocket.on('room:listings', function (rows) {
            roomListings = Array.isArray(rows) ? rows : [];
            dispatch('roomListings', roomListings.slice());
        });
        activeSocket.on('tournament:listings', function (rows) {
            tournamentListings = Array.isArray(rows) ? rows : [];
            dispatch('tournamentListings', tournamentListings.slice());
        });
        // Your next series is ready. Pages in this tournament handle it themselves;
        // anywhere else on the site you get a notification with a Join button.
        activeSocket.on('tournament:match-ready', function (payload) {
            if (!payload || !payload.roomId) return;
            if (handledSeriesIds[payload.roomId]) return;
            handledSeriesIds[payload.roomId] = true;
            dispatch('tournament-match-ready', payload);
            if (window.usertypoTournamentFocus === payload.tournamentId) return;
            notify({
                id: 'tournament-series:' + payload.roomId,
                type: 'room_invite',
                title: 'Your tournament match is ready',
                body: 'Against ' + (payload.opponentName || 'your opponent') + '. Join within 30 seconds or it is forfeited.',
                data: { roomId: payload.roomId },
                _actions: [{
                    label: 'Join',
                    resolve: false,
                    run: function () { navigateToSeries(payload.roomId, payload.tournamentId); },
                }],
            });
        });
        // ── Type Shooter 2-player ──
        activeSocket.on('shooter:incoming', function (invite) {
            if (!invite || !invite.inviteId) return;
            notify({
                id: 'shooter-invite:' + invite.inviteId,
                type: 'duel_request',
                title: (invite.fromName || 'A friend') + ' invited you to ' + (invite.game === 'tug' ? 'Tug of Type' : invite.game === 'bomb' ? 'Type Bomb'
                    : invite.game === 'fighter' ? 'Type Fighter' : 'Type Shooter'),
                body: invite.game === 'tug' ? 'Out-type them to pull the rope your way.'
                    : invite.game === 'fighter' ? 'Type faster than them to land your hits. Best of 3 rounds.'
                    : invite.game === 'bomb' ? 'Type the word to pass the bomb. Don\u2019t be holding it when it blows.'
                    : 'First to ' + (invite.goal || 100) + ' coins wins.',
                data: { inviteId: invite.inviteId },
                _actions: [
                    {
                        label: 'Accept',
                        run: function () {
                            return shooterRequest('shooter:respond', { inviteId: invite.inviteId, accept: true });
                        },
                    },
                    {
                        label: 'Decline',
                        run: function () {
                            return shooterRequest('shooter:respond', { inviteId: invite.inviteId, accept: false });
                        },
                    },
                ],
            });
            dispatch('shooter-incoming', invite);
        });
        activeSocket.on('shooter:ready', function (match) {
            if (!match || !match.roomId) return;
            window.__usertypoShooterMatch = match;
            var tug = match.game === 'tug', bomb = match.game === 'bomb', fighter = match.game === 'fighter';
            var gamePath = tug ? '/minigames/tug-of-type' : bomb ? '/minigames/type-bomb' : fighter ? '/minigames/type-fighter' : '/minigames/type-shooter';
            var gameApi = tug ? window.usertypoTugOfType : bomb ? window.usertypoTypeBomb : fighter ? window.usertypoTypeFighter : window.usertypoTypeShooter;
            var onPage = window.location.pathname.replace(/\/$/, '') === gamePath
                && gameApi && gameApi.isMounted && gameApi.isMounted();
            if (!onPage) {
                var url = gamePath + '?' + new URLSearchParams({ match: match.roomId }).toString();
                if (typeof window.navigateTo === 'function') window.navigateTo(url);
                else window.location.href = url;
            }
            dispatch('shooter-ready', match);
        });
        ['shooter:listings', 'shooter:declined', 'shooter:expired', 'shooter:start', 'shooter:prog',
            'shooter:reject', 'shooter:clash', 'shooter:end', 'shooter:cube', 'shooter:cprog', 'shooter:power',
            'shooter:used', 'shooter:rematch-ask', 'shooter:rematch-off',
            'tug:prog', 'tug:pull', 'tug:reject',
            'fighter:prog', 'fighter:ex', 'fighter:ko', 'fighter:reject',
            'bomb:round', 'bomb:word', 'bomb:prog', 'bomb:pass', 'bomb:reject', 'bomb:blink', 'bomb:boom'].forEach(function (name) {
            activeSocket.on(name, function (payload) {
                dispatch(name.replace(':', '-'), payload);
            });
        });
        activeSocket.on('duel:incoming', function (invite) {
            notify({
                id: 'duel-invite:' + invite.inviteId,
                type: 'duel_request',
                title: invite.fromName + ' challenged you to a duel',
                body: describeConfig(invite.config),
                data: { inviteId: invite.inviteId },
                _actions: [
                    {
                        label: 'Accept',
                        run: function () {
                            duelFlowNotify({
                                id: 'duel-flow:' + invite.inviteId,
                                type: 'duel_notice',
                                title: 'Duel accepted — preparing match…',
                            });
                            return respondToChallenge(invite.inviteId, true);
                        },
                    },
                    {
                        label: 'Reject',
                        run: function () { return respondToChallenge(invite.inviteId, false); },
                    },
                ],
            });
            dispatch('incoming', invite);
        });
        activeSocket.on('duel:accepted', function (payload) {
            var key = (payload && (payload.inviteId || payload.listingId)) || String(Date.now());
            duelFlowNotify({
                id: 'duel-flow:' + key,
                type: 'duel_notice',
                title: 'Duel accepted — preparing match…',
            });
            dispatch('accepted', payload);
        });
        activeSocket.on('duel:ready', function (match) {
            pendingMatches[match.roomId] = match;
            var isBot = match.reason === 'bot';
            var autoJoinBot = isBot
                && window.DualMatch
                && typeof window.DualMatch.consumeAutoJoinBotMatch === 'function'
                && window.DualMatch.consumeAutoJoinBotMatch();
            dispatch('match-ready', match);
            if (autoJoinBot) {
                pendingDuelFlowId = '';
                navigateToMatch(match.roomId);
                return;
            }
            duelFlowNotify({
                id: pendingDuelFlowId || ('duel-flow:' + match.roomId),
                type: 'duel_ready',
                title: isBot ? 'No player found — bot match ready' : 'Duel accepted — match ready',
                body: (isBot ? 'You will race against TypeBot. ' : '') + 'Click Join when you are ready.',
                data: { roomId: match.roomId },
                _actions: [{
                    label: 'Join',
                    resolve: false,
                    run: function () {
                        pendingDuelFlowId = '';
                        navigateToMatch(match.roomId);
                    },
                }],
            });
        });
        activeSocket.on('duel:search-timeout', function (payload) {
            dispatch('search-timeout', payload || {});
        });
        activeSocket.on('duel:rejected', function (payload) {
            notify({
                id: 'duel-rejected:' + payload[0],
                type: 'duel_rejected',
                title: (payload[2] || 'Your friend') + ' rejected your duel request',
                body: 'You can send another challenge whenever they are ready.',
            });
            dispatch('rejected', payload);
        });
        activeSocket.on('duel:expired', function (payload) {
            notify({
                id: 'duel-expired:' + payload[0],
                type: 'duel_notice',
                title: 'Duel request expired',
                body: 'The request was not accepted while both players were online.',
            });
            dispatch('expired', payload);
        });
        activeSocket.on('room:invite', function (invite) {
            if (!invite || !invite.roomId) return;
            if (invite.kind === 'tournament') {
                notify({
                    id: 'tournament-invite:' + invite.roomId + ':' + (invite.fromUserId || ''),
                    type: 'room_invite',
                    title: (invite.fromName || 'A friend') + ' invited you to a tournament',
                    body: (invite.roomName || 'Tournament') + ' · Code ' + (invite.roomCode || ''),
                    data: { roomId: invite.roomId, roomCode: invite.roomCode },
                    _actions: [{
                        label: 'Join',
                        resolve: false,
                        run: function () {
                            return joinTournamentCode(invite.roomCode).then(function (response) {
                                navigateToTournament(response.roomId, invite.roomCode);
                            });
                        },
                    }],
                });
                dispatch('room-invite', invite);
                return;
            }
            notify({
                id: 'room-invite:' + invite.roomId + ':' + (invite.fromUserId || ''),
                type: 'room_invite',
                title: (invite.fromName || 'A friend') + ' invited you to a room',
                body: (invite.roomName || 'Private Room') + ' · Room ' + (invite.roomCode || ''),
                data: { roomId: invite.roomId, roomCode: invite.roomCode },
                _actions: [{
                    label: 'Join',
                    resolve: false,
                    run: function () {
                        return joinRoomCode(invite.roomCode).then(function (response) {
                            navigateToRoom(response.roomId, invite.roomCode);
                        });
                    },
                }],
            });
            dispatch('room-invite', invite);
        });
        activeSocket.on('room:host-ready', function (payload) {
            if (!payload || !payload.roomId) return;
            if (window.usertypoNotifications && window.usertypoNotifications.showToast) {
                window.usertypoNotifications.showToast(
                    'The host is ready — ' + (payload.hostName || 'The host') + ' is waiting to start.',
                    'flag'
                );
            }
            dispatch('room-host-ready', payload);
        });
        // Relayed over the lobby socket so it still arrives when the race socket went stale.
        activeSocket.on('room:match-starting', function (payload) {
            var startingRoomId = payload && payload.roomId ? String(payload.roomId) : '';
            if (!startingRoomId || startingRoomId !== activeRoomId) return;
            dispatch('room-match-starting', payload);
        });
        activeSocket.on('room:closed', function (payload) {
            var roomId = Array.isArray(payload) ? payload[0] : '';
            var reason = Array.isArray(payload) ? payload[1] : '';
            // Inactivity closes arrive on both the race and lobby sockets; handle once.
            if (roomId && handledClosedRoomId === String(roomId)) return;
            if (roomId) handledClosedRoomId = String(roomId);
            if (activeRoomId && roomId && activeRoomId === String(roomId)) activeRoomId = '';
            var isTournament = Array.isArray(payload) && payload[3] === 'tournament';
            var titles = isTournament ? {
                inactivity: 'Tournament closed due to inactivity',
                closed: 'Tournament closed',
            } : {
                'host-left': 'The host left — room closed',
                inactivity: 'Room closed due to inactivity',
                empty: 'Room closed',
                closed: 'Room closed',
            };
            notify({
                id: 'room-closed:' + roomId,
                type: 'room_notice',
                title: titles[reason] || titles.closed,
                body: window.usertypoRoomDock && window.usertypoRoomDock.isActive()
                    ? 'Your minimized room has closed.'
                    : 'You were returned to the multiplayer page.',
            });
            dispatch('room-closed', payload);
        });
        // Paid matches: the server took, paid or refunded coins. Show the new balance
        // in the header (red count down, green count up).
        activeSocket.on('wallet:changed', function (payload) {
            var wallet = window.usertypoWallet;
            if (!wallet) return;
            if (payload && typeof payload.balance === 'number') wallet.setBalance(payload.balance);
            else if (typeof wallet.refreshAnimated === 'function') wallet.refreshAnimated();
        });
        activeSocket.on('room:kicked', function (payload) {
            var kickedRoomId = payload && payload.roomId ? String(payload.roomId) : '';
            if (activeRoomId && kickedRoomId && activeRoomId === kickedRoomId) activeRoomId = '';
            dispatch('room-kicked', payload || {});
        });
        [
            'race:joined', 'race:countdown', 'race:start', 'race:progress', 'race:cursor',
            'race:finished', 'race:player-left', 'race:invalid', 'race:rematch-state',
            'race:rematch-start', 'race:chat', 'race:chat-typing', 'room:state',
            'room:return-lobby-state', 'room:returned-to-lobby',
            'race:pot', 'race:payout', 'race:stake-failed', 'race:series',
            'tournament:state', 'tournament:countdown', 'tournament:finished', 'tournament:removed',
        ].forEach(function (eventName) {
            activeSocket.on(eventName, function (payload) {
                if (eventName === 'race:finished') {
                    var finishedType = Array.isArray(payload) ? payload[4] : '';
                    // Keep dual room membership for rematch; rooms stay for return-to-lobby.
                    if (finishedType !== 'custom'
                        && finishedType !== 'tmatch'
                        && finishedType !== 'friend'
                        && finishedType !== 'public'
                        && finishedType !== 'bot') {
                        activeRoomId = '';
                    }
                }
                if (eventName === 'room:returned-to-lobby' && payload && payload.roomId) {
                    activeRoomId = String(payload.roomId);
                }
                dispatch(eventName.replace(/:/g, '-'), payload);
            });
        });
    }

    function getOrCreateGuestId() {
        var key = 'usertypo:guest-id';
        try {
            var existing = localStorage.getItem(key);
            if (existing && /^guest_[a-z0-9-]{8,80}$/i.test(existing)) return existing;
        } catch (_) { /* ignore */ }
        var id = 'guest_' + (window.crypto && typeof window.crypto.randomUUID === 'function'
            ? window.crypto.randomUUID()
            : (Date.now().toString(16) + Math.random().toString(16).slice(2, 10)));
        try { localStorage.setItem(key, id); } catch (_) { /* ignore */ }
        return id;
    }

    function ensureCfTransport() {
        if (window.usertypoMultiplayerCf) return Promise.resolve();
        return new Promise(function (resolve, reject) {
            var script = document.createElement('script');
            script.src = '/js/api/multiplayer-cf-transport.js?v=18';
            script.async = true;
            script.onload = function () {
                if (window.usertypoMultiplayerCf) resolve();
                else reject(new Error('Cloudflare multiplayer transport is not loaded.'));
            };
            script.onerror = function () {
                reject(new Error('Cloudflare multiplayer transport is not loaded.'));
            };
            document.head.appendChild(script);
        });
    }

    async function resolveSocketAuth() {
        await window.usertypoAuth.ready();
        var state = window.usertypoAuth.getState();
        if (state && state.isSignedIn) {
            for (var attempt = 0; attempt < 10; attempt += 1) {
                if (window.Clerk && window.Clerk.session) {
                    try {
                        var token = await window.Clerk.session.getToken();
                        if (token) return { token: token, mobile: isMobileDevice() };
                    } catch (_) { /* retry */ }
                }
                await new Promise(function (resolve) {
                    nativeSetTimeout(resolve, 200);
                });
            }
            throw new Error('Could not obtain a sign-in token for multiplayer.');
        }
        return { guestId: getOrCreateGuestId(), mobile: isMobileDevice() };
    }

    /** Sent with auth so other players see a phone icon next to this player's name. */
    function isMobileDevice() {
        return !!(window.usertypoMobile && typeof window.usertypoMobile.isMobileClient === 'function' && window.usertypoMobile.isMobileClient());
    }

    function authPayloadCallback(callback) {
        resolveSocketAuth()
            .then(function (payload) { callback(payload); })
            .catch(function (error) {
                callback({ authError: error && error.message ? error.message : 'auth_failed' });
            });
    }

    async function ensureConnected() {
        var lobbyOk = !!(socket && readyState && (
            typeof socket.isLobbyReady === 'function'
                ? socket.isLobbyReady()
                : (socket.connected && socket.active)
        ));
        if (lobbyOk) {
            var authState = window.usertypoAuth.getState();
            if (authState && authState.isSignedIn && authState.user && authState.user.id) {
                var expectedId = String(authState.user.id);
                if (String(readyState.userId) !== expectedId) {
                    socket.disconnect();
                    socket = null;
                    readyState = null;
                } else {
                    return socket;
                }
            } else {
                return socket;
            }
        }
        if (connectPromise) return connectPromise;
        connectPromise = (async function () {
            if (!window.usertypoAuth) throw new Error('Authentication is not loaded.');
            await window.usertypoAuth.ready();
            if (!socket) {
                await ensureCfTransport();
                socket = window.usertypoMultiplayerCf.createSocket({ auth: authPayloadCallback });
                bindSocketEvents(socket);
            }
            // Always reopen when lobby is dead — do not trust socket.active alone.
            await socket.connect();
            if (!readyState) {
                await new Promise(function (resolve, reject) {
                    var timeout = nativeSetTimeout(function () {
                        reject(new Error('Could not connect to the multiplayer server.'));
                    }, 20_000);
                    socket.once('multiplayer:ready', function () {
                        clearTimeout(timeout);
                        resolve();
                    });
                });
            }
            var signedIn = window.usertypoAuth.getState();
            if (signedIn && signedIn.isSignedIn && signedIn.user && signedIn.user.id && readyState) {
                var expectedUserId = String(signedIn.user.id);
                if (String(readyState.userId) !== expectedUserId) {
                    socket.disconnect();
                    socket = null;
                    readyState = null;
                    throw new Error('Multiplayer session did not match your signed-in account. Please try again.');
                }
                lastAuthIdentity = expectedUserId;
            }
            return socket;
        })();
        try {
            return await connectPromise;
        } finally {
            connectPromise = null;
        }
    }

    function healConnection() {
        ensureConnected().then(function (activeSocket) {
            if (!activeRoomId || !activeSocket || typeof activeSocket.ensureRaceConnected !== 'function') {
                return null;
            }
            return activeSocket.ensureRaceConnected(activeRoomId);
        }).catch(function (error) {
            console.warn('[multiplayer] reconnect failed:', error && error.message);
        });
    }

    function describeConfig(config) {
        config = config || {};
        function flagOn(value) {
            return value === true || value === 1 || value === '1';
        }
        return [
            config.amount + ' seconds',
            flagOn(config.punct) ? 'punctuation' : '',
            flagOn(config.nums) ? 'numbers' : '',
            Number(config.stake) > 0 ? Number(config.stake) + ' coins each' : '',
        ].filter(Boolean).join(' · ');
    }

    /**
     * A room docked in the mini window (js/ui/room-dock.js) is a match the user is still in.
     * Starting or joining another one must not silently leave it (the retries below do
     * leaveRace on "already in a match"), so refuse up front with the same message.
     */
    function blockedByDockedRoom() {
        if (window.usertypoRoomDock && typeof window.usertypoRoomDock.isActive === 'function'
            && window.usertypoRoomDock.isActive()) {
            return Promise.reject(new Error('You are already in a match.'));
        }
        return null;
    }

    function sendChallenge(toUserId, config) {
        var blocked = blockedByDockedRoom();
        if (blocked) return blocked;
        return emitAck('duel:challenge', { toUserId: toUserId, config: config }).catch(function (error) {
            var message = String(error && error.message || '');
            if (!/already in a match/i.test(message)) throw error;
            return leaveRace('').then(function () {
                return emitAck('duel:challenge', { toUserId: toUserId, config: config });
            });
        });
    }

    function respondToChallenge(inviteId, accepted) {
        var blocked = accepted ? blockedByDockedRoom() : null;
        if (blocked) return blocked;
        return emitAck('duel:respond', [inviteId, accepted ? 1 : 0]);
    }

    function cancelChallenge(inviteId) {
        return emitAck('duel:cancel-invite', String(inviteId || ''));
    }

    function createPublicDuel(config) {
        var blocked = blockedByDockedRoom();
        if (blocked) return blocked;
        return emitAck('duel:create', config).catch(function (error) {
            var message = String(error && error.message || '');
            if (!/already in a match/i.test(message)) throw error;
            return leaveRace('').then(function () {
                return emitAck('duel:create', config);
            });
        });
    }

    function cancelPublicDuel() {
        return emitAck('duel:cancel', null);
    }

    function extendPublicDuelSearch(listingId) {
        return emitAck('duel:extend-search', String(listingId || ''));
    }

    function playBotFromListing(listingId) {
        var blocked = blockedByDockedRoom();
        if (blocked) return blocked;
        return emitAck('duel:play-bot', String(listingId || ''));
    }

    function requestRematch(roomId) {
        var target = String(roomId || activeRoomId || '');
        return ensureConnected().then(function () {
            return emitAck('race:rematch', target);
        }).catch(function (error) {
            var message = String(error && error.message || '');
            if (!/connect_race_socket|race_connect_failed|Could not connect|offline|timeout|Lost connection/i.test(message)) {
                throw error;
            }
            return ensureConnected().then(function () {
                return emitAck('race:rematch', target);
            });
        });
    }

    function loadListings() {
        return emitAck('duel:list', null).then(function (response) {
            listings = response.listings || [];
            return listings.slice();
        });
    }

    function loadRoomListings() {
        return emitAck('room:list', null).then(function (response) {
            roomListings = Array.isArray(response && response.rooms) ? response.rooms : [];
            return roomListings.slice();
        });
    }

    function joinListing(listingId) {
        var blocked = blockedByDockedRoom();
        if (blocked) return blocked;
        return emitAck('duel:join-listing', listingId).catch(function (error) {
            var message = String(error && error.message || '');
            if (!/already in a match/i.test(message)) throw error;
            return leaveRace('').then(function () {
                return emitAck('duel:join-listing', listingId);
            });
        });
    }

    function joinMatch(roomId) {
        var target = String(roomId || '');
        var ready = Promise.resolve();
        if (socket && typeof socket.ensureRaceConnected === 'function' && target) {
            ready = socket.ensureRaceConnected(target);
        }
        return ready.then(function () {
            return emitAck('match:join', target);
        }).then(function (response) {
            activeRoomId = target;
            var room = response && response.room;
            activeRoomIsBot = !!(room && (
                room.reason === 'bot'
                || room.type === 'bot'
            ));
            return response;
        });
    }

    function markActiveRoomBot(isBot) {
        activeRoomIsBot = !!isBot;
    }

    function sendProgress(roomId, sequence, completedWords, totalKeystrokes, finalPacket, finalStats) {
        // Bot duals: allow only the final settle packet (no live progress spam).
        if (activeRoomIsBot && !finalPacket) {
            return Promise.resolve({ ok: true, skipped: true });
        }
        return emitAck('race:progress', [
            roomId,
            sequence,
            completedWords,
            totalKeystrokes,
            finalPacket ? 1 : 0,
            finalStats || null,
        ], finalPacket ? 8000 : 4000).catch(function (error) {
            // Live WPM sync failures are transient — never surface as hard errors mid-race.
            if (!finalPacket) {
                return { ok: false, soft: true, error: String(error && error.message || '') };
            }
            throw error;
        });
    }

    function reportConsistency(roomId, consistency) {
        if (activeRoomIsBot) {
            return Promise.resolve({ ok: true, skipped: true });
        }
        return emitAck('race:consistency', [
            roomId,
            Math.max(0, Math.min(100, Math.round(Number(consistency) || 0))),
        ], 5000);
    }

    function sendCursorState(roomId, wpm, wordIndex, charIndex) {
        if (activeRoomIsBot) {
            return Promise.resolve({ ok: true, skipped: true });
        }
        if (!socket || !socket.connected) {
            return Promise.resolve({ ok: false, offline: true });
        }
        var targetRoom = String(roomId || activeRoomId || '');
        if (!targetRoom) {
            return Promise.resolve({ ok: false, missingRoom: true });
        }
        socket.volatile.emit('race:cursor', [
            targetRoom,
            Math.max(0, Math.round(Number(wpm) || 0)),
            Math.max(0, Math.floor(Number(wordIndex) || 0)),
            Math.max(0, Math.floor(Number(charIndex) || 0)),
        ]);
        return Promise.resolve({ ok: true });
    }

    function leaveRace(roomId) {
        var leaveTarget = roomId || activeRoomId || '';
        activeRoomId = '';
        activeRoomIsBot = false;
        if (!socket || !socket.connected) {
            // Queue so reconnect can clear server membership (avoids "already in a match").
            pendingLeaveRoomId = leaveTarget || pendingLeaveRoomId || '';
            return Promise.resolve({ ok: true, queued: true });
        }
        pendingLeaveRoomId = null;
        return emitAck('race:leave', leaveTarget, 2000).catch(function () {
            return { ok: true };
        }).then(function (result) {
            if (socket && typeof socket.closeRace === 'function') {
                try { socket.closeRace(); } catch (_) { /* ignore */ }
            }
            return result;
        });
    }

    function createRoom(options) {
        var blocked = blockedByDockedRoom();
        if (blocked) return blocked;
        return emitAck('room:create', options).then(function (response) {
            // Connect race socket in the background — do not block lobby navigation.
            if (socket && typeof socket.ensureRaceConnected === 'function' && response && response.roomId) {
                socket.ensureRaceConnected(response.roomId).catch(function () { /* joinMatch retries */ });
            }
            return response;
        }).catch(function (error) {
            var message = String(error && error.message || '');
            if (!/already in a match/i.test(message)) throw error;
            // Recover from stale membership (e.g. browser back without leave).
            return leaveRace('').then(function () {
                return emitAck('room:create', options).then(function (response) {
                    if (socket && typeof socket.ensureRaceConnected === 'function' && response && response.roomId) {
                        socket.ensureRaceConnected(response.roomId).catch(function () { /* joinMatch retries */ });
                    }
                    return response;
                });
            });
        });
    }

    function joinRoomCode(code) {
        var blocked = blockedByDockedRoom();
        if (blocked) return blocked;
        return emitAck('room:join-code', String(code || '')).then(function (response) {
            if (socket && typeof socket.ensureRaceConnected === 'function' && response && response.roomId) {
                socket.ensureRaceConnected(response.roomId).catch(function () { /* joinMatch retries */ });
            }
            return response;
        }).catch(function (error) {
            var message = String(error && error.message || '');
            if (!/already in a match/i.test(message)) throw error;
            return leaveRace('').then(function () {
                return emitAck('room:join-code', String(code || '')).then(function (response) {
                    if (socket && typeof socket.ensureRaceConnected === 'function' && response && response.roomId) {
                        socket.ensureRaceConnected(response.roomId).catch(function () { /* joinMatch retries */ });
                    }
                    return response;
                });
            });
        });
    }

    // ---- Tournaments ----
    function loadTournamentListings() {
        return emitAck('tournament:list', null).then(function (response) {
            tournamentListings = Array.isArray(response && response.tournaments) ? response.tournaments : [];
            return tournamentListings.slice();
        });
    }

    function createTournament(options) {
        var blocked = blockedByDockedRoom();
        if (blocked) return blocked;
        return emitAck('tournament:create', options, 12000);
    }

    function joinTournamentCode(code) {
        var blocked = blockedByDockedRoom();
        if (blocked) return blocked;
        return emitAck('tournament:join-code', String(code || ''), 10000);
    }

    /** Tournament page: connect to the tournament's server and get its state. */
    function syncTournament(tournamentId) {
        var target = String(tournamentId || '');
        var ready = Promise.resolve();
        if (socket && typeof socket.ensureRaceConnected === 'function' && target) {
            ready = socket.ensureRaceConnected(target);
        }
        return ready.then(function () {
            return emitAck('race:tournament-sync', { roomId: target });
        }).then(function (response) {
            activeRoomId = target;
            activeRoomIsBot = false;
            return response;
        });
    }

    function updateTournamentConfig(tournamentId, body) {
        return emitAck('race:tournament-config', Object.assign({ roomId: tournamentId }, body || {}), 10000);
    }

    /** Tournament state over the lobby socket (duel page in a tournament). */
    function getTournament(tournamentId) {
        return emitAck('tournament:get', String(tournamentId || ''));
    }

    /** Leave a tournament whose bracket is set: forfeits the series. */
    function forfeitTournament(tournamentId) {
        return emitAck('tournament:forfeit', String(tournamentId || '')).catch(function () { return { ok: true }; });
    }

    /** Close the tournament page's race socket without leaving (bracket set, off to a series). */
    function releaseTournamentSocket(tournamentId) {
        if (activeRoomId === String(tournamentId || '')) activeRoomId = '';
        if (socket && typeof socket.closeRace === 'function') {
            try { socket.closeRace(); } catch (_) { /* ignore */ }
        }
    }

    function setRoomReady(roomId) {
        return emitAck('room:ready', roomId);
    }

    function updateRoomConfig(roomId, config) {
        return emitAck('room:update-config', { roomId: roomId, config: config });
    }

    function returnToLobby(roomId) {
        return emitAck('room:return-lobby', roomId);
    }

    function addRoomBot(roomId) {
        return emitAck('room:add-bot', roomId);
    }

    function startRoom(roomId, force) {
        return emitAck('room:start', { roomId: roomId, force: !!force });
    }

    function inviteToRoom(roomId, toUserId) {
        return emitAck('room:invite', { roomId: roomId, toUserId: toUserId });
    }

    function removeRoomPlayer(roomId, targetUserId) {
        return emitAck('room:remove-player', { roomId: roomId, targetUserId: targetUserId });
    }

    // Room chat: everyone in the room; lives on the room's race server and is deleted with the room.
    function roomChatHistory(roomId) {
        return emitAck('race:chat-history', { roomId: String(roomId || '') });
    }

    function sendRoomChat(roomId, body) {
        return emitAck('race:chat-send', { roomId: String(roomId || ''), body: String(body || '') });
    }

    /** "Typing..." ping for the others in the room (room-chat.js sends at most one every ~3 s). */
    function roomChatTyping(roomId) {
        return emitAck('race:chat-typing', { roomId: String(roomId || '') }).catch(function () { /* best effort */ });
    }

    if (window.usertypoAuth) {
        window.usertypoAuth.onChange(function (authState) {
            var identity = !authState || !authState.isLoaded
                ? null
                : (authState.isSignedIn && authState.user && authState.user.id
                    ? String(authState.user.id)
                    : 'guest');
            // Clerk fires on token refresh — only tear down when identity actually changes.
            if (!identity || identity === lastAuthIdentity) return;
            var connectedUserId = readyState && readyState.userId ? String(readyState.userId) : '';
            if (connectedUserId && identity === connectedUserId) {
                lastAuthIdentity = identity;
                return;
            }
            if (identity === 'guest' && connectedUserId && !String(connectedUserId).startsWith('guest_')) {
                return;
            }
            lastAuthIdentity = identity;
            if (activeRoomId) {
                pendingLeaveRoomId = pendingLeaveRoomId || activeRoomId;
                activeRoomId = '';
            }
            if (socket) {
                socket.disconnect();
                socket = null;
                readyState = null;
                pendingMatches = {};
            }
            ensureConnected().catch(function (error) {
                console.warn('[multiplayer] connect failed:', error && error.message);
                scheduleAvailabilityEval(1000);
            });
        });
        window.usertypoAuth.ready().then(function () {
            return ensureConnected();
        }).catch(function () {
            scheduleAvailabilityEval(1000);
        });
    }

    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState !== 'visible') return;
        healConnection();
        scheduleAvailabilityEval(800);
    });

    window.addEventListener('online', function () {
        healConnection();
    });

    startAvailabilityMonitor();

    window.usertypoMultiplayer = {
        connect: ensureConnected,
        sendChallenge: sendChallenge,
        cancelChallenge: cancelChallenge,
        respondToChallenge: respondToChallenge,
        createPublicDuel: createPublicDuel,
        cancelPublicDuel: cancelPublicDuel,
        extendPublicDuelSearch: extendPublicDuelSearch,
        playBotFromListing: playBotFromListing,
        requestRematch: requestRematch,
        loadListings: loadListings,
        joinListing: joinListing,
        joinMatch: joinMatch,
        markActiveRoomBot: markActiveRoomBot,
        sendProgress: sendProgress,
        reportConsistency: reportConsistency,
        sendCursorState: sendCursorState,
        leaveRace: leaveRace,
        createRoom: createRoom,
        joinRoomCode: joinRoomCode,
        setRoomReady: setRoomReady,
        updateRoomConfig: updateRoomConfig,
        returnToLobby: returnToLobby,
        addRoomBot: addRoomBot,
        startRoom: startRoom,
        inviteToRoom: inviteToRoom,
        removeRoomPlayer: removeRoomPlayer,
        roomChatHistory: roomChatHistory,
        roomChatTyping: roomChatTyping,
        sendRoomChat: sendRoomChat,
        navigateToRoom: navigateToRoom,
        navigateToMatch: navigateToMatch,
        navigateToTournament: navigateToTournament,
        navigateToSeries: navigateToSeries,
        loadTournamentListings: loadTournamentListings,
        getTournamentListings: function () { return tournamentListings.slice(); },
        createTournament: createTournament,
        joinTournamentCode: joinTournamentCode,
        syncTournament: syncTournament,
        updateTournamentConfig: updateTournamentConfig,
        forfeitTournament: forfeitTournament,
        getTournament: getTournament,
        releaseTournamentSocket: releaseTournamentSocket,
        ensureRaceConnected: function (roomId) {
            return ensureConnected().then(function (activeSocket) {
                if (!activeSocket || typeof activeSocket.ensureRaceConnected !== 'function') {
                    return activeSocket;
                }
                return activeSocket.ensureRaceConnected(String(roomId || activeRoomId || ''));
            });
        },
        resyncActiveRoom: function () {
            return ensureConnected().then(resumeActiveRoom).catch(function (error) {
                console.warn('[multiplayer] resync failed:', error && error.message);
            });
        },
        describeConfig: describeConfig,
        getListings: function () { return listings.slice(); },
        getRoomListings: function () { return roomListings.slice(); },
        loadRoomListings: loadRoomListings,
        getPendingMatch: function (roomId) { return pendingMatches[roomId] || null; },
        getSocket: function () { return socket; },
        shooterRequest: shooterRequest,
        shooterKey: shooterKey,
        shooterUse: shooterUse,
        tugKey: tugKey,
        fighterKey: fighterKey,
        fighterMiss: fighterMiss,
        fighterEx: fighterEx,
        bombKey: bombKey,
        shooterLeaveSocket: shooterLeaveSocket,
        getReadyState: function () { return readyState; },
        getAvailability: getAvailability,
        refreshAvailability: evaluateAvailability,
    };
})();
