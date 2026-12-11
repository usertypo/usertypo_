/**
 * Tile Type: a typing game in the falling-tiles style.
 * Loaded by the router only on /minigames/tile-type (ensureRouteScripts);
 * pages/minigames/tile-type.html calls mount() / unmount().
 *
 * Four lanes of tiles scroll down. Each tile carries one letter of the word
 * tape below the field; typing it presses the tile and plays the next note.
 * A held note or a rest is followed by silent tiles (one per extra beat), so
 * pauses in the melody take the same time as in the song.
 * The tiles never go slower than the song's minimum speed for the current
 * lap. When the player types ahead, the field catches up at once, so the song
 * plays as fast as the player can type.
 *
 * Three hearts. A wrong key, or a tile reaching the tape, costs one: the tiles
 * run down until that tile sits on the line, then wait for the right letter.
 *
 * Laps 1-3 give stars, then a 5 second bonus round, then laps 4-6 give crowns.
 * Every tile typed pays 1 coin; tiles in the crown laps also pay 1 XP. The
 * server (claim_minigame_rewards) caps and records the claim.
 *
 * Performance: one canvas redrawn each frame (a few rectangles and letters,
 * no allocations); the tape and HUD are DOM and change only on key presses.
 */
(function () {
    'use strict';

    if (window.usertypoTileType) return;

    var SONGS = window.usertypoTileTypeSongs || [];
    var GAME_ID = 'tile-type';
    // Layout trial: tiles travel right to left in 6 lanes. Set HORIZONTAL to
    // false for the original top-to-bottom field with 4 lanes.
    var HORIZONTAL = true;
    var LANES = 4;
    var VISIBLE_ROWS = 4;   // top-to-bottom only: rows that fit in the field
    var LIVES = 3;
    var BONUS_MS = 5000;
    var LAP_SPEED = [1, 1.2, 1.4, 1.6, 1.8, 2.0]; // floor per lap: stars 1-3, crowns 1-3
    var CATCH_UP_LEAD = 1.25; // bonus round: cells the front column stops short of the line when typing ahead
    var CATCH_UP_RATE = 14;   // how quickly it catches up (per second; ~70 ms to close the gap)
    var FALL_SPEED = 5;       // rows per second while the tiles run down after a lost heart
    var AFTER_BONUS_MS = 1000; // pause between the bonus round and the crown laps
    var BONUS_COLS = 12;      // bonus columns made ahead (more than ever fit on screen)
    var REWIND_MS = 450;      // Tab: tape and tiles slide back to the start
    var INVINCIBLE_KEY = 'usertypo_mg_tile_type_invincible';
    var SMOOTHNESS_MS = { off: 0, slow: 300, medium: 200, fast: 80 }; // same as settings.js
    var PROGRESS_SEGMENTS = 24;
    var STORE_KEY = 'usertypo_mg_tile_type';
    var FALLBACK_WORDS = ['the', 'and', 'you', 'that', 'what', 'this', 'for', 'have', 'your', 'state',
        'year', 'use', 'may', 'such', 'most', 'also', 'many', 'own', 'each', 'high', 'world', 'hand'];

    // ── Words (the home page's default list) ──
    var words = null;
    var wordsReady = null;
    function loadWords() {
        if (!wordsReady) {
            wordsReady = fetch('/lang/english.json')
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(function (list) {
                    words = Array.isArray(list) ? list.filter(function (w) { return /^[a-z]+$/.test(w); }) : null;
                    if (!words || words.length < 10) words = FALLBACK_WORDS;
                })
                .catch(function () { words = FALLBACK_WORDS; });
        }
        return wordsReady;
    }

    // ── Colors (the live theme's CSS variables) ──
    function parseColor(value, fallback) {
        var v = String(value || '').trim();
        var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v);
        if (m) {
            var h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
            return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
        }
        m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(v);
        if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
        return fallback ? parseColor(fallback) : [255, 255, 255];
    }
    function css(c, a) {
        return a == null ? 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')' : 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
    }
    function mix(a, b, t) {
        return [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)];
    }
    var WHITE = [255, 255, 255];
    var BLACK = [0, 0, 0];
    var C = {};
    var accentRgb = WHITE;
    var errorRgb = [255, 68, 68];
    function readTheme() {
        var cs = getComputedStyle(document.documentElement);
        accentRgb = parseColor(cs.getPropertyValue('--theme-primary'), '#ffffff');
        errorRgb = parseColor(cs.getPropertyValue('--theme-error'), '#ff4444');
        var text = parseColor(cs.getPropertyValue('--theme-text'), '#cccccc');
        C = {
            tile: css(accentRgb),
            tileHi: css(mix(accentRgb, WHITE, 0.35)),
            tileLo: css(mix(accentRgb, BLACK, 0.3)),
            letter: css(parseColor(cs.getPropertyValue('--theme-on-primary'), '#000000')),
            err: css(errorRgb),
            errHi: css(mix(errorRgb, WHITE, 0.3)),
            errLo: css(mix(errorRgb, BLACK, 0.3)),
            lane: css(text, 0.07),
            base: css(accentRgb, 0.25),
        };
    }

    // ── Pixel icons ('#' color, '+' highlight) ──
    var BITMAPS = {
        star: [
            '......#......',
            '.....###.....',
            '.....#+#.....',
            '....##+##....',
            '#####+#######',
            '.#####+#####.',
            '..#########..',
            '...#######...',
            '...#######...',
            '..####.####..',
            '..###...###..',
            '.###.....###.',
            '.##.......##.',
        ],
        crown: [
            '#.....#.....#',
            '##...###...##',
            '###.##+##.###',
            '#############',
            '#+###########',
            '#############',
            '#############',
            '.............',
            '#############',
            '#############',
        ],
        heart: [
            '.###...###.',
            '#++##.#####',
            '#+#########',
            '###########',
            '###########',
            '.#########.',
            '..#######..',
            '...#####...',
            '....###....',
            '.....#.....',
        ],
    };
    var iconCache = {};
    function iconUrl(name, rgb) {
        var key = name + rgb.join(',');
        if (iconCache[key]) return iconCache[key];
        var rows = BITMAPS[name];
        var c = document.createElement('canvas');
        c.width = rows[0].length;
        c.height = rows.length;
        var g = c.getContext('2d');
        var main = css(rgb);
        var hi = css(mix(rgb, WHITE, 0.5));
        rows.forEach(function (row, y) {
            for (var x = 0; x < row.length; x++) {
                if (row[x] === '.') continue;
                g.fillStyle = row[x] === '+' ? hi : main;
                g.fillRect(x, y, 1, 1);
            }
        });
        iconCache[key] = c.toDataURL();
        return iconCache[key];
    }
    function iconHtml(name, scale, off, rgb) {
        var rows = BITMAPS[name];
        return '<img class="' + (off ? 'is-off' : '') + '" alt="" src="' + iconUrl(name, rgb || accentRgb) +
            '" width="' + rows[0].length * scale + '" height="' + rows.length * scale + '">';
    }
    function rowHtml(name, filled, scale) {
        var html = '';
        for (var i = 0; i < 3; i++) html += iconHtml(name, scale, i >= filled);
        return html;
    }
    function coinHtml(size) {
        var ci = window.usertypoCoinIcon;
        return ci && typeof ci.render === 'function' ? ci.render({ size: size }) : '';
    }

    // ── Sound: follows the site's click-sound switch (footer volume icon) ──
    var audio = null;
    var master = null;
    function soundscape() {
        var s = window.usertypo_settings;
        return (s && s.soundscape) || {};
    }
    function soundOn() { return !!soundscape().clickSounds; }
    function ensureAudio() {
        if (!soundOn()) return false;
        if (!audio) {
            var AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return false;
            audio = new AC();
            master = audio.createGain();
            master.connect(audio.destination);
        }
        if (audio.state === 'suspended') audio.resume();
        var vol = Number(soundscape().masterVolume);
        master.gain.value = 0.45 * (isFinite(vol) ? Math.max(0, Math.min(100, vol)) : 50) / 100;
        return true;
    }
    var PARTIALS = [[1, 0.6, 'triangle'], [2, 0.2, 'sine'], [3, 0.07, 'sine'], [0.5, 0.12, 'sine']];
    function playNote(midi, seconds) {
        if (!ensureAudio()) return;
        var t = audio.currentTime;
        var f = 440 * Math.pow(2, (midi - 69) / 12);
        var decay = Math.min(2.2, 0.45 + seconds * 1.2);
        var env = audio.createGain();
        env.gain.setValueAtTime(0.0001, t);
        env.gain.exponentialRampToValueAtTime(0.9, t + 0.006);
        env.gain.exponentialRampToValueAtTime(0.0001, t + decay);
        var lp = audio.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(Math.min(12000, f * 8), t);
        lp.frequency.exponentialRampToValueAtTime(Math.max(500, f * 2), t + decay);
        lp.connect(env);
        env.connect(master);
        for (var i = 0; i < PARTIALS.length; i++) {
            var osc = audio.createOscillator();
            var g = audio.createGain();
            osc.type = PARTIALS[i][2];
            osc.frequency.value = f * PARTIALS[i][0];
            g.gain.value = PARTIALS[i][1];
            osc.connect(g);
            g.connect(lp);
            osc.start(t);
            osc.stop(t + decay + 0.05);
        }
    }
    function playThud() {
        if (!ensureAudio()) return;
        var t = audio.currentTime;
        var osc = audio.createOscillator();
        var g = audio.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(140, t);
        osc.frequency.exponentialRampToValueAtTime(55, t + 0.18);
        g.gain.setValueAtTime(0.18, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
        osc.connect(g);
        g.connect(master);
        osc.start(t);
        osc.stop(t + 0.22);
    }

    // ── Songs ──
    var NOTE_BASE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
    // Notes plus rests ("R:2"). Returns [{ midi|null, len }] and sets song.unit,
    // the song's most common note length: one tile.
    function parseSong(song) {
        if (song.parsed) return song.parsed;
        song.parsed = song.notes.trim().split(/\s+/).map(function (tok) {
            var r = /^R(?::(\d+(?:\.\d+)?))?$/.exec(tok);
            if (r) return { midi: null, len: r[1] ? Number(r[1]) : 1 };
            var m = /^([A-G])(#|b)?(\d)(?::(\d+(?:\.\d+)?))?$/.exec(tok);
            if (!m) throw new Error('[tile-type] bad note ' + tok + ' in ' + song.id);
            var midi = (Number(m[3]) + 1) * 12 + NOTE_BASE[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
            return { midi: midi, len: m[4] ? Number(m[4]) : 1 };
        });
        var counts = {};
        var unit = 1;
        var best = 0;
        song.parsed.forEach(function (n) {
            if (n.midi === null) return;
            counts[n.len] = (counts[n.len] || 0) + 1;
            if (counts[n.len] > best || (counts[n.len] === best && n.len < unit)) { best = counts[n.len]; unit = n.len; }
        });
        song.unit = unit;
        return song.parsed;
    }
    // Tiles for one note or rest: a note is one sounding tile, then one silent
    // tile for each extra unit it lasts; a rest is silent tiles only.
    function tilesFor(n, unit) {
        var units = Math.max(1, Math.round(n.len / unit));
        return n.midi === null ? { sound: 0, silent: units } : { sound: 1, silent: units - 1 };
    }

    // ── Bests ──
    function loadBests() {
        try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch (e) { return {}; }
    }
    function saveBest(songId, score, awards) {
        var all = loadBests();
        var prev = all[songId] || { score: 0, awards: 0 };
        all[songId] = { score: Math.max(prev.score, score), awards: Math.max(prev.awards || 0, awards) };
        try { localStorage.setItem(STORE_KEY, JSON.stringify(all)); } catch (e) { /* ignore */ }
        return { isNew: score > prev.score && prev.score > 0, prev: prev.score };
    }

    function esc(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function uuid() {
        if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (ch) {
            var r = Math.random() * 16 | 0;
            return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
        });
    }

    // ── Mounted page ──
    var el = null;          // DOM references, null when unmounted
    var abort = null;
    var resizeObs = null;
    var caretObs = null;
    var timers = [];
    var ctx = null;
    var fontStack = 'monospace';

    function later(fn, ms) {
        var id = setTimeout(fn, ms);
        timers.push(id);
        return id;
    }

    // ── Game state ──
    var song = null;
    var view = 'intro';     // intro | game | stats
    var preview = null;     // the rules' preview scene
    var state = 'idle';     // ready | run | fall | hold | gap | bonus | rewind | paused | over | done
    var pausedFrom = null;
    var chars = [];         // tape: { ch, el, st: todo|done }
    var cur = 0;            // next char to type
    var nextCi = 0;         // next char to give a new tile
    var pruned = 0;
    var lastWord = '';
    var tiles = [];         // { ci, lane, row, len, lap, midi (null = silent), dur, st: live|hit|held, t, shake, last }
    var next = 0;           // index of the next tile to type
    var genRow = 0;
    var scroll = 0;
    var rate = 0;
    var lapTileCount = {};
    var lapResolved = {};
    var bonus = null;
    var crownsPhase = false;
    var awards = 0;
    var lives = LIVES;
    var score = 0;
    var coins = 0;
    var xp = 0;
    var correct = 0;
    var wrongKeys = 0;
    var missed = 0;
    var streak = 0;
    var bestStreak = 0;
    var playMs = 0;
    var runId = null;
    var claimed = true;
    var secPerRow = 0.5;
    var failTile = null;    // the tile that cost the last heart
    var idleTimer = 0;
    var hlEnd = 0;          // tiles for chars cur..hlEnd-1 (the current word) are highlighted
    var gapUntil = 0;
    var bonusCols = null;   // bonus columns, queued right behind the third lap
    var bonusStartRow = 0;  // row where the first bonus column sits
    var armed = false;      // the player typed ahead: let the field catch up
    var rewindFrom = 0;
    var gapLeft = 0;
    var rewindStart = 0;
    var invincible = false;
    var unrewarded = false; // this run had Invincible on at some point: no coins or XP
    try { invincible = localStorage.getItem(INVINCIBLE_KEY) === '1'; } catch (e) { /* ignore */ }

    // ── Tape ──
    function addChar(ch) {
        var span = document.createElement('span');
        span.textContent = ch;
        el.track.appendChild(span);
        chars.push({ ch: ch, el: span, st: 'todo' });
    }
    function pushWord() {
        var w;
        var guard = 0;
        do { w = words[(Math.random() * words.length) | 0]; } while (w === lastWord && guard++ < 5);
        lastWord = w;
        if (chars.length) addChar(' ');
        for (var i = 0; i < w.length; i++) addChar(w[i]);
    }
    function takeChar() {
        while (nextCi >= chars.length) pushWord();
        return nextCi++;
    }
    function paintChar(i) {
        var c = chars[i];
        if (!c || !c.el) return;
        c.el.className = (c.st === 'done' ? 'is-done' : '') + (i === cur ? ' is-current' : '');
    }
    function moveCaret(to) {
        var from = cur;
        cur = to;
        paintChar(from);
        paintChar(cur);
        centerTape();
        hlEnd = wordEnd(cur);
    }
    // End (exclusive) of the word the caret is in, including the space after it;
    // on a space, that space, the next word and its space.
    function wordEnd(i) {
        if (chars[i] && chars[i].ch === ' ') i++;
        while (chars[i] && chars[i].ch !== ' ') i++;
        if (chars[i]) i++;
        return i;
    }
    function centerTape(instant) {
        if (!el) return;
        if (cur - pruned > 120) {
            while (pruned < cur - 60) {
                if (chars[pruned].el) chars[pruned].el.remove();
                chars[pruned].el = null;
                pruned++;
            }
            instant = true;
        }
        while (chars.length < cur + 40) pushWord(); // always show words ahead
        var c = chars[cur];
        if (!c || !c.el) return;
        var x = c.el.offsetLeft + c.el.offsetWidth / 2;
        el.caret.style.width = c.el.offsetWidth + 'px';
        if (instant) el.track.style.transition = 'none';
        el.track.style.transform = 'translate3d(' + Math.round(el.tape.clientWidth / 2 - x) + 'px,-50%,0)';
        if (instant) {
            void el.track.offsetWidth;
            el.track.style.transition = '';
        }
    }
    // Caret look and speed follow the user's caret settings; it breathes when idle.
    // settings.js writes data-caret-style / data-caret-smoothness on <body> each
    // time it applies cursor settings; mount() watches them, so changes show live.
    function applyCaretSettings() {
        if (!el) return;
        var cursor = (window.usertypo_settings && window.usertypo_settings.cursor) || {};
        var body = document.body;
        var style = String(body.getAttribute('data-caret-style') || cursor.caretStyle || 'underscore');
        if (!/^(line|block|underscore|outline)$/.test(style)) style = 'underscore';
        el.caret.dataset.style = style;
        var ms = SMOOTHNESS_MS[body.getAttribute('data-caret-smoothness') || cursor.caretSmoothness];
        el.root.style.setProperty('--tt-caret-dur', (ms == null ? 200 : ms) + 'ms');
    }
    function caretActive() {
        el.caret.classList.remove('is-idle');
        clearTimeout(idleTimer);
        idleTimer = later(function () { if (el) el.caret.classList.add('is-idle'); }, 1000);
    }
    function flashWrong(i) {
        var c = chars[i];
        if (!c || !c.el) return;
        c.el.classList.add('is-wrong');
        later(function () { paintChar(i); }, 220);
    }

    // ── Tiles ──
    function genLap(lap) {
        var notes = parseSong(song);
        var lastLane = tiles.length ? tiles[tiles.length - 1].lane : -1;
        var first = tiles.length;
        var addTile = function (midi, dur) {
            var lane;
            do { lane = (Math.random() * LANES) | 0; } while (lane === lastLane);
            lastLane = lane;
            tiles.push({
                ci: takeChar(), lane: lane, row: genRow, len: 1, lap: lap,
                midi: midi, dur: dur, st: 'live', t: 0, shake: 0, last: false,
            });
            genRow += 1;
        };
        for (var i = 0; i < notes.length; i++) {
            var n = notes[i];
            var parts = tilesFor(n, song.unit);
            if (parts.sound) addTile(n.midi, n.len / song.unit);
            for (var k = 0; k < parts.silent; k++) addTile(null, 0);
        }
        tiles[tiles.length - 1].last = true;
        lapTileCount[lap] = tiles.length - first;
        lapResolved[lap] = 0;
    }
    function currentLap() {
        var t = tiles[Math.min(next, tiles.length - 1)];
        return t ? t.lap : 1;
    }
    function floorRate() {
        return song.minSpeed * LAP_SPEED[Math.min(LAP_SPEED.length, currentLap()) - 1];
    }
    // The floor speed rises smoothly when a new lap starts.
    function updateSpeed(dt) {
        var base = floorRate();
        rate += (base - rate) * Math.min(1, dt * 2);
        if (rate < song.minSpeed) rate = song.minSpeed;
    }
    // Typing ahead: bring the next tile to the middle of the field, so fast
    // typing keeps the tiles mid-field instead of near the line.
    // almost at once, instead of letting the field go empty.
    function catchUp(dt) {
        var t = tiles[next];
        if (!t || !armed) return;
        var lead = t.row - scroll;
        var mid = Math.max(CATCH_UP_LEAD, visible / 2);
        if (lead > mid) scroll += (lead - mid) * Math.min(1, dt * CATCH_UP_RATE);
        else armed = false;
    }

    function resolve(t, now) {
        t.st = 'hit';
        t.t = now;
        chars[t.ci].st = 'done';
        next++;
        moveCaret(t.ci + 1);
        lapResolved[t.lap]++;
        renderProgress();
        if (t.last) lapDone(t.lap);
    }
    function hitTile(t, now) {
        score++;
        correct++;
        coins++;
        if (crownsPhase) xp++;
        streak++;
        if (streak > bestStreak) bestStreak = streak;
        if (t.midi !== null) playNote(t.midi, t.dur * secPerRow / LAP_SPEED[t.lap - 1]);
        renderScore();
        armed = true;
        resolve(t, now);
    }
    function keyName(ch) { return ch === ' ' ? 'space' : ch; }
    // Lose a heart: the tiles run down until this tile sits on the line, then
    // wait there until the right letter is typed.
    function loseLife(t, now) {
        if (!invincible) lives--;
        streak = 0;
        playThud();
        renderLives();
        t.st = 'held';
        t.t = now;
        failTile = t;
        if (lives <= 0 && !invincible) {
            gameOver();
            return;
        }
        state = t.row - scroll <= 0 ? 'hold' : 'fall';
        setHint('Type "' + keyName(chars[t.ci].ch) + '" to keep going', true);
    }
    function updateFall(dt) {
        scroll += Math.max(rate, FALL_SPEED) * dt;
        if (failTile.row - scroll <= 0) {
            scroll = failTile.row;
            state = 'hold';
        }
    }
    function checkMiss(now) {
        var t = tiles[next];
        if (t && t.st === 'live' && t.row - scroll <= 0) {
            scroll = t.row; // the tile stops right on the line
            missed++;
            loseLife(t, now);
        }
    }

    function lapDone(lap) {
        awards = Math.max(awards, lap);
        renderAwards();
        if (lap === 3) {
            startBonus();
        } else if (lap >= 6) {
            finish();
        } else {
            var crown = lap > 3;
            banner(iconHtml(crown ? 'crown' : 'star', 2) + '<span>' + (crown ? 'Crown ' + (lap - 3) : 'Star ' + lap) +
                ' · faster!</span>');
        }
    }

    // ── Bonus round: the field fills with tiles; type as fast as you can ──
    // Columns slide in from the far side like normal tiles. Inside a column the
    // letters go to the lanes in a random order, so tiles vanish at random.
    function bonusRow() {
        var lanes = [];
        for (var l = 0; l < LANES; l++) lanes.push(l);
        for (var i = lanes.length - 1; i > 0; i--) {
            var j = (Math.random() * (i + 1)) | 0;
            var tmp = lanes[i]; lanes[i] = lanes[j]; lanes[j] = tmp;
        }
        return lanes.map(function (lane) {
            return { ci: takeChar(), lane: lane, st: 'live', t: 0, shake: 0 };
        });
    }
    // Made with the first three laps, so the bonus columns ride in right behind
    // the last star tile and take the letters that follow it on the tape.
    function queueBonus() {
        bonusCols = [];
        for (var c = 0; c < BONUS_COLS; c++) bonusCols.push(bonusRow());
        bonusStartRow = genRow;
    }
    function startBonus() {
        state = 'bonus';
        bonus = { end: performance.now() + BONUS_MS, left: 0, rows: bonusCols, note: 0, offset: bonusStartRow - scroll, shown: -1, done: false };
        bonusCols = null;
        banner('<span>Bonus! Type fast</span>');
        setHint('Bonus round: no hearts lost');
    }
    function bonusTarget() {
        var row = bonus.rows[0];
        for (var i = 0; i < row.length; i++) if (row[i].st === 'live') return row[i];
        return null;
    }
    function bonusKey(k, now) {
        var t = bonusTarget();
        if (!t) return;
        if (k !== chars[t.ci].ch) {
            t.shake = now;
            flashWrong(t.ci);
            return;
        }
        t.st = 'hit';
        t.t = now;
        score++;
        correct++;
        coins++;
        streak++;
        if (streak > bestStreak) bestStreak = streak;
        renderScore();
        var notes = parseSong(song);
        var n = notes[bonus.note++ % notes.length];
        while (n.midi === null) n = notes[bonus.note++ % notes.length]; // skip rests
        playNote(n.midi, 0.15);
        chars[t.ci].st = 'done';
        moveCaret(t.ci + 1);
        armed = true;
        if (!bonusTarget()) {
            // Column cleared: the rest move up one cell, a new one comes in behind.
            bonus.rows.shift();
            bonus.rows.push(bonusRow());
            bonus.offset += 1;
        }
    }
    function updateBonus(now, dt) {
        // Same motion as the tiles: the lap's speed, plus catch-up after typing ahead.
        if (bonus.offset > 0) {
            bonus.offset -= rate * dt;
            if (armed && bonus.offset > CATCH_UP_LEAD) {
                bonus.offset -= (bonus.offset - CATCH_UP_LEAD) * Math.min(1, dt * CATCH_UP_RATE);
            }
            if (bonus.offset < 0) bonus.offset = 0;
        }
        var left = Math.max(0, bonus.end - now);
        var segs = Math.ceil(left / BONUS_MS * PROGRESS_SEGMENTS);
        if (segs !== bonus.shown) {
            bonus.shown = segs;
            var bar = el.progress.children;
            for (var i = 0; i < bar.length; i++) bar[i].className = i < segs ? 'is-on' : '';
        }
        if (left <= 0) endBonus();
    }
    // Time's up: the untyped bonus tiles fade out, a short pause, then the crown laps.
    function endBonus() {
        var now = performance.now();
        bonus.done = true;
        bonus.rows.forEach(function (row) {
            row.forEach(function (t) { if (t.st === 'live') { t.st = 'hit'; t.t = now; } });
        });
        crownsPhase = true;
        renderAwards();
        renderEarnings();
        setHint('');
        state = 'gap';
        gapUntil = now + AFTER_BONUS_MS;
    }
    function startCrowns() {
        // Letters given to bonus tiles that were not typed go to the crown laps instead.
        nextCi = cur;
        bonus = null;
        genRow = Math.max(genRow, scroll + visible); // the first crown tile comes in from the far edge
        next = tiles.length;
        genLap(4);
        genLap(5);
        genLap(6);
        state = 'run';
        armed = false;
        rate = floorRate();
        moveCaret(cur);
        renderProgress();
        banner(rowHtml('crown', 0, 2) + '<span>Now for crowns · +1 XP a tile</span>');
    }

    // ── Pause / end ──
    // Esc or leaving the tab: the tiles freeze; the next letter (or Esc) goes on.
    function pause() {
        if (state !== 'run' && state !== 'bonus' && state !== 'fall' && state !== 'gap') return;
        pausedFrom = state;
        if (bonus) bonus.left = bonus.end - performance.now();
        if (state === 'gap') gapLeft = gapUntil - performance.now();
        state = 'paused';
        setHint('Paused · type "' + keyName(expectedChar()) + '" or press Esc to go on', false);
    }
    function resume() {
        if (state !== 'paused') return;
        state = pausedFrom;
        if (bonus) bonus.end = performance.now() + bonus.left;
        if (state === 'gap') gapUntil = performance.now() + Math.max(0, gapLeft);
        if (state === 'fall') setHint('Type "' + keyName(chars[failTile.ci].ch) + '" to keep going', true);
        else setHint(state === 'bonus' ? 'Bonus round: no hearts lost' : '');
        lastFrame = performance.now();
    }
    function expectedChar() {
        if (bonus) {
            var bt = bonusTarget();
            return bt ? chars[bt.ci].ch : '';
        }
        var t = tiles[next];
        return t ? chars[t.ci].ch : '';
    }
    function gameOver() {
        state = 'over';
        setHint('');
        later(function () { showStats(false); }, 1100);
    }
    function finish() {
        state = 'done';
        later(function () { showStats(true); }, 900);
    }

    // ── Rewards ──
    async function claimRewards() {
        var auth = window.usertypoAuth;
        if (!auth || !window.usertypoDb) return { guest: true };
        try { await auth.ready(); } catch (e) { return { guest: true }; } // auth failed to load: treat as signed out
        var st = auth.getState();
        if (!st || !st.isSignedIn || !st.user) return { guest: true };
        var client = await window.usertypoDb.getClient();
        var res = await client.rpc('claim_minigame_rewards', {
            p_run_id: runId,
            p_game: GAME_ID,
            p_level_id: song.id,
            p_coin_tiles: coins,
            p_xp_tiles: xp,
            p_duration_seconds: Math.round(playMs / 100) / 10,
        });
        if (res.error) throw res.error;
        var data = res.data || {};
        if (data.coinsAwarded > 0 && window.usertypoWallet && window.usertypoWallet.refreshAnimated) {
            window.usertypoWallet.refreshAnimated();
        }
        var prog = window.usertypoProgression;
        if ((data.xpGained > 0 || data.leveledUp) && prog && prog.getMine) {
            prog.getMine({ force: true }).then(function (p) {
                if (!data.leveledUp || !window.usertypoLevelUp) return;
                window.usertypoLevelUp.show({
                    levelBefore: data.levelBefore,
                    newLevel: data.newLevel,
                    title: p && p.title,
                    coins: data.levelRewardCoins || 0,
                });
            }).catch(function () { /* ignore */ });
        }
        return data;
    }
    // Claim what this run earned, once (also when the player quits or leaves).
    function settleRun() {
        if (unrewarded && !claimed) {
            claimed = true;
            return Promise.resolve({ invincible: true });
        }
        if (claimed || !song || coins <= 0) {
            claimed = true;
            return Promise.resolve(null);
        }
        claimed = true;
        return claimRewards().catch(function (err) {
            console.warn('[tile-type] rewards', err);
            return { error: true };
        });
    }

    // ── HUD ──
    function renderScore() {
        el.score.textContent = String(score);
        renderEarnings();
    }
    function renderEarnings() {
        el.coins.hidden = unrewarded;
        el.coins.innerHTML = coinHtml(14) + '<span>' + coins + '</span>';
        el.xp.hidden = !crownsPhase || unrewarded;
        el.xp.innerHTML = '<span class="tt-xp-tag">XP</span><span>' + xp + '</span>';
    }
    function renderLives() {
        var heart = '<img alt="" src="' + iconUrl('heart', errorRgb) + '" width="22" height="20">';
        if (invincible) {
            el.lives.innerHTML = heart + '<span class="tt-inf">∞</span>';
            el.lives.setAttribute('aria-label', 'Unlimited hearts');
        } else {
            var html = '';
            for (var i = 0; i < LIVES; i++) html += heart.replace('<img ', '<img class="' + (i >= lives ? 'is-lost' : '') + '" ');
            el.lives.innerHTML = html;
            el.lives.setAttribute('aria-label', lives + ' of ' + LIVES + ' hearts');
        }
        el.invincible.setAttribute('aria-pressed', invincible ? 'true' : 'false');
    }
    function toggleInvincible() {
        invincible = !invincible;
        try { localStorage.setItem(INVINCIBLE_KEY, invincible ? '1' : '0'); } catch (e) { /* ignore */ }
        if (!invincible && lives < 1) lives = 1;
        if (invincible && !claimed) unrewarded = true; // turning it on mid-run forfeits the run's rewards
        renderLives();
        renderEarnings();
        blurActive(); // keep Space from pressing the toggle again
    }
    function renderAwards() {
        // Stars first; the crowns only show once all three stars are won.
        el.awards.innerHTML = crownsPhase ? rowHtml('crown', awards - 3, 2) : rowHtml('star', awards, 2);
        el.awards.setAttribute('aria-label', crownsPhase ? (awards - 3) + ' of 3 crowns' : awards + ' of 3 stars');
    }
    function renderProgress() {
        if (bonus) return; // the bonus timer owns the bar
        var lap = currentLap();
        var done = Math.round((lapResolved[lap] || 0) / (lapTileCount[lap] || 1) * PROGRESS_SEGMENTS);
        var segs = el.progress.children;
        for (var i = 0; i < segs.length; i++) segs[i].className = i < done ? 'is-on' : '';
    }
    var bannerTimer = null;
    function banner(html) {
        clearTimeout(bannerTimer);
        el.banner.innerHTML = html;
        el.banner.className = 'tt-banner';
        void el.banner.offsetWidth;
        el.banner.className = 'tt-banner is-on';
        bannerTimer = later(function () { if (el) el.banner.className = 'tt-banner'; }, 1500);
    }
    function setHint(text, alert) {
        el.hint.textContent = text || '';
        el.hint.classList.toggle('is-alert', !!alert);
    }

    // ── Views ──
    function show(name) {
        view = name;
        el.intro.hidden = name !== 'intro';
        el.game.hidden = name !== 'game';
        el.stats.hidden = name !== 'stats';
        if (name === 'game') startLoop(); else stopLoop();
    }
    function blurActive() {
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    }

    function renderSongList() {
        var bests = loadBests();
        el.list.innerHTML = SONGS.map(function (s, i) {
            var best = bests[s.id];
            var got = best ? best.awards : 0;
            var dots = '';
            for (var d = 1; d <= 3; d++) dots += '<i class="' + (d <= s.level ? 'is-on' : '') + '"></i>';
            var icons = got > 3 ? rowHtml('crown', got - 3, 1) : rowHtml('star', got, 1);
            return '<button type="button" role="listitem" class="tt-song' + (song === s ? ' is-active' : '') +
                '" data-index="' + i + '">' +
                '<span class="tt-song-name">' + esc(s.name) + '</span>' +
                '<span class="tt-song-level" title="Difficulty">' + dots + '</span>' +
                '<span class="tt-song-by">' + esc(s.by) + '</span>' +
                '<span class="tt-song-best"><span class="tt-awards">' + icons + '</span>' +
                    '<span>' + (best ? best.score : '—') + '</span></span>' +
            '</button>';
        }).join('');
    }
    function renderRules() {
        var rule = function (icon, text) { return '<li>' + icon + '<span>' + text + '</span></li>'; };
        el.rules.innerHTML =
            rule('', 'Type the letter on each tile before it reaches the tape.') +
            rule('', 'Type faster and the song speeds up with you.') +
            rule(iconHtml('heart', 1, false, errorRgb), 'Three hearts. A wrong key or a missed tile costs one. Invincible gives unlimited hearts but no coins or XP.') +
            rule(iconHtml('star', 1), 'Finish the song for a star. Three stars open a bonus round,') +
            rule(iconHtml('crown', 1), 'then go for crowns.') +
            rule(coinHtml(14), '1 coin for every tile. Crown laps also give 1 XP a tile.') +
            rule('', 'Tab restarts the song.');
    }

    // ── Start ──
    function startSong(s) {
        settleRun(); // a run that was still going keeps what it earned
        loadWords().then(function () {
            if (!el) return;
            song = s;
            parseSong(song);
            secPerRow = 1 / song.minSpeed;
            chars = [];
            el.track.textContent = '';
            cur = 0; nextCi = 0; pruned = 0; lastWord = '';
            tiles = []; next = 0; genRow = 0; scroll = 0; rate = 0;
            lapTileCount = {}; lapResolved = {};
            bonus = null; crownsPhase = false; awards = 0; lives = LIVES;
            score = 0; coins = 0; xp = 0; correct = 0; wrongKeys = 0; missed = 0;
            streak = 0; bestStreak = 0; playMs = 0;
            runId = uuid();
            claimed = false;
            unrewarded = invincible;
            genLap(1);
            genLap(2);
            genLap(3);
            queueBonus();
            armed = false;
            state = 'ready';
            failTile = null;
            el.banner.className = 'tt-banner';
            setHint('Type the first letter to start · Tab to restart');
            renderScore();
            renderLives();
            renderAwards();
            renderProgress();
            renderSongList();
            show('game');
            blurActive();
            resize();
            moveCaret(0);
            centerTape(true);
        });
    }

    // ── Tab: the tape and the tiles slide back to the start of the same run ──
    function rewind() {
        if (!tiles.length || state === 'rewind') return;
        settleRun(); // what was earned so far is kept
        runId = uuid();
        claimed = false;
        unrewarded = invincible;
        if (view !== 'game') show('game');

        // Keep the first three laps (same letters, same lanes); the bonus and
        // crown laps are made again when they are reached.
        var keep = 0;
        while (keep < tiles.length && tiles[keep].lap <= 3) keep++;
        tiles.length = keep;
        for (var i = 0; i < tiles.length; i++) {
            tiles[i].st = 'live';
            tiles[i].shake = 0;
        }
        nextCi = tiles[keep - 1].ci + 1;
        genRow = tiles[keep - 1].row + 1;
        queueBonus(); // same letters as before: they follow the third lap on the tape
        lapTileCount = { 1: lapTileCount[1], 2: lapTileCount[2], 3: lapTileCount[3] };
        lapResolved = { 1: 0, 2: 0, 3: 0 };

        // Put back tape letters that scrolled out, without a visible jump.
        if (pruned > 0) {
            var first = el.track.firstChild;
            for (var c = 0; c < pruned; c++) {
                var span = document.createElement('span');
                span.textContent = chars[c].ch;
                el.track.insertBefore(span, first);
                chars[c].el = span;
            }
            pruned = 0;
            var at = chars[Math.min(cur, chars.length - 1)].el;
            el.track.style.transition = 'none';
            el.track.style.transform = 'translate3d(' + Math.round(el.tape.clientWidth / 2 - at.offsetLeft - at.offsetWidth / 2) + 'px,-50%,0)';
            void el.track.offsetWidth;
        }
        for (var k = 0; k < chars.length; k++) {
            chars[k].st = 'todo';
            if (chars[k].el) chars[k].el.className = '';
        }
        cur = 0;
        paintChar(0);
        hlEnd = wordEnd(0);
        var target = chars[0].el;
        el.caret.style.width = target.offsetWidth + 'px';
        el.track.style.transition = 'transform ' + REWIND_MS + 'ms cubic-bezier(0.2, 0, 0.2, 1)';
        el.track.style.transform = 'translate3d(' + Math.round(el.tape.clientWidth / 2 - target.offsetLeft - target.offsetWidth / 2) + 'px,-50%,0)';
        later(function () { if (el) el.track.style.transition = ''; }, REWIND_MS);

        next = 0;
        rate = 0;
        armed = false;
        bonus = null; crownsPhase = false; awards = 0; lives = LIVES;
        score = 0; coins = 0; xp = 0; correct = 0; wrongKeys = 0; missed = 0;
        streak = 0; bestStreak = 0; playMs = 0;
        failTile = null;
        rewindFrom = scroll;
        rewindStart = performance.now();
        state = 'rewind';
        el.banner.className = 'tt-banner';
        setHint('');
        renderScore();
        renderLives();
        renderAwards();
        renderProgress();
    }
    function updateRewind(now) {
        var t = Math.min(1, (now - rewindStart) / REWIND_MS);
        var ease = 1 - Math.pow(1 - t, 3);
        scroll = rewindFrom * (1 - ease);
        if (t >= 1) {
            scroll = 0;
            state = 'ready';
            setHint('Type the first letter to start · Tab to restart');
        }
    }

    // ── Results (in place of the game) ──
    function showStats(complete) {
        if (!el || view !== 'game') return;
        var mins = Math.max(playMs / 1000, 1) / 60;
        var wpm = Math.round(correct / 5 / mins);
        var attempts = correct + wrongKeys + missed;
        var acc = attempts ? Math.round(correct / attempts * 1000) / 10 : 0;
        var secs = Math.round(playMs / 1000);
        var time = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
        var best = saveBest(song.id, score, awards);
        var bestText = best.isNew ? 'New best! Previous ' + best.prev : best.prev >= score && best.prev ? 'Best ' + best.prev : '';
        var awardIcons = crownsPhase ? rowHtml('crown', awards - 3, 3) : rowHtml('star', awards, 3);
        var stat = function (v, label) { return '<div class="tt-stat"><b>' + esc(v) + '</b><span>' + label + '</span></div>'; };
        var earned = coins;
        var earnedXp = xp;
        el.stats.innerHTML =
            '<div class="tt-stats-kicker' + (complete ? '' : ' is-fail') + '">' + (complete ? 'Song complete' : 'Out of hearts') + '</div>' +
            '<div class="tt-stats-song">' + esc(song.name) + '</div>' +
            '<div class="tt-stats-score">' + score + '</div>' +
            '<div class="tt-stats-best' + (best.isNew ? ' is-new' : '') + '">' + esc(bestText) + '</div>' +
            '<div class="tt-awards" aria-label="' + (crownsPhase ? (awards - 3) + ' of 3 crowns' : awards + ' of 3 stars') + '">' + awardIcons + '</div>' +
            '<div class="tt-stats-rewards" id="tt-rewards">' + (unrewarded ? '' : rewardsHtml(earned, earnedXp, 'Saving…')) + '</div>' +
            '<div class="tt-stats-row">' +
                stat(wpm, 'WPM') + stat(acc + '%', 'Accuracy') + stat(time, 'Time') +
                stat(correct, 'Tiles') + stat(bestStreak, 'Best streak') + stat(wrongKeys + missed, 'Mistakes') +
            '</div>' +
            '<div class="tt-stats-actions">' +
                '<button type="button" class="tt-btn is-primary" data-act="retry">Play again <kbd>Enter</kbd></button>' +
                '<button type="button" class="tt-btn" data-act="next">Next song</button>' +
            '</div>';
        state = 'idle';
        show('stats');
        renderSongList();
        settleRun().then(function (res) {
            var box = el && el.stats.querySelector('#tt-rewards');
            if (!box) return;
            if (!res) box.innerHTML = rewardsHtml(0, 0, '');
            else if (res.invincible) box.innerHTML = '<small>No coins or XP in Invincible mode</small>';
            else if (res.guest) box.innerHTML = rewardsHtml(earned, earnedXp, 'Sign in to keep coins and XP');
            else if (res.error || res.skipped) box.innerHTML = rewardsHtml(earned, earnedXp, 'Could not save rewards');
            else box.innerHTML = rewardsHtml(res.coinsAwarded || 0, res.xpGained || 0, '');
        });
    }
    function rewardsHtml(c, x, note) {
        return '<span>' + coinHtml(18) + '+' + c + '</span>' +
            (x > 0 ? '<span><span class="tt-xp-tag">XP</span>+' + x + '</span>' : '') +
            (note ? '<small>' + esc(note) + '</small>' : '');
    }

    // ── Input ──
    function isTypingTarget(t) {
        return !!(t && t.closest && t.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
    }
    function onKey(e) {
        if (!el || isTypingTarget(e.target)) return;
        if (window.usertypoLevelUp && window.usertypoLevelUp.isOpen && window.usertypoLevelUp.isOpen()) return;
        if (e.key === 'Tab' && song && (view === 'game' || view === 'stats')) {
            e.preventDefault();
            e.stopPropagation(); // keep the site's own Tab handling out of it
            rewind();
            return;
        }
        if (view === 'stats') {
            if (e.key === 'Enter') { e.preventDefault(); startSong(song); }
            return;
        }
        if (view !== 'game') return;
        if (e.key === 'Escape') {
            e.preventDefault();
            if (state === 'paused') resume(); else pause();
            return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
        e.preventDefault();
        var k = e.key.toLowerCase();
        if (state === 'paused') {
            if (k !== expectedChar()) return;
            resume();
        }
        if (state !== 'ready' && state !== 'run' && state !== 'hold' && state !== 'fall' && state !== 'bonus') return;
        var now = performance.now();
        caretActive();
        if (state === 'bonus') { bonusKey(k, now); return; }
        var t = tiles[next];
        if (!t) return;
        if (k === chars[t.ci].ch) {
            if (state !== 'run') {
                if (state === 'ready') rate = floorRate();
                state = 'run';
                failTile = null;
                setHint('');
            }
            hitTile(t, now);
        } else if (state === 'run') {
            wrongKeys++;
            t.shake = now;
            flashWrong(t.ci);
            loseLife(t, now);
        } else {
            t.shake = now; // waiting to start, running down or held: no heart lost
            flashWrong(t.ci);
        }
    }

    // ── Canvas ──
    // "pos" is how far a tile's near edge is from the line, in cells; a lane
    // is a column (top to bottom) or a row (right to left).
    var W = 0, H = 0, laneSize = 0, cell = 0, P = 2;
    var visible = VISIBLE_ROWS;   // cells that fit along the direction of travel
    var R = { x: 0, y: 0, w: 0, h: 0 };
    function resize() {
        if (!el) return;
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        W = Math.max(1, Math.round(el.field.clientWidth * dpr));
        H = Math.max(1, Math.round(el.field.clientHeight * dpr));
        el.canvas.width = W;
        el.canvas.height = H;
        if (HORIZONTAL) {
            laneSize = H / LANES;
            cell = Math.min(laneSize * 1.15, W / 4);
            visible = W / cell;
        } else {
            laneSize = W / LANES;
            cell = H / VISIBLE_ROWS;
            visible = VISIBLE_ROWS;
        }
        P = Math.max(2, Math.round(Math.min(laneSize, cell) / 40));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '700 ' + Math.round(Math.min(laneSize, cell) * 0.42) + 'px ' + fontStack;
        if (view === 'game') centerTape(true);
    }
    function place(lane, pos, len) {
        if (HORIZONTAL) {
            R.x = pos * cell; R.y = lane * laneSize; R.w = len * cell; R.h = laneSize;
        } else {
            R.x = lane * laneSize; R.y = H - (pos + len) * cell; R.w = laneSize; R.h = len * cell;
        }
        R.x += P; R.y += P; R.w -= 2 * P; R.h -= 2 * P;
        return R;
    }
    function drawTile(x, y, w, h, body, hi, lo) {
        x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
        ctx.fillStyle = body;
        ctx.fillRect(x + P, y, w - 2 * P, h);          // stepped corners
        ctx.fillRect(x, y + P, w, h - 2 * P);
        ctx.fillStyle = hi;
        ctx.fillRect(x + P, y + P, w - 3 * P, P);       // light top edge
        ctx.fillRect(x + P, y + 2 * P, P, h - 4 * P);
        ctx.fillStyle = lo;
        ctx.fillRect(x + 2 * P, y + h - 2 * P, w - 3 * P, P); // shadow edge
        ctx.fillRect(x + w - 2 * P, y + 2 * P, P, h - 4 * P);
    }
    function drawLetter(ch, cx, cy, w) {
        ctx.fillStyle = C.letter;
        if (ch === ' ') {
            var bw = Math.round(w * 0.36);
            var u = P * 2;
            var bh = u * 3;
            var bx = Math.round(cx - bw / 2);
            var by = Math.round(cy + bh / 2);
            ctx.fillRect(bx, by, bw, u);
            ctx.fillRect(bx, by - bh + u, u, bh);
            ctx.fillRect(bx + bw - u, by - bh + u, u, bh);
            return;
        }
        ctx.fillText(ch, Math.round(cx), Math.round(cy + P / 2));
    }
    function shake(t, now) {
        var a = now - t.shake;
        return t.shake && a < 240 ? Math.sin(a / 18) * P * 2 * (1 - a / 240) : 0;
    }
    function drawOne(t, r, now) {
        var d = shake(t, now);
        var x = r.x + (HORIZONTAL ? 0 : d);
        var y = r.y + (HORIZONTAL ? d : 0);
        var w = r.w, h = r.h;
        if (t.st === 'live') {
            if (t.ci >= hlEnd) ctx.globalAlpha = 0.35; // not in the word being typed
            drawTile(x, y, w, h, C.tile, C.tileHi, C.tileLo);
            drawLetter(chars[t.ci].ch, x + w / 2, y + h / 2, w);
            ctx.globalAlpha = 1;
        } else if (t.st === 'held') {
            ctx.globalAlpha = 0.6 + 0.4 * Math.abs(Math.sin((now - t.t) / 160));
            drawTile(x, y, w, h, C.err, C.errHi, C.errLo);
            ctx.globalAlpha = 1;
            drawLetter(chars[t.ci].ch, x + w / 2, y + h / 2, w);
        } else if (t.st === 'hit') {
            var a = 1 - (now - t.t) / 240;
            if (a <= 0) return;
            ctx.globalAlpha = a * 0.4;
            var grow = (1 - a) * P * 2;
            drawTile(x - grow, y - grow, w + grow * 2, h + grow * 2, C.tile, C.tile, C.tile);
            ctx.globalAlpha = 1;
        }
    }
    function draw(now) {
        ctx.clearRect(0, 0, W, H);
        ctx.fillStyle = C.lane;
        var lw = Math.max(1, Math.round(P / 2));
        var l, d;
        for (l = 1; l < LANES; l++) {
            var at = Math.round(l * laneSize - lw / 2);
            if (HORIZONTAL) ctx.fillRect(0, at, W, lw); else ctx.fillRect(at, 0, lw, H);
        }
        ctx.fillStyle = C.base; // the line tiles must not cross
        if (HORIZONTAL) for (d = 0; d < H; d += P * 4) ctx.fillRect(0, d, P, P * 2);
        else for (d = 0; d < W; d += P * 4) ctx.fillRect(d, H - P, P * 2, P);

        if (bonus) {
            for (var r = 0; r < bonus.rows.length; r++) {
                var pos0 = r + bonus.offset;
                if (pos0 >= visible) break;
                var row = bonus.rows[r];
                for (var i = 0; i < row.length; i++) drawOne(row[i], place(row[i].lane, pos0, 1), now);
            }
            return;
        }
        for (var k = state === 'rewind' ? 0 : Math.max(0, next - 8); k < tiles.length; k++) {
            var t = tiles[k];
            var pos = t.row - scroll;
            if (pos >= visible) break;
            if (pos + t.len < -1) continue;
            drawOne(t, place(t.lane, pos, t.len), now);
        }
        if (bonusCols) {
            for (var c = 0; c < bonusCols.length; c++) {
                var bpos = bonusStartRow + c - scroll;
                if (bpos >= visible) break;
                for (var b = 0; b < bonusCols[c].length; b++) drawOne(bonusCols[c][b], place(bonusCols[c][b].lane, bpos, 1), now);
            }
        }
    }

    // ── Loop ──
    var raf = 0;
    var lastFrame = 0;
    function frame(now) {
        raf = requestAnimationFrame(frame);
        var dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
        lastFrame = now;
        if (state === 'run') {
            updateSpeed(dt);
            scroll += rate * dt;
            catchUp(dt);
            playMs += dt * 1000;
            checkMiss(now);
        } else if (state === 'fall') {
            updateFall(dt);
            playMs += dt * 1000;
        } else if (state === 'hold') {
            playMs += dt * 1000;
        } else if (state === 'gap') {
            playMs += dt * 1000;
            if (now >= gapUntil) startCrowns();
        } else if (state === 'bonus') {
            playMs += dt * 1000;
            updateBonus(now, dt);
        } else if (state === 'rewind') {
            updateRewind(now);
        }
        draw(now);
    }
    function startLoop() {
        if (raf) return;
        lastFrame = performance.now();
        raf = requestAnimationFrame(frame);
    }
    function stopLoop() {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
    }

    // ── Mount / unmount ──
    function mount(root) {
        if (el) unmount();
        var q = function (id) { return root.querySelector('#' + id); };
        el = {
            root: root,
            list: q('tt-song-list'),
            intro: q('tt-intro'),
            rules: q('tt-rules'),
            preview: q('tt-preview'),
            game: q('tt-game'),
            stats: q('tt-stats'),
            field: q('tt-field'),
            canvas: q('tt-canvas'),
            banner: q('tt-banner'),
            hint: q('tt-hint'),
            caret: q('tt-caret'),
            track: q('tt-tape-track'),
            lives: q('tt-lives'),
            score: q('tt-score'),
            coins: q('tt-coins'),
            xp: q('tt-xp'),
            awards: q('tt-hud-awards'),
            progress: q('tt-progress'),
            invincible: q('tt-invincible'),
        };
        el.tape = el.track.parentNode;
        ctx = el.canvas.getContext('2d', { alpha: true });
        fontStack = getComputedStyle(el.score).fontFamily || 'monospace';
        readTheme();
        applyCaretSettings();
        abort = new AbortController();
        var signal = abort.signal;

        for (var s = 0; s < PROGRESS_SEGMENTS; s++) el.progress.appendChild(document.createElement('i'));

        el.list.addEventListener('click', function (e) {
            var btn = e.target.closest('.tt-song');
            if (btn) startSong(SONGS[Number(btn.dataset.index)]);
        }, { signal: signal });
        el.stats.addEventListener('click', function (e) {
            var btn = e.target.closest('[data-act]');
            if (!btn) return;
            if (btn.dataset.act === 'retry') startSong(song);
            else startSong(SONGS[(SONGS.indexOf(song) + 1) % SONGS.length]);
        }, { signal: signal });
        el.invincible.addEventListener('click', toggleInvincible, { signal: signal });
        // Window + capture: runs before the site's own Enter handling.
        window.addEventListener('keydown', onKey, { signal: signal, capture: true });
        document.addEventListener('visibilitychange', function () {
            if (document.hidden) pause();
        }, { signal: signal });

        caretObs = new MutationObserver(applyCaretSettings);
        caretObs.observe(document.body, { attributes: true, attributeFilter: ['data-caret-style', 'data-caret-smoothness'] });
        window.addEventListener('storage', function (e) {
            if (e.key && /settings/i.test(e.key)) applyCaretSettings();
        }, { signal: signal });

        if (window.ResizeObserver) {
            resizeObs = new ResizeObserver(resize);
            resizeObs.observe(el.field);
        } else {
            window.addEventListener('resize', resize, { signal: signal });
        }
        if (document.fonts && document.fonts.ready) {
            document.fonts.ready.then(function () { if (el && view === 'game') resize(); });
        }

        loadWords();
        song = null;
        state = 'idle';
        renderRules();
        renderSongList();
        show('intro');
        // The rules' preview: the same scene as this game's card in the Minigames hub (minigames/src/previews.js).
        var pv = window.usertypoMinigamePreviews;
        preview = pv && el.preview ? pv.attach(el.preview, GAME_ID) : null;
    }

    function unmount() {
        if (!el) return;
        settleRun();
        stopLoop();
        if (preview) preview.stop();
        preview = null;
        if (abort) abort.abort();
        abort = null;
        if (resizeObs) resizeObs.disconnect();
        resizeObs = null;
        if (caretObs) caretObs.disconnect();
        caretObs = null;
        timers.forEach(clearTimeout);
        timers = [];
        state = 'idle';
        bonus = null;
        el = null;
        ctx = null;
    }

    window.usertypoTileType = { mount: mount, unmount: unmount };
})();
