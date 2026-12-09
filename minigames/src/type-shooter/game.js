/**
 * Type Shooter (solo): shapes fly in from the far end toward the cannon at
 * the bottom. Each carries a word; typing it fires the cannon and blasts it.
 * Loaded by the router only on /minigames/type-shooter (ensureRouteScripts);
 * pages/minigames/type-shooter.html calls mount() / unmount().
 *
 *   triangle  3-4 letters  3 coins
 *   diamond   5-6 letters  5 coins
 *   spiky orb 7+ letters   8 coins
 *
 * The first letter typed locks onto the nearest shape whose word starts with
 * it (shapes on screen never share a first letter). Backspace steps back.
 * A shape that gets past the cannon costs a heart: the field resets (shapes
 * pushed back to the far end) and waits until the player types again.
 * Every few blasts the level goes up: shapes come faster and more often.
 *
 * Rendering: shapes, cannon, shots and blasts are drawn on a low-resolution
 * canvas scaled up with crisp pixels; words go on a full-resolution canvas on
 * top so they stay readable. Sprites are rasterised once per size and cached.
 * One requestAnimationFrame loop, no per-frame allocations in the hot path.
 */
(function () {
    'use strict';

    if (window.usertypoTypeShooter) return;

    var GAME_ID = 'type-shooter';
    var STORE_KEY = 'usertypo_mg_type_shooter';
    var LIVES = 3;
    var KINDS = ['tri', 'dia', 'orb'];
    var KIND = {
        tri: { coins: 3, min: 3, max: 4, label: 'Triangle' },
        dia: { coins: 5, min: 5, max: 6, label: 'Diamond' },
        orb: { coins: 8, min: 7, max: 12, label: 'Spiky orb' },
    };
    var KILLS_PER_LEVEL = 8;
    var DEPTH = 6;          // perspective: a shape at the cannon is 7x its size at the far end
    var NEAR_SIZE = 0.2;    // shape height at the cannon line, as a share of the field height
    var RESET_MS = 650;     // shapes sliding back after a lost heart
    var SHOT_MS = 140;      // bullet flight time
    var PARTICLES = 420;
    var FALLBACK_WORDS = ['cat', 'sun', 'tree', 'blue', 'light', 'stone', 'garden', 'planet', 'rocket',
        'thunder', 'mountain', 'keyboard', 'shadow', 'river', 'dream', 'quick', 'brave', 'castle', 'silver'];

    function levelParams(level) {
        var l = level - 1;
        return {
            travel: Math.max(4.2, 13 * Math.pow(0.9, l)),   // s from the far end to the cannon (short word)
            spawn: Math.max(0.85, 3.0 * Math.pow(0.9, l)),  // s between new shapes
            maxAlive: Math.min(9, 3 + l),
            mix: l === 0 ? [0.75, 0.25, 0] : l === 1 ? [0.6, 0.3, 0.1] : l < 5 ? [0.45, 0.35, 0.2] : [0.35, 0.38, 0.27],
        };
    }

    // ── Words (the home page's default list), bucketed by shape ──
    var buckets = null;
    var wordsReady = null;
    function loadWords() {
        if (!wordsReady) {
            wordsReady = fetch('/lang/english_1k.json')
                .then(function (r) { return r.ok ? r.json() : null; })
                .catch(function () { return null; })
                .then(function (list) {
                    var words = Array.isArray(list) ? list.filter(function (w) { return /^[a-z]+$/.test(w); }) : [];
                    buckets = { tri: [], dia: [], orb: [] };
                    var add = function (w) {
                        for (var i = 0; i < KINDS.length; i++) {
                            var k = KIND[KINDS[i]];
                            if (w.length >= k.min && w.length <= k.max) buckets[KINDS[i]].push(w);
                        }
                    };
                    words.forEach(add);
                    if (buckets.tri.length < 10 || buckets.dia.length < 10 || buckets.orb.length < 10) FALLBACK_WORDS.forEach(add);
                });
        }
        return wordsReady;
    }

    // ── Colours from the live theme ──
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
    var T = {};             // theme colours
    var PAL = {};           // per-kind palettes: [base, light, dark, highlight]
    function readTheme() {
        var cs = getComputedStyle(document.documentElement);
        T.primary = parseColor(cs.getPropertyValue('--theme-primary'), '#ffffff');
        T.error = parseColor(cs.getPropertyValue('--theme-error'), '#ff4444');
        T.text = parseColor(cs.getPropertyValue('--theme-text'), '#cccccc');
        T.strong = parseColor(cs.getPropertyValue('--theme-fg-strong'), '#ffffff');
        T.muted = parseColor(cs.getPropertyValue('--theme-text-muted'), '#94a3b8');
        T.bg = parseColor(cs.getPropertyValue('--theme-bg'), '#111111');
        var pal = function (base) { return [base, mix(base, WHITE, 0.35), mix(base, BLACK, 0.45), mix(base, WHITE, 0.75)]; };
        PAL.tri = pal(T.primary);
        PAL.dia = pal(mix(T.primary, WHITE, 0.45));
        PAL.orb = pal(T.error);
        PAL.cannon = pal(mix(T.primary, T.text, 0.35));
        PAL.tri.css = PAL.tri.map(function (c) { return css(c); });
        PAL.dia.css = PAL.dia.map(function (c) { return css(c); });
        PAL.orb.css = PAL.orb.map(function (c) { return css(c); });
        PAL.cannon.css = PAL.cannon.map(function (c) { return css(c); });
        T.primaryCss = css(T.primary);
        T.textCss = css(T.text);
        T.strongCss = css(T.strong);
        T.errorCss = css(T.error);
        T.outline = css(T.bg, 0.85);
        T.rail = css(T.text, 0.12);
        T.railDot = css(T.text, 0.28);
        spriteCache = {};
        cannonSprite = null;
    }

    // ── Pixel sprites, rasterised per size ──
    // Each pixel is classed: 0 empty, 1 base, 2 light, 3 dark (outline), 4 highlight.
    var spriteCache = {};
    function rasterise(w, h, inside, shade) {
        var grid = new Uint8Array(w * h);
        var x, y;
        for (y = 0; y < h; y++) for (x = 0; x < w; x++) if (inside(x + 0.5, y + 0.5)) grid[y * w + x] = 1;
        var out = new Uint8Array(w * h);
        for (y = 0; y < h; y++) {
            for (x = 0; x < w; x++) {
                var i = y * w + x;
                if (!grid[i]) continue;
                var edge = x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
                    !grid[i - 1] || !grid[i + 1] || !grid[i - w] || !grid[i + w];
                out[i] = edge ? 3 : shade(x + 0.5, y + 0.5);
            }
        }
        return out;
    }
    function paint(cls, w, h, pal) {
        var c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        var g = c.getContext('2d');
        var img = g.createImageData(w, h);
        for (var i = 0; i < cls.length; i++) {
            if (!cls[i]) continue;
            var col = cls[i] === 1 ? pal[0] : cls[i] === 2 ? pal[1] : cls[i] === 3 ? pal[2] : pal[3];
            img.data[i * 4] = col[0];
            img.data[i * 4 + 1] = col[1];
            img.data[i * 4 + 2] = col[2];
            img.data[i * 4 + 3] = 255;
        }
        g.putImageData(img, 0, 0);
        return c;
    }
    function buildSprite(kind, h) {
        var w, cls;
        if (kind === 'tri') {
            // Long triangle pointing at the player.
            w = Math.max(3, Math.round(h * 0.58));
            cls = rasterise(w, h, function (x, y) {
                return Math.abs(x - w / 2) <= (w / 2) * (1 - y / h) + 0.25;
            }, function (x, y) {
                if (y < Math.max(2, h * 0.12)) return 4;
                return x < w / 2 ? 2 : 1;
            });
        } else if (kind === 'dia') {
            // Long diamond: short top facet, long lower point.
            w = Math.max(3, Math.round(h * 0.56));
            var mid = h * 0.36;
            cls = rasterise(w, h, function (x, y) {
                var half = y < mid ? (w / 2) * (y / mid) : (w / 2) * (1 - (y - mid) / (h - mid));
                return Math.abs(x - w / 2) <= half + 0.25;
            }, function (x, y) {
                if (y < mid) return x < w / 2 ? 4 : 2;
                return x < w / 2 ? 2 : 1;
            });
        } else {
            // Spiky orb: a round core with eight spikes.
            w = h;
            var cx = w / 2, cy = h / 2;
            var core = h * 0.3;
            var tip = h * 0.5;
            var k = 8;
            var half = Math.PI / k * 0.55;
            cls = rasterise(w, h, function (x, y) {
                var dx = x - cx, dy = y - cy;
                var d = Math.sqrt(dx * dx + dy * dy);
                if (d <= core) return true;
                var a = Math.atan2(dy, dx) + Math.PI / 2;
                var step = Math.PI * 2 / k;
                var off = Math.abs(((a % step) + step) % step - step / 2);
                off = step / 2 - off; // distance to the nearest spike axis
                return off < half && d <= core + (tip - core) * (1 - off / half);
            }, function (x, y) {
                var dx = x - cx, dy = y - cy;
                var d = Math.sqrt(dx * dx + dy * dy);
                var hx = x - (cx - core * 0.35), hy = y - (cy - core * 0.35);
                if (hx * hx + hy * hy < core * core * 0.1) return 4;
                if (d < core * 0.75) return 2;
                return 1;
            });
        }
        return paint(cls, w, h, PAL[kind]);
    }
    function sprite(kind, h) {
        h = Math.max(3, Math.min(160, Math.round(h)));
        var key = kind + h;
        return spriteCache[key] || (spriteCache[key] = buildSprite(kind, h));
    }

    var HEART = [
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
    ];
    var heartUrl = null;
    function heartIcon() {
        if (heartUrl) return heartUrl;
        var c = document.createElement('canvas');
        c.width = HEART[0].length;
        c.height = HEART.length;
        var g = c.getContext('2d');
        HEART.forEach(function (row, y) {
            for (var x = 0; x < row.length; x++) {
                if (row[x] === '.') continue;
                g.fillStyle = row[x] === '+' ? css(mix(T.error, WHITE, 0.5)) : css(T.error);
                g.fillRect(x, y, 1, 1);
            }
        });
        heartUrl = c.toDataURL();
        return heartUrl;
    }
    function spriteImg(kind, h) {
        var s = sprite(kind, h);
        return '<img alt="" src="' + s.toDataURL() + '" width="' + s.width * 2 + '" height="' + s.height * 2 + '">';
    }
    function coinHtml(size) {
        var ci = window.usertypoCoinIcon;
        return ci && typeof ci.render === 'function' ? ci.render({ size: size }) : '';
    }

    // ── Sound: follows the site's click-sound switch (footer volume icon) ──
    var audio = null;
    var master = null;
    var noise = null;
    function soundscape() {
        var s = window.usertypo_settings;
        return (s && s.soundscape) || {};
    }
    function ensureAudio() {
        if (!soundscape().clickSounds) return false;
        if (!audio) {
            var AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return false;
            audio = new AC();
            master = audio.createGain();
            master.connect(audio.destination);
            noise = audio.createBuffer(1, audio.sampleRate * 0.6, audio.sampleRate);
            var d = noise.getChannelData(0);
            for (var i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        }
        if (audio.state === 'suspended') audio.resume();
        var vol = Number(soundscape().masterVolume);
        master.gain.value = 0.5 * (isFinite(vol) ? Math.max(0, Math.min(100, vol)) : 50) / 100;
        return true;
    }
    function tone(type, f0, f1, dur, gain) {
        if (!ensureAudio()) return;
        var t = audio.currentTime;
        var o = audio.createOscillator();
        var g = audio.createGain();
        o.type = type;
        o.frequency.setValueAtTime(f0, t);
        o.frequency.exponentialRampToValueAtTime(f1, t + dur);
        g.gain.setValueAtTime(gain, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(g);
        g.connect(master);
        o.start(t);
        o.stop(t + dur + 0.02);
    }
    function soundShot() { tone('square', 980, 180, 0.13, 0.09); }
    function soundKey() { tone('triangle', 1250, 1100, 0.035, 0.05); }
    function soundMiss() { tone('square', 140, 55, 0.22, 0.16); }
    function soundBlast(size) {
        if (!ensureAudio()) return;
        var t = audio.currentTime;
        var src = audio.createBufferSource();
        src.buffer = noise;
        var lp = audio.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(2600 + size * 600, t);
        lp.frequency.exponentialRampToValueAtTime(120, t + 0.45);
        var g = audio.createGain();
        g.gain.setValueAtTime(0.35, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
        src.connect(lp);
        lp.connect(g);
        g.connect(master);
        src.start(t);
        src.stop(t + 0.5);
        tone('sine', 160, 45, 0.3, 0.2);
    }

    // ── Bests ──
    function loadBest() {
        try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch (e) { return {}; }
    }
    function saveBest(kills, level) {
        var b = loadBest();
        var prev = b.kills || 0;
        b.kills = Math.max(prev, kills);
        b.level = Math.max(b.level || 0, level);
        try { localStorage.setItem(STORE_KEY, JSON.stringify(b)); } catch (e) { /* ignore */ }
        return { isNew: kills > prev && prev > 0, prev: prev };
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
    function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

    // ── Mounted page ──
    var el = null;
    var abort = null;
    var resizeObs = null;
    var timers = [];
    function later(fn, ms) {
        var id = setTimeout(fn, ms);
        timers.push(id);
        return id;
    }

    // ── Run state ──
    var view = 'intro';     // intro | game | stats
    var state = 'idle';     // run | reset | wait | paused | over | idle
    var pausedFrom = null;
    var shapes = [];        // { kind, word, typed, wx, z, speed, st: live|shot, err, spawnedAt }
    var target = null;
    var shots = [];         // { shape, sx, sy, t }
    var lives = LIVES;
    var level = 1;
    var kills = 0;
    var killsBy = { tri: 0, dia: 0, orb: 0 };
    var coins = 0;
    var correctKeys = 0;
    var wrongKeys = 0;
    var missed = 0;
    var wordsDone = 0;
    var playMs = 0;
    var spawnClock = 0;
    var resetStart = 0;
    var railPhase = 0;
    var runId = null;
    var claimed = true;
    var aim = 0;            // cannon angle (radians from straight up)
    var recoil = 0;
    var flashUntil = 0;
    var shakeUntil = 0;

    // particles: flat typed arrays (no allocation per blast)
    var pX = new Float32Array(PARTICLES), pY = new Float32Array(PARTICLES);
    var pVX = new Float32Array(PARTICLES), pVY = new Float32Array(PARTICLES);
    var pLife = new Float32Array(PARTICLES), pMax = new Float32Array(PARTICLES);
    var pSize = new Uint8Array(PARTICLES), pCol = new Array(PARTICLES);
    var pNext = 0;
    var rings = [];         // { x, y, r, max, life }

    // ── Geometry (low-res pixel space) ──
    var PX = 3, W = 0, H = 0, cssW = 0, cssH = 0, dpr = 1;
    var horizonY = 0, lineY = 0, cannonX = 0, cannonY = 0, nearH = 0;
    var pctx = null, wctx = null;
    var fontStack = 'monospace';
    var cannonSprite = null, cannonW = 0, cannonH = 0, barrelLen = 0, barrelW = 0;
    var P_FAR = 1 / (1 + DEPTH);
    function persp(z) { return 1 / (1 + DEPTH * Math.max(z, 0)); }
    function nearness(z) { return z >= 0 ? (persp(z) - P_FAR) / (1 - P_FAR) : 1; } // 0 far .. 1 at the cannon line
    function shapeY(z) {
        return z >= 0 ? horizonY + (lineY - horizonY) * nearness(z) : lineY + (-z) * (lineY - horizonY) * 3;
    }
    function shapeH(z) { return nearH * (z >= 0 ? persp(z) : 1); }
    function shapeX(s) {
        var n = nearness(s.z);
        var spread = s.z >= 0 ? 0.16 + 0.84 * n : 1 + (-s.z) * 1.5;
        return W / 2 + s.wx * (W * 0.44) * spread;
    }

    function resize() {
        if (!el) return;
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        cssW = Math.max(1, el.field.clientWidth);
        cssH = Math.max(1, el.field.clientHeight);
        PX = Math.max(2, Math.round(cssW / 420));
        W = Math.ceil(cssW / PX);
        H = Math.ceil(cssH / PX);
        el.pixels.width = W;
        el.pixels.height = H;
        el.pixels.style.width = W * PX + 'px';
        el.pixels.style.height = H * PX + 'px';
        el.words.width = Math.round(cssW * dpr);
        el.words.height = Math.round(cssH * dpr);
        el.words.style.width = cssW + 'px';
        el.words.style.height = cssH + 'px';
        pctx.imageSmoothingEnabled = false;
        horizonY = Math.round(H * 0.05);
        cannonW = clamp(Math.round(W * 0.075), 16, 44);
        cannonH = Math.round(cannonW * 0.55);
        cannonX = Math.round(W / 2);
        cannonY = H - 2;                // bottom of the cannon base
        lineY = H - cannonH - Math.round(H * 0.1);
        nearH = Math.max(10, Math.round(H * NEAR_SIZE));
        barrelLen = Math.round(cannonW * 0.7);
        barrelW = Math.max(3, Math.round(cannonW * 0.2));
        cannonSprite = null;
    }

    // Cannon base: a dome on a plinth.
    function buildCannon() {
        var w = cannonW, h = cannonH;
        var cls = rasterise(w, h, function (x, y) {
            if (y > h * 0.72) return true;                       // plinth
            var rx = w * 0.42, ry = h * 0.72;
            var dx = (x - w / 2) / rx, dy = (y - h * 0.72) / ry;
            return dx * dx + dy * dy <= 1;
        }, function (x, y) {
            if (y > h * 0.72) return 1;
            return x < w / 2 ? 4 : 2;
        });
        cannonSprite = paint(cls, w, h, PAL.cannon);
    }

    // ── Spawning ──
    function activeFirstLetters() {
        var used = {};
        for (var i = 0; i < shapes.length; i++) if (shapes[i].st === 'live') used[shapes[i].word[0]] = true;
        return used;
    }
    function pickKind(p) {
        var r = Math.random();
        if (r < p.mix[0]) return 'tri';
        if (r < p.mix[0] + p.mix[1]) return 'dia';
        return 'orb';
    }
    function pickWord(kind) {
        var list = buckets[kind];
        var used = activeFirstLetters();
        for (var tries = 0; tries < 40; tries++) {
            var w = list[(Math.random() * list.length) | 0];
            if (!used[w[0]]) return w;
        }
        return null; // every first letter is taken right now: skip this spawn
    }
    function spawn(now) {
        var p = levelParams(level);
        var kind = pickKind(p);
        var word = pickWord(kind);
        if (!word) return;
        // Keep away from shapes that spawned recently, so words do not overlap far away.
        var wx = 0;
        for (var tries = 0; tries < 12; tries++) {
            wx = Math.random() * 1.8 - 0.9;
            var ok = true;
            for (var i = 0; i < shapes.length; i++) {
                if (shapes[i].z > 0.7 && Math.abs(shapes[i].wx - wx) < 0.4) { ok = false; break; }
            }
            if (ok) break;
        }
        shapes.push({
            kind: kind, word: word, typed: 0, wx: wx, z: 1,
            speed: 1 / (p.travel * (0.85 + 0.05 * word.length)),
            st: 'live', err: 0, spawnedAt: now, z0: 1, z1: 1,
        });
    }

    // ── Typing ──
    function lockOn(k) {
        var best = null;
        for (var i = 0; i < shapes.length; i++) {
            var s = shapes[i];
            if (s.st === 'live' && s.word[0] === k && (!best || s.z < best.z)) best = s;
        }
        return best;
    }
    function onLetter(k, now) {
        if (target && target.st !== 'live') target = null;
        if (!target) {
            target = lockOn(k);
            if (!target) {
                wrongKeys++;
                shakeUntil = now + 160;
                return;
            }
            target.typed = 0;
        }
        if (target.word[target.typed] !== k) {
            wrongKeys++;
            target.err = now;
            return;
        }
        target.typed++;
        correctKeys++;
        if (target.typed >= target.word.length) fire(target, now);
        else soundKey();
    }
    function backspace() {
        if (!target) return;
        target.typed--;
        if (target.typed <= 0) {
            target.typed = 0;
            target = null;
        }
    }
    function fire(s, now) {
        s.st = 'shot';
        target = null;
        wordsDone++;
        shots.push({ shape: s, sx: muzzleX(), sy: muzzleY(), t: now });
        recoil = 1;
        flashUntil = now + 70;
        soundShot();
    }
    function muzzleX() { return cannonX + Math.sin(aim) * barrelLen * (1 - recoil * 0.25); }
    function muzzleY() { return cannonY - cannonH * 0.72 - Math.cos(aim) * barrelLen * (1 - recoil * 0.25); }

    function blast(s, now) {
        var x = shapeX(s), y = shapeY(s.z), h = shapeH(s.z);
        var pal = PAL[s.kind].css;
        var n = s.kind === 'orb' ? 46 : s.kind === 'dia' ? 36 : 28;
        var speed = 30 + h * 2.2;
        for (var i = 0; i < n; i++) {
            var a = Math.random() * Math.PI * 2;
            var v = speed * (0.35 + Math.random() * 0.75);
            var j = pNext;
            pNext = (pNext + 1) % PARTICLES;
            pX[j] = x + (Math.random() - 0.5) * h * 0.4;
            pY[j] = y + (Math.random() - 0.5) * h * 0.4;
            pVX[j] = Math.cos(a) * v;
            pVY[j] = Math.sin(a) * v;
            pMax[j] = pLife[j] = 0.35 + Math.random() * 0.45;
            pSize[j] = Math.random() < 0.25 ? 2 : 1;
            pCol[j] = i % 5 === 0 ? css(WHITE) : pal[i % 3 === 0 ? 1 : i % 3 === 1 ? 0 : 3];
        }
        rings.push({ x: x, y: y, r: h * 0.2, max: h * 1.1, life: 1 });
        kills++;
        killsBy[s.kind]++;
        coins += KIND[s.kind].coins;
        soundBlast(KINDS.indexOf(s.kind));
        var newLevel = 1 + Math.floor(kills / KILLS_PER_LEVEL);
        if (newLevel > level) {
            level = newLevel;
            banner('Level ' + level + ' · faster!');
        }
        renderHud();
    }

    // ── A shape got past: lose a heart, push everything back, wait ──
    function missShape(s, now) {
        lives--;
        missed++;
        soundMiss();
        shakeUntil = now + 300;
        removeShape(s);
        if (target === s) target = null;
        renderHud();
        if (lives <= 0) {
            gameOver();
            return;
        }
        // Shots in flight land at once.
        for (var i = 0; i < shots.length; i++) {
            blast(shots[i].shape, now);
            removeShape(shots[i].shape);
        }
        shots.length = 0;
        target = null;
        for (var k = 0; k < shapes.length; k++) {
            var sh = shapes[k];
            sh.typed = 0;
            sh.z0 = sh.z;
            sh.z1 = Math.max(sh.z, 0.72 + Math.random() * 0.28);
        }
        resetStart = now;
        state = 'reset';
        setHint('');
    }
    function removeShape(s) {
        var i = shapes.indexOf(s);
        if (i >= 0) shapes.splice(i, 1);
    }

    // ── Update ──
    function update(dt, now) {
        var i;
        if (state === 'run') {
            playMs += dt * 1000;
            var p = levelParams(level);
            spawnClock += dt;
            var alive = 0;
            for (i = 0; i < shapes.length; i++) if (shapes[i].st === 'live') alive++;
            if (spawnClock >= p.spawn && alive < p.maxAlive) {
                spawnClock = 0;
                spawn(now);
            }
            railPhase = (railPhase + dt / p.travel) % 1;
            for (i = shapes.length - 1; i >= 0; i--) {
                var s = shapes[i];
                s.z -= s.speed * dt;
                if (s.st === 'live' && shapeY(s.z) - shapeH(s.z) / 2 > H) {
                    missShape(s, now);
                    if (state !== 'run') break;
                }
            }
            for (i = shots.length - 1; i >= 0; i--) {
                if (now - shots[i].t >= SHOT_MS) {
                    blast(shots[i].shape, now);
                    removeShape(shots[i].shape);
                    shots.splice(i, 1);
                }
            }
        } else if (state === 'reset') {
            var t = Math.min(1, (now - resetStart) / RESET_MS);
            var e = 1 - Math.pow(1 - t, 3);
            for (i = 0; i < shapes.length; i++) shapes[i].z = shapes[i].z0 + (shapes[i].z1 - shapes[i].z0) * e;
            if (t >= 1) {
                state = 'wait';
                spawnClock = 0;
                setHint('Type to keep going', true);
            }
        }

        // Cannon follows the target (or the shape it just shot), else returns to centre.
        var aimAt = target || (shots.length ? shots[shots.length - 1].shape : null);
        var want = 0;
        if (aimAt && state !== 'reset' && state !== 'wait') {
            want = Math.atan2(shapeX(aimAt) - cannonX, (cannonY - cannonH * 0.72) - shapeY(aimAt.z));
            want = clamp(want, -1.25, 1.25);
        }
        aim += (want - aim) * Math.min(1, dt * 14);
        recoil = Math.max(0, recoil - dt * 6);

        for (i = 0; i < PARTICLES; i++) {
            if (pLife[i] <= 0) continue;
            pLife[i] -= dt;
            pX[i] += pVX[i] * dt;
            pY[i] += pVY[i] * dt;
            pVX[i] *= 1 - dt * 2.2;
            pVY[i] = pVY[i] * (1 - dt * 2.2) + 22 * dt;
        }
        for (i = rings.length - 1; i >= 0; i--) {
            rings[i].life -= dt * 3.2;
            rings[i].r += (rings[i].max - rings[i].r) * Math.min(1, dt * 9);
            if (rings[i].life <= 0) rings.splice(i, 1);
        }
    }

    // ── Draw ──
    function drawRails() {
        // Two faint rails from the far end to the bottom corners, with dots moving toward you.
        pctx.fillStyle = T.rail;
        var steps = 40;
        for (var side = -1; side <= 1; side += 2) {
            for (var i = 0; i <= steps; i++) {
                var z = 1 - i / steps;
                var y = shapeY(z);
                var x = W / 2 + side * (W * 0.47) * (0.16 + 0.84 * nearness(z));
                pctx.fillRect(Math.round(x), Math.round(y), 1, 1);
            }
            pctx.fillStyle = T.railDot;
            for (var d = 0; d < 6; d++) {
                var zz = 1 - ((d / 6 + railPhase) % 1);
                var yy = shapeY(zz);
                var xx = W / 2 + side * (W * 0.47) * (0.16 + 0.84 * nearness(zz));
                var sz = 1 + Math.round(nearness(zz) * 1.5);
                pctx.fillRect(Math.round(xx), Math.round(yy), sz, sz);
            }
            pctx.fillStyle = T.rail;
        }
    }
    function drawShape(s, now) {
        var h = shapeH(s.z);
        var spr = sprite(s.kind, h);
        var x = Math.round(shapeX(s) - spr.width / 2);
        var y = Math.round(shapeY(s.z) - spr.height / 2);
        pctx.drawImage(spr, x, y);
        if (s === target) {
            // Lock-on brackets.
            var pad = 2, len = Math.max(2, Math.round(spr.height * 0.18));
            var x0 = x - pad, y0 = y - pad, x1 = x + spr.width + pad - 1, y1 = y + spr.height + pad - 1;
            pctx.fillStyle = (now / 120 | 0) % 2 ? T.primaryCss : T.strongCss;
            pctx.fillRect(x0, y0, len, 1); pctx.fillRect(x0, y0, 1, len);
            pctx.fillRect(x1 - len + 1, y0, len, 1); pctx.fillRect(x1, y0, 1, len);
            pctx.fillRect(x0, y1, len, 1); pctx.fillRect(x0, y1 - len + 1, 1, len);
            pctx.fillRect(x1 - len + 1, y1, len, 1); pctx.fillRect(x1, y1 - len + 1, 1, len);
        }
    }
    function drawCannon(now) {
        if (!cannonSprite) buildCannon();
        var pivotX = cannonX, pivotY = cannonY - cannonH * 0.72;
        var len = barrelLen * (1 - recoil * 0.25);
        var sx = Math.sin(aim), cy = -Math.cos(aim);
        var pal = PAL.cannon.css;
        // Barrel: dark outline pass, then body, then a light stripe.
        var i, px, py;
        pctx.fillStyle = pal[2];
        for (i = 0; i <= len; i++) {
            px = Math.round(pivotX + sx * i - (barrelW + 2) / 2);
            py = Math.round(pivotY + cy * i - (barrelW + 2) / 2);
            pctx.fillRect(px, py, barrelW + 2, barrelW + 2);
        }
        pctx.fillStyle = pal[0];
        for (i = 0; i <= len; i++) {
            px = Math.round(pivotX + sx * i - barrelW / 2);
            py = Math.round(pivotY + cy * i - barrelW / 2);
            pctx.fillRect(px, py, barrelW, barrelW);
        }
        pctx.fillStyle = pal[3];
        for (i = 2; i <= len - 1; i++) {
            pctx.fillRect(Math.round(pivotX + sx * i - cy * 1 - 1), Math.round(pivotY + cy * i + sx * 1 - 1), 1, 1);
        }
        pctx.drawImage(cannonSprite, Math.round(cannonX - cannonW / 2), cannonY - cannonH);
        if (now < flashUntil) {
            var mx = Math.round(muzzleX()), my = Math.round(muzzleY());
            pctx.fillStyle = css(WHITE);
            pctx.fillRect(mx - 2, my - 2, 5, 5);
            pctx.fillStyle = T.primaryCss;
            pctx.fillRect(mx - 4, my, 9, 1);
            pctx.fillRect(mx, my - 4, 1, 9);
        }
    }
    function drawShots(now) {
        for (var i = 0; i < shots.length; i++) {
            var b = shots[i];
            var tx = shapeX(b.shape), ty = shapeY(b.shape.z);
            for (var tr = 3; tr >= 0; tr--) {
                var t = Math.max(0, Math.min(1, (now - b.t) / SHOT_MS - tr * 0.08));
                var x = b.sx + (tx - b.sx) * t, y = b.sy + (ty - b.sy) * t;
                pctx.globalAlpha = 1 - tr * 0.25;
                pctx.fillStyle = tr ? T.primaryCss : css(WHITE);
                pctx.fillRect(Math.round(x) - 1, Math.round(y) - 1, tr ? 2 : 3, tr ? 2 : 3);
            }
            pctx.globalAlpha = 1;
        }
    }
    function drawBlasts() {
        for (var i = 0; i < PARTICLES; i++) {
            if (pLife[i] <= 0) continue;
            pctx.globalAlpha = Math.min(1, pLife[i] / pMax[i] * 1.6);
            pctx.fillStyle = pCol[i];
            pctx.fillRect(Math.round(pX[i]), Math.round(pY[i]), pSize[i], pSize[i]);
        }
        pctx.fillStyle = css(WHITE);
        for (var r = 0; r < rings.length; r++) {
            var ring = rings[r];
            pctx.globalAlpha = Math.max(0, ring.life);
            var n = 18;
            for (var k = 0; k < n; k++) {
                var a = k / n * Math.PI * 2;
                pctx.fillRect(Math.round(ring.x + Math.cos(a) * ring.r), Math.round(ring.y + Math.sin(a) * ring.r), 1, 1);
            }
        }
        pctx.globalAlpha = 1;
    }
    function drawWords(now) {
        wctx.clearRect(0, 0, el.words.width, el.words.height);
        var scale = PX * dpr;
        for (var i = 0; i < shapes.length; i++) {
            var s = shapes[i];
            if (s.st !== 'live') continue;
            var n = nearness(s.z);
            var size = Math.round((11 + 8 * n) * dpr);
            wctx.font = '700 ' + size + 'px ' + fontStack;
            var x = shapeX(s) * scale;
            var y = (shapeY(s.z) + shapeH(s.z) / 2) * scale + 5 * dpr;
            var full = wctx.measureText(s.word).width;
            var done = s.word.slice(0, s.typed);
            var rest = s.word.slice(s.typed);
            var doneW = done ? wctx.measureText(done).width : 0;
            var left = Math.round(x - full / 2);
            var alpha = s === target ? 1 : 0.55 + 0.45 * n;
            wctx.globalAlpha = alpha;
            wctx.lineWidth = 3 * dpr;
            wctx.strokeStyle = T.outline;
            wctx.strokeText(s.word, left, y);
            if (done) {
                wctx.fillStyle = T.primaryCss;
                wctx.fillText(done, left, y);
            }
            wctx.fillStyle = s.err && now - s.err < 160 ? T.errorCss : s === target ? T.strongCss : T.textCss;
            wctx.fillText(rest, left + doneW, y);
        }
        wctx.globalAlpha = 1;
    }
    function draw(now) {
        pctx.clearRect(0, 0, W, H);
        var shake = now < shakeUntil ? Math.round((Math.random() - 0.5) * 3) : 0;
        pctx.save();
        pctx.translate(shake, 0);
        drawRails();
        // Far shapes first.
        shapes.sort(byDepth);
        for (var i = 0; i < shapes.length; i++) drawShape(shapes[i], now);
        drawShots(now);
        drawCannon(now);
        drawBlasts();
        pctx.restore();
        drawWords(now);
    }
    function byDepth(a, b) { return b.z - a.z; }

    // ── Loop ──
    var raf = 0;
    var lastFrame = 0;
    function frame(now) {
        raf = requestAnimationFrame(frame);
        var dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
        lastFrame = now;
        if (state !== 'paused') update(dt, now);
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

    // ── HUD / views ──
    function renderHud() {
        el.score.textContent = String(kills);
        el.level.textContent = 'Level ' + level;
        el.coins.innerHTML = coinHtml(15) + '<span>' + coins + '</span>';
        var heart = '<img alt="" src="' + heartIcon() + '" width="22" height="20"';
        var html = '';
        for (var i = 0; i < LIVES; i++) html += heart + (i >= lives ? ' class="is-lost"' : '') + '>';
        el.lives.innerHTML = html;
        el.lives.setAttribute('aria-label', lives + ' of ' + LIVES + ' hearts');
    }
    var bannerTimer = 0;
    function banner(text) {
        clearTimeout(bannerTimer);
        el.banner.textContent = text;
        el.banner.className = 'ts-banner';
        void el.banner.offsetWidth;
        el.banner.className = 'ts-banner is-on';
        bannerTimer = later(function () { if (el) el.banner.className = 'ts-banner'; }, 1500);
    }
    function setHint(text, alert) {
        el.hint.textContent = text || '';
        el.hint.classList.toggle('is-alert', !!alert);
    }
    function show(name) {
        view = name;
        el.intro.hidden = name !== 'intro';
        el.game.hidden = name !== 'game';
        el.stats.hidden = name !== 'stats';
        el.hudMid.hidden = name !== 'game';
        el.hudRight.hidden = name !== 'game';
        if (name === 'game') startLoop(); else stopLoop();
    }
    function renderRules() {
        var li = function (icon, html) { return '<li>' + icon + '<span>' + html + '</span></li>'; };
        el.rules.innerHTML =
            li(spriteImg('tri', 14), '<b>Triangles</b>: 3-4 letter words · 3 coins') +
            li(spriteImg('dia', 14), '<b>Diamonds</b>: 5-6 letter words · 5 coins') +
            li(spriteImg('orb', 12), '<b>Spiky orbs</b>: 7+ letter words · 8 coins') +
            li('<img alt="" src="' + heartIcon() + '" width="22" height="20">', 'Three hearts. A shape that gets past your cannon costs one.') +
            li('', 'Type a word to lock on and fire. Backspace to step back. Tab restarts.');
    }

    // ── Start / restart ──
    function startRun() {
        settleRun();
        loadWords().then(function () {
            if (!el) return;
            readTheme(); // pick up a theme changed since the last run
            heartUrl = null;
            shapes = [];
            shots = [];
            target = null;
            rings = [];
            for (var i = 0; i < PARTICLES; i++) pLife[i] = 0;
            lives = LIVES; level = 1; kills = 0; coins = 0;
            killsBy = { tri: 0, dia: 0, orb: 0 };
            correctKeys = 0; wrongKeys = 0; missed = 0; wordsDone = 0; playMs = 0;
            spawnClock = 0; aim = 0; recoil = 0;
            runId = uuid();
            claimed = false;
            show('game');
            resize();
            renderHud();
            spawn(performance.now());
            state = 'wait';
            setHint('Start typing to play · Esc to pause · Tab to restart');
            if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        });
    }
    function pause() {
        if (state !== 'run' && state !== 'reset') return;
        pausedFrom = state;
        state = 'paused';
        setHint('Paused · press Esc or type to go on');
    }
    function resume() {
        if (state !== 'paused') return;
        state = pausedFrom;
        if (state === 'reset') resetStart = performance.now() - RESET_MS * 0.5;
        setHint('');
        lastFrame = performance.now();
    }
    function gameOver() {
        state = 'over';
        target = null;
        setHint('');
        later(function () { showStats(); }, 1100);
    }

    // ── Rewards ──
    async function claimRewards() {
        var auth = window.usertypoAuth;
        if (!auth || !window.usertypoDb) return { guest: true };
        try { await auth.ready(); } catch (e) { return { guest: true }; }
        var st = auth.getState();
        if (!st || !st.isSignedIn || !st.user) return { guest: true };
        var client = await window.usertypoDb.getClient();
        var res = await client.rpc('claim_minigame_rewards', {
            p_run_id: runId,
            p_game: GAME_ID,
            p_level_id: 'solo',
            p_coin_tiles: coins,
            p_xp_tiles: 0,
            p_duration_seconds: Math.round(playMs / 100) / 10,
        });
        if (res.error) throw res.error;
        var data = res.data || {};
        if (data.coinsAwarded > 0 && window.usertypoWallet && window.usertypoWallet.refreshAnimated) {
            window.usertypoWallet.refreshAnimated();
        }
        return data;
    }
    function settleRun() {
        if (claimed || coins <= 0) {
            claimed = true;
            return Promise.resolve(null);
        }
        claimed = true;
        return claimRewards().catch(function (err) {
            console.warn('[type-shooter] rewards', err);
            return { error: true };
        });
    }

    function showStats() {
        if (!el || view !== 'game') return;
        var mins = Math.max(playMs / 1000, 1) / 60;
        var wpm = Math.round(correctKeys / 5 / mins);
        var attempts = correctKeys + wrongKeys;
        var acc = attempts ? Math.round(correctKeys / attempts * 1000) / 10 : 0;
        var secs = Math.round(playMs / 1000);
        var time = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
        var best = saveBest(kills, level);
        var bestText = best.isNew ? 'New best! Previous ' + best.prev : best.prev ? 'Best ' + best.prev : '';
        var stat = function (v, label) { return '<div class="ts-stat"><b>' + esc(v) + '</b><span>' + label + '</span></div>'; };
        var killed = function (kind, h) { return '<span title="' + KIND[kind].label + 's">' + spriteImg(kind, h) + killsBy[kind] + '</span>'; };
        var earned = coins;
        el.stats.innerHTML =
            '<div class="ts-stats-kicker">Out of hearts</div>' +
            '<div class="ts-stats-sub">Reached level ' + level + '</div>' +
            '<div class="ts-stats-score">' + kills + '</div>' +
            '<div class="ts-stats-best' + (best.isNew ? ' is-new' : '') + '">' + esc(bestText) + '</div>' +
            '<div class="ts-stats-kills">' + killed('tri', 12) + killed('dia', 12) + killed('orb', 10) + '</div>' +
            '<div class="ts-stats-rewards" id="ts-rewards">' + rewardsHtml(earned, 'Saving…') + '</div>' +
            '<div class="ts-stats-row">' +
                stat(wpm, 'WPM') + stat(acc + '%', 'Accuracy') + stat(time, 'Time') +
                stat(wordsDone, 'Words') + stat(wrongKeys + missed, 'Mistakes') +
            '</div>' +
            '<div class="ts-stats-actions">' +
                '<button type="button" class="ts-btn is-primary" data-act="retry">Play again <kbd>Enter</kbd></button>' +
                '<button type="button" class="ts-btn" data-act="menu">Back</button>' +
            '</div>';
        state = 'idle';
        show('stats');
        settleRun().then(function (res) {
            var box = el && el.stats.querySelector('#ts-rewards');
            if (!box) return;
            if (!res) box.innerHTML = rewardsHtml(0, '');
            else if (res.guest) box.innerHTML = rewardsHtml(earned, 'Sign in to keep your coins');
            else if (res.error || res.skipped) box.innerHTML = rewardsHtml(earned, 'Could not save coins');
            else box.innerHTML = rewardsHtml(res.coinsAwarded || 0, '');
        });
    }
    function rewardsHtml(c, note) {
        return '<span>' + coinHtml(18) + '+' + c + '</span>' + (note ? '<small>' + esc(note) + '</small>' : '');
    }

    // ── Input ──
    function isTypingTarget(t) {
        return !!(t && t.closest && t.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
    }
    function onKey(e) {
        if (!el || isTypingTarget(e.target)) return;
        if (window.usertypoLevelUp && window.usertypoLevelUp.isOpen && window.usertypoLevelUp.isOpen()) return;
        if (e.key === 'Tab' && (view === 'game' || view === 'stats')) {
            e.preventDefault();
            e.stopPropagation();
            startRun();
            return;
        }
        if (view === 'intro' || view === 'stats') {
            if (e.key === 'Enter') { e.preventDefault(); startRun(); }
            return;
        }
        if (e.key === 'Escape') {
            e.preventDefault();
            if (state === 'paused') resume(); else pause();
            return;
        }
        if (e.key === 'Backspace') {
            e.preventDefault();
            if (state === 'run') backspace();
            return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
        e.preventDefault();
        var k = e.key.toLowerCase();
        if (k < 'a' || k > 'z') return;
        if (state === 'paused') resume();
        if (state === 'wait') {
            state = 'run';
            setHint('');
        }
        if (state !== 'run') return;
        onLetter(k, performance.now());
    }

    // ── Mount / unmount ──
    function mount(root) {
        if (el) unmount();
        var q = function (id) { return root.querySelector('#' + id); };
        el = {
            root: root,
            intro: q('ts-intro'), rules: q('ts-rules'), solo: q('ts-solo'),
            game: q('ts-game'), stats: q('ts-stats'),
            field: q('ts-field'), pixels: q('ts-pixels'), words: q('ts-words'),
            banner: q('ts-banner'), hint: q('ts-hint'),
            hudMid: q('ts-hud-mid'), hudRight: q('ts-hud-right'),
            score: q('ts-score'), level: q('ts-level'), coins: q('ts-coins'), lives: q('ts-lives'),
        };
        pctx = el.pixels.getContext('2d');
        wctx = el.words.getContext('2d');
        fontStack = getComputedStyle(el.score).fontFamily || 'monospace';
        wctx.textBaseline = 'top';
        readTheme();
        heartUrl = null;
        abort = new AbortController();
        var signal = abort.signal;

        el.solo.addEventListener('click', startRun, { signal: signal });
        el.stats.addEventListener('click', function (e) {
            var btn = e.target.closest('[data-act]');
            if (!btn) return;
            if (btn.dataset.act === 'retry') startRun();
            else { state = 'idle'; show('intro'); }
        }, { signal: signal });
        window.addEventListener('keydown', onKey, { signal: signal, capture: true });
        document.addEventListener('visibilitychange', function () { if (document.hidden) pause(); }, { signal: signal });
        if (window.ResizeObserver) {
            resizeObs = new ResizeObserver(function () {
                resize();
                wctx.textBaseline = 'top';
            });
            resizeObs.observe(el.field);
        } else {
            window.addEventListener('resize', resize, { signal: signal });
        }

        loadWords();
        renderRules();
        state = 'idle';
        show('intro');
    }

    function unmount() {
        if (!el) return;
        settleRun();
        stopLoop();
        if (abort) abort.abort();
        abort = null;
        if (resizeObs) resizeObs.disconnect();
        resizeObs = null;
        timers.forEach(clearTimeout);
        timers = [];
        state = 'idle';
        shapes = [];
        shots = [];
        el = null;
        pctx = wctx = null;
    }

    window.usertypoTypeShooter = { mount: mount, unmount: unmount };
})();
