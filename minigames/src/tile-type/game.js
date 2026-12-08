/**
 * Tile Type: a typing game in the falling-tiles style.
 *
 * Four lanes of tiles scroll down at a steady speed set by the song. Each tile
 * carries one letter of a word on the tape below the field; typing the letter
 * presses the tile and plays the next note of the melody. Letters whose tiles
 * have not come into view yet are disabled. Three lives: a wrong key or a tile
 * that reaches the tape costs one.
 *
 * Each pass through the song (a lap) is faster. Laps 1-3 give stars, then a
 * 5 second bonus round, then laps 4-6 give crowns. After the third crown (or
 * the last life) the results screen shows.
 *
 * Performance: one canvas, redrawn each frame with a handful of rectangles and
 * letters; no per-frame allocations or DOM writes. The tape and HUD are DOM
 * and only change on key presses and when a tile comes into view.
 */
(function () {
    'use strict';

    var theme = window.usertypoGameTheme || {};
    var SONGS = window.usertypoTileTypeSongs || [];

    var LANES = 4;
    var VISIBLE_ROWS = 4;
    var LIVES = 3;
    var BONUS_MS = 5000;
    var LAP_SPEED = [1, 1.15, 1.3, 1.5, 1.7, 1.9]; // laps 1-3 stars, 4-6 crowns
    var STORE_KEY = 'usertypo_mg_tile_type';
    var MUTE_KEY = 'usertypo_mg_muted';
    var FALLBACK_WORDS = ['the', 'and', 'you', 'that', 'what', 'this', 'for', 'have', 'your', 'state',
        'year', 'use', 'may', 'such', 'most', 'also', 'many', 'own', 'each', 'high', 'world', 'hand'];

    function $(id) { return document.getElementById(id); }

    var screens = { songs: $('tt-songs'), game: $('tt-game'), stats: $('tt-stats') };
    var songListEl = $('tt-song-list');
    var field = $('tt-field');
    var canvas = $('tt-canvas');
    var ctx = canvas.getContext('2d', { alpha: true });
    var bannerEl = $('tt-banner');
    var hintEl = $('tt-hint');
    var pauseEl = $('tt-pause');
    var trackEl = $('tt-tape-track');
    var tapeEl = trackEl.parentNode;
    var livesEl = $('tt-lives');
    var scoreEl = $('tt-score');
    var hudAwardsEl = $('tt-hud-awards');
    var progressEl = $('tt-progress');
    var muteBtn = $('tt-mute');

    // ── Colors ──
    function hexRgb(hex) {
        var h = String(hex || '#ffffff').replace('#', '');
        return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    function mix(a, b, t) {
        var x = hexRgb(a);
        var y = hexRgb(b);
        return 'rgb(' + Math.round(x[0] + (y[0] - x[0]) * t) + ',' +
            Math.round(x[1] + (y[1] - x[1]) * t) + ',' + Math.round(x[2] + (y[2] - x[2]) * t) + ')';
    }
    function rgba(hex, a) {
        var c = hexRgb(hex);
        return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
    }

    var accent = theme.accentPrimary || '#ffffff';
    var errorColor = theme.error || '#ff4444';
    var C = {
        tile: accent,
        tileHi: mix(accent, '#ffffff', 0.35),
        tileLo: mix(accent, '#000000', 0.3),
        letter: theme.onPrimary || '#000000',
        err: errorColor,
        errHi: mix(errorColor, '#ffffff', 0.3),
        errLo: mix(errorColor, '#000000', 0.3),
        lane: rgba(theme.textPrimary || '#cccccc', 0.07),
        base: rgba(accent, 0.25),
    };
    var fontName = String(theme.font || 'JetBrains Mono').replace(/'/g, '');

    // ── Pixel icons (stars, crowns, hearts) ──
    var BITMAPS = {
        star: [
            '....#....',
            '...###...',
            '...###...',
            '#########',
            '.#######.',
            '..#####..',
            '..#####..',
            '.###.###.',
            '.##...##.',
        ],
        crown: [
            '#...#...#',
            '#..###..#',
            '##.###.##',
            '#########',
            '#########',
            '.........',
            '#########',
        ],
        heart: [
            '.##.##.',
            '#######',
            '#######',
            '.#####.',
            '..###..',
            '...#...',
        ],
    };
    var iconCache = {};
    function iconUrl(name, color) {
        var key = name + color;
        if (iconCache[key]) return iconCache[key];
        var rows = BITMAPS[name];
        var c = document.createElement('canvas');
        c.width = rows[0].length;
        c.height = rows.length;
        var g = c.getContext('2d');
        g.fillStyle = color;
        rows.forEach(function (row, y) {
            for (var x = 0; x < row.length; x++) if (row[x] === '#') g.fillRect(x, y, 1, 1);
        });
        iconCache[key] = c.toDataURL();
        return iconCache[key];
    }
    function iconHtml(name, scale, off, color) {
        var rows = BITMAPS[name];
        return '<img class="mg-pixel' + (off ? ' is-off' : '') + '" alt="" src="' +
            iconUrl(name, color || accent) + '" width="' + rows[0].length * scale +
            '" height="' + rows.length * scale + '">';
    }
    function awardsHtml(count, scale) {
        var html = '';
        for (var i = 0; i < 6; i++) html += iconHtml(i < 3 ? 'star' : 'crown', scale, i >= count);
        return html;
    }

    // ── Sound: a small piano-like synth (no audio files) ──
    var muted = localStorage.getItem(MUTE_KEY) === '1';
    var audio = null;
    var master = null;
    function ensureAudio() {
        if (audio) {
            if (audio.state === 'suspended') audio.resume();
            return;
        }
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        audio = new AC();
        master = audio.createGain();
        master.gain.value = muted ? 0 : 0.3;
        master.connect(audio.destination);
    }
    var PARTIALS = [[1, 0.6, 'triangle'], [2, 0.2, 'sine'], [3, 0.07, 'sine'], [0.5, 0.12, 'sine']];
    function playNote(midi, seconds) {
        if (!audio || muted) return;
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
        if (!audio || muted) return;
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
    function syncMute() {
        muteBtn.textContent = muted ? 'Sound off' : 'Sound on';
        muteBtn.setAttribute('aria-pressed', muted ? 'true' : 'false');
        if (master) master.gain.value = muted ? 0 : 0.3;
    }
    muteBtn.addEventListener('click', function () {
        muted = !muted;
        try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch (e) { /* ignore */ }
        syncMute();
        muteBtn.blur();
    });
    syncMute();

    // ── Songs ──
    var NOTE_BASE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
    function parseSong(song) {
        if (song.parsed) return song.parsed;
        song.parsed = song.notes.trim().split(/\s+/).map(function (tok) {
            var m = /^([A-G])(#|b)?(\d)(?::(\d+(?:\.\d+)?))?$/.exec(tok);
            if (!m) throw new Error('[tile-type] bad note ' + tok + ' in ' + song.id);
            var midi = (Number(m[3]) + 1) * 12 + NOTE_BASE[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
            return { midi: midi, len: m[4] ? Number(m[4]) : 1 };
        });
        return song.parsed;
    }

    // ── Words ──
    var words = null;
    var wordsReady = fetch('/lang/english.json')
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (list) {
            words = Array.isArray(list) ? list.filter(function (w) { return /^[a-z]+$/.test(w); }) : null;
            if (!words || words.length < 10) words = FALLBACK_WORDS;
        })
        .catch(function () { words = FALLBACK_WORDS; });

    // ── Bests ──
    function loadBests() {
        try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch (e) { return {}; }
    }
    function saveBest(songId, score, awards) {
        var all = loadBests();
        var prev = all[songId] || { score: 0, awards: 0 };
        var isNew = score > prev.score;
        all[songId] = { score: Math.max(prev.score, score), awards: Math.max(prev.awards || 0, awards) };
        try { localStorage.setItem(STORE_KEY, JSON.stringify(all)); } catch (e) { /* ignore */ }
        return { isNew: isNew && prev.score > 0, prev: prev.score };
    }

    function esc(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    // ── Screens ──
    var screen = 'songs';
    function show(name) {
        screen = name;
        Object.keys(screens).forEach(function (k) { screens[k].hidden = k !== name; });
        if (name !== 'game') stopLoop();
    }

    function renderSongList() {
        var bests = loadBests();
        songListEl.innerHTML = SONGS.map(function (song, i) {
            var best = bests[song.id];
            var dots = '';
            for (var d = 1; d <= 3; d++) dots += '<i class="' + (d <= song.level ? 'is-on' : '') + '"></i>';
            return '<button type="button" class="tt-song" data-index="' + i + '">' +
                '<span><div class="tt-song-name">' + esc(song.name) + '</div>' +
                '<div class="tt-song-by">' + esc(song.by) + '</div></span>' +
                '<span class="tt-song-level" title="Difficulty">' + dots + '</span>' +
                '<span class="tt-song-best">' +
                    '<span class="tt-awards">' + awardsHtml(best ? best.awards : 0, 2) + '</span>' +
                    '<span>' + (best ? best.score : '—') + '</span>' +
                '</span>' +
            '</button>';
        }).join('');
    }
    songListEl.addEventListener('click', function (e) {
        var btn = e.target.closest('.tt-song');
        if (btn) startSong(SONGS[Number(btn.dataset.index)]);
    });

    // ── Game state ──
    var song = null;
    var state = 'idle';     // ready | run | bonus | paused | over | done
    var pausedFrom = null;
    var chars = [];         // tape: { ch, el, st: pending|ready|done|missed }
    var cur = 0;            // next char to type
    var nextCi = 0;         // next char to give to a new tile
    var pruned = 0;         // chars before this have no element any more
    var lastWord = '';
    var tiles = [];         // { ci, lane, row, len, lap, midi, dur, st, t, shake, last }
    var next = 0;           // index of the next tile to type
    var readyPtr = 0;       // tiles before this index are in view (letters enabled)
    var genRow = 0;
    var scroll = 0;         // rows scrolled
    var lapTileCount = {};
    var lapResolved = {};
    var bonus = null;
    var awards = 0;
    var lives = LIVES;
    var score = 0;
    var correct = 0;
    var wrongKeys = 0;
    var missed = 0;
    var streak = 0;
    var bestStreak = 0;
    var elapsed = 0;        // seconds of play
    var secPerUnit = 0.3;

    // ── Tape ──
    function addChar(ch) {
        var el = document.createElement('span');
        el.textContent = ch;
        el.className = 'is-pending';
        trackEl.appendChild(el);
        chars.push({ ch: ch, el: el, st: 'pending' });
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
        c.el.className = 'is-' + c.st + (i === cur ? ' is-current' : '');
    }
    function setChar(i, st) {
        if (!chars[i]) return;
        chars[i].st = st;
        paintChar(i);
    }
    function moveCaret(to) {
        var from = cur;
        cur = to;
        paintChar(from);
        paintChar(cur);
        centerTape();
    }
    function centerTape(instant) {
        // Drop old letters so the tape never grows without bound.
        if (cur - pruned > 120) {
            while (pruned < cur - 60) {
                if (chars[pruned].el) chars[pruned].el.remove();
                chars[pruned].el = null;
                pruned++;
            }
            instant = true;
        }
        var c = chars[cur];
        if (!c || !c.el) return;
        var x = c.el.offsetLeft + c.el.offsetWidth / 2;
        if (instant) trackEl.style.transition = 'none';
        trackEl.style.transform = 'translate3d(' + Math.round(tapeEl.clientWidth / 2 - x) + 'px,-50%,0)';
        if (instant) {
            void trackEl.offsetWidth;
            trackEl.style.transition = '';
        }
    }
    function flashWrong(i) {
        var c = chars[i];
        if (!c || !c.el) return;
        c.el.classList.add('is-wrong');
        setTimeout(function () { paintChar(i); }, 220);
    }

    // ── Tiles ──
    function rowsFor(len) {
        // Long notes get taller tiles, capped so the field never fills with one.
        return Math.min(2, 1 + (len - 1) * 0.5);
    }
    function genLap(lap) {
        var notes = parseSong(song);
        var lastLane = tiles.length ? tiles[tiles.length - 1].lane : -1;
        lapTileCount[lap] = notes.length;
        lapResolved[lap] = 0;
        for (var i = 0; i < notes.length; i++) {
            var lane;
            do { lane = (Math.random() * LANES) | 0; } while (lane === lastLane);
            lastLane = lane;
            var len = rowsFor(notes[i].len);
            tiles.push({
                ci: takeChar(), lane: lane, row: genRow, len: len, lap: lap,
                midi: notes[i].midi, dur: notes[i].len, st: 'live', t: 0, shake: 0,
                last: i === notes.length - 1,
            });
            genRow += len;
        }
    }
    function currentLap() {
        var t = tiles[Math.min(next, tiles.length - 1)];
        return t ? t.lap : 1;
    }
    function rate() {
        return song.speed * LAP_SPEED[Math.min(LAP_SPEED.length, currentLap()) - 1];
    }
    function checkReady() {
        while (readyPtr < tiles.length && tiles[readyPtr].row - scroll < VISIBLE_ROWS) {
            var ci = tiles[readyPtr].ci;
            if (chars[ci].st === 'pending') setChar(ci, 'ready');
            readyPtr++;
        }
    }
    function checkMiss(now) {
        var t = tiles[next];
        while (t && state === 'run' && t.row + Math.min(t.len, 1) * 0.6 - scroll < 0) {
            missTile(t, now);
            t = tiles[next];
        }
    }

    function resolve(t, hit, now) {
        t.st = hit ? 'hit' : 'missed';
        t.t = now;
        setChar(t.ci, hit ? 'done' : 'missed');
        next++;
        moveCaret(t.ci + 1);
        lapResolved[t.lap]++;
        renderProgress();
        if (t.last && state === 'run') lapDone(t.lap);
    }
    function hitTile(t, now) {
        score++;
        correct++;
        streak++;
        if (streak > bestStreak) bestStreak = streak;
        playNote(t.midi, t.dur * secPerUnit / LAP_SPEED[t.lap - 1]);
        scoreEl.textContent = String(score);
        resolve(t, true, now);
    }
    function loseLife(now) {
        lives--;
        streak = 0;
        playThud();
        renderLives();
        return lives <= 0;
    }
    function missTile(t, now) {
        missed++;
        if (loseLife(now)) {
            t.st = 'dead';
            t.t = now;
            setChar(t.ci, 'missed');
            gameOver();
            return;
        }
        resolve(t, false, now);
    }
    function wrongKey(t, now) {
        wrongKeys++;
        t.shake = now;
        flashWrong(t.ci);
        if (loseLife(now)) {
            t.st = 'dead';
            t.t = now;
            gameOver();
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
            banner(iconHtml(crown ? 'crown' : 'star', 3) + '<span>' + (crown ? 'Crown ' + (lap - 3) : 'Star ' + lap) +
                ' · faster!</span>');
        }
    }

    // ── Bonus round: the field fills with tiles; type as fast as you can ──
    function bonusRow() {
        var row = [];
        for (var lane = 0; lane < LANES; lane++) {
            var ci = takeChar();
            setChar(ci, 'ready');
            row.push({ ci: ci, lane: lane, st: 'live', t: 0, shake: 0 });
        }
        return row;
    }
    function startBonus() {
        state = 'bonus';
        bonus = { end: performance.now() + BONUS_MS, rows: [], note: 0, drop: 0, shown: -1, count: 0 };
        for (var r = 0; r < VISIBLE_ROWS; r++) bonus.rows.push(bonusRow());
        moveCaret(cur);
        // Short banner; the bar above the field drains as the bonus timer.
        banner(iconHtml('star', 3) + iconHtml('star', 3) + iconHtml('star', 3) + '<span>Bonus! Type fast</span>');
    }
    function bonusKey(k, now) {
        var row = bonus.rows[0];
        var t = null;
        for (var i = 0; i < row.length; i++) if (row[i].st === 'live') { t = row[i]; break; }
        if (!t) return;
        if (k !== chars[t.ci].ch) {
            t.shake = now;
            flashWrong(t.ci);
            return; // no lives lost in the bonus round
        }
        t.st = 'hit';
        t.t = now;
        score++;
        correct++;
        bonus.count++;
        scoreEl.textContent = String(score);
        var notes = parseSong(song);
        playNote(notes[bonus.note++ % notes.length].midi, 0.15);
        setChar(t.ci, 'done');
        moveCaret(t.ci + 1);
        if (t.lane === LANES - 1) {
            bonus.rows.shift();
            bonus.rows.push(bonusRow());
            bonus.drop = now;
        }
    }
    function updateBonus(now) {
        var left = Math.max(0, bonus.end - now);
        var segs = Math.ceil(left / BONUS_MS * PROGRESS_SEGMENTS);
        if (segs !== bonus.shown) {
            bonus.shown = segs;
            var bar = progressEl.children;
            for (var i = 0; i < bar.length; i++) bar[i].className = i < segs ? 'is-on' : '';
        }
        if (left <= 0) endBonus();
    }
    function endBonus() {
        // Letters handed to bonus tiles that were not typed go back to waiting.
        for (var i = cur; i < nextCi; i++) setChar(i, 'pending');
        nextCi = cur;
        bonus = null;
        genRow = Math.max(genRow, scroll + VISIBLE_ROWS);
        next = tiles.length;
        readyPtr = tiles.length;
        genLap(4);
        genLap(5);
        genLap(6);
        state = 'run';
        moveCaret(cur);
        renderProgress();
        banner(iconHtml('crown', 3) + '<span>Now for crowns</span>');
    }

    // ── Pause / end ──
    function pause() {
        if (state !== 'run' && state !== 'bonus' && state !== 'ready') return;
        pausedFrom = state;
        if (bonus) bonus.left = bonus.end - performance.now();
        state = 'paused';
        pauseEl.hidden = false;
    }
    function resume() {
        if (state !== 'paused') return;
        state = pausedFrom;
        if (bonus) bonus.end = performance.now() + bonus.left;
        pauseEl.hidden = true;
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        lastFrame = performance.now();
    }
    function gameOver() {
        state = 'over';
        setTimeout(function () { showStats(false); }, 1100);
    }
    function finish() {
        state = 'done';
        setTimeout(function () { showStats(true); }, 900);
    }
    $('tt-resume').addEventListener('click', resume);
    $('tt-quit').addEventListener('click', openSongs);
    document.addEventListener('visibilitychange', function () {
        if (document.hidden) pause();
    });

    // ── HUD ──
    function renderLives() {
        var html = '';
        for (var i = 0; i < LIVES; i++) {
            html += '<img class="mg-pixel' + (i >= lives ? ' is-lost' : '') + '" alt="" src="' +
                iconUrl('heart', errorColor) + '" width="21" height="18">';
        }
        livesEl.innerHTML = html;
        livesEl.setAttribute('aria-label', lives + ' of ' + LIVES + ' lives');
    }
    function renderAwards() {
        hudAwardsEl.innerHTML = awardsHtml(awards, 3);
    }
    var PROGRESS_SEGMENTS = 24;
    for (var s = 0; s < PROGRESS_SEGMENTS; s++) progressEl.appendChild(document.createElement('i'));
    function renderProgress() {
        var lap = bonus ? 3 : currentLap();
        var total = lapTileCount[lap] || 1;
        var done = Math.round((lapResolved[lap] || 0) / total * PROGRESS_SEGMENTS);
        if (bonus) return; // the bonus timer owns the bar
        var segs = progressEl.children;
        for (var i = 0; i < segs.length; i++) segs[i].className = i < done ? 'is-on' : '';
    }
    var bannerTimer = null;
    function banner(html, sticky) {
        clearTimeout(bannerTimer);
        bannerEl.innerHTML = html;
        bannerEl.className = 'tt-banner';
        void bannerEl.offsetWidth;
        bannerEl.className = 'tt-banner ' + (sticky ? 'is-sticky' : 'is-on');
        if (!sticky) bannerTimer = setTimeout(function () { bannerEl.className = 'tt-banner'; }, 1500);
    }

    // ── Start ──
    function startSong(s) {
        wordsReady.then(function () {
            song = s;
            parseSong(song);
            secPerUnit = 1 / song.speed;
            chars = [];
            trackEl.textContent = '';
            cur = 0; nextCi = 0; pruned = 0; lastWord = '';
            tiles = []; next = 0; readyPtr = 0; genRow = 0; scroll = 0;
            lapTileCount = {}; lapResolved = {};
            bonus = null; awards = 0; lives = LIVES; score = 0; correct = 0;
            wrongKeys = 0; missed = 0; streak = 0; bestStreak = 0; elapsed = 0;
            genLap(1);
            genLap(2);
            genLap(3);
            state = 'ready';
            pauseEl.hidden = true;
            hintEl.hidden = false;
            bannerEl.className = 'tt-banner';
            scoreEl.textContent = '0';
            renderLives();
            renderAwards();
            renderProgress();
            show('game');
            if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
            resize();
            checkReady();
            moveCaret(0);
            centerTape(true);
            startLoop();
        });
    }
    function openSongs() {
        state = 'idle';
        bonus = null;
        renderSongList();
        show('songs');
    }

    // ── Results ──
    function showStats(complete) {
        if (screen !== 'game') return;
        var mins = Math.max(elapsed, 1) / 60;
        var wpm = Math.round(correct / 5 / mins);
        var attempts = correct + wrongKeys + missed;
        var acc = attempts ? Math.round(correct / attempts * 1000) / 10 : 0;
        var secs = Math.round(elapsed);
        var time = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
        var best = saveBest(song.id, score, awards);
        var bestText = best.isNew ? 'New best! Previous ' + best.prev
            : best.prev && best.prev >= score ? 'Best ' + best.prev : '';
        var stat = function (v, label) { return '<div class="tt-stat"><b>' + esc(v) + '</b><span>' + label + '</span></div>'; };
        screens.stats.innerHTML =
            '<div class="tt-stats-card">' +
                '<div class="tt-stats-kicker' + (complete ? '' : ' is-fail') + '">' +
                    (complete ? 'Song complete' : 'Out of lives') + '</div>' +
                '<div class="tt-stats-song">' + esc(song.name) + '</div>' +
                '<div class="tt-stats-score">' + score + '</div>' +
                '<div class="tt-stats-best' + (best.isNew ? ' is-new' : '') + '">' + esc(bestText) + '</div>' +
                '<div class="tt-awards" aria-label="' + awards + ' of 6 stars and crowns">' + awardsHtml(awards, 4) + '</div>' +
                '<div class="tt-stats-grid">' +
                    stat(wpm, 'WPM') + stat(acc + '%', 'Accuracy') + stat(time, 'Time') +
                    stat(correct, 'Tiles') + stat(bestStreak, 'Best streak') + stat(wrongKeys + missed, 'Mistakes') +
                '</div>' +
                '<div class="tt-stats-actions">' +
                    '<button type="button" class="mg-btn is-primary" data-act="retry">Play again <kbd>Enter</kbd></button>' +
                    '<button type="button" class="mg-btn" data-act="songs">Songs <kbd>Esc</kbd></button>' +
                '</div>' +
            '</div>';
        show('stats');
    }
    screens.stats.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-act]');
        if (!btn) return;
        if (btn.dataset.act === 'retry') startSong(song);
        else openSongs();
    });

    // ── Input ──
    window.addEventListener('keydown', function (e) {
        if (screen === 'stats') {
            if (e.key === 'Enter') { e.preventDefault(); startSong(song); }
            else if (e.key === 'Escape') { e.preventDefault(); openSongs(); }
            return;
        }
        if (screen !== 'game') return;
        if (e.key === 'Escape') {
            e.preventDefault();
            if (state === 'paused') resume(); else pause();
            return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
        e.preventDefault();
        if (state !== 'ready' && state !== 'run' && state !== 'bonus') return;
        ensureAudio();
        var k = e.key.toLowerCase();
        var now = performance.now();
        if (state === 'bonus') { bonusKey(k, now); return; }
        var t = tiles[next];
        if (!t || t.row - scroll >= VISIBLE_ROWS) return; // its tile is not in view yet
        if (k === chars[t.ci].ch) {
            if (state === 'ready') {
                state = 'run';
                hintEl.hidden = true;
            }
            hitTile(t, now);
        } else if (state === 'run') {
            wrongKey(t, now);
        }
    });

    // ── Canvas ──
    var W = 0, H = 0, laneW = 0, rowH = 0, P = 2, dpr = 1;
    function resize() {
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        W = Math.max(1, Math.round(field.clientWidth * dpr));
        H = Math.max(1, Math.round(field.clientHeight * dpr));
        canvas.width = W;
        canvas.height = H;
        laneW = W / LANES;
        rowH = H / VISIBLE_ROWS;
        P = Math.max(2, Math.round(laneW / 22));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '700 ' + Math.round(Math.min(laneW, rowH) * 0.42) + "px '" + fontName + "', monospace";
        if (screen === 'game') centerTape(true);
    }
    if (window.ResizeObserver) new ResizeObserver(resize).observe(field);
    else window.addEventListener('resize', resize);
    if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(function () { if (screen === 'game') { resize(); } });
    }

    function drawTile(x, y, w, h, body, hi, lo) {
        x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
        ctx.fillStyle = body;
        ctx.fillRect(x + P, y, w - 2 * P, h);           // pixel-cut corners
        ctx.fillRect(x, y + P, w, h - 2 * P);
        ctx.fillStyle = hi;
        ctx.fillRect(x + P, y + P, w - 3 * P, P);        // top light edge
        ctx.fillRect(x + P, y + 2 * P, P, h - 4 * P);
        ctx.fillStyle = lo;
        ctx.fillRect(x + 2 * P, y + h - 2 * P, w - 3 * P, P); // bottom shadow edge
        ctx.fillRect(x + w - 2 * P, y + 2 * P, P, h - 4 * P);
    }
    function drawLetter(ch, cx, cy) {
        ctx.fillStyle = C.letter;
        if (ch === ' ') {
            var bw = Math.round(laneW * 0.34);
            var bh = P * 3;
            var bx = Math.round(cx - bw / 2);
            var by = Math.round(cy + bh / 2);
            ctx.fillRect(bx, by, bw, P);
            ctx.fillRect(bx, by - bh + P, P, bh);
            ctx.fillRect(bx + bw - P, by - bh + P, P, bh);
            return;
        }
        ctx.fillText(ch, Math.round(cx), Math.round(cy + P / 2));
    }
    function shakeX(t, now) {
        var a = now - t.shake;
        return t.shake && a < 240 ? Math.sin(a / 18) * P * 1.5 * (1 - a / 240) : 0;
    }
    function drawOne(t, x, y, w, h, now) {
        var dx = shakeX(t, now);
        if (t.st === 'live') {
            drawTile(x + dx, y, w, h, C.tile, C.tileHi, C.tileLo);
            drawLetter(chars[t.ci].ch, x + dx + w / 2, y + h / 2);
        } else if (t.st === 'hit') {
            var a = 1 - (now - t.t) / 240;
            if (a <= 0) return;
            ctx.globalAlpha = a * 0.4;
            var grow = (1 - a) * P * 2;
            drawTile(x - grow, y - grow, w + grow * 2, h + grow * 2, C.tile, C.tile, C.tile);
            ctx.globalAlpha = 1;
        } else if (t.st === 'missed') {
            var m = 1 - (now - t.t) / 600;
            if (m <= 0) return;
            ctx.globalAlpha = m;
            drawTile(x, y, w, h, C.err, C.errHi, C.errLo);
            ctx.globalAlpha = 1;
        } else if (t.st === 'dead') {
            ctx.globalAlpha = 0.55 + 0.45 * Math.abs(Math.sin((now - t.t) / 120));
            drawTile(x + dx, y, w, h, C.err, C.errHi, C.errLo);
            drawLetter(chars[t.ci].ch, x + dx + w / 2, y + h / 2);
            ctx.globalAlpha = 1;
        }
    }
    function draw(now) {
        ctx.clearRect(0, 0, W, H);
        // Lane guides and the line the tiles must not cross. No fill: the
        // site background shows through.
        ctx.fillStyle = C.lane;
        var lw = Math.max(1, Math.round(P / 2));
        for (var l = 1; l < LANES; l++) ctx.fillRect(Math.round(l * laneW - lw / 2), 0, lw, H);
        ctx.fillStyle = C.base;
        for (var bx = 0; bx < W; bx += P * 4) ctx.fillRect(bx, H - P, P * 2, P);

        if (bonus) {
            var since = now - bonus.drop;
            var drop = since < 140 ? (1 - since / 140) : 0;
            for (var r = 0; r < bonus.rows.length; r++) {
                var row = bonus.rows[r];
                var y = H - (r + 1 + drop) * rowH;
                for (var i = 0; i < row.length; i++) {
                    drawOne(row[i], row[i].lane * laneW + P, y + P, laneW - 2 * P, rowH - 2 * P, now);
                }
            }
            return;
        }
        for (var k = Math.max(0, next - 8); k < tiles.length; k++) {
            var t = tiles[k];
            var bottom = t.row - scroll;
            if (bottom >= VISIBLE_ROWS) break;
            var top = bottom + t.len;
            if (top < -1) continue;
            drawOne(t, t.lane * laneW + P, H - top * rowH + P, laneW - 2 * P, t.len * rowH - 2 * P, now);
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
            scroll += rate() * dt;
            elapsed += dt;
            checkReady();
            checkMiss(now);
        } else if (state === 'bonus') {
            elapsed += dt;
            updateBonus(now);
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

    renderSongList();
    show('songs');
})();
