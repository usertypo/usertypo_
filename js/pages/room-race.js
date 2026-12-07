/**
 * Custom room controller (2–8 players).
 * Room membership, countdown, prompt, progress and results are server-owned.
 */
(function () {
    'use strict';

    function createController() {
        var abort = new AbortController();
        var signal = abort.signal;
        var params = new URLSearchParams(window.location.search);
        var roomId = params.get('room') || '';
        var roomCode = params.get('code') || '';
        var roomNameHint = params.get('name') || '';
        if (!roomCode) {
            var joinPath = String(window.location.pathname || '').match(/^\/join\/(\d{4})$/);
            if (joinPath) roomCode = joinPath[1];
        }
        var state = 'joining';
        var room = null;
        var config = null;
        var words = [];
        var selfUserId = '';
        var selfIndex = -1;
        var startedAt = 0;
        /** Local time when the shared time-mode clock runs out (late joiners get less than the full amount). */
        var raceEndsAtLocal = 0;
        /** Finished rounds in this room (server-kept, gone when the room closes). */
        var roundHistory = [];
        var currentWordIndex = 0;
        var currentCharIndex = 0;
        var completedWords = 0;
        var sequence = 0;
        var totalKeystrokes = 0;
        var errors = 0;
        var lockedAt = null;
        var errorHistory = [];
        var wordOffsets = [];
        var lineHeight = 0;
        var updateTimer = null;
        var progressInterval = null;
        var lastProgressSentAt = 0;
        var progressByIndex = {};
        var ROOM_PROGRESS_INTERVAL_MS = 500;
        var finished = false;
        var lobbyEnrichSeq = 0;
        var isHost = false;
        var returnLobbyAgreed = 0;
        var returnLobbyNeeded = 0;
        var selfReturnLobby = false;
        var invitePanelOpen = false;
        var invitedFriendIds = {};
        var orbitRing = null;
        var tooltipPortal = null;
        var tooltipTrackRaf = 0;
        var tooltipTrackNode = null;
        var orbitGuestKey = '';
        var hostModal = null;
        var startConfirmModal = null;
        var MIN_READY_TO_START = 3;
        var MIN_RETURN_TO_LOBBY = 2;

        // Docked (js/ui/room-dock.js): the room keeps running in a mini window while the
        // user browses other pages. Shared ids (#caret, #test-view, ...) are renamed then.
        var minimized = false;
        var readySeen = {};
        var closeChatPanel = null;
        var roomRoot = document.getElementById('app-views');
        var lobbyView = document.getElementById('lobby-view');
        var testView = document.getElementById('test-view');
        var statsView = document.getElementById('stats-view');
        var textContainer = document.getElementById('room-text-container');
        var typingArea = document.getElementById('room-typing-area');
        var caret = document.getElementById('caret');
        var progressDisplay = document.getElementById('room-word-progress');
        var progressBar = document.getElementById('room-word-progress-bar');
        var wpmDisplay = document.getElementById('room-wpm-display');
        var accuracyDisplay = document.getElementById('room-acc-display');
        var leaderboard = document.getElementById('live-leaderboard');
        var readyButton = document.getElementById('ready-btn');
        var readyButtonLabel = document.getElementById('ready-btn-label');
        var pendingRacePayload = null;
        var countdownAnimToken = 0;
        var introBusy = false;
        var countdownSequenceStarted = false;
        var countdownTapeLocked = false;
        var countdownTapeTransform = '';
        var countdownTapeBaseX = 0;
        var countdownEndsAtTarget = 0;
        var intentionalLeave = false;
        var prevInRoomIds = {};
        var levelCache = {};
        var zenMouseHandler = null;

        // --- Footer visibility helpers ---
        var shellFooter = document.getElementById('spa-shell-footer');
        var footerNavLinks = shellFooter ? shellFooter.querySelector('.footer-nav-links') : null;

        function setFooterCompact(compact) {
            if (footerNavLinks) footerNavLinks.style.display = compact ? 'none' : '';
        }

        var lastMouseX = null;
        var lastMouseY = null;
        var lastTypingActivityAt = 0;
        var MOUSE_REVEAL_MIN_PX = 8;
        var MOUSE_REVEAL_IDLE_MS = 650;

        function shouldRevealFromMouseMove(e) {
            if (performance.now() - lastTypingActivityAt < MOUSE_REVEAL_IDLE_MS) {
                lastMouseX = e.clientX;
                lastMouseY = e.clientY;
                return false;
            }
            if (lastMouseX == null || lastMouseY == null) {
                lastMouseX = e.clientX;
                lastMouseY = e.clientY;
                return false;
            }
            var dx = e.clientX - lastMouseX;
            var dy = e.clientY - lastMouseY;
            if ((dx * dx + dy * dy) < (MOUSE_REVEAL_MIN_PX * MOUSE_REVEAL_MIN_PX)) {
                return false;
            }
            lastMouseX = e.clientX;
            lastMouseY = e.clientY;
            return true;
        }

        function hideZenElements() {
            document.querySelectorAll('.zen-element').forEach(function (el) {
                el.classList.add('zen-hidden');
            });
            lastTypingActivityAt = performance.now();
            if (window.usertypoTypingCursor) window.usertypoTypingCursor.hide();
            else {
                document.documentElement.classList.add('hide-mouse-cursor');
                document.body.classList.add('hide-mouse-cursor');
            }
        }

        function showZenElements() {
            document.querySelectorAll('.zen-element').forEach(function (el) {
                el.classList.remove('zen-hidden');
            });
            lastTypingActivityAt = 0;
            if (window.usertypoTypingCursor) window.usertypoTypingCursor.show();
            else {
                document.documentElement.classList.remove('hide-mouse-cursor');
                document.body.classList.remove('hide-mouse-cursor');
            }
        }

        function startZenMode() {
            hideZenElements();
            if (!zenMouseHandler) {
                zenMouseHandler = function (e) {
                    if (window.usertypoTypingCursor && window.usertypoTypingCursor.isHidden()) return;
                    if (!shouldRevealFromMouseMove(e)) return;
                    showZenElements();
                };
                document.addEventListener('mousemove', zenMouseHandler, { signal: signal });
                document.addEventListener('usertypo:typing-cursor-revealed', function () {
                    showZenElements();
                }, { signal: signal });
            }
        }

        function stopZenMode() {
            showZenElements();
        }

        function getJoinLink() {
            var origin = window.location.origin || '';
            return origin + '/room?code=' + encodeURIComponent(roomCode || '');
        }

        function countReadyPlayers() {
            if (!room || !Array.isArray(room.players)) return 0;
            var ready = room.players.filter(function (player) {
                return player.status !== 'left' && player.ready;
            }).length;
            if (room.bot) ready += 1;
            return ready;
        }

        function countRoomParticipants() {
            if (!room || !Array.isArray(room.players)) return room && room.bot ? 1 : 0;
            return room.players.filter(function (player) {
                return player.status !== 'left';
            }).length + (room.bot ? 1 : 0);
        }

        function botAvatarHtml(sizeClass, iconSize) {
            if (window.usertypoPlayerAvatar) {
                var size = 'sm';
                if (sizeClass && /w-12|lb-avatar/.test(sizeClass)) size = sizeClass.indexOf('w-12') >= 0 ? 'lg' : 'sm';
                if (sizeClass && /w-8|w-9/.test(sizeClass)) size = 'sm';
                return window.usertypoPlayerAvatar.render({
                    isBot: true,
                    name: 'Bot',
                    size: size,
                    showLevel: false,
                    className: sizeClass && sizeClass.indexOf('mx-auto') >= 0 ? 'mx-auto mb-2' : '',
                });
            }
            return '<div class="' + sizeClass + ' rounded-full bg-primary/15 border border-primary/25 flex items-center justify-center shrink-0">' +
                '<span class="material-symbols-outlined text-primary" style="font-size:' + (iconSize || 18) + 'px;">smart_toy</span>' +
                '</div>';
        }

        function playerAvatarHtml(player, size, extraClass, options) {
            if (window.usertypoPlayerAvatar) {
                return window.usertypoPlayerAvatar.fromPlayer(player, Object.assign({
                    size: size || 'md',
                    className: extraClass || '',
                    showLevel: !player.isBot && !(player.userId && String(player.userId).indexOf('guest_') === 0),
                }, options || {}));
            }
            if (player.isBot) return botAvatarHtml(extraClass || 'w-9 h-9', 18);
            var safeAvatar = window.usertypoEscape && typeof window.usertypoEscape.url === 'function'
                ? window.usertypoEscape.url(player.avatarUrl, '')
                : '';
            if (safeAvatar) {
                return '<img src="' + escapeHtml(safeAvatar) + '" class="w-9 h-9 rounded-full object-cover border border-white/10" alt="">';
            }
            return '<div class="w-9 h-9 rounded-full bg-white/5 border border-white/10 flex items-center justify-center text-slate-400 font-black text-xs">' +
                escapeHtml((player.name || '?').charAt(0).toUpperCase()) + '</div>';
        }

        function getSelfPlayer() {
            if (!room || !Array.isArray(room.players)) return null;
            return room.players.find(function (player) { return player.userId === selfUserId; }) || null;
        }

        function refreshDomRefs() {
            readyButton = document.getElementById('ready-btn');
            readyButtonLabel = document.getElementById('ready-btn-label')
                || (readyButton && readyButton.querySelector('span'));
            orbitRing = document.getElementById('lobby-orbit-ring');
            tooltipPortal = document.getElementById('orbit-tooltip-portal');
            hostModal = document.getElementById('host-player-modal');
            startConfirmModal = document.getElementById('start-confirm-modal');
        }

        function stopTooltipTracking() {
            tooltipTrackNode = null;
            if (tooltipTrackRaf) {
                cancelAnimationFrame(tooltipTrackRaf);
                tooltipTrackRaf = 0;
            }
            if (tooltipPortal) tooltipPortal.classList.remove('visible');
        }

        function positionOrbitTooltip(node) {
            if (!node || !tooltipPortal) return;
            var rect = node.getBoundingClientRect();
            tooltipPortal.style.left = (rect.left + rect.width / 2) + 'px';
            tooltipPortal.style.top = rect.top + 'px';
        }

        function startTooltipTracking(node) {
            if (!node || !tooltipPortal) return;
            tooltipTrackNode = node;
            tooltipPortal.textContent = node.getAttribute('data-player-name') || '';
            positionOrbitTooltip(node);
            tooltipPortal.classList.add('visible');
            if (tooltipTrackRaf) cancelAnimationFrame(tooltipTrackRaf);
            function tick() {
                if (!tooltipTrackNode || !tooltipPortal) {
                    tooltipTrackRaf = 0;
                    return;
                }
                positionOrbitTooltip(tooltipTrackNode);
                tooltipTrackRaf = requestAnimationFrame(tick);
            }
            tooltipTrackRaf = requestAnimationFrame(tick);
        }

        function bindOrbitImageFade(root) {
            if (!root) return;
            root.querySelectorAll('.player-node-img').forEach(function (img) {
                if (img.dataset.fadeBound) return;
                img.dataset.fadeBound = '1';
                function reveal() { img.classList.add('is-loaded'); }
                if (img.complete && img.naturalWidth) reveal();
                else {
                    img.addEventListener('load', reveal, { once: true });
                    img.addEventListener('error', reveal, { once: true });
                }
            });
        }

        function guestOrbitKey(guests) {
            return guests.map(function (player) {
                return String(player.userId || player.index || player.name || '');
            }).join('|');
        }

        function syncOrbitReadyState(guests) {
            if (!orbitRing) return;
            var byId = {};
            guests.forEach(function (player) {
                byId[String(player.userId || player.index || '')] = player;
            });
            orbitRing.querySelectorAll('.player-node[data-player-id]').forEach(function (node) {
                var player = byId[node.getAttribute('data-player-id') || ''];
                if (!player) return;
                node.classList.toggle('is-ready', !!player.ready);
                node.setAttribute('data-player-name', player.name || '');
            });
        }

        function layoutOrbitPlayers(guests) {
            refreshDomRefs();
            if (!orbitRing) return;
            var nextKey = guestOrbitKey(guests);
            if (nextKey === orbitGuestKey && orbitRing.childElementCount === guests.length) {
                syncOrbitReadyState(guests);
                return;
            }
            orbitGuestKey = nextKey;
            stopTooltipTracking();
            var count = guests.length;
            var step = count ? 360 / count : 0;

            // Build a map of existing arms by player id.
            var existingArms = {};
            Array.from(orbitRing.children).forEach(function (arm) {
                var id = arm.getAttribute('data-orbit-id');
                if (id) existingArms[id] = arm;
            });

            // Determine which player ids are in the new list.
            var nextIds = {};
            guests.forEach(function (player) {
                nextIds[String(player.userId || player.index || '')] = true;
            });

            // Remove arms for players no longer present (fade-out).
            Object.keys(existingArms).forEach(function (id) {
                if (!nextIds[id]) {
                    var arm = existingArms[id];
                    arm.style.opacity = '0';
                    arm.style.transform = 'scale(0.5)';
                    setTimeout(function () {
                        if (arm.parentNode === orbitRing) orbitRing.removeChild(arm);
                    }, 400);
                    delete existingArms[id];
                }
            });

            // Update or create arms for each guest.
            guests.forEach(function (player, index) {
                var playerId = String(player.userId || player.index || index);
                var angle = step * index;
                var pulseDelay = (-(6 / Math.max(count, 1)) * index) + 's';
                var arm = existingArms[playerId];

                if (arm) {
                    // Reuse existing arm — just update the angle (CSS transition animates it).
                    arm.style.setProperty('--arm-angle', angle + 'deg');
                    arm.style.setProperty('--pulse-delay', pulseDelay);
                    // Sync ready state on the existing node.
                    var node = arm.querySelector('.player-node');
                    if (node) {
                        node.classList.toggle('is-ready', !!player.ready);
                        node.setAttribute('data-player-name', player.name || '');
                        // Re-render avatar if level changed (enrichment arrived after first paint).
                        var avatarEl = node.querySelector('.player-level-avatar');
                        var domLevel = avatarEl ? Number(avatarEl.getAttribute('data-level')) : 1;
                        var realLevel = Number(player.level) || 1;
                        if (realLevel !== domLevel) {
                            var ringSlot = node.querySelector('.player-avatar-ring');
                            if (ringSlot) ringSlot.innerHTML = playerAvatarHtml(player, 'lg', 'player-orbit-avatar');
                        }
                    }
                } else {
                    // Create new arm (fade-in).
                    arm = document.createElement('div');
                    arm.className = 'orbit-arm orbit-entering';
                    arm.setAttribute('data-orbit-id', playerId);
                    arm.style.setProperty('--arm-angle', angle + 'deg');
                    arm.style.setProperty('--pulse-delay', pulseDelay);
                    var counter = document.createElement('div');
                    counter.className = 'orbit-counter';
                    var noLevel = player.isBot || (player.userId && String(player.userId).indexOf('guest_') === 0);
                    counter.innerHTML =
                        '<div class="orbit-pulse">' +
                            '<div class="player-node' + (player.ready ? ' is-ready' : '') +
                                (noLevel ? ' pla-no-level' : '') +
                                '" data-player-id="' + escapeHtml(playerId) +
                                '" data-player-name="' + escapeHtml(player.name) + '">' +
                                '<div class="player-avatar-ring">' +
                                    playerAvatarHtml(player, 'lg', 'player-orbit-avatar') +
                                '</div>' +
                                '<div class="player-ready-dot"></div>' +
                            '</div>' +
                        '</div>';
                    arm.appendChild(counter);
                    orbitRing.appendChild(arm);
                    // Trigger reflow then remove entering class to play the animation.
                    void arm.offsetHeight;
                    requestAnimationFrame(function () { arm.classList.remove('orbit-entering'); });
                }

                // Also set data-orbit-id on reused arms that may not have it.
                if (!arm.getAttribute('data-orbit-id')) arm.setAttribute('data-orbit-id', playerId);
            });

            bindOrbitImageFade(orbitRing);
            if (!orbitRing.dataset.tooltipBound) {
                orbitRing.dataset.tooltipBound = '1';
                orbitRing.addEventListener('mouseover', function (event) {
                    var node = event.target && event.target.closest ? event.target.closest('.player-node') : null;
                    if (!node || !tooltipPortal) return;
                    if (tooltipTrackNode === node) return;
                    startTooltipTracking(node);
                }, { signal: signal });
                orbitRing.addEventListener('mouseout', function (event) {
                    var node = event.target && event.target.closest ? event.target.closest('.player-node') : null;
                    if (!node || !tooltipPortal) return;
                    var related = event.relatedTarget;
                    if (related && node.contains(related)) return;
                    if (tooltipTrackNode === node) stopTooltipTracking();
                }, { signal: signal });
            }
        }

        function renderHostModalList() {
            var list = document.getElementById('host-players-list');
            if (!list || !room) return;
            isHost = !!(room.hostUserId && selfUserId && room.hostUserId === selfUserId);
            var rows = room.players.filter(function (player) {
                return player.status !== 'left';
            }).slice().sort(function (a, b) {
                if (a.userId === room.hostUserId) return -1;
                if (b.userId === room.hostUserId) return 1;
                return a.index - b.index;
            });
            if (room.bot) {
                rows = rows.concat([{
                    userId: 'bot',
                    name: room.bot.name,
                    ready: true,
                    isBot: true,
                    index: room.bot.index,
                }]);
            }
            list.innerHTML = rows.map(function (player) {
                var isRoomHost = player.userId === room.hostUserId;
                var canRemove = isHost && !isRoomHost && state === 'lobby';
                var badge = player.ready || player.isBot
                    ? '<span class="text-[9px] font-bold uppercase tracking-wider text-primary bg-primary/10 border border-primary/20 px-2 py-1 rounded-full whitespace-nowrap">Ready</span>'
                    : '<span class="text-[9px] font-bold uppercase tracking-wider text-slate-500 bg-white/5 border border-white/10 px-2 py-1 rounded-full whitespace-nowrap">Waiting</span>';
                var avatar = playerAvatarHtml(player, 'sm', isRoomHost ? 'ring-2 ring-primary/60' : '');
                var removeBtn = canRemove
                    ? '<button type="button" class="room-remove-player-btn ml-2 w-8 h-8 rounded-lg text-slate-500 hover:text-error hover:bg-error/10 transition-colors flex items-center justify-center shrink-0" data-user-id="' +
                        escapeHtml(player.userId) + '" title="Remove player" aria-label="Remove ' + escapeHtml(player.name) + '">' +
                        '<span class="material-symbols-outlined text-[18px]">person_remove</span></button>'
                    : '';
                return '<div class="flex items-center gap-3 px-3 py-2.5 rounded-xl ' + (isRoomHost ? 'bg-primary/5 border border-primary/10' : 'hover:bg-white/5 transition-colors') + '">' +
                    avatar +
                    '<div class="flex-1 min-w-0">' +
                        '<span class="text-sm font-semibold text-on-surface">' + escapeHtml(player.name) + deviceBadge(player) + '</span>' +
                        (isRoomHost ? '<span class="text-[9px] text-primary font-bold uppercase tracking-widest ml-2">Host</span>' : '') +
                        (player.isBot ? '<span class="text-[9px] text-slate-500 font-bold uppercase tracking-widest ml-2">Bot</span>' : '') +
                    '</div>' +
                    badge +
                    removeBtn +
                '</div>';
            }).join('');
            list.querySelectorAll('.room-remove-player-btn').forEach(function (button) {
                button.addEventListener('click', function () {
                    removePlayerFromRoom(button.getAttribute('data-user-id'));
                }, { signal: signal });
            });
        }

        async function removePlayerFromRoom(targetUserId) {
            if (!isHost || !roomId || !targetUserId || state !== 'lobby') return;
            try {
                await window.usertypoMultiplayer.removeRoomPlayer(roomId, targetUserId);
                if (targetUserId !== 'bot') delete invitedFriendIds[targetUserId];
                window.usertypoNotifications?.showToast('Player removed from the room.', 'person_remove');
            } catch (error) {
                window.usertypoNotifications?.showToast(error.message || 'Could not remove player', 'error');
            }
        }

        function updateLobbyButtons() {
            refreshDomRefs();
            if (!readyButton || !readyButtonLabel || !room) return;
            var readyCount = countReadyPlayers();
            var totalPlayers = countRoomParticipants();
            var self = getSelfPlayer();
            isHost = !!(room.hostUserId && selfUserId && room.hostUserId === selfUserId);
            readyButton.classList.remove('is-disabled');
            readyButton.disabled = false;
            readyButton.removeAttribute('aria-disabled');

            if (sittingOut) {
                readyButton.dataset.mode = 'ready';
                readyButton.disabled = true;
                readyButton.classList.add('is-disabled');
                readyButton.setAttribute('aria-disabled', 'true');
                readyButtonLabel.textContent = 'Round in progress';
                return;
            }

            if (isHost && self && self.ready) {
                readyButton.dataset.mode = 'start';
                var canStart = readyCount >= MIN_READY_TO_START;
                readyButtonLabel.textContent = 'Start Match (' + readyCount + ' ready)';
                if (!canStart) {
                    readyButton.classList.add('is-disabled');
                    readyButton.disabled = true;
                    readyButton.setAttribute('aria-disabled', 'true');
                }
                return;
            }

            readyButton.dataset.mode = 'ready';
            if (self && self.ready) {
                readyButton.disabled = true;
                readyButton.classList.add('is-disabled');
                readyButton.setAttribute('aria-disabled', 'true');
                readyButtonLabel.textContent = 'Ready (' + readyCount + '/' + totalPlayers + ')';
            } else if (potState.stake > 0) {
                // Paid room: pressing Ready takes the entry.
                readyButtonLabel.innerHTML = 'Ready · ' + coinHtml(potState.stake)
                    + ' (' + readyCount + '/' + totalPlayers + ')';
            } else {
                readyButtonLabel.textContent = 'Ready Up (' + readyCount + '/' + totalPlayers + ')';
            }
        }

        function updateAddBotOption() {
            var row = document.getElementById('invite-add-bot-row');
            var button = document.getElementById('invite-add-bot-btn');
            var label = document.getElementById('invite-add-bot-label');
            if (!row || !button) return;
            var show = !!(isHost && state === 'lobby');
            row.classList.toggle('hidden', !show);
            if (!show) return;
            var hasBot = !!room && !!room.bot;
            button.disabled = hasBot;
            button.classList.toggle('opacity-45', hasBot);
            button.classList.toggle('pointer-events-none', hasBot);
            button.classList.toggle('cursor-not-allowed', hasBot);
            if (label) label.textContent = hasBot ? 'Bot added' : 'Add a bot';
        }

        async function addBotToRoom() {
            if (!isHost || !roomId || (room && room.bot)) return;
            try {
                await window.usertypoMultiplayer.addRoomBot(roomId);
                window.usertypoNotifications?.showToast('Bot added to the room.', 'smart_toy');
            } catch (error) {
                window.usertypoNotifications?.showToast(error.message || 'Could not add bot', 'error');
            }
        }

        async function renderInviteFriends() {
            var list = document.getElementById('invite-friends-list');
            if (!list) return;
            if (!window.usertypoFriends) {
                list.innerHTML = '<p class="text-xs text-slate-500 italic px-2 py-3">Sign in to invite friends.</p>';
                return;
            }
            try {
                var data = await window.usertypoFriends.loadDashboard();
                var inRoom = {};
                (room && room.players || []).forEach(function (player) { inRoom[player.userId] = true; });
                var chat = window.usertypoChat;
                var presenceOf = function (friend) {
                    if (chat && typeof chat.presenceOf === 'function') return chat.presenceOf(friend.user_id, !!friend.is_online);
                    return friend.is_online ? 'online' : 'offline';
                };
                // Online first, then away (on another tab, can still accept an invite).
                var rank = { online: 2, away: 1, offline: 0 };
                var friends = (data.friends || []).filter(function (friend) {
                    if (!friend || !friend.user_id || inRoom[friend.user_id]) return false;
                    friend._presence = presenceOf(friend);
                    return friend._presence !== 'offline';
                }).sort(function (a, b) {
                    return rank[b._presence] - rank[a._presence];
                });
                if (window.usertypoProgression && typeof window.usertypoProgression.attachToList === 'function') {
                    await window.usertypoProgression.attachToList(friends, 'user_id');
                }
                if (!friends.length) {
                    list.innerHTML = '<p class="text-xs text-slate-500 italic px-2 py-3">No friends online right now.</p>';
                    return;
                }
                list.innerHTML = friends.map(function (friend) {
                    var invited = !!invitedFriendIds[friend.user_id];
                    return '<div class="flex items-center gap-3 p-2 rounded-xl hover:bg-white/5 transition-colors">' +
                        playerAvatarHtml({
                            avatarUrl: friend.avatar_url,
                            name: friend.username || 'Friend',
                            level: friend.level,
                            percentToNext: friend.percent_to_next != null ? friend.percent_to_next : friend.percentToNext,
                            userId: friend.user_id,
                        }, 'sm') +
                        '<span class="flex-1 min-w-0 text-sm font-semibold text-on-surface truncate">' + escapeHtml(friend.username || 'Friend') +
                            (friend._presence === 'away'
                                ? ' <span class="presence-away-text" style="font-size:11px;font-weight:500" title="On another tab">' +
                                  '<span class="presence-away-dot" style="position:relative;display:inline-block;width:0.7rem;height:0.7rem;border-radius:9999px;vertical-align:-1px"></span> Away</span>'
                                : '') +
                        '</span>' +
                        '<button type="button" class="room-invite-friend-btn text-xs font-bold uppercase tracking-wider px-3 py-1.5 rounded-lg border transition-all ' +
                            (invited
                                ? 'bg-white/5 text-slate-500 border-white/10 cursor-default'
                                : 'bg-primary/10 text-primary border-primary/20 hover:bg-primary hover:text-on-primary') +
                            '" data-friend-id="' + escapeHtml(friend.user_id) + '"' + (invited ? ' disabled' : '') + '>' +
                            (invited ? 'Invited' : 'Invite') +
                        '</button>' +
                    '</div>';
                }).join('');
                list.querySelectorAll('.room-invite-friend-btn').forEach(function (button) {
                    button.addEventListener('click', function () {
                        inviteFriend(button.getAttribute('data-friend-id'), button);
                    }, { signal: signal });
                });
            } catch (error) {
                list.innerHTML = '<p class="text-xs text-slate-500 italic px-2 py-3">Could not load friends.</p>';
            }
        }

        async function inviteFriend(friendId, buttonEl) {
            if (!friendId || !roomId) return;
            try {
                await window.usertypoMultiplayer.inviteToRoom(roomId, friendId);
                invitedFriendIds[friendId] = true;
                if (buttonEl) {
                    buttonEl.disabled = true;
                    buttonEl.textContent = 'Invited';
                    buttonEl.className = 'room-invite-friend-btn text-xs font-bold uppercase tracking-wider px-3 py-1.5 rounded-lg border transition-all bg-white/5 text-slate-500 border-white/10 cursor-default';
                }
                window.usertypoNotifications?.showToast('Invite sent.', 'send');
            } catch (error) {
                window.usertypoNotifications?.showToast(error.message, 'error');
            }
        }

        function copyText(value, iconId) {
            if (!value) return;
            var icon = iconId ? document.getElementById(iconId) : null;
            navigator.clipboard.writeText(value).then(function () {
                if (icon) {
                    icon.textContent = 'check';
                    setTimeout(function () { icon.textContent = 'content_copy'; }, 1200);
                }
                window.usertypoNotifications?.showToast('Copied to clipboard.', 'content_copy');
            }).catch(function () {
                window.usertypoNotifications?.showToast('Could not copy.', 'error');
            });
        }

        function setInvitePanelOpen(open) {
            invitePanelOpen = !!open;
            var panel = document.getElementById('invite-options');
            var icon = document.getElementById('invite-toggle-icon');
            var button = document.getElementById('invite-toggle-btn');
            if (!panel) return;
            panel.classList.toggle('opacity-100', invitePanelOpen);
            panel.classList.toggle('pointer-events-auto', invitePanelOpen);
            panel.classList.toggle('translate-y-0', invitePanelOpen);
            panel.classList.toggle('opacity-0', !invitePanelOpen);
            panel.classList.toggle('pointer-events-none', !invitePanelOpen);
            panel.classList.toggle('translate-y-4', !invitePanelOpen);
            if (icon) {
                icon.textContent = 'add';
                icon.classList.toggle('is-open', invitePanelOpen);
            }
            if (button) button.classList.toggle('scale-110', invitePanelOpen);
            if (invitePanelOpen) {
                renderInviteFriends();
                updateAddBotOption();
            }
        }

        // --- Room leaderboard / previous results / left bar ---
        var ROUND_POINTS = [3, 2, 1];

        function setRoundHistory(list) {
            if (!Array.isArray(list)) return;
            roundHistory = list;
            if (isPanelOpen('room-standings-modal')) renderStandings();
            renderRoundHistory();
        }

        /** Avatar data for a history/standings id: live room player first, then what the round stored. */
        function avatarPlayerFor(id, name, isBot, storedAvatar) {
            if (isBot) return { isBot: true, name: name || 'Bot' };
            var live = (room && room.players || []).find(function (p) { return p.userId === id; });
            if (live) return live;
            return { userId: id, name: name || 'Player', avatarUrl: storedAvatar || '' };
        }

        function computeStandings(history) {
            var rounds = Array.isArray(history) ? history : roundHistory;
            var byId = {};
            rounds.forEach(function (round) {
                (round.rows || []).forEach(function (row, place) {
                    var id = String(row[0] || '');
                    if (!id) return;
                    var entry = byId[id] || (byId[id] = {
                        id: id, name: '', isBot: Number(row[3]) === 1, avatarUrl: '',
                        points: 0, wins: 0, medals: [0, 0, 0], rounds: 0, wpmTotal: 0, streak: 0,
                    });
                    entry.name = String(row[1] || entry.name || 'Player');
                    if (row[4]) entry.avatarUrl = String(row[4]);
                    entry.points += ROUND_POINTS[place] || 0;
                    if (place === 0) entry.wins += 1;
                    if (place < 3) entry.medals[place] += 1;
                    entry.rounds += 1;
                    entry.wpmTotal += Number(row[2]) || 0;
                });
            });
            // Current win streak: consecutive latest rounds won by the same player.
            var latest = rounds.length ? rounds[rounds.length - 1] : null;
            var leaderId = latest && latest.rows && latest.rows[0] ? String(latest.rows[0][0]) : '';
            if (leaderId && byId[leaderId]) {
                var streak = 0;
                for (var r = rounds.length - 1; r >= 0; r -= 1) {
                    var top = rounds[r].rows && rounds[r].rows[0];
                    if (!top || String(top[0]) !== leaderId) break;
                    streak += 1;
                }
                byId[leaderId].streak = streak;
            }
            // Prefer each player's current name if they are still in the room.
            (room && room.players || []).forEach(function (player) {
                if (byId[player.userId] && player.name) byId[player.userId].name = player.name;
            });
            return Object.keys(byId).map(function (id) {
                var e = byId[id];
                e.avgWpm = e.rounds ? Math.round(e.wpmTotal / e.rounds) : 0;
                return e;
            }).sort(function (a, b) {
                return b.points - a.points
                    || b.wins - a.wins
                    || b.avgWpm - a.avgWpm
                    || a.name.localeCompare(b.name);
            });
        }

        function renderStandings() {
            var body = document.getElementById('room-standings-body');
            var sub = document.getElementById('room-standings-sub');
            if (!body) return;
            var rows = computeStandings();
            if (sub) {
                sub.textContent = (roundHistory.length
                    ? roundHistory.length + (roundHistory.length === 1 ? ' round' : ' rounds') + ' · '
                    : '') + '1st = 3 pts · 2nd = 2 pts · 3rd = 1 pt';
            }
            if (!rows.length) {
                body.innerHTML = '<p class="text-sm text-slate-500 text-center py-8">No rounds finished yet.</p>';
                return;
            }
            body.innerHTML = '<table class="room-standings-table"><thead><tr>'
                + '<th>#</th><th>Player</th><th>Points</th>'
                + '<th class="rs-medal-h" title="1st places">🥇</th><th class="rs-medal-h" title="2nd places">🥈</th><th class="rs-medal-h" title="3rd places">🥉</th>'
                + '<th>Avg WPM</th><th>Rounds</th>'
                + '</tr></thead><tbody>'
                + rows.map(function (row, i) {
                    var me = !row.isBot && row.id === selfUserId;
                    var streak = row.streak >= 2
                        ? '<span class="room-standings-streak" title="Won the last ' + row.streak + ' rounds">🔥 '
                            + row.streak + ' wins in a row</span>'
                        : '';
                    return '<tr class="' + (me ? 'is-me' : '') + '">'
                        + '<td>' + (i + 1) + '</td>'
                        + '<td><span class="room-standings-player">'
                        + playerAvatarHtml(avatarPlayerFor(row.id, row.name, row.isBot, row.avatarUrl), 'sm', '', { clickable: false })
                        + '<span class="rs-name">' + escapeHtml(row.name) + (row.isBot ? ' <span class="text-slate-500">(bot)</span>' : '') + '</span>'
                        + streak + '</span></td>'
                        + '<td class="rs-points">' + row.points + '</td>'
                        + '<td class="rs-medal">' + row.medals[0] + '</td>'
                        + '<td class="rs-medal">' + row.medals[1] + '</td>'
                        + '<td class="rs-medal">' + row.medals[2] + '</td>'
                        + '<td>' + row.avgWpm + '</td>'
                        + '<td>' + row.rounds + '</td>'
                        + '</tr>';
                }).join('')
                + '</tbody></table>';
        }

        function renderRoundHistory() {
            var list = document.getElementById('room-history-list');
            if (!list) return;
            if (!roundHistory.length) {
                list.innerHTML = '<p class="text-sm text-slate-500 text-center py-8">No rounds finished yet.</p>';
                return;
            }
            list.innerHTML = roundHistory.slice().reverse().map(function (round) {
                var podium = (round.rows || []).slice(0, 3).map(function (row, place) {
                    var isBot = Number(row[3]) === 1;
                    var me = !isBot && String(row[0]) === selfUserId;
                    var avatar = playerAvatarHtml(
                        avatarPlayerFor(String(row[0]), String(row[1] || ''), isBot, row[4]),
                        'xs', '', { clickable: false }
                    );
                    return '<span class="room-history-chip' + (me ? ' is-me' : '') + '">'
                        + '<span class="rh-place p' + (place + 1) + '">' + ['1st', '2nd', '3rd'][place] + '</span>'
                        + '<span class="rh-avatar">' + avatar + '</span>'
                        + '<span class="rh-name">' + escapeHtml(row[1] || 'Player') + '</span>'
                        + '<span class="rh-wpm">' + (Math.round(Number(row[2]) || 0)) + ' wpm</span>'
                        + '</span>';
                }).join('');
                return '<div class="room-history-row">'
                    + '<span class="room-history-round">Round ' + escapeHtml(round.round) + '</span>'
                    + '<span class="room-history-podium">' + podium + '</span>'
                    + '</div>';
            }).join('');
        }

        /**
         * Per-player room points before/after the round on screen, plus rank movement
         * versus the standings before that round. Keys match roundHistory row ids.
         */
        function computeRoundDelta() {
            if (!roundHistory.length) return null;
            var before = computeStandings(roundHistory.slice(0, -1));
            var after = computeStandings(roundHistory);
            var out = {};
            var prev = {};
            before.forEach(function (row, i) { prev[row.id] = { points: row.points, rank: i + 1 }; });
            after.forEach(function (row, i) {
                var p = prev[row.id];
                out[row.id] = {
                    from: p ? p.points : 0,
                    to: row.points,
                    rank: i + 1,
                    prevRank: p ? p.rank : 0,
                    firstRound: roundHistory.length === 1,
                };
            });
            return out;
        }

        function resultKey(player) {
            if (!player) return '';
            return player.isBot ? 'bot:' + (player.rawName || player.name || 'Bot') : String(player.userId || '');
        }

        function roomPointsHtml(player, delta) {
            var d = delta && delta[resultKey(player)];
            if (!d) return '';
            var gain = d.to - d.from;
            var move = '';
            if (!d.firstRound) {
                if (!d.prevRank) move = '<span class="rp-move new" title="First round in this room">NEW</span>';
                else if (d.rank < d.prevRank) move = '<span class="rp-move up" title="Moved up ' + (d.prevRank - d.rank) + ' in the room leaderboard">▲' + (d.prevRank - d.rank) + '</span>';
                else if (d.rank > d.prevRank) move = '<span class="rp-move down" title="Moved down ' + (d.rank - d.prevRank) + ' in the room leaderboard">▼' + (d.rank - d.prevRank) + '</span>';
                else move = '<span class="rp-move same" title="Same place in the room leaderboard">–</span>';
            }
            return '<span class="room-points" data-points-from="' + d.from + '" data-points-to="' + d.to + '">'
                + '<span class="rp-total">' + d.from + '</span>'
                + '<span class="rp-unit">pts</span>'
                + (gain > 0 ? '<span class="rp-gain">+' + gain + '</span>' : '')
                + move
                + '</span>';
        }

        /** Count each player's room points up from the old total once the cards have landed. */
        function animateRoomPoints() {
            var nodes = (statsView || document).querySelectorAll('.room-points[data-points-to]');
            var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            nodes.forEach(function (node) {
                var from = Number(node.getAttribute('data-points-from')) || 0;
                var to = Number(node.getAttribute('data-points-to')) || 0;
                var total = node.querySelector('.rp-total');
                if (!total) return;
                if (reduce || to <= from) {
                    total.textContent = String(to);
                    node.classList.add('is-done');
                    return;
                }
                setTimeout(function () {
                    if (!node.isConnected) return;
                    node.classList.add('is-counting');
                    var start = 0;
                    var duration = 700;
                    function step(now) {
                        if (!node.isConnected) return;
                        if (!start) start = now;
                        var t = Math.min(1, (now - start) / duration);
                        total.textContent = String(Math.round(from + (to - from) * t));
                        if (t < 1) requestAnimationFrame(step);
                        else {
                            node.classList.remove('is-counting');
                            node.classList.add('is-done');
                        }
                    }
                    requestAnimationFrame(step);
                }, 900);
            });
        }

        function isPanelOpen(id) {
            var modal = document.getElementById(id);
            return !!(modal && modal.classList.contains('opacity-100'));
        }

        function setPanelOpen(id, contentId, open) {
            var modal = document.getElementById(id);
            if (!modal) return;
            modal.classList.toggle('opacity-0', !open);
            modal.classList.toggle('pointer-events-none', !open);
            modal.classList.toggle('opacity-100', open);
            modal.classList.toggle('pointer-events-auto', open);
            var content = document.getElementById(contentId);
            if (content) {
                content.classList.toggle('scale-95', !open);
                content.classList.toggle('scale-100', open);
            }
        }

        function openStandings() {
            renderStandings();
            setPanelOpen('room-standings-modal', 'room-standings-content', true);
        }

        function setRoundHistoryOpen(open) {
            var panel = document.getElementById('room-history-panel');
            var toggle = document.getElementById('room-history-toggle');
            if (!panel || !toggle) return;
            if (open) renderRoundHistory();
            toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
            toggle.title = open ? 'Hide previous results' : 'Show previous results';
            panel.setAttribute('aria-hidden', open ? 'false' : 'true');
            if ('inert' in panel) panel.inert = !open;
            panel.classList.toggle('is-open', !!open);
            if (open) {
                setTimeout(function () {
                    var rect = panel.getBoundingClientRect();
                    var overflow = rect.bottom + 120 - window.innerHeight;
                    if (overflow > 0) window.scrollBy({ top: overflow, behavior: 'smooth' });
                    window.usertypoPageScrollbar?.refresh?.();
                }, 520);
            }
        }

        function closeRoomPanels() {
            setPanelOpen('room-standings-modal', 'room-standings-content', false);
        }

        function anyRoomPanelOpen() {
            return isPanelOpen('room-standings-modal');
        }

        /** The left bar belongs to the lobby and results screens, not the typing view. */
        function setSideBarVisible(visible) {
            var bar = document.getElementById('room-side-bar');
            if (bar) bar.classList.toggle('hidden', !visible);
            if (!visible) closeRoomPanels();
        }

        function bindRoomSideBar() {
            var bar = document.getElementById('room-side-bar');
            var inner = document.getElementById('room-side-bar-inner');
            if (bar) {
                // Same feel as the other bars: open briefly on the first visit since the site loaded.
                if (window.usertypoFirstBarVisit('room')) {
                    bar.classList.add('is-open');
                    setTimeout(function () { bar.classList.remove('is-open'); }, 2000);
                }
                document.addEventListener('pointerdown', function (e) {
                    if (!bar.classList.contains('is-open') || bar.contains(e.target)) return;
                    bar.classList.remove('is-open');
                }, { capture: true, signal: signal });
                var expandTimer = null;
                bar.addEventListener('mouseenter', function () {
                    clearTimeout(expandTimer);
                    expandTimer = setTimeout(function () {
                        if (inner) inner.style.pointerEvents = 'auto';
                    }, 500);
                }, { signal: signal });
                bar.addEventListener('mouseleave', function () {
                    clearTimeout(expandTimer);
                    if (inner) inner.style.pointerEvents = 'none';
                }, { signal: signal });
            }
            var on = function (id, fn) {
                var el = document.getElementById(id);
                if (el) el.addEventListener('click', fn, { signal: signal });
            };
            on('room-bar-leaderboard', function () {
                bar?.classList.remove('is-open');
                openStandings();
            });
            on('room-bar-players', function () {
                bar?.classList.remove('is-open');
                openHostModal();
            });
            on('room-history-toggle', function () {
                var toggle = document.getElementById('room-history-toggle');
                setRoundHistoryOpen(!(toggle && toggle.getAttribute('aria-expanded') === 'true'));
            });
            on('room-standings-backdrop', closeRoomPanels);
            on('close-room-standings-btn', closeRoomPanels);
            document.addEventListener('keydown', function (e) {
                if (minimized) return;
                if (e.key === 'Escape' && anyRoomPanelOpen()) {
                    e.preventDefault();
                    closeRoomPanels();
                }
            }, { signal: signal });
        }

        function openHostModal() {
            refreshDomRefs();
            if (!hostModal) return;
            renderHostModalList();
            hostModal.classList.remove('opacity-0', 'pointer-events-none');
            hostModal.classList.add('opacity-100', 'pointer-events-auto');
            var content = document.getElementById('host-modal-content');
            if (content) {
                content.classList.remove('scale-95');
                content.classList.add('scale-100');
            }
        }

        function closeHostModal() {
            if (!hostModal) return;
            hostModal.classList.add('opacity-0', 'pointer-events-none');
            hostModal.classList.remove('opacity-100', 'pointer-events-auto');
            var content = document.getElementById('host-modal-content');
            if (content) {
                content.classList.remove('scale-100');
                content.classList.add('scale-95');
            }
        }

        function openStartConfirmModal() {
            if (!startConfirmModal) return;
            var waiting = (room.players || []).filter(function (player) {
                return player.joined && !player.ready && player.userId !== room.hostUserId;
            });
            var message = document.getElementById('start-confirm-message');
            if (message) {
                message.textContent = waiting.length
                    ? waiting.map(function (player) { return player.name; }).join(', ') + ' are still not ready. Would you like to start the match anyway?'
                    : 'Some players are still not ready. Would you like to start the match anyway?';
            }
            startConfirmModal.classList.remove('opacity-0', 'pointer-events-none');
            startConfirmModal.classList.add('opacity-100', 'pointer-events-auto');
            var content = document.getElementById('start-confirm-content');
            if (content) {
                content.classList.remove('scale-95');
                content.classList.add('scale-100');
            }
        }

        function closeStartConfirmModal() {
            if (!startConfirmModal) return;
            startConfirmModal.classList.add('opacity-0', 'pointer-events-none');
            startConfirmModal.classList.remove('opacity-100', 'pointer-events-auto');
            var content = document.getElementById('start-confirm-content');
            if (content) {
                content.classList.remove('scale-100');
                content.classList.add('scale-95');
            }
        }

        function dismissLobbyOverlays() {
            stopTooltipTracking();
            closeHostModal();
            closeStartConfirmModal();
            setInvitePanelOpen(false);
            var editModal = document.getElementById('edit-config-modal');
            if (editModal) {
                editModal.classList.add('pointer-events-none', 'opacity-0');
                editModal.classList.remove('opacity-100');
                var editContent = document.getElementById('edit-config-content');
                if (editContent) editContent.style.transform = 'scale(0.95)';
            }
            try {
                if (window.usertypoPlayerProfileCard
                    && typeof window.usertypoPlayerProfileCard.close === 'function') {
                    window.usertypoPlayerProfileCard.close();
                }
            } catch (_) { /* ignore */ }
            try {
                if (window.usertypoSystemConfirm
                    && typeof window.usertypoSystemConfirm.close === 'function') {
                    window.usertypoSystemConfirm.close();
                }
            } catch (_) { /* ignore */ }
        }

        async function startMatch(force) {
            var ready = window.usertypoMultiplayer && window.usertypoMultiplayer.getReadyState
                ? window.usertypoMultiplayer.getReadyState()
                : null;
            if (ready && ready.userId) selfUserId = ready.userId;
            isHost = !!(room && room.hostUserId && selfUserId && room.hostUserId === selfUserId);
            if (!isHost || !roomId) return;
            try {
                await window.usertypoMultiplayer.startRoom(roomId, !!force);
                closeStartConfirmModal();
            } catch (error) {
                var message = String(error && error.message || '');
                if (!force && /not ready/i.test(message)) {
                    openStartConfirmModal();
                    return;
                }
                window.usertypoNotifications?.showToast(message, 'error');
            }
        }

        async function leaveRoomAndGoFriends() {
            intentionalLeave = true;
            state = 'closed';
            try {
                if (roomId && window.usertypoMultiplayer) {
                    await window.usertypoMultiplayer.leaveRace(roomId);
                }
            } catch (_) { /* ignore */ }
            window.navigateTo?.('/multiplayer');
        }

        function bindLobbyUI() {
            refreshDomRefs();
            bindRoomSideBar();

            if (readyButton) {
                readyButton.addEventListener('click', function () { readyUp(); }, { signal: signal });
            }
            document.addEventListener('keydown', function (event) {
                if (minimized) return;
                var tag = (event.target && event.target.tagName || '').toLowerCase();
                var inEditable = tag === 'input' || tag === 'textarea' || !!(event.target && event.target.isContentEditable);
                var startOpen = !!(startConfirmModal && startConfirmModal.classList.contains('opacity-100'));
                var hostOpen = !!(hostModal && hostModal.classList.contains('opacity-100'));
                var editConfigModal = document.getElementById('edit-config-modal');
                var editOpen = !!(editConfigModal && editConfigModal.classList.contains('opacity-100'));

                // Stats view: never let Space scroll the page.
                if ((event.key === ' ' || event.key === 'Spacebar') && state === 'finished' && !inEditable) {
                    event.preventDefault();
                    return;
                }

                if (state !== 'lobby' && state !== 'finished') return;
                if (startOpen || hostOpen || editOpen || anyRoomPanelOpen()) return;
                if (inEditable) return;

                var leaveBtn = state === 'lobby'
                    ? document.getElementById('leave-btn')
                    : document.getElementById('stats-leave-room-btn');
                var primaryBtn = state === 'lobby'
                    ? readyButton
                    : document.getElementById('stats-return-lobby-btn');

                if (event.key === 'Tab') {
                    if (window.usertypo_settingsApi?.areKeyboardShortcutsEnabled
                        && !window.usertypo_settingsApi.areKeyboardShortcutsEnabled()) {
                        return;
                    }
                    event.preventDefault();
                    leaveBtn?.focus();
                    return;
                }

                if (event.key !== 'Enter') return;
                event.preventDefault();
                var active = document.activeElement;
                if (leaveBtn && (active === leaveBtn || leaveBtn.contains(active))) {
                    leaveRoomAndGoFriends();
                    return;
                }
                if (state === 'lobby') {
                    readyUp();
                    return;
                }
                if (state === 'finished' && !selfReturnLobby) {
                    primaryBtn?.click();
                }
            }, { signal: signal });

            var hostBtn = document.getElementById('lobby-host-btn');
            if (hostBtn) hostBtn.addEventListener('click', openHostModal, { signal: signal });
            var closeHostModalBtn = document.getElementById('close-host-modal-btn');
            var hostModalBackdrop = document.getElementById('host-modal-backdrop');
            if (closeHostModalBtn) closeHostModalBtn.addEventListener('click', closeHostModal, { signal: signal });
            if (hostModalBackdrop) hostModalBackdrop.addEventListener('click', closeHostModal, { signal: signal });

            var inviteToggle = document.getElementById('invite-toggle-btn');
            if (inviteToggle) {
                inviteToggle.addEventListener('click', function (event) {
                    event.stopPropagation();
                    setInvitePanelOpen(!invitePanelOpen);
                }, { signal: signal });
            }
            var addBotBtn = document.getElementById('invite-add-bot-btn');
            if (addBotBtn) {
                addBotBtn.addEventListener('click', function (event) {
                    event.preventDefault();
                    event.stopPropagation();
                    addBotToRoom();
                }, { signal: signal });
            }
            document.addEventListener('click', function (event) {
                if (!invitePanelOpen) return;
                if (!event.target.closest('#invite-menu-container')) setInvitePanelOpen(false);
            }, { signal: signal });

            var lobbyCopyRoomIdBtn = document.getElementById('lobby-copy-room-id-btn');
            if (lobbyCopyRoomIdBtn) {
                lobbyCopyRoomIdBtn.addEventListener('click', function () {
                    if (roomCode) copyText(roomCode, 'lobby-copy-room-id-icon');
                }, { signal: signal });
            }

            var copyRoomIdBtn = document.getElementById('copy-room-id-btn');
            var copyJoinLinkBtn = document.getElementById('copy-join-link-btn');
            if (copyRoomIdBtn) {
                copyRoomIdBtn.addEventListener('click', function () {
                    copyText(roomCode, 'copy-room-id-icon');
                }, { signal: signal });
            }
            if (copyJoinLinkBtn) {
                copyJoinLinkBtn.addEventListener('click', function () {
                    copyText(getJoinLink(), 'copy-join-link-icon');
                }, { signal: signal });
            }

            var leaveBtn = document.getElementById('leave-btn');
            if (leaveBtn) {
                leaveBtn.removeAttribute('onclick');
                leaveBtn.addEventListener('click', function (event) {
                    event.preventDefault();
                    leaveRoomAndGoFriends();
                }, { signal: signal });
            }

            // Room chat (js/ui/room-chat.js): lobby + stats views; torn down with this controller.
            if (window.usertypoRoomChat) {
                window.usertypoRoomChat.mount({
                    signal: signal,
                    getRoomId: function () { return roomId; },
                    getSelfId: function () {
                        if (!selfUserId && window.usertypoMultiplayer && window.usertypoMultiplayer.getReadyState) {
                            var rs = window.usertypoMultiplayer.getReadyState();
                            if (rs && rs.userId) selfUserId = rs.userId;
                        }
                        return selfUserId;
                    },
                    getPlayers: function () { return room && Array.isArray(room.players) ? room.players : []; },
                    isMinimized: function () { return minimized; },
                    onMinimize: function (fn) { closeChatPanel = fn; },
                });
            }

            var startCancel = document.getElementById('start-confirm-cancel');
            var startAccept = document.getElementById('start-confirm-accept');
            var startBackdrop = document.getElementById('start-confirm-backdrop');
            if (startCancel) startCancel.addEventListener('click', closeStartConfirmModal, { signal: signal });
            if (startBackdrop) startBackdrop.addEventListener('click', closeStartConfirmModal, { signal: signal });
            if (startAccept) {
                startAccept.addEventListener('click', function () {
                    startMatch(true);
                }, { signal: signal });
            }

            var returnLobbyBtn = document.getElementById('stats-return-lobby-btn');
            if (returnLobbyBtn) {
                returnLobbyBtn.addEventListener('click', async function () {
                    if (state !== 'finished' || selfReturnLobby || !roomId) return;
                    try {
                        await window.usertypoMultiplayer.returnToLobby(roomId);
                        selfReturnLobby = true;
                        updateReturnLobbyButton();
                    } catch (error) {
                        window.usertypoNotifications?.showToast(error.message, 'error');
                    }
                }, { signal: signal });
            }
            var statsLeaveBtn = document.getElementById('stats-leave-room-btn');
            if (statsLeaveBtn) {
                statsLeaveBtn.addEventListener('click', function (event) {
                    event.preventDefault();
                    leaveRoomAndGoFriends();
                }, { signal: signal });
            }

            var screenshotBtn = document.getElementById('screenshot-btn');
            if (screenshotBtn) {
                screenshotBtn.addEventListener('click', async function (event) {
                    event.preventDefault();
                    var captureArea = document.getElementById('stats-capture-area');
                    if (captureArea && window.StatsScreenshot) {
                        await window.StatsScreenshot.capture({
                            captureArea: captureArea,
                            button: screenshotBtn,
                            hideSelectors: ['#stats-action-buttons'],
                            padding: 56,
                            injectLogo: true,
                        });
                    }
                }, { signal: signal });
            }
        }

        function handleRoomClosed(payload) {
            var closedId = Array.isArray(payload) ? String(payload[0] || '') : '';
            if (!closedId || (roomId && closedId !== String(roomId))) return;
            state = 'closed';
            exitRoom();
        }

        /** Room is gone for us: go to /multiplayer, or just drop the mini window when docked. */
        function exitRoom() {
            if (minimized && window.usertypoRoomDock && window.usertypoRoomDock.isActive()) {
                window.usertypoRoomDock.dispose();
                return;
            }
            window.navigateTo?.('/multiplayer');
        }

        function listen(name, handler) {
            window.addEventListener('usertypo:multiplayer:' + name, handler, { signal: signal });
        }

        function escapeHtml(value) {
            return String(value == null ? '' : value)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;');
        }

        function showLobbyMessage() { /* lobby overlays removed */ }

        function hideLobbyMessage() { /* lobby overlays removed */ }

        function delay(ms) {
            return new Promise(function (resolve) { setTimeout(resolve, ms); });
        }

        function refreshTypingDomRefs() {
            textContainer = document.getElementById('room-text-container');
            typingArea = document.getElementById('room-typing-area');
            caret = roomById('caret');
            progressDisplay = document.getElementById('room-word-progress');
            progressBar = document.getElementById('room-word-progress-bar');
            wpmDisplay = document.getElementById('room-wpm-display');
            accuracyDisplay = document.getElementById('room-acc-display');
            leaderboard = document.getElementById('live-leaderboard');
            testView = roomById('test-view');
            lobbyView = document.getElementById('lobby-view');
        }

        /** An element of this room by id, also while docked (shared ids renamed). */
        function roomById(id) {
            if (roomRoot) {
                var el = roomRoot.id === id || roomRoot.getAttribute('data-dock-id') === id
                    ? roomRoot
                    : roomRoot.querySelector('[id="' + id + '"], [data-dock-id="' + id + '"]');
                if (el) return el;
            }
            return document.getElementById(id);
        }

        /** Match starting: bring the docked room back to the full view first. */
        function requestFullView() {
            if (!minimized) return;
            if (window.usertypoRoomDock && typeof window.usertypoRoomDock.expand === 'function') {
                window.usertypoRoomDock.expand();
            }
        }

        function waitForLayout() {
            return new Promise(function (resolve) {
                requestAnimationFrame(function () {
                    requestAnimationFrame(resolve);
                });
            });
        }

        function seedProgressChrome() {
            var cfg = config || (room && room.config);
            if (!cfg) return;
            if (wpmDisplay) wpmDisplay.textContent = '0';
            if (accuracyDisplay) accuracyDisplay.textContent = '100%';
            if (progressDisplay) progressDisplay.textContent = String(cfg.amount);
            if (progressBar) progressBar.style.width = '0%';
        }

        function showTestChrome() {
            (testView || document).querySelectorAll('.typing-stat').forEach(function (element) {
                element.classList.remove('opacity-0');
            });
            seedProgressChrome();
            if (typeof window.applyRoomLiveFeedSettings === 'function') {
                window.applyRoomLiveFeedSettings();
            }
        }

        function parseTranslateX(transform) {
            var value = String(transform || '');
            var match = value.match(/translateX\(([-\d.]+)px\)/)
                || value.match(/translate3d\(([-\d.]+)px/);
            return match ? Number(match[1]) || 0 : 0;
        }

        function raceUnlockDelayMs(payload) {
            if (!payload) return 0;
            if (payload.startsInMs != null && Number.isFinite(Number(payload.startsInMs))) {
                return Math.max(0, Number(payload.startsInMs));
            }
            if (payload.startsAt) return Math.max(0, Number(payload.startsAt) - Date.now());
            return 0;
        }

        function racePayloadStartsAt(payload) {
            if (!payload) return Date.now();
            return Date.now() + raceUnlockDelayMs(payload);
        }

        function beginRaceIfAlreadyLive() {
            if (!pendingRacePayload || state === 'finished' || state === 'closed' || state === 'racing') {
                return false;
            }
            if (!pendingRacePayload.startsAt) return false;
            if (Date.now() < racePayloadStartsAt(pendingRacePayload) - 50) return false;
            var payload = pendingRacePayload;
            pendingRacePayload = null;
            abortCountdownIntro();
            countdownSequenceStarted = true;
            introBusy = false;
            beginActualRace(payload);
            return true;
        }

        function racePromptLanguage() {
            return (config && config.lang)
                || (room && room.config && room.config.lang)
                || 'english';
        }

        function applyRaceTextDirection() {
            if (typeof window.applyTypingTextDirection === 'function') {
                window.applyTypingTextDirection(racePromptLanguage());
            }
        }

        function syncCountdownLayout(digitVisible) {
            if (!textContainer || !typingArea) return;
            currentWordIndex = 0;
            var tapeMode = getTapeMode();
            var isTape = tapeMode === 'word' || tapeMode === 'letter';
            var isRtl = typeof window.isTypingRTL === 'function'
                ? !!window.isTypingRTL()
                : (document.body && document.body.dataset.textDirection === 'rtl');

            if (isTape) {
                // Caret stays visually fixed. Digit sits before the caret by shifting the tape
                // (LTR: left / RTL: right) by the digit width when shown.
                if (!countdownTapeLocked) {
                    currentCharIndex = 0;
                    updateLineLayout();
                    countdownTapeTransform = textContainer.style.transform || '';
                    countdownTapeBaseX = parseTranslateX(countdownTapeTransform);
                    textContainer.style.transition = 'filter 0.3s ease-in-out, opacity 0.5s ease-in-out, transform 0s';
                    countdownTapeLocked = true;
                    positionCaretAt(caret, 0, 0);
                } else {
                    currentCharIndex = digitVisible ? 1 : 0;
                    var digitEl = document.getElementById('room-char-0-0');
                    var digitWidth = (digitVisible && digitEl) ? digitEl.getBoundingClientRect().width : 0;
                    var shift = isRtl ? digitWidth : -digitWidth;
                    textContainer.style.transform = 'translateX(' + (countdownTapeBaseX + shift) + 'px)';
                    positionCaretAt(caret, 0, currentCharIndex);
                }
            } else {
                // Normal (non-tape) mode: unchanged.
                currentCharIndex = digitVisible ? 1 : 0;
                updateLineLayout();
                updateCaret();
            }
            if (caret) caret.style.display = 'block';
        }

        function prepareCountdownTestView() {
            requestFullView();
            refreshTypingDomRefs();
            switchToTest();
            setRoomHeaderInteractive(false);
            if (window.usertypo_settingsApi) {
                try {
                    window.usertypo_settingsApi.applyAllSettings(window.usertypo_settingsApi.loadSettings());
                } catch (_) { /* defaults */ }
            }
            // Direction follows the race prompt language — not the user's solo language setting.
            applyRaceTextDirection();
            progressByIndex = {};
            renderLeaderboard();
            countdownTapeLocked = false;
            countdownTapeTransform = '';
            countdownTapeBaseX = 0;

            // Same DOM path as a live 1-character word. Placeholder stays invisible so
            // caret math matches the real test, but no prompt text is shown.
            words = ['0'];
            wordOffsets = [0];
            currentWordIndex = 0;
            currentCharIndex = 0;
            if (textContainer) {
                textContainer.querySelectorAll('.word').forEach(function (element) { element.remove(); });
                textContainer.style.transform = '';
                textContainer.style.transition = '';
                appendWord('0', 0);
                var placeholder = document.getElementById('room-char-0-0');
                if (placeholder) {
                    placeholder.style.opacity = '0';
                    placeholder.setAttribute('data-countdown-ph', '1');
                }
            }
            if (caret) {
                caret.classList.add('animate-breath');
                caret.style.display = 'block';
            }
            state = 'countdown';
            showTestChrome();
        }

        async function typeCountdownDigit(digit, token) {
            var el = document.getElementById('room-char-0-0');
            if (!el || token !== countdownAnimToken) return;
            el.style.opacity = '1';
            el.textContent = digit;
            el.className = 'char text-primary drop-shadow-[0_0_5px_rgba(0,208,255,0.4)] transition-colors duration-75';
            if (typeof window.playKeystrokeSound === 'function') window.playKeystrokeSound(digit);
            syncCountdownLayout(true);
        }

        async function backspaceCountdownDigit(token) {
            var el = document.getElementById('room-char-0-0');
            if (!el || token !== countdownAnimToken) return;
            if (typeof window.playKeystrokeSound === 'function') window.playKeystrokeSound('Backspace');
            el.style.opacity = '0';
            el.textContent = '0';
            el.className = 'char text-slate-500 transition-colors duration-75';
            syncCountdownLayout(false);
        }

        // Classic type → hold → backspace → gap animation, synced to countdownEndsAt:
        // late joins skip digits that are already past instead of restarting from 3.
        async function runCountdownIntroSequence() {
            var token = ++countdownAnimToken;
            introBusy = true;
            await waitForLayout();
            if (token !== countdownAnimToken) return;
            syncCountdownLayout(false);

            var endsAt = countdownEndsAtTarget > 0
                ? countdownEndsAtTarget
                : (Date.now() + 5000);
            if (!countdownEndsAtTarget) countdownEndsAtTarget = endsAt;
            var remainingMs = endsAt - Date.now();

            var digits = ['3', '2', '1'];
            var startIndex = 0;
            if (remainingMs <= 1200) startIndex = 2;
            else if (remainingMs <= 2500) startIndex = 1;

            if (startIndex === 0) {
                if (caret) caret.classList.add('animate-breath');
                await delay(650);
                if (token !== countdownAnimToken) return;
                if (beginRaceIfAlreadyLive()) return;
            }

            for (var i = startIndex; i < digits.length; i += 1) {
                if (token !== countdownAnimToken) return;
                if (beginRaceIfAlreadyLive()) return;
                if (caret) caret.classList.remove('animate-breath');
                await typeCountdownDigit(digits[i], token);
                if (token !== countdownAnimToken) return;
                if (beginRaceIfAlreadyLive()) return;
                await delay(1000);
                if (token !== countdownAnimToken) return;
                if (beginRaceIfAlreadyLive()) return;
                await backspaceCountdownDigit(token);
                if (token !== countdownAnimToken) return;
                if (beginRaceIfAlreadyLive()) return;
                if (i < digits.length - 1) {
                    if (caret) caret.classList.add('animate-breath');
                    await delay(280);
                }
            }
            if (token !== countdownAnimToken) return;
            introBusy = false;
            tryBeginRaceAfterIntro();
        }

        function ensureCountdownSequence() {
            if (countdownSequenceStarted) return;
            if (state === 'finished' || state === 'racing' || state === 'closed') return;
            countdownSequenceStarted = true;
            prepareCountdownTestView();
            runCountdownIntroSequence();
        }

        function abortCountdownIntro() {
            countdownAnimToken += 1;
            introBusy = false;
            countdownTapeLocked = false;
            countdownTapeTransform = '';
            countdownTapeBaseX = 0;
        }

        function tryBeginRaceAfterIntro() {
            if (!pendingRacePayload || introBusy) return;
            var payload = pendingRacePayload;
            pendingRacePayload = null;
            beginActualRace(payload);
        }

        function beginActualRace(payload) {
            if (!payload || payload.roomId !== roomId) return;
            if (state === 'racing' || state === 'finished' || state === 'closed') return;
            requestFullView();
            config = payload.config;
            words = payload.words || [];
            room.players = payload.players || room.players;
            if (payload.bot) {
                room.bot = Object.assign({}, room.bot || {}, payload.bot, { isBot: true });
            }
            var unlockDelay = raceUnlockDelayMs(payload);
            startedAt = Date.now() + unlockDelay;
            raceEndsAtLocal = (payload.endsInMs != null && Number.isFinite(Number(payload.endsInMs)))
                ? Date.now() + Number(payload.endsInMs)
                : 0;
            var self = room.players.find(function (player) { return player.userId === selfUserId; });
            selfIndex = self ? self.index : 0;
            currentWordIndex = 0;
            currentCharIndex = 0;
            completedWords = 0;
            sequence = 0;
            totalKeystrokes = 0;
            errors = 0;
            lockedAt = null;
            errorHistory = [];
            progressByIndex = {};
            lastProgressSentAt = 0;
            clearInterval(updateTimer);
            clearInterval(progressInterval);
            progressInterval = null;
            countdownAnimToken += 1;
            introBusy = false;
            countdownSequenceStarted = false;
            countdownTapeLocked = false;
            countdownTapeTransform = '';
            countdownTapeBaseX = 0;
            switchToTest();
            if (textContainer) textContainer.style.transition = '';
            renderText();
            renderLeaderboard();
            showTestChrome();
            var softKeyboard = ensureSoftKeyboard();

            function unlockTyping() {
                state = 'racing';
                startZenMode();
                if (window.usertypo_settingsApi) {
                    try {
                        window.usertypo_settingsApi.applyAllSettings(window.usertypo_settingsApi.loadSettings());
                    } catch (_) { /* retain defaults */ }
                }
                applyRaceTextDirection();
                if (typeof window.applyRoomLiveFeedSettings === 'function') {
                    window.applyRoomLiveFeedSettings();
                }
                updateLineLayout();
                updateCaret();
                showTestChrome();
                if (caret) caret.classList.remove('animate-breath');
                document.addEventListener('keydown', handleKey, { signal: signal });
                // Countdown over: bring up the soft keyboard on phones/tablets.
                if (softKeyboard) softKeyboard.focus();
                window.addEventListener('resize', function () {
                    updateLineLayout();
                    updateCaret();
                }, { signal: signal });
                updateTimer = setInterval(updateLive, 200);
                progressInterval = setInterval(function () {
                    if (state === 'racing') sendProgress(false);
                }, ROOM_PROGRESS_INTERVAL_MS);
                updateLive();
                sendProgress(false);
            }

            var wait = Math.max(0, startedAt - Date.now());
            if (wait <= 0) unlockTyping();
            else setTimeout(unlockTyping, wait);
        }

        function startRace(payload) {
            if (!payload || payload.roomId !== roomId) return;
            if (state === 'finished' || state === 'closed') return;
            pendingRacePayload = payload;
            if (beginRaceIfAlreadyLive()) return;
            // Don't wait for leftover local intro — unlock on the shared start clock.
            abortCountdownIntro();
            countdownSequenceStarted = true;
            introBusy = false;
            var ready = pendingRacePayload;
            pendingRacePayload = null;
            beginActualRace(ready);
        }

        function applyJoinOrResumeState(response) {
            if (!response || !response.room) return false;
            room = response.room;
            setRoundHistory(room.roundHistory);
            config = room.config;
            if (room.payout) lastPayout = room.payout;
            roomCode = room.roomCode || roomCode;
            isHost = room.hostUserId === selfUserId;
            if (response.countdownEndsAt) {
                countdownEndsAtTarget = Number(response.countdownEndsAt) || 0;
            } else if (response.countdown != null && Number(response.countdown) > 0) {
                countdownEndsAtTarget = Date.now() + (Number(response.countdown) * 1000);
            }
            if (response.state === 'finished') {
                applyFinishedFromResume(response);
                return true;
            }
            if (response.state === 'racing' && response.race) {
                if (state === 'finished' || state === 'closed') return true;
                setPotState(response.race);
                if (isUnpaidForRound()) {
                    renderLobby(room);
                    sitOutPaidRound();
                    return true;
                }
                countdownSequenceStarted = true;
                introBusy = false;
                beginActualRace(response.race);
                return true;
            }
            if (response.state === 'countdown') {
                if (state === 'finished' || state === 'closed' || state === 'racing') return true;
                ensureCountdownSequence();
                return true;
            }
            state = 'lobby';
            renderLobby(room);
            return true;
        }

        function renderLobby(nextRoom) {
            if (!nextRoom || nextRoom.roomId !== roomId) return;
            room = nextRoom;
            setRoundHistory(room.roundHistory);
            config = room.config;
            roomCode = room.roomCode || roomCode;
            isHost = room.hostUserId === selfUserId;
            // Seed self player's level from local progression cache (synchronous).
            if (selfUserId && window.usertypoProgression && typeof window.usertypoProgression.getCached === 'function') {
                var myProg = window.usertypoProgression.getCached();
                if (myProg && myProg.level != null && Number(myProg.level) > 1) {
                    levelCache[selfUserId] = {
                        level: myProg.level,
                        percentToNext: myProg.percentToNext,
                        xpIntoLevel: myProg.xpIntoLevel,
                    };
                }
            }
            // Cache any known real levels so later room:state stubs (level 1) cannot wipe them.
            (room.players || []).forEach(function (player) {
                if (!player || !player.userId) return;
                if (player.level != null && Number(player.level) > 1) {
                    levelCache[player.userId] = {
                        level: player.level,
                        percentToNext: player.percentToNext || 0,
                        xpIntoLevel: player.xpIntoLevel,
                    };
                }
            });
            // Apply cached levels to all players so they show immediately.
            (room.players || []).forEach(function (player) {
                if (!player || !player.userId) return;
                var cached = levelCache[player.userId];
                if (cached && (player.level == null || Number(player.level) <= 1)) {
                    player.level = cached.level;
                    player.percentToNext = cached.percentToNext;
                    if (cached.xpIntoLevel != null) player.xpIntoLevel = cached.xpIntoLevel;
                }
            });
            var title = document.getElementById('lobby-room-name');
            var id = document.getElementById('lobby-room-id');
            var inviteId = document.getElementById('invite-panel-room-id');
            var inviteLink = document.getElementById('invite-panel-join-link');
            var mode = document.getElementById('lobby-mode-text');
            var modifiers = document.getElementById('lobby-modifiers-text');
            if (title) title.textContent = room.roomName || 'Private Room';
            if (id) id.textContent = 'Room ID: ' + roomCode;
            document.getElementById('lobby-copy-room-id-btn')?.classList.toggle('hidden', !roomCode);
            if (inviteId) inviteId.textContent = roomCode;
            if (inviteLink) inviteLink.textContent = getJoinLink();
            if (mode) mode.textContent = config.amount + ' seconds';
            if (modifiers) modifiers.textContent = [
                config.punct ? 'Punctuation' : '',
                config.nums ? 'Numbers' : '',
            ].filter(Boolean).join(' · ');

            setPotState(room);

            // Show edit button for host only
            var editBtn = document.getElementById('lobby-edit-config-btn');
            if (editBtn) editBtn.classList.toggle('hidden', !isHost);

            paintLobbyPlayers();
            noteReadyChanges();
            if (minimized && window.usertypoRoomDock) window.usertypoRoomDock.syncTitle();
        }

        /**
         * Docked host: toast each player who readies up, so they know when to come back
         * and start. (Everyone else already gets the server's "host is ready" toast.)
         */
        function noteReadyChanges() {
            (room && room.players || []).forEach(function (player) {
                if (!player || !player.userId) return;
                var now = !!player.ready && player.status !== 'left';
                var was = !!readySeen[player.userId];
                readySeen[player.userId] = now;
                if (!minimized || !isHost || !now || was || player.userId === selfUserId) return;
                window.usertypoNotifications?.showToast((player.name || 'A player') + ' is ready.', 'check_circle');
            });
        }

        /** Called by js/ui/room-dock.js when the room moves into / out of the mini window. */
        function setMinimized(next) {
            next = !!next;
            if (next === minimized) return;
            if (next) {
                dismissLobbyOverlays();
                closeRoomPanels();
                if (typeof closeChatPanel === 'function') {
                    try { closeChatPanel(); } catch (_) { /* ignore */ }
                }
                var bar = document.getElementById('room-side-bar');
                if (bar) bar.classList.remove('is-open');
                setFooterCompact(false);
                if (state === 'finished' && window.usertypoPageScrollbar
                    && typeof window.usertypoPageScrollbar.disable === 'function') {
                    window.usertypoPageScrollbar.disable();
                }
                minimized = true;
                return;
            }
            minimized = false;
            setRoomHeaderInteractive(true);
            if (state === 'finished') {
                setFooterCompact(false);
                if (typeof window.usertypo_unlockStatsScroll === 'function') {
                    window.usertypo_unlockStatsScroll();
                }
                if (window.usertypoPageScrollbar && typeof window.usertypoPageScrollbar.enable === 'function') {
                    window.usertypoPageScrollbar.enable();
                    setTimeout(function () {
                        if (window.usertypoPageScrollbar && typeof window.usertypoPageScrollbar.refresh === 'function') {
                            window.usertypoPageScrollbar.refresh();
                        }
                    }, 350);
                }
            } else {
                setFooterCompact(true);
                if (typeof window.usertypo_lockTypingScroll === 'function') {
                    window.usertypo_lockTypingScroll();
                }
            }
        }

        // --- Edit Config Modal ---
        var editConfigPunct = false;
        var editConfigNums = false;
        var editConfigAmount = 30;

        // ---- Paid rooms: entry, prize pool, payouts, sitting out a round you didn't pay for ----
        var potState = { stake: 0, pot: 0, heldIds: [] };
        var lastPayout = null;
        var sittingOut = false;

        function coinHtml(n) {
            return window.usertypoStake ? window.usertypoStake.coin(n) : String(n);
        }

        function setPotState(info) {
            if (!info || (info.roomId && String(info.roomId) !== String(roomId))) return;
            if (info.stake == null && info.pot == null) return;
            potState = {
                stake: Number(info.stake) || 0,
                pot: Number(info.pot) || 0,
                heldIds: Array.isArray(info.heldIds) ? info.heldIds.map(String) : [],
            };
            renderLobbyPot();
            renderRacePot();
            updateLobbyButtons();
        }

        /** Paid round underway and I didn't pay (never pressed Ready, or joined late). */
        function isUnpaidForRound() {
            return potState.stake > 0 && !!selfUserId && potState.heldIds.indexOf(String(selfUserId)) === -1;
        }

        function renderLobbyPot() {
            var el = document.getElementById('lobby-pot');
            if (!el) return;
            if (!potState.stake) {
                el.style.display = 'none';
                el.innerHTML = '';
                return;
            }
            el.style.display = '';
            el.innerHTML = '<span class="ut-pot__label">Entry</span>' + coinHtml(potState.stake)
                + '<span class="ut-pot__label">Prize pool</span>' + coinHtml(potState.pot);
            el.title = 'Each player pays the entry when they press Ready. The pool pays 1st 40%, 2nd 30%, 3rd 20% (10% fee).';
        }

        function renderRacePot() {
            var wrapper = document.getElementById('room-timer-progress-wrapper');
            if (!wrapper) return;
            var el = document.getElementById('room-race-pot');
            if (!potState.pot) {
                if (el) el.remove();
                return;
            }
            if (!el) {
                el = document.createElement('div');
                el.id = 'room-race-pot';
                el.className = 'ut-pot absolute right-0 bottom-0';
                wrapper.appendChild(el);
            }
            el.innerHTML = '<span class="ut-pot__label">Prize pool</span>' + coinHtml(potState.pot);
        }

        function renderSitOutBanner() {
            var lobby = document.getElementById('lobby-view');
            var el = document.getElementById('room-sitout-banner');
            if (!sittingOut) {
                if (el) el.remove();
                return;
            }
            if (!lobby) return;
            if (!el) {
                el = document.createElement('div');
                el.id = 'room-sitout-banner';
                el.className = 'ut-payout ut-payout--refund mx-auto mb-4';
                lobby.insertBefore(el, lobby.firstChild);
            }
            el.innerHTML = 'A paid round (' + coinHtml(potState.stake) + ' entry) is in progress. You\u2019ll play the next round.';
        }

        function sitOutPaidRound() {
            if (sittingOut) return;
            sittingOut = true;
            abortCountdownIntro();
            countdownSequenceStarted = false;
            pendingRacePayload = null;
            state = 'lobby';
            if (testView) {
                testView.classList.add('hidden');
                testView.style.display = 'none';
            }
            if (lobbyView) {
                lobbyView.classList.remove('hidden', 'opacity-0');
                lobbyView.style.display = '';
                lobbyView.classList.add('flex');
            }
            renderSitOutBanner();
            updateLobbyButtons();
        }

        function clearSitOut() {
            if (!sittingOut) return;
            sittingOut = false;
            renderSitOutBanner();
        }

        function payoutView(payout) {
            var me = String(selfUserId || '');
            var held = Array.isArray(payout.refunded) ? payout.refunded : [];
            var won = payout.paid && payout.paid[me] ? Number(payout.paid[me]) : 0;
            var paidTotal = Object.keys(payout.paid || {}).reduce(function (sum, id) { return sum + (Number(payout.paid[id]) || 0); }, 0);
            var played = potState.heldIds.indexOf(me) !== -1 || won > 0 || held.indexOf(me) !== -1;
            if (won > 0) return { cls: '', html: 'You won ' + coinHtml(won) + ' from the ' + coinHtml(payout.pot) + ' prize pool' };
            if (payout.reason === 'error') {
                return { cls: ' ut-payout--refund', html: 'Coins couldn\u2019t be settled right now. Entries come back within an hour.' };
            }
            if (held.indexOf(me) !== -1) {
                var why = {
                    inactive: 'You barely typed',
                    unverified: 'The speed couldn\u2019t be verified',
                    not_enough_players: 'Not enough active players',
                }[payout.reason] || 'You barely typed';
                if (payout.reason === 'paid') why = 'You barely typed';
                return { cls: ' ut-payout--refund', html: why + ' \u2014 your ' + coinHtml(payout.stake) + ' entry was refunded' };
            }
            if (played) return { cls: ' ut-payout--lost', html: 'You lost your ' + coinHtml(payout.stake) + ' entry' };
            if (paidTotal > 0) return { cls: '', html: coinHtml(paidTotal) + ' paid out from the ' + coinHtml(payout.pot) + ' prize pool' };
            return null;
        }

        function renderRoomPayout() {
            var capture = document.getElementById('stats-capture-area');
            if (!capture) return;
            var existing = document.getElementById('room-payout');
            if (existing) existing.remove();
            if (!lastPayout || String(lastPayout.roomId) !== String(roomId) || state !== 'finished') return;
            var view = payoutView(lastPayout);
            if (!view) return;
            var el = document.createElement('div');
            el.id = 'room-payout';
            el.className = 'ut-payout mx-auto' + view.cls;
            el.innerHTML = view.html;
            var podium = document.getElementById('stats-podium');
            if (podium && podium.parentElement) podium.insertAdjacentElement('afterend', el);
            else capture.insertBefore(el, capture.firstChild);
        }

        function bindEditConfigUI() {
            var editBtn = document.getElementById('lobby-edit-config-btn');
            var modal = document.getElementById('edit-config-modal');
            var content = document.getElementById('edit-config-content');
            var backdrop = document.getElementById('edit-config-backdrop');
            var closeBtn = document.getElementById('close-edit-config-btn');
            var saveBtn = document.getElementById('save-edit-config-btn');
            var amountContainer = document.getElementById('edit-config-amount-container');
            var punctBtn = document.getElementById('edit-btn-punct');
            var numBtn = document.getElementById('edit-btn-num');
            if (!modal) return;

            var ACTIVE_CLASS = 'bg-primary text-background-dark py-2 rounded-lg text-sm font-bold transition-all shadow-[0_0_10px_rgba(0,208,255,0.3)]';
            var INACTIVE_CLASS = 'bg-white/10 hover:bg-white/20 text-slate-200 py-2 rounded-lg text-sm font-semibold transition-colors border border-transparent';
            var ON_CLASS = 'border-primary/60 bg-primary/10 text-primary';

            function openEditConfig() {
                if (!config) return;
                editConfigAmount = config.amount;
                editConfigPunct = config.punct;
                editConfigNums = config.nums;
                refreshEditConfigUI();
                var stakeEl = document.getElementById('edit-config-stake');
                if (stakeEl && window.usertypoStake) {
                    window.usertypoStake.mount(stakeEl, { kind: 'room', value: Number(config.stake) || 0 });
                }
                modal.classList.remove('pointer-events-none', 'opacity-0');
                modal.classList.add('opacity-100');
                if (content) content.style.transform = 'scale(1)';
            }

            function closeEditConfig() {
                modal.classList.add('pointer-events-none', 'opacity-0');
                modal.classList.remove('opacity-100');
                if (content) content.style.transform = 'scale(0.95)';
            }

            var TOGGLE_OFF = 'flex items-center justify-center gap-2 text-slate-400 border border-white/5 bg-black/20 h-10 px-4 rounded-xl cursor-pointer flex-1 transition-all hover:border-white/50 hover:bg-white/5 hover:text-white group';
            var TOGGLE_ON = 'flex items-center justify-center gap-2 text-primary border border-primary/60 bg-primary/10 h-10 px-4 rounded-xl cursor-pointer flex-1 transition-all group';

            function refreshEditConfigUI() {
                if (amountContainer) {
                    var btns = amountContainer.querySelectorAll('button[data-amount]');
                    btns.forEach(function (btn) {
                        var val = parseInt(btn.dataset.amount, 10);
                        btn.className = 'flex-1 ' + (val === editConfigAmount ? ACTIVE_CLASS : INACTIVE_CLASS);
                    });
                }
                if (punctBtn) punctBtn.className = editConfigPunct ? TOGGLE_ON : TOGGLE_OFF;
                if (numBtn) numBtn.className = editConfigNums ? TOGGLE_ON : TOGGLE_OFF;
            }

            if (editBtn) editBtn.addEventListener('click', openEditConfig, { signal: signal });
            if (backdrop) backdrop.addEventListener('click', closeEditConfig, { signal: signal });
            if (closeBtn) closeBtn.addEventListener('click', closeEditConfig, { signal: signal });
            if (amountContainer) {
                amountContainer.addEventListener('click', function (e) {
                    var btn = e.target.closest('button[data-amount]');
                    if (btn) {
                        editConfigAmount = parseInt(btn.dataset.amount, 10);
                        refreshEditConfigUI();
                    }
                }, { signal: signal });
            }
            if (punctBtn) punctBtn.addEventListener('click', function () {
                editConfigPunct = !editConfigPunct;
                refreshEditConfigUI();
            }, { signal: signal });
            if (numBtn) numBtn.addEventListener('click', function () {
                editConfigNums = !editConfigNums;
                refreshEditConfigUI();
            }, { signal: signal });
            if (saveBtn) saveBtn.addEventListener('click', function () {
                if (!window.usertypoMultiplayer) return;
                window.usertypoMultiplayer.updateRoomConfig(roomId, {
                    amount: editConfigAmount,
                    punct: editConfigPunct,
                    nums: editConfigNums,
                    stake: (function () {
                        var stakeEl = document.getElementById('edit-config-stake');
                        return stakeEl && stakeEl.__utStake ? stakeEl.__utStake.get() : (Number(config && config.stake) || 0);
                    })(),
                }).then(function () {
                    closeEditConfig();
                    if (window.usertypoNotifications) {
                        window.usertypoNotifications.showToast('Configuration updated', 'success');
                    }
                }).catch(function (err) {
                    if (window.usertypoNotifications) {
                        window.usertypoNotifications.showToast(
                            (err && err.message) || 'Failed to update config', 'error'
                        );
                    }
                });
            }, { signal: signal });
        }

        function paintLobbyPlayers() {
            if (!room) return;
            var host = room.players.find(function (player) { return player.userId === room.hostUserId; });
            var hostWrap = document.getElementById('lobby-host');
            var hostBtn = document.getElementById('lobby-host-btn');
            var hostAvatarSlot = document.getElementById('lobby-host-avatar-slot')
                || document.querySelector('#lobby-host .lobby-host-avatar');
            if (hostAvatarSlot && host) {
                hostAvatarSlot.innerHTML = playerAvatarHtml(host, 'host', 'lobby-host-level-avatar', { clickable: false });
                hostAvatarSlot.classList.remove('opacity-0');
            }
            if (hostWrap) hostWrap.classList.toggle('is-ready', !!(host && host.ready));
            if (host && hostBtn) {
                hostBtn.setAttribute('title', host.name || 'Host');
            }
            var guests = room.players.filter(function (player) {
                return player.userId !== room.hostUserId && player.status !== 'left';
            });
            if (room.bot) {
                guests = guests.concat([{
                    name: room.bot.name,
                    avatarUrl: '',
                    ready: true,
                    isBot: true,
                    userId: 'bot',
                    index: room.bot.index,
                }]);
            }
            layoutOrbitPlayers(guests);
            // Re-enable invite only for players who were in the room and then left.
            var nextInRoom = {};
            (room.players || []).forEach(function (player) {
                if (player.status !== 'left') nextInRoom[player.userId] = true;
            });
            Object.keys(prevInRoomIds).forEach(function (friendId) {
                if (!nextInRoom[friendId]) delete invitedFriendIds[friendId];
            });
            prevInRoomIds = nextInRoom;
            updateLobbyButtons();
            updateAddBotOption();
            if (hostModal && !hostModal.classList.contains('opacity-0')) renderHostModalList();
            if (invitePanelOpen) {
                renderInviteFriends();
                updateAddBotOption();
            }
            // Enrich levels from the DB (same path as the player list) then repaint.
            if (window.usertypoProgression && typeof window.usertypoProgression.attachToList === 'function') {
                var paintRoom = room;
                window.usertypoProgression.attachToList(room.players, 'userId', { force: true }).then(function () {
                    if (!room || room !== paintRoom) return;
                    (room.players || []).forEach(function (player) {
                        if (!player || !player.userId) return;
                        if (player.level != null && Number(player.level) > 1) {
                            levelCache[player.userId] = {
                                level: player.level,
                                percentToNext: player.percentToNext || 0,
                                xpIntoLevel: player.xpIntoLevel,
                            };
                        }
                    });
                    // Re-render host avatar.
                    var h = room.players.find(function (p) { return p.userId === room.hostUserId; });
                    var slot = document.getElementById('lobby-host-avatar-slot')
                        || document.querySelector('#lobby-host .lobby-host-avatar');
                    if (slot && h) slot.innerHTML = playerAvatarHtml(h, 'host', 'lobby-host-level-avatar', { clickable: false });
                    // Re-render orbit guests.
                    var g = room.players.filter(function (p) {
                        return p.userId !== room.hostUserId && p.status !== 'left';
                    });
                    if (room.bot) g = g.concat([{ name: room.bot.name, avatarUrl: '', ready: true, isBot: true, userId: 'bot', index: room.bot.index }]);
                    layoutOrbitPlayers(g);
                }).catch(function () { /* ignore */ });
            }
        }

        async function enrichRoomPlayerLevels() {
            if (!room || !Array.isArray(room.players)) return null;
            if (!window.usertypoProgression || typeof window.usertypoProgression.attachToList !== 'function') {
                return null;
            }
            var target = room;
            await window.usertypoProgression.attachToList(target.players, 'userId', { force: true });
            return target.players;
        }

        function stopRaceTimers() {
            clearInterval(updateTimer);
            updateTimer = null;
            clearInterval(progressInterval);
            progressInterval = null;
            abortCountdownIntro();
        }

        function hideStatsView() {
            if (!statsView) return;
            statsView.classList.add('hidden', 'opacity-0');
            statsView.style.display = 'none';
            statsView.classList.remove('flex');
        }

        function switchToTest() {
            requestFullView();
            setSideBarVisible(false);
            dismissLobbyOverlays();
            hideStatsView();
            lobbyView.classList.add('hidden');
            lobbyView.style.display = 'none';
            testView.classList.remove('hidden', 'opacity-0');
            testView.style.display = 'flex';
            testView.classList.add('flex');
        }

        function applyFinishedFromResume(response) {
            stopRaceTimers();
            if (Array.isArray(response.results) && response.results.length) {
                renderResults([
                    roomId,
                    response.finishReason || 'complete',
                    response.results,
                    response.opponentLeft ? 1 : 0,
                    'custom',
                ]);
                return;
            }
            // No stored results — at least leave the racing UI and stop progress spam.
            state = 'finished';
            finished = true;
            if (testView) {
                testView.classList.add('hidden');
                testView.style.display = 'none';
            }
            if (statsView) {
                statsView.classList.remove('hidden', 'opacity-0');
                statsView.style.display = 'flex';
                statsView.classList.add('flex');
                showStatsView();
            }
        }

        function getTapeMode() {
            return document.body.getAttribute('data-tape-mode')
                || window.usertypo_settings?.cursor?.tapeMode
                || 'off';
        }

        function appendWord(word, wordIndex) {
            var wordElement = document.createElement('div');
            wordElement.id = 'room-word-' + wordIndex;
            wordElement.className = 'word';
            word.split('').forEach(function (character, charIndex) {
                var characterElement = document.createElement('span');
                characterElement.id = 'room-char-' + wordIndex + '-' + charIndex;
                characterElement.className = 'char text-slate-500 transition-colors duration-75';
                characterElement.textContent = character;
                wordElement.appendChild(characterElement);
            });
            textContainer.appendChild(wordElement);
        }

        function renderText() {
            applyRaceTextDirection();
            textContainer.querySelectorAll('.word').forEach(function (element) { element.remove(); });
            wordOffsets = [];
            var runningOffset = 0;
            words.forEach(function (word, index) {
                wordOffsets[index] = runningOffset;
                runningOffset += word.length + 1;
            });
            words.forEach(appendWord);
            textContainer.offsetHeight;
            requestAnimationFrame(function () {
                updateLineLayout();
                updateCaret();
            });
        }

        function updateLineLayout() {
            var wordElements = Array.from(textContainer.querySelectorAll('.word'));
            if (!wordElements.length) return;
            var tapeMode = getTapeMode();
            if (tapeMode === 'word' || tapeMode === 'letter') {
                wordElements.forEach(function (element) { element.dataset.line = '0'; });
                lineHeight = wordElements[0].offsetHeight + parseFloat(getComputedStyle(textContainer).rowGap || 0);
                if (!lineHeight || lineHeight <= wordElements[0].offsetHeight) {
                    lineHeight = parseFloat(getComputedStyle(wordElements[0]).lineHeight) || 43;
                }
                typingArea.style.height = lineHeight + 'px';
                handleScroll();
                return;
            }
            var currentTop = -1;
            var currentLine = -1;
            wordElements.forEach(function (element) {
                if (currentTop < 0 || Math.abs(element.offsetTop - currentTop) > 10) {
                    currentTop = element.offsetTop;
                    currentLine += 1;
                }
                element.dataset.line = String(currentLine);
            });
            var firstLine = textContainer.querySelector('.word[data-line="0"]');
            var secondLine = textContainer.querySelector('.word[data-line="1"]');
            lineHeight = firstLine && secondLine
                ? secondLine.offsetTop - firstLine.offsetTop
                : (parseFloat(getComputedStyle(wordElements[0]).lineHeight) || 43) * 1.3;
            typingArea.style.height = (lineHeight * Math.min(3, currentLine + 1)) + 'px';
            handleScroll();
        }

        function applyTapeScroll() {
            var currentWord = document.getElementById('room-word-' + currentWordIndex);
            if (!currentWord || !typingArea.clientWidth) return;
            var center = typingArea.clientWidth / 2;
            var isRtl = typeof window.isTypingRTL === 'function' ? window.isTypingRTL() : false;
            if (getTapeMode() === 'word') {
                var wordCenter = (typeof window.getWordTapeCenterX === 'function')
                    ? window.getWordTapeCenterX(currentWord, textContainer)
                    : (currentWord.offsetLeft + currentWord.offsetWidth / 2);
                textContainer.style.transform = 'translateX(' + Math.round(center - wordCenter) + 'px)';
                return;
            }
            var resolved = (typeof window.resolveCaretCharTarget === 'function')
                ? window.resolveCaretCharTarget(currentWord, currentWordIndex, currentCharIndex, 'room-char')
                : (function () {
                    var target = document.getElementById('room-char-' + currentWordIndex + '-' + currentCharIndex);
                    var after = false;
                    if (!target) {
                        target = document.getElementById('room-char-' + currentWordIndex + '-' + (currentCharIndex - 1));
                        after = true;
                    }
                    return { target: target || currentWord, isAfter: after };
                })();
            var box = (typeof window.getCaretLayoutInContainer === 'function')
                ? window.getCaretLayoutInContainer(textContainer, currentWord, resolved.target, resolved.isAfter, isRtl)
                : { left: resolved.target.offsetLeft + (resolved.isAfter && !isRtl ? resolved.target.offsetWidth : 0) };
            textContainer.style.transform = 'translateX(' + Math.round(center - box.left) + 'px)';
        }

        function handleScroll() {
            var currentWord = document.getElementById('room-word-' + currentWordIndex);
            if (!currentWord) return;
            var tapeMode = getTapeMode();
            if (tapeMode === 'word' || tapeMode === 'letter') {
                applyTapeScroll();
                return;
            }
            var line = Number.parseInt(currentWord.dataset.line || '0', 10);
            var targetLine = Math.max(0, line - 1);
            var targetWord = textContainer.querySelector('.word[data-line="' + targetLine + '"]');
            var firstWord = textContainer.querySelector('.word[data-line="0"]');
            var offset = targetWord && firstWord
                ? targetWord.offsetTop - firstWord.offsetTop
                : Math.max(0, line - 1) * lineHeight;
            textContainer.style.transform = 'translateY(-' + offset + 'px)';
        }

        function positionCaretAt(element, wordIndex, charIndex) {
            if (!element || !textContainer || words[wordIndex] == null) return;
            var wordElement = document.getElementById('room-word-' + wordIndex);
            if (!wordElement) return;
            var isRtl = typeof window.isTypingRTL === 'function' ? window.isTypingRTL() : false;
            var resolved = (typeof window.resolveCaretCharTarget === 'function')
                ? window.resolveCaretCharTarget(wordElement, wordIndex, charIndex, 'room-char')
                : (function () {
                    var target = document.getElementById('room-char-' + wordIndex + '-' + charIndex);
                    var after = false;
                    if (!target) {
                        target = document.getElementById('room-char-' + wordIndex + '-' + (charIndex - 1));
                        after = true;
                    }
                    return { target: target || wordElement, isAfter: after };
                })();
            var left;
            var top;
            var width;
            if (typeof window.getCaretLayoutInContainer === 'function') {
                var box = window.getCaretLayoutInContainer(
                    textContainer, wordElement, resolved.target, resolved.isAfter, isRtl
                );
                left = box.left;
                top = box.top;
                width = box.width;
            } else {
                var targetRect = resolved.target.getBoundingClientRect();
                var containerRect = textContainer.getBoundingClientRect();
                left = (typeof window.getCaretOffsetLeft === 'function')
                    ? window.getCaretOffsetLeft(targetRect, containerRect, resolved.isAfter, isRtl)
                    : (targetRect.left - containerRect.left + (resolved.isAfter ? targetRect.width : 0));
                top = targetRect.top - containerRect.top;
                width = targetRect.width;
            }
            if (!width) {
                width = Math.max(10, (parseFloat(getComputedStyle(textContainer).fontSize) || 24) * 0.55);
            }
            element.style.display = 'block';
            element.style.transform = 'translate3d(' + left + 'px,' + top + 'px,0)';
            element.style.width = width + 'px';
        }

        function updateCaret() {
            handleScroll();
            positionCaretAt(caret, currentWordIndex, currentCharIndex);
        }

        function paint(index, key, correct) {
            var word = words[currentWordIndex];
            var wordElement = document.getElementById('room-word-' + currentWordIndex);
            if (!wordElement) return;
            var element = document.getElementById('room-char-' + currentWordIndex + '-' + index);
            if (!element) {
                var beforeWidth = wordElement.offsetWidth;
                element = document.createElement('span');
                element.id = 'room-char-' + currentWordIndex + '-' + index;
                element.className = 'char extra transition-colors duration-75';
                element.textContent = index < word.length ? word[index] : key;
                wordElement.appendChild(element);
                if (typeof window.compensateLetterTapeWidthDelta === 'function') {
                    window.compensateLetterTapeWidthDelta(textContainer, wordElement.offsetWidth - beforeWidth);
                }
            } else {
                element.textContent = index < word.length ? word[index] : key;
            }
            element.className = 'char transition-colors duration-75 ' + (index >= word.length ? 'extra ' : '') + (
                correct
                    ? 'text-primary drop-shadow-[0_0_5px_rgba(0,208,255,0.4)]'
                    : 'text-error drop-shadow-[0_0_7px_rgba(255,80,80,0.75)]'
            );
            if (index >= word.length) element.classList.add('extra');
        }

        function resetCharacter(index) {
            var element = document.getElementById('room-char-' + currentWordIndex + '-' + index);
            if (!element) return;
            if (element.classList.contains('extra')) {
                var wordElement = document.getElementById('room-word-' + currentWordIndex);
                var beforeWidth = wordElement ? wordElement.offsetWidth : 0;
                element.remove();
                if (wordElement && typeof window.compensateLetterTapeWidthDelta === 'function') {
                    window.compensateLetterTapeWidthDelta(textContainer, wordElement.offsetWidth - beforeWidth);
                }
                return;
            }
            element.className = 'char text-slate-500 transition-colors duration-75';
            element.textContent = words[currentWordIndex][index] || '';
        }

        function correctChars() {
            var total = 0;
            for (var i = 0; i < completedWords && i < words.length; i += 1) {
                total += words[i].length + 1;
            }
            var activeWord = document.getElementById('room-word-' + currentWordIndex);
            if (activeWord) {
                activeWord.querySelectorAll('.char.text-primary:not(.extra)').forEach(function () {
                    total += 1;
                });
            }
            return total;
        }

        function currentMetrics() {
            var minutes = startedAt ? Math.max((Date.now() - startedAt) / 60_000, 1 / 120) : 1 / 120;
            var correct = correctChars();
            return {
                wpm: Math.max(0, Math.round((correct / 5) / minutes)),
                accuracy: totalKeystrokes
                    ? Math.max(0, Math.min(100, Math.round(((totalKeystrokes - errors) / totalKeystrokes) * 100)))
                    : 100,
                correct: correct,
            };
        }

        function sendProgress(finalPacket) {
            if (state !== 'racing' && state !== 'waiting-result' && !finalPacket) return;
            var now = Date.now();
            if (!finalPacket && lastProgressSentAt && (now - lastProgressSentAt) < ROOM_PROGRESS_INTERVAL_MS - 20) {
                return;
            }
            lastProgressSentAt = now;
            sequence += 1;
            window.usertypoMultiplayer
                .sendProgress(roomId, sequence, completedWords, totalKeystrokes, finalPacket)
                .then(function (response) {
                    // Soft failures from live sync are ignored (next tick retries).
                    if (response && response.soft) return;
                })
                .catch(function (error) {
                    var message = String(error && error.message || '');
                    // Race already ended on the server — stop polling silently (no toast flood).
                    if (/race_not_active|no longer active|race_not_found|not in this race|player_not_active/i.test(message)) {
                        stopRaceTimers();
                        if (state === 'racing' || state === 'waiting-result') {
                            state = 'waiting-result';
                        }
                        return;
                    }
                    // Only toast hard failures on the final settle packet.
                    if (!finalPacket) return;
                    if (/did not respond|Could not connect|offline|timeout|race_connect/i.test(message)) return;
                    window.usertypoNotifications?.showToast(message, 'error');
                });
        }

        function finishWord() {
            completedWords += 1;
            currentWordIndex += 1;
            currentCharIndex = 0;
            lockedAt = null;
            errorHistory = [];
            updateCaret();
        }

        /** Undo one character (or one error entry). Returns false when nothing changed. */
        function backspaceStep() {
            if (lockedAt != null && errorHistory.length) {
                var errorEntry = errorHistory.pop();
                if (errorEntry.kind === 'space') {
                    // Remove error-underlines from skipped chars
                    var skipWord = words[errorEntry.wordIndex];
                    for (var ri = errorEntry.charIndex; ri < skipWord.length; ri++) {
                        var uel = document.getElementById('room-char-' + errorEntry.wordIndex + '-' + ri);
                        if (uel) uel.classList.remove('error-underline');
                    }
                    currentWordIndex = errorEntry.wordIndex;
                    currentCharIndex = errorEntry.charIndex;
                } else {
                    currentWordIndex = errorEntry.wordIndex;
                    currentCharIndex = errorEntry.charIndex;
                    resetCharacter(currentCharIndex);
                }
                if (!errorHistory.length) lockedAt = null;
                return true;
            }
            if (currentCharIndex <= 0) return false;
            currentCharIndex -= 1;
            resetCharacter(currentCharIndex);
            return true;
        }

        /** Phones/tablets: hidden textarea over the text so the soft keyboard can type. */
        function ensureSoftKeyboard() {
            if (!window.usertypoMobileTyping || !typingArea) return null;
            return window.usertypoMobileTyping.attach({
                area: typingArea,
                isActive: function () { return state === 'countdown' || state === 'racing'; },
                signal: signal,
            });
        }

        function handleKey(event) {
            if (state !== 'racing') return;
            var wordDelete = event.key === 'Backspace' && event.ctrlKey && !event.altKey && !event.metaKey
                && window.usertypo_settingsApi?.isCtrlBackspaceEnabled?.() !== false;
            if (!wordDelete && (event.ctrlKey || event.altKey || event.metaKey)) return;
            if (event.key === 'Enter') {
                event.preventDefault();
                return;
            }
            hideZenElements();
            if (event.key === 'Backspace') {
                event.preventDefault();
                if (!backspaceStep()) return;
                if (wordDelete) {
                    while (currentCharIndex > 0 && backspaceStep()) { /* keep deleting */ }
                }
                if (typeof window.playKeystrokeSound === 'function') window.playKeystrokeSound('Backspace');
                updateCaret();
                return;
            }
            var key = event.key === 'Spacebar' ? ' ' : event.key;
            if (key.length !== 1) return;
            event.preventDefault();
            var word = words[currentWordIndex];
            if (!word) return;

            if (lockedAt != null) {
                if (errorHistory.length >= 20) return;
                totalKeystrokes += 1;
                if (key === ' ' && currentCharIndex >= word.length && words[currentWordIndex + 1]) {
                    errorHistory.push({
                        kind: 'space',
                        wordIndex: currentWordIndex,
                        charIndex: currentCharIndex,
                    });
                    currentWordIndex += 1;
                    currentCharIndex = 0;
                } else {
                    errorHistory.push({
                        kind: 'char',
                        wordIndex: currentWordIndex,
                        charIndex: currentCharIndex,
                    });
                    paint(currentCharIndex, key, false);
                    currentCharIndex += 1;
                }
                if (typeof window.playErrorSound === 'function') window.playErrorSound(key);
                errors += 1;
                updateCaret();
                return;
            }
            totalKeystrokes += 1;
            if (key === ' ') {
                if (currentCharIndex === 0) return; // no space as first letter
                if (currentCharIndex === word.length) {
                    // Word fully typed — advance normally
                    if (typeof window.playKeystrokeSound === 'function') window.playKeystrokeSound(key);
                    finishWord();
                    return;
                }
                // Space mid-word: lock and skip to next word
                if (typeof window.playKeystrokeSound === 'function') window.playKeystrokeSound(key);
                lockedAt = currentCharIndex;
                errorHistory = [];
                // Underline remaining chars visually + count as errors
                for (var si = currentCharIndex; si < word.length; si++) {
                    var el = document.getElementById('room-char-' + currentWordIndex + '-' + si);
                    if (el) el.classList.add('error-underline');
                }
                var skippedCount = word.length - currentCharIndex;
                errors += skippedCount;
                totalKeystrokes += skippedCount;
                // Single space entry — one backspace returns to where user was
                if (words[currentWordIndex + 1]) {
                    errorHistory.push({
                        kind: 'space',
                        wordIndex: currentWordIndex,
                        charIndex: currentCharIndex,
                    });
                    currentWordIndex += 1;
                    currentCharIndex = 0;
                }
                updateCaret();
                return;
            }
            if (key === word[currentCharIndex]) {
                paint(currentCharIndex, key, true);
                if (typeof window.playKeystrokeSound === 'function') window.playKeystrokeSound(key);
            } else {
                if (typeof window.playErrorSound === 'function') window.playErrorSound(key);
                lockedAt = currentCharIndex;
                errorHistory = [{
                    kind: 'char',
                    wordIndex: currentWordIndex,
                    charIndex: currentCharIndex,
                }];
                paint(currentCharIndex, key, false);
                errors += 1;
            }
            currentCharIndex += 1;
            updateCaret();
        }

        function updateLive() {
            if (state !== 'racing') return;
            var metrics = currentMetrics();
            if (wpmDisplay) wpmDisplay.textContent = metrics.wpm;
            if (accuracyDisplay) accuracyDisplay.textContent = metrics.accuracy + '%';
            var percentage;
            var totalMs = config.amount * 1000;
            var endsAt = raceEndsAtLocal || (startedAt + totalMs);
            var remainingMs = Math.max(0, endsAt - Date.now());
            var remaining = Math.ceil(remainingMs / 1000);
            if (progressDisplay) progressDisplay.textContent = remaining;
            percentage = Math.min(100, Math.max(0, ((totalMs - remainingMs) / totalMs) * 100));
            if (remaining === 0) {
                state = 'waiting-result';
                clearInterval(updateTimer);
                clearInterval(progressInterval);
                progressInterval = null;
                sendProgress(true);
            }
            if (progressBar) progressBar.style.width = percentage + '%';
            // Leaderboard WPMs stay packet-driven so every client shares the same order.
        }

        function renderLeaderboard() {
            if (!leaderboard || !room) return;
            var badge = document.getElementById('room-player-count-badge');
            if (badge) badge.textContent = countRoomParticipants() + ' players';
            var entries = room.players.filter(function (player) {
                return player.status !== 'left';
            }).map(function (player) {
                return Object.assign({ index: player.index, wpm: 0, isBot: false }, progressByIndex[player.index] || {}, {
                    name: player.name,
                    avatarUrl: player.avatarUrl,
                    level: player.level,
                    percentToNext: player.percentToNext,
                    userId: player.userId,
                    mobile: !!player.mobile,
                });
            });
            if (room.bot) {
                entries.push(Object.assign({ index: room.bot.index, wpm: 0 }, progressByIndex[room.bot.index] || {}, {
                    name: room.bot.name,
                    avatarUrl: '',
                    isBot: true,
                }));
            }
            var rows = entries.sort(function (a, b) {
                return (Number(b.wpm) || 0) - (Number(a.wpm) || 0) || a.index - b.index;
            });

            var existing = {};
            Array.from(leaderboard.querySelectorAll('[data-player-index]')).forEach(function (element) {
                existing[element.getAttribute('data-player-index')] = element;
            });
            var prevOrder = Object.keys(existing).length
                ? Array.from(leaderboard.children).map(function (element) {
                    return element.getAttribute('data-player-index');
                })
                : [];
            var nextOrder = rows.map(function (row) { return String(row.index); });
            var orderChanged = prevOrder.join(',') !== nextOrder.join(',');
            var firstRects = {};
            if (orderChanged) {
                Object.keys(existing).forEach(function (key) {
                    firstRects[key] = existing[key].getBoundingClientRect();
                });
            }

            if (prevOrder.length && !orderChanged) {
                rows.forEach(function (row, index) {
                    var pill = existing[String(row.index)];
                    if (!pill) return;
                    var rank = pill.querySelector('[data-lb-rank]');
                    var wpm = pill.querySelector('[data-lb-wpm]');
                    if (rank) rank.textContent = String(index + 1);
                    if (wpm) wpm.textContent = String(Math.round(Number(row.wpm) || 0));
                    pill.classList.toggle('me', row.index === selfIndex);
                });
                return;
            }

            rebuildLeaderboardPills(rows, firstRects);
        }

        /** Small phone icon for players on a phone/tablet ('' for desktop). */
        function deviceBadge(player) {
            return (player && player.mobile && window.usertypoMobile && typeof window.usertypoMobile.deviceBadgeHtml === 'function')
                ? window.usertypoMobile.deviceBadgeHtml(true)
                : '';
        }

        function rebuildLeaderboardPills(rows, firstRects) {
            if (!leaderboard) return;
            leaderboard.innerHTML = rows.map(function (row, index) {
                var avatar = row.isBot
                    ? botAvatarHtml('lb-avatar', 16)
                    : playerAvatarHtml(row, 'sm', 'lb-level-avatar', { clickable: false });
                return '<div class="lb-pill player-pill' + (row.index === selfIndex ? ' me' : '') +
                    '" data-player-index="' + row.index + '">' +
                    '<span class="lb-rank text-xs font-bold text-slate-500 shrink-0" data-lb-rank>' + (index + 1) + '</span>' +
                    avatar +
                    '<span class="lb-name text-sm font-bold text-white truncate min-w-0">' + escapeHtml(row.name) + deviceBadge(row) +
                    (row.isBot ? ' <span class="text-[9px] text-slate-500 font-bold uppercase tracking-wider">Bot</span>' : '') +
                    '</span>' +
                    '<span class="lb-wpm text-sm font-mono text-primary shrink-0 ml-auto" data-lb-wpm>' +
                    Math.round(Number(row.wpm) || 0) + '</span>' +
                    '</div>';
            }).join('');

            if (!firstRects || !Object.keys(firstRects).length) return;
            Array.from(leaderboard.querySelectorAll('[data-player-index]')).forEach(function (element) {
                var key = element.getAttribute('data-player-index');
                var first = firstRects[key];
                if (!first) return;
                var last = element.getBoundingClientRect();
                var deltaY = first.top - last.top;
                if (!deltaY) return;
                element.style.transition = 'none';
                element.style.transform = 'translateY(' + deltaY + 'px)';
                requestAnimationFrame(function () {
                    element.style.transition = '';
                    element.style.transform = '';
                });
            });
        }

        function setRoomHeaderInteractive(enabled) {
            var headerLeft = document.getElementById('header-left');
            var headerRight = document.getElementById('header-right');
            var headerLogo = document.getElementById('header-logo-link');
            if (enabled) {
                if (headerLeft) headerLeft.classList.remove('opacity-0', 'pointer-events-none');
                if (headerRight) headerRight.classList.remove('opacity-0', 'pointer-events-none');
                if (headerLogo) headerLogo.style.pointerEvents = '';
            } else {
                if (headerLeft) headerLeft.classList.add('opacity-0', 'pointer-events-none');
                if (headerRight) headerRight.classList.add('opacity-0', 'pointer-events-none');
                if (headerLogo) headerLogo.style.pointerEvents = 'none';
            }
        }

        function initialsFromName(name) {
            var parts = String(name || 'P').trim().split(/\s+/).filter(Boolean);
            if (!parts.length) return 'P';
            if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
            return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
        }

        function buildPodiumCard(player, place, delta) {
            if (!player) return '';
            var placeLabel = place === 1 ? '1st' : (place === 2 ? '2nd' : '3rd');
            var placeClass = place === 1
                ? 'text-[11px] font-black text-primary uppercase tracking-widest'
                : 'text-[11px] font-bold text-slate-500 uppercase tracking-widest';
            var delay = place === 1 ? '0ms' : (place === 2 ? '120ms' : '240ms');
            var wpmClass = place === 1
                ? 'dual-metric-wpm font-black text-primary leading-none tracking-tighter'
                : 'dual-metric-wpm font-black text-slate-300 leading-none tracking-tighter';
            var wpmShadow = place === 1
                ? 'text-shadow: 0 0 20px rgba(var(--theme-primary-rgb), var(--gi-40, 0.4));'
                : 'text-shadow: 0 0 12px rgba(255, 255, 255, var(--gi-15, 0.15));';
            var glowHtml = place === 1
                ? '<div class="absolute -inset-5 rounded-full dual-stats-winner-glow" data-screenshot-glow></div>'
                : '';
            var avatarHtml = playerAvatarHtml(player, 'xl', place === 1 ? 'dual-stats-avatar-glow' : '');
            var youHtml = player.isMe
                ? ' <span class="text-[10px] font-semibold text-slate-500">(you)</span>'
                : (player.isBot ? ' <span class="text-[9px] text-slate-500 font-bold uppercase tracking-wider">Bot</span>' : '');

            return '<div class="room-podium-player' + (place === 1 ? ' is-first' : '') + ' anim-card" style="animation-delay:' + delay + ';">'
                + '<div class="flex items-center gap-1.5 mb-2 sm:mb-3 min-h-[1.25rem]">'
                + '<span class="' + placeClass + '">' + placeLabel + '</span>'
                + youHtml
                + '</div>'
                + '<div class="dual-stats-avatar-wrap relative">'
                + glowHtml
                + '<div class="relative z-10 flex items-center justify-center">' + avatarHtml + '</div>'
                + '</div>'
                + '<span class="dual-stats-name text-white font-bold tracking-wide text-center truncate">'
                + escapeHtml(player.name) + deviceBadge(player) + '</span>'
                + '<div class="dual-stats-metrics grid grid-cols-3 items-end">'
                + '<div class="text-center min-w-0">'
                + '<span class="dual-metric-label font-bold text-slate-500 uppercase tracking-widest block mb-1">Acc</span>'
                + '<span class="dual-metric-side font-black text-white leading-none">'
                + '<span>' + player.acc + '</span><span class="text-[10px] text-slate-500 font-bold">%</span></span></div>'
                + '<div class="text-center min-w-0">'
                + '<span class="dual-metric-label font-bold text-slate-500 uppercase tracking-widest block mb-1">WPM</span>'
                + '<span class="' + wpmClass + '" style="' + wpmShadow + '">' + player.wpm + '</span></div>'
                + '<div class="text-center min-w-0">'
                + '<span class="dual-metric-label font-bold text-slate-500 uppercase tracking-widest block mb-1">Cons</span>'
                + '<span class="dual-metric-side font-black text-white leading-none">'
                + '<span>' + player.con + '</span><span class="text-[10px] text-slate-500 font-bold">%</span></span></div>'
                + '</div>'
                + roomPointsHtml(player, delta)
                + '</div>';
        }

        function buildStatsListRow(player, rank, delta) {
            var avatar = playerAvatarHtml(player, 'sm', '');
            var meClass = player.isMe ? ' is-me' : '';
            var nameExtra = player.isBot
                ? ' <span class="text-[9px] text-slate-500 font-bold uppercase tracking-wider">Bot</span>'
                : (player.isMe ? ' <span class="text-[9px] text-primary font-bold uppercase tracking-wider">(you)</span>' : '');
            var statsHtml = player.isMe
                ? '<span class="pill-stats">'
                    + '<span class="pill-stat-side">' + player.acc + '<span class="text-[9px] text-slate-500">% ACC</span></span>'
                    + '<span class="pill-wpm">' + player.wpm + ' <span class="text-[10px] font-bold text-slate-500">WPM</span></span>'
                    + '<span class="pill-stat-side">' + player.con + '<span class="text-[9px] text-slate-500">% CONS</span></span>'
                    + '</span>'
                : '<span class="pill-stats"><span class="pill-wpm">' + player.wpm
                    + ' <span class="text-[10px] font-bold text-slate-500">WPM</span></span></span>';
            return '<div class="room-rank-pill anim-card' + meClass + '" style="animation-delay:' + Math.min(500, 200 + rank * 40) + 'ms;">'
                + '<span class="pill-rank">#' + rank + '</span>'
                + '<span class="shrink-0 flex items-center">' + avatar + '</span>'
                + '<span class="pill-name">' + escapeHtml(player.name) + deviceBadge(player) + nameExtra + '</span>'
                + roomPointsHtml(player, delta)
                + statsHtml
                + '</div>';
        }

        function mapResultRows(results) {
            var profileByIndex = {};
            (room.players || []).forEach(function (player) { profileByIndex[player.index] = player; });
            if (room.bot) {
                profileByIndex[room.bot.index] = {
                    name: room.bot.name,
                    avatarUrl: '',
                    isBot: true,
                };
            }
            return (results || []).map(function (row) {
                var profile = profileByIndex[row[0]] || {};
                var name = profile.name || row[2] || 'Player';
                var isBot = !!(profile.isBot || row[1] === 'bot');
                var isMe = !isBot && (row[1] === selfUserId || Number(row[0]) === selfIndex);
                return {
                    index: row[0],
                    userId: row[1],
                    name: name,
                    initials: initialsFromName(name),
                    avatarUrl: profile.avatarUrl || '',
                    level: profile.level,
                    percentToNext: profile.percentToNext,
                    isBot: isBot,
                    mobile: !isBot && (!!profile.mobile || Number(row[15]) === 1),
                    wpm: Math.round(Number(row[3]) || 0),
                    acc: Math.round((Number(row[4]) || 0) * 10) / 10,
                    con: Math.round(Number(row[11]) || 0),
                    timeSec: Math.round(Number(row[12]) || 0),
                    isMe: isMe,
                    rawName: String(row[2] || ''),
                };
            });
        }

        function updateReturnLobbyButton() {
            var label = document.getElementById('stats-return-lobby-label');
            var button = document.getElementById('stats-return-lobby-btn');
            if (label) {
                label.textContent = 'Back to Lobby (' + returnLobbyAgreed + '/' + returnLobbyNeeded + ')';
            }
            if (button) {
                button.classList.toggle('is-disabled', selfReturnLobby);
                button.disabled = !!selfReturnLobby;
                if (selfReturnLobby) button.setAttribute('aria-disabled', 'true');
                else button.removeAttribute('aria-disabled');
            }
        }

        function showStatsView() {
            if (typeof window.usertypo_unlockStatsScroll === 'function') {
                window.usertypo_unlockStatsScroll();
            }
            if (window.usertypoPageScrollbar && typeof window.usertypoPageScrollbar.enable === 'function') {
                window.usertypoPageScrollbar.enable();
                setTimeout(function () {
                    if (window.usertypoPageScrollbar && typeof window.usertypoPageScrollbar.refresh === 'function') {
                        window.usertypoPageScrollbar.refresh();
                    }
                }, 350);
            }
            window.scrollTo(0, 0);
            setRoomHeaderInteractive(true);
            var animCards = (statsView || document).querySelectorAll('.anim-card');
            animCards.forEach(function (card) {
                card.style.animation = 'none';
                void card.offsetHeight;
                card.style.animation = '';
            });
        }

        function switchToLobbyFromStats(payload) {
            finished = false;
            lastPayout = null;
            clearSitOut();
            var oldPayout = document.getElementById('room-payout');
            if (oldPayout) oldPayout.remove();
            selfReturnLobby = false;
            returnLobbyAgreed = 0;
            returnLobbyNeeded = 0;
            countdownAnimToken += 1;
            introBusy = false;
            countdownSequenceStarted = false;
            pendingRacePayload = null;
            state = 'lobby';
            if (!minimized) setFooterCompact(true);
            setSideBarVisible(true);
            if (payload) {
                room = payload;
                setRoundHistory(room.roundHistory);
                config = room.config;
                roomId = room.roomId || roomId;
                roomCode = room.roomCode || roomCode;
                isHost = room.hostUserId === selfUserId;
            }
            statsView.classList.add('hidden', 'opacity-0');
            statsView.style.display = 'none';
            statsView.classList.remove('flex');
            // Clear stale results so they don't flash when the next match finishes.
            var oldPodium = document.getElementById('stats-podium');
            var oldList = document.getElementById('stats-rankings-list');
            if (oldPodium) oldPodium.innerHTML = '';
            if (oldList) oldList.innerHTML = '';
            testView.classList.add('hidden');
            testView.style.display = 'none';
            lobbyView.classList.remove('hidden', 'opacity-0');
            lobbyView.style.display = '';
            lobbyView.classList.add('flex');
            if (!minimized) {
                setRoomHeaderInteractive(true);
                if (typeof window.usertypo_lockTypingScroll === 'function') {
                    window.usertypo_lockTypingScroll();
                }
                if (window.usertypoPageScrollbar && typeof window.usertypoPageScrollbar.disable === 'function') {
                    window.usertypoPageScrollbar.disable();
                }
            }
            renderLobby(room);
            updateReturnLobbyButton();
        }

        function renderResults(payload) {
            stopZenMode();
            setFooterCompact(false);
            var payloadRoom = Array.isArray(payload) ? String(payload[0] || '') : '';
            if (!Array.isArray(payload) || payloadRoom !== String(roomId || '')) return;
            setSideBarVisible(true);
            if (Array.isArray(payload[5])) setRoundHistory(payload[5]);
            setRoundHistoryOpen(false);
            if (state === 'finished' && finished) {
                if (testView) {
                    testView.classList.add('hidden');
                    testView.style.display = 'none';
                }
                if (lobbyView) {
                    lobbyView.classList.add('hidden');
                    lobbyView.style.display = 'none';
                }
                statsView.classList.remove('hidden', 'opacity-0');
                statsView.style.display = 'flex';
                statsView.classList.add('flex');
                showStatsView();
                return;
            }
            finished = true;
            state = 'finished';
            selfReturnLobby = false;
            stopRaceTimers();
            abortCountdownIntro();
            countdownSequenceStarted = false;
            var players = mapResultRows(payload[2] || []);
            var pointsDelta = computeRoundDelta();
            function paintRoomResults() {
                var top3 = players.slice(0, 3);
                var first = top3[0] || null;
                var second = top3[1] || null;
                var third = top3[2] || null;
                var podium = document.getElementById('stats-podium');
                var list = document.getElementById('stats-rankings-list');
                if (podium) {
                    // Visual order: 2nd | 1st | 3rd
                    var slots = [
                        { player: second, place: 2 },
                        { player: first, place: 1 },
                        { player: third, place: 3 },
                    ];
                    podium.innerHTML = slots.map(function (slot) {
                        if (!slot.player) {
                            return '<div class="room-podium-slot is-empty" aria-hidden="true"></div>';
                        }
                        return '<div class="room-podium-slot">'
                            + buildPodiumCard(slot.player, slot.place, pointsDelta)
                            + '</div>';
                    }).join('');
                }
                if (list) {
                    var rest = players.slice(3);
                    list.innerHTML = rest.map(function (player) {
                        var rank = players.findIndex(function (item) { return item.index === player.index; }) + 1;
                        return buildStatsListRow(player, rank, pointsDelta);
                    }).join('');
                }
                animateRoomPoints();
            }
            if (window.usertypoProgression && typeof window.usertypoProgression.attachToList === 'function') {
                window.usertypoProgression.attachToList(players, 'userId').then(paintRoomResults).catch(paintRoomResults);
            } else {
                paintRoomResults();
            }
            var activePlayers = (room.players || []).filter(function (player) {
                return player.status !== 'left';
            }).length || players.length;
            returnLobbyNeeded = Math.min(MIN_RETURN_TO_LOBBY, Math.max(1, activePlayers));
            returnLobbyAgreed = 0;
            updateReturnLobbyButton();
            if (payload[3]) {
                window.usertypoNotifications?.showToast('One or more players left the room during the race.', 'person_remove');
            }
            if (testView) {
                testView.classList.add('hidden');
                testView.style.display = 'none';
            }
            if (lobbyView) {
                lobbyView.classList.add('hidden');
                lobbyView.style.display = 'none';
            }
            statsView.classList.remove('hidden', 'opacity-0');
            statsView.style.display = 'flex';
            statsView.classList.add('flex');
            showStatsView();
            clearSitOut();
            renderRoomPayout();
        }

        function bindEvents() {
            listen('room-state', function (event) {
                renderLobby(event.detail);
                if (state === 'racing' || state === 'countdown' || state === 'waiting-result') {
                    renderLeaderboard();
                }
            });
            listen('room-closed', function (event) { handleRoomClosed(event.detail); });
            listen('race-countdown', function (event) {
                var payload = event.detail;
                if (!Array.isArray(payload) || payload[0] !== roomId) return;
                if (state === 'racing' || state === 'finished' || state === 'closed') return;
                if (isUnpaidForRound()) {
                    sitOutPaidRound();
                    return;
                }
                if (payload[2]) {
                    countdownEndsAtTarget = Number(payload[2]) || countdownEndsAtTarget;
                } else if (payload[1] != null && Number(payload[1]) > 0) {
                    countdownEndsAtTarget = Date.now() + (Number(payload[1]) * 1000);
                }
                if (Number(payload[1]) === 0) return;
                ensureCountdownSequence();
            });
            listen('race-start', function (event) {
                if (state === 'finished' || state === 'closed') return;
                setPotState(event.detail);
                if (isUnpaidForRound()) {
                    sitOutPaidRound();
                    return;
                }
                startRace(event.detail);
            });
            listen('race-pot', function (event) { setPotState(event.detail); });
            listen('race-payout', function (event) {
                var payout = event.detail;
                if (!payout || String(payout.roomId) !== String(roomId)) return;
                lastPayout = payout;
                renderRoomPayout();
            });
            listen('room-match-starting', function (event) {
                var payload = event.detail || {};
                if (!payload.roomId || payload.roomId !== roomId) return;
                // A live race socket delivers the countdown first; still sitting in the
                // lobby means it went stale (idle/background tab), so pull the match state.
                setTimeout(function () {
                    if (signal.aborted || state !== 'lobby') return;
                    window.usertypoMultiplayer?.resyncActiveRoom?.();
                }, 800);
            });
            document.addEventListener('visibilitychange', function () {
                if (document.visibilityState !== 'visible') return;
                beginRaceIfAlreadyLive();
            }, { signal: signal });
            listen('race-progress', function (event) {
                if (state === 'finished' || state === 'closed') return;
                var payload = event.detail;
                if (!Array.isArray(payload)) return;
                progressByIndex[payload[0]] = {
                    index: payload[0],
                    wpm: Number(payload[1]) || 0,
                    progress: payload[2],
                    completedWords: payload[4],
                };
                renderLeaderboard();
            });
            listen('race-player-left', function (event) {
                if (state === 'finished' || state === 'closed') return;
                var payload = event.detail;
                var leftIndex = Array.isArray(payload) ? Number(payload[1]) : NaN;
                if (room && Array.isArray(room.players) && Number.isFinite(leftIndex)) {
                    room.players.forEach(function (player) {
                        if (Number(player.index) === leftIndex) {
                            player.status = 'left';
                            delete invitedFriendIds[player.userId];
                            delete prevInRoomIds[player.userId];
                        }
                    });
                    delete progressByIndex[leftIndex];
                    if (state === 'racing' || state === 'waiting-result' || state === 'countdown') {
                        renderLeaderboard();
                    }
                }
                window.usertypoNotifications?.showToast('A player left the room.', 'person_remove');
            });
            listen('room-kicked', function (event) {
                var payload = event.detail || {};
                if (payload.roomId && roomId && String(payload.roomId) !== String(roomId)) return;
                intentionalLeave = true;
                state = 'closed';
                if (window.usertypoNotifications && window.usertypoNotifications.addEphemeral) {
                    window.usertypoNotifications.addEphemeral({
                        id: 'room-kicked:' + (roomId || Date.now()),
                        type: 'room_notice',
                        title: 'Removed from room',
                        body: 'You were removed from the room by the host.',
                    });
                } else {
                    window.usertypoNotifications?.showToast('You were removed from the room.', 'person_remove');
                }
                exitRoom();
            });
            listen('race-finished', function (event) { renderResults(event.detail); });
            listen('room-return-lobby-state', function (event) {
                var payload = event.detail;
                if (!Array.isArray(payload) || payload[0] !== roomId) return;
                returnLobbyAgreed = Number(payload[1]) || 0;
                returnLobbyNeeded = Number(payload[2]) || 0;
                var agreedIds = payload[3] || [];
                selfReturnLobby = agreedIds.indexOf(selfUserId) !== -1;
                updateReturnLobbyButton();
            });
            listen('room-returned-to-lobby', function (event) {
                var payload = event.detail;
                if (!payload || (payload.roomId && payload.roomId !== roomId)) return;
                switchToLobbyFromStats(payload);
            });
            listen('match-resumed', function (event) {
                var response = event.detail;
                if (!response || !response.room) return;
                if (response.room.roomId && roomId && response.room.roomId !== roomId) return;
                // Always sync a server-finished room — even if this tab still thinks it's racing.
                if (response.state === 'finished') {
                    applyFinishedFromResume(response);
                    return;
                }
                if (state === 'racing' || state === 'finished' || state === 'countdown') return;
                applyJoinOrResumeState(response);
            });
        }

        async function readyUp() {
            if (!room || state !== 'lobby') return;
            isHost = !!(room.hostUserId && selfUserId && room.hostUserId === selfUserId);
            var self = getSelfPlayer();
            if (isHost && self && self.ready) {
                if (countReadyPlayers() < MIN_READY_TO_START) {
                    window.usertypoNotifications?.showToast('At least 3 players must be ready to start.', 'groups');
                    return;
                }
                var waiting = room.players.filter(function (player) {
                    return player.status !== 'left' && !player.ready;
                });
                if (waiting.length) {
                    openStartConfirmModal();
                    return;
                }
                await startMatch(false);
                return;
            }
            if (self && self.ready) return;
            // Disable immediately to prevent double-clicks and give feedback.
            if (readyButton) {
                readyButton.disabled = true;
                readyButton.classList.add('is-disabled');
                readyButton.setAttribute('aria-disabled', 'true');
            }
            try {
                await window.usertypoMultiplayer.setRoomReady(roomId);
            } catch (error) {
                window.usertypoNotifications?.showToast(error.message, 'error');
                // Re-enable on failure so the user can retry.
                if (readyButton) {
                    readyButton.disabled = false;
                    readyButton.classList.remove('is-disabled');
                    readyButton.removeAttribute('aria-disabled');
                }
            }
        }

        async function ensureRoomMembership() {
            if (!roomCode) return;
            try {
                var joinResult = await window.usertypoMultiplayer.joinRoomCode(roomCode);
                if (joinResult && joinResult.roomId) roomId = joinResult.roomId;
            } catch (error) {
                var message = String(error && error.message || '');
                if (/full/i.test(message)) {
                    window.usertypoNotifications?.showToast('This room is full.', 'groups');
                    throw error;
                }
                // If already stuck in another match, leave it and retry once.
                if (/already in a match/i.test(message)) {
                    try {
                        await window.usertypoMultiplayer.leaveRace('');
                    } catch (_) { /* ignore */ }
                    var retry = await window.usertypoMultiplayer.joinRoomCode(roomCode);
                    if (retry && retry.roomId) roomId = retry.roomId;
                    return;
                }
                throw error;
            }
        }

        async function init() {
            if (!window.usertypoMultiplayer) {
                window.navigateTo?.('/multiplayer');
                return;
            }
            refreshDomRefs();
            // Paint title/code from the URL immediately so lobby never sits on Room-0000.
            var titleEl = document.getElementById('lobby-room-name');
            var idEl = document.getElementById('lobby-room-id');
            var inviteIdEl = document.getElementById('invite-panel-room-id');
            if (titleEl) titleEl.textContent = roomNameHint || 'Private Room';
            if (idEl) idEl.textContent = roomCode ? ('Room ID: ' + roomCode) : 'Connecting…';
            document.getElementById('lobby-copy-room-id-btn')?.classList.toggle('hidden', !roomCode);
            if (inviteIdEl && roomCode) inviteIdEl.textContent = roomCode;
            setFooterCompact(true);
            bindLobbyUI();
            bindEditConfigUI();
            bindEvents();
            if (window.usertypoRoomDock) window.usertypoRoomDock.attach(dockApi);
            try {
                await window.usertypoMultiplayer.connect();
                selfUserId = window.usertypoMultiplayer.getReadyState()?.userId || '';
                if (!selfUserId) {
                    throw new Error('Could not connect to multiplayer. Refresh and try again.');
                }
                // Always resolve membership by code when present (invite link / pin join).
                if (roomCode) {
                    await ensureRoomMembership();
                }
                if (!roomId) {
                    throw new Error('Room not found. Check the Room ID and try again.');
                }
                // Warm the race socket while joinMatch runs so Ready/bot are instant.
                if (window.usertypoMultiplayer.ensureRaceConnected) {
                    window.usertypoMultiplayer.ensureRaceConnected(roomId).catch(function () { /* joinMatch retries */ });
                }
                var response = await window.usertypoMultiplayer.joinMatch(roomId);
                if (!response || response.ok === false) {
                    throw new Error((response && response.error) || 'Room not found. Check the Room ID and try again.');
                }
                applyJoinOrResumeState(response);
            } catch (error) {
                var msg = String(error && error.message || 'Room not found');
                if (/full/i.test(msg)) {
                    window.usertypoNotifications?.showToast('This room is full.', 'groups');
                } else {
                    window.usertypoNotifications?.showToast(msg, 'error');
                }
                setTimeout(function () { window.navigateTo?.('/multiplayer'); }, 1800);
            }
        }

        function cleanup() {
            countdownAnimToken += 1;
            introBusy = false;
            countdownSequenceStarted = false;
            pendingRacePayload = null;
            stopTooltipTracking();
            clearInterval(updateTimer);
            clearInterval(progressInterval);
            progressInterval = null;
            closeHostModal();
            closeStartConfirmModal();
            if (!minimized) setRoomHeaderInteractive(false);
            else setFooterCompact(false);
            if (window.usertypoRoomDock) window.usertypoRoomDock.detach(dockApi);
            // Browser back / SPA navigation away from the room page should leave the
            // match. Explicit Leave already called leaveRace and set intentionalLeave.
            if (!intentionalLeave && roomId && state !== 'closed') {
                try {
                    window.usertypoMultiplayer?.leaveRace(roomId);
                } catch (_) { /* ignore */ }
            }
            abort.abort();
            window.toggleReady = null;
            window.showLobbyView = null;
            window.applyRoomLiveFeedSettings = null;
            if (!minimized && window.usertypoPageScrollbar && typeof window.usertypoPageScrollbar.disable === 'function') {
                window.usertypoPageScrollbar.disable();
            }
            minimized = false;
        }

        window.toggleReady = readyUp;
        window.showLobbyView = function () {
            if (state === 'finished') {
                document.getElementById('stats-return-lobby-btn')?.click();
                return;
            }
            window.navigateTo?.('/multiplayer');
        };
        window.applyRoomLiveFeedSettings = function () {
            var settings = window.usertypo_settingsApi
                ? window.usertypo_settingsApi.loadSettings()
                : window.usertypo_settings;
            var lf = settings && settings.lookFeel ? settings.lookFeel : {};
            var showWpm = lf.liveWpm !== false;
            var showAcc = lf.liveAcc !== false;
            var wpmWrapper = document.getElementById('room-live-wpm-wrapper');
            var accWrapper = document.getElementById('room-live-acc-wrapper');
            var divider = document.getElementById('room-live-wpm-divider');
            if (wpmWrapper) wpmWrapper.classList.toggle('hidden', !showWpm);
            if (accWrapper) accWrapper.classList.toggle('hidden', !showAcc);
            if (divider) divider.classList.toggle('hidden', !(showWpm && showAcc));

            var timerStyle = lf.timerStyle || 'Number';
            var timerOpacity = parseFloat(lf.timerOpacity || '0.5');
            var wrapper = document.getElementById('room-timer-progress-wrapper');
            var progressText = document.getElementById('room-word-progress');
            var barContainer = document.getElementById('room-word-progress-bar-container');
            var liveStats = document.getElementById('room-live-stats');
            var racing = state === 'racing' || state === 'waiting-result';
            var showChrome = racing || state === 'countdown';
            if (wrapper) {
                if (timerStyle === 'Off') {
                    wrapper.style.visibility = 'hidden';
                } else {
                    wrapper.style.visibility = 'visible';
                    if (timerStyle === 'Bar') {
                        progressText && progressText.classList.add('hidden');
                        barContainer && barContainer.classList.remove('hidden');
                    } else {
                        progressText && progressText.classList.remove('hidden');
                        barContainer && barContainer.classList.add('hidden');
                    }
                }
                wrapper.style.opacity = showChrome ? String(timerOpacity) : '';
            }
            if (liveStats) {
                liveStats.classList.toggle('opacity-0', !showChrome);
                if (showChrome) liveStats.style.opacity = String(timerOpacity);
                else liveStats.style.opacity = '';
            }
        };
        var dockApi = {
            isMinimizable: function () {
                return !!roomId && (state === 'lobby' || state === 'finished');
            },
            setMinimized: setMinimized,
            getRoomName: function () {
                return (room && room.roomName) || roomNameHint || 'Private Room';
            },
            getRoomCode: function () { return roomCode || ''; },
            leave: function () {
                intentionalLeave = true;
                state = 'closed';
                if (!roomId || !window.usertypoMultiplayer) return Promise.resolve();
                return window.usertypoMultiplayer.leaveRace(roomId);
            },
            cleanup: function () { cleanup(); },
        };

        return { init: init, cleanup: cleanup, readyUp: readyUp };
    }

    window.usertypoRoomPage = { createController: createController };
})();
