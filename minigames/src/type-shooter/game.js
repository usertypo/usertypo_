/**
 * Type Shooter (solo): a cannon on wheels rolls forward toward shapes that
 * stand still at three heights (ground, middle, top). Each shape carries a
 * word; typing it fires the cannon and blasts it. Rolling past a shape costs
 * a heart. Loaded by the router only on /minigames/type-shooter
 * (ensureRouteScripts); pages/minigames/type-shooter.html calls mount() /
 * unmount().
 *
 *   triangle  3-4 letters  3 coins
 *   diamond   5-6 letters  5 coins
 *   spiky orb 7+ letters   8 coins
 *
 * World: every shape has a fixed depth `wz`; the camera (the cannon) sits at
 * `cam` and moves forward, so a shape's distance is z = wz - cam (1 = far end,
 * 0 = the cannon). The rolling speed rises with the level. After a lost heart
 * the cannon rolls back until the nearest shape is well away, then waits for
 * the player to type. Tab rolls all the way back and starts again.
 *
 * Words: the home page's English lists only. Level 1 uses `english`; later
 * levels add english_1k, _2k, _5k and _10k (each fetched when first needed).
 *
 * Rendering: shapes, cannon, ground, shots and blasts are drawn on a
 * low-resolution canvas scaled up with crisp pixels; words go on a
 * full-resolution canvas on top. Sprites are rasterised once per size and
 * cached. One requestAnimationFrame loop.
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
        orb: { coins: 8, min: 7, max: 14, label: 'Spiky orb' },
    };
    var KILLS_PER_LEVEL = 8;
    var ROWS = 3;           // ground, middle, top
    var DEPTH = 4;          // perspective: a shape at the cannon is 5x its size at the far end
    var NEAR_SIZE = 0.17;   // shape height at the cannon, as a share of the field height
    var VIEW_FAR = 1;       // shapes are fully visible from here in
    var FADE_FAR = 1.18;    // and fade in between here and VIEW_FAR
    var NEUTRAL_Z = 0.72;   // after a lost heart, the nearest shape ends up this far away
    var MISS_Z = -0.05;     // rolled past
    var RESET_MS = 750;
    var REWIND_MS = 750;
    var FADE_IN_MS = 300;
    var SHOT_MS = 140;
    var PARTICLES = 420;
    var GROUND_STEP = 0.1;  // world spacing of the ground lines
    var WHEEL_TURN = 55;    // wheel radians per world unit rolled
    var LISTS = [
        { file: 'english', from: 1 },
        { file: 'english_1k', from: 3 },
        { file: 'english_2k', from: 5 },
        { file: 'english_5k', from: 7 },
        { file: 'english_10k', from: 9 },
    ];
    var FALLBACK_WORDS = ['cat', 'sun', 'tree', 'blue', 'light', 'stone', 'garden', 'planet', 'rocket',
        'thunder', 'mountain', 'keyboard', 'shadow', 'river', 'dream', 'quick', 'brave', 'castle', 'silver'];

    function levelParams(level) {
        var l = level - 1;
        return {
            travel: Math.max(4.2, 13 * Math.pow(0.9, l)),   // s to roll from the far end to a shape
            spawn: Math.max(0.85, 3.0 * Math.pow(0.9, l)),  // s of rolling between shapes
            maxAlive: Math.min(9, 3 + l),
            mix: l === 0 ? [0.75, 0.25, 0] : l === 1 ? [0.6, 0.3, 0.1] : l < 5 ? [0.45, 0.35, 0.2] : [0.35, 0.38, 0.27],
        };
    }

    // ── Words: the English lists, unlocked by level ──
    function loadList(i) {
        var L = LISTS[i];
        if (!L.promise) {
            L.promise = fetch('/lang/' + L.file + '.json')
                .then(function (r) { return r.ok ? r.json() : null; })
                .catch(function () { return null; })
                .then(function (data) {
                    var list = Array.isArray(data) ? data : (data && Array.isArray(data.words) ? data.words : []);
                    var b = { tri: [], dia: [], orb: [] };
                    list.forEach(function (w) {
                        if (typeof w !== 'string' || !/^[a-z]+$/.test(w)) return;
                        for (var k = 0; k < KINDS.length; k++) {
                            var d = KIND[KINDS[k]];
                            if (w.length >= d.min && w.length <= d.max) b[KINDS[k]].push(w);
                        }
                    });
                    L.buckets = b;
                });
        }
        return L.promise;
    }
    function unlockedLists() {
        var n = 0;
        for (var i = 0; i < LISTS.length; i++) if (level >= LISTS[i].from) n = i + 1;
        return n;
    }
    function ensureLists() {
        // The unlocked lists, plus the next one so it is ready in time.
        var n = Math.min(LISTS.length, unlockedLists() + 1);
        for (var i = 0; i < n; i++) loadList(i);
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
    var T = {};
    var PAL = {};           // per-kind palettes: [base, light, dark, highlight]
    function readTheme() {
        var cs = getComputedStyle(document.documentElement);
        T.primary = parseColor(cs.getPropertyValue('--theme-primary'), '#ffffff');
        T.error = parseColor(cs.getPropertyValue('--theme-error'), '#ff4444');
        T.text = parseColor(cs.getPropertyValue('--theme-text'), '#cccccc');
        T.strong = parseColor(cs.getPropertyValue('--theme-fg-strong'), '#ffffff');
        T.bg = parseColor(cs.getPropertyValue('--theme-bg'), '#111111');
        var pal = function (base) {
            var p = [base, mix(base, WHITE, 0.35), mix(base, BLACK, 0.45), mix(base, WHITE, 0.75)];
            p.css = p.map(function (c) { return css(c); });
            return p;
        };
        PAL.tri = pal(T.primary);
        PAL.dia = pal(mix(T.primary, WHITE, 0.45));
        PAL.orb = pal(T.error);
        PAL.cannon = pal(mix(T.primary, T.text, 0.35));
        T.primaryCss = css(T.primary);
        T.textCss = css(T.text);
        T.strongCss = css(T.strong);
        T.errorCss = css(T.error);
        T.whiteCss = css(WHITE);
        T.outline = css(T.bg, 0.85);
        T.ground = css(T.text);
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
            // Long triangle pointing down at the player.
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
                off = step / 2 - off;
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

    // ── Sound: follows the site's click-sound switch ──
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
    function soundRollBack() { tone('sawtooth', 220, 70, 0.45, 0.05); }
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
    function saveBest(k, lv) {
        var b = loadBest();
        var prev = b.kills || 0;
        b.kills = Math.max(prev, k);
        b.level = Math.max(b.level || 0, lv);
        try { localStorage.setItem(STORE_KEY, JSON.stringify(b)); } catch (e) { /* ignore */ }
        return { isNew: k > prev && prev > 0, prev: prev };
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
    function easeInOut(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }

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
    var state = 'idle';     // run | reset | rewind | wait | paused | over | idle
    var pausedFrom = null;
    var pausedAt = 0;
    var shapes = [];        // { kind, word, typed, wx, row, wz, z, st: live|shot, err, born }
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
    var cam = 0;            // how far the cannon has rolled
    var speed = 0;          // world units per second
    var camFrom = 0, camTo = 0, animStart = 0;
    var nextSpawnW = 0;
    var overTimer = 0;
    var runId = null;
    var claimed = true;
    var aim = 0;
    var recoil = 0;
    var flashUntil = 0;
    var shakeUntil = 0;

    // particles: flat typed arrays (no allocation per blast)
    var pX = new Float32Array(PARTICLES), pY = new Float32Array(PARTICLES);
    var pVX = new Float32Array(PARTICLES), pVY = new Float32Array(PARTICLES);
    var pLife = new Float32Array(PARTICLES), pMax = new Float32Array(PARTICLES);
    var pSize = new Uint8Array(PARTICLES), pCol = new Array(PARTICLES);
    var pNext = 0;
    var rings = [];

    // ── Geometry (low-res pixel space) ──
    var PX = 3, W = 0, H = 0, cssW = 0, cssH = 0, dpr = 1;
    var horizonY = 0, groundY = 0, rowStep = 0, spreadX = 0, nearH = 0;
    var cannonX = 0, cannonY = 0, wheelR = 0;
    var pctx = null, wctx = null;
    var fontStack = 'monospace';
    var cannonSprite = null, cannonW = 0, cannonH = 0, barrelLen = 0, barrelW = 0;
    var P_FAR = 1 / (1 + DEPTH);
    function persp(z) { return 1 / (1 + DEPTH * Math.max(z, -0.15)); }
    function nearness(z) { return clamp((persp(z) - P_FAR) / (1 - P_FAR), 0, 1.3); }
    function fadeOf(z) { return clamp((FADE_FAR - z) / (FADE_FAR - VIEW_FAR), 0, 1); }
    // Screen y of the bottom of a shape at depth z in a row (0 ground .. 2 top).
    function rowY(z, row) { return horizonY + (groundY - horizonY - row * rowStep) * persp(z); }
    function shapeH(z) { return nearH * persp(z); }
    function shapeX(s) { return W / 2 + s.wx * spreadX * persp(s.z); }
    function shapeCY(s) { return rowY(s.z, s.row) - shapeH(s.z) / 2; }
    function shapeAlpha(s, now) { return fadeOf(s.z) * Math.min(1, (now - s.born) / FADE_IN_MS); }

    function resize() {
        if (!el) return;
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        cssW = Math.max(1, el.field.clientWidth);
        cssH = Math.max(1, el.field.clientHeight);
        PX = Math.max(2, Math.round(cssW / 460));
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
        wctx.textBaseline = 'top';
        horizonY = Math.round(H * 0.36);
        groundY = Math.round(H * 0.84);
        nearH = Math.max(10, Math.round(H * NEAR_SIZE));
        rowStep = (groundY - H * 0.27) / 2;   // top row bottoms out at 27% of the field up close
        spreadX = W * 0.5;
        cannonW = clamp(Math.round(W * 0.07), 16, 44);
        cannonH = Math.round(cannonW * 0.55);
        wheelR = Math.max(3, Math.round(cannonH * 0.34));
        cannonX = Math.round(W / 2);
        cannonY = H - 2 - wheelR;           // the cart's deck, level with the wheel hubs
        barrelLen = Math.round(cannonW * 0.7);
        barrelW = Math.max(3, Math.round(cannonW * 0.2));
        cannonSprite = null;
    }

    // Turret: a dome on a plinth; it sits on the cart's deck.
    function buildCannon() {
        var w = cannonW, h = cannonH;
        var cls = rasterise(w, h, function (x, y) {
            if (y > h * 0.72) return true;
            var rx = w * 0.42, ry = h * 0.72;
            var dx = (x - w / 2) / rx, dy = (y - h * 0.72) / ry;
            return dx * dx + dy * dy <= 1;
        }, function (x, y) {
            if (y > h * 0.72) return 1;
            return x < w / 2 ? 4 : 2;
        });
        cannonSprite = paint(cls, w, h, PAL.cannon);
    }

    // ── Spawning: shapes are placed ahead in the world and stay put ──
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
    var fallbackBuckets = null;
    function pickWord(kind) {
        var pools = [];
        var n = unlockedLists();
        for (var i = 0; i < n; i++) {
            var b = LISTS[i].buckets;
            if (b && b[kind].length) pools.push(b[kind]);
        }
        if (!pools.length) {
            if (!fallbackBuckets) {
                fallbackBuckets = { tri: [], dia: [], orb: [] };
                FALLBACK_WORDS.forEach(function (w) {
                    KINDS.forEach(function (k) { if (w.length >= KIND[k].min && w.length <= KIND[k].max) fallbackBuckets[k].push(w); });
                });
            }
            pools.push(fallbackBuckets[kind]);
        }
        var used = activeFirstLetters();
        for (var tries = 0; tries < 40; tries++) {
            // A random unlocked list first, so the small early list still shows up later.
            var list = pools[(Math.random() * pools.length) | 0];
            var w = list[(Math.random() * list.length) | 0];
            if (w && !used[w[0]]) return w;
        }
        return null; // every first letter is taken right now
    }
    function spawnAt(wz, now) {
        var p = levelParams(level);
        var kind = pickKind(p);
        var word = pickWord(kind);
        if (!word) return false;
        var row = 0, wx = 0;
        for (var tries = 0; tries < 16; tries++) {
            row = (Math.random() * ROWS) | 0;
            wx = Math.random() * 1.7 - 0.85;
            var ok = true;
            for (var i = 0; i < shapes.length; i++) {
                var s = shapes[i];
                if (s.row === row && Math.abs(s.wz - wz) < 0.4 && Math.abs(s.wx - wx) < 0.5) { ok = false; break; }
            }
            if (ok) break;
        }
        shapes.push({ kind: kind, word: word, typed: 0, wx: wx, row: row, wz: wz, z: wz - cam, st: 'live', err: 0, born: now });
        return true;
    }
    function liveCount() {
        var n = 0;
        for (var i = 0; i < shapes.length; i++) if (shapes[i].st === 'live') n++;
        return n;
    }
    function nearestLiveZ() {
        var m = Infinity;
        for (var i = 0; i < shapes.length; i++) if (shapes[i].st === 'live' && shapes[i].z < m) m = shapes[i].z;
        return m;
    }
    function syncZ() {
        for (var i = 0; i < shapes.length; i++) shapes[i].z = shapes[i].wz - cam;
    }

    // ── Typing ──
    function lockOn(k) {
        var best = null;
        for (var i = 0; i < shapes.length; i++) {
            var s = shapes[i];
            if (s.st === 'live' && s.z < FADE_FAR && s.word[0] === k && (!best || s.z < best.z)) best = s;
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
    function pivotY() { return cannonY - cannonH * 0.72; }
    function muzzleX() { return cannonX + Math.sin(aim) * barrelLen * (1 - recoil * 0.25); }
    function muzzleY() { return pivotY() - Math.cos(aim) * barrelLen * (1 - recoil * 0.25); }
    function fire(s, now) {
        s.st = 'shot';
        target = null;
        wordsDone++;
        shots.push({ shape: s, sx: muzzleX(), sy: muzzleY(), t: now });
        recoil = 1;
        flashUntil = now + 70;
        soundShot();
    }

    function blast(s) {
        var x = shapeX(s), y = shapeCY(s), h = shapeH(s.z);
        var pal = PAL[s.kind].css;
        var n = s.kind === 'orb' ? 46 : s.kind === 'dia' ? 36 : 28;
        var sp = 30 + h * 2.2;
        for (var i = 0; i < n; i++) {
            var a = Math.random() * Math.PI * 2;
            var v = sp * (0.35 + Math.random() * 0.75);
            var j = pNext;
            pNext = (pNext + 1) % PARTICLES;
            pX[j] = x + (Math.random() - 0.5) * h * 0.4;
            pY[j] = y + (Math.random() - 0.5) * h * 0.4;
            pVX[j] = Math.cos(a) * v;
            pVY[j] = Math.sin(a) * v;
            pMax[j] = pLife[j] = 0.35 + Math.random() * 0.45;
            pSize[j] = Math.random() < 0.25 ? 2 : 1;
            pCol[j] = i % 5 === 0 ? T.whiteCss : pal[i % 3 === 0 ? 1 : i % 3 === 1 ? 0 : 3];
        }
        rings.push({ x: x, y: y, r: h * 0.2, max: h * 1.1, life: 1 });
        kills++;
        killsBy[s.kind]++;
        coins += KIND[s.kind].coins;
        soundBlast(KINDS.indexOf(s.kind));
        var newLevel = 1 + Math.floor(kills / KILLS_PER_LEVEL);
        if (newLevel > level) {
            var listsBefore = unlockedLists();
            level = newLevel;
            ensureLists();
            banner('Level ' + level + ' · faster' + (unlockedLists() > listsBefore ? ' · new words' : '') + '!');
        }
        renderHud();
    }
    function landShots() {
        for (var i = 0; i < shots.length; i++) {
            blast(shots[i].shape);
            removeShape(shots[i].shape);
        }
        shots.length = 0;
    }
    function removeShape(s) {
        var i = shapes.indexOf(s);
        if (i >= 0) shapes.splice(i, 1);
    }

    // ── Rolled past a shape: lose a heart, roll back, wait ──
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
        landShots();
        target = null;
        for (var k = 0; k < shapes.length; k++) shapes[k].typed = 0;
        var near = nearestLiveZ();
        camFrom = cam;
        camTo = cam - (near === Infinity ? 0 : Math.max(0, NEUTRAL_Z - near));
        animStart = now;
        state = 'reset';
        if (camTo < camFrom) soundRollBack();
        setHint('');
    }

    // ── Tab: roll all the way back, then a fresh run ──
    function rewind() {
        if (state === 'rewind') return;
        settleRun();
        clearTimeout(overTimer);
        shots.length = 0;
        for (var i = shapes.length - 1; i >= 0; i--) if (shapes[i].st !== 'live') shapes.splice(i, 1);
        target = null;
        for (var k = 0; k < shapes.length; k++) shapes[k].typed = 0;
        var near = nearestLiveZ();
        camFrom = cam;
        camTo = cam - Math.max(0.4, near === Infinity ? 0 : FADE_FAR + 0.02 - near);
        animStart = performance.now();
        state = 'rewind';
        soundRollBack();
        setHint('');
    }

    // ── Update ──
    function update(dt, now) {
        var i;
        if (state === 'run') {
            playMs += dt * 1000;
            var p = levelParams(level);
            var want = 1 / p.travel;
            speed += (want - speed) * Math.min(1, dt * 1.5);
            cam += speed * dt;
            syncZ();
            if (cam + FADE_FAR >= nextSpawnW) {
                if (liveCount() < p.maxAlive && spawnAt(nextSpawnW, now)) nextSpawnW += p.spawn * want;
                else nextSpawnW = cam + FADE_FAR + 0.05;
            }
            for (i = shapes.length - 1; i >= 0; i--) {
                var s = shapes[i];
                if (s && s.st === 'live' && s.z < MISS_Z) {
                    missShape(s, now);
                    if (state !== 'run') break;
                }
            }
            for (i = shots.length - 1; i >= 0; i--) {
                if (now - shots[i].t >= SHOT_MS) {
                    blast(shots[i].shape);
                    removeShape(shots[i].shape);
                    shots.splice(i, 1);
                }
            }
        } else if (state === 'reset' || state === 'rewind') {
            var dur = state === 'reset' ? RESET_MS : REWIND_MS;
            var t = Math.min(1, (now - animStart) / dur);
            cam = camFrom + (camTo - camFrom) * easeInOut(t);
            syncZ();
            if (t >= 1) {
                if (state === 'reset') {
                    state = 'wait';
                    setHint('Type to keep rolling', true);
                } else {
                    beginRun();
                }
            }
        }

        // The cannon follows the target (or the shape it just shot), else faces ahead.
        var aimAt = target || (shots.length ? shots[shots.length - 1].shape : null);
        var wantAim = 0;
        if (aimAt && (state === 'run' || state === 'over')) {
            wantAim = clamp(Math.atan2(shapeX(aimAt) - cannonX, pivotY() - shapeCY(aimAt)), -1.35, 1.35);
        }
        aim += (wantAim - aim) * Math.min(1, dt * 14);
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
    function drawGround() {
        // Two edge lines toward the far end, and cross lines that slide toward
        // you as the cannon rolls.
        pctx.fillStyle = T.ground;
        var steps = 70, i, z, pz, y;
        for (i = 0; i <= steps; i++) {
            z = FADE_FAR - i * (FADE_FAR + 0.15) / steps;
            pz = persp(z);
            y = Math.round(rowY(z, 0));
            pctx.globalAlpha = 0.12 + 0.18 * nearness(z) * fadeOf(z);
            pctx.fillRect(Math.round(W / 2 - spreadX * pz), y, 1, 1);
            pctx.fillRect(Math.round(W / 2 + spreadX * pz), y, 1, 1);
        }
        var first = Math.ceil((cam - 0.15) / GROUND_STEP);
        var last = Math.floor((cam + FADE_FAR) / GROUND_STEP);
        for (i = first; i <= last; i++) {
            z = i * GROUND_STEP - cam;
            pz = persp(z);
            var half = Math.round(spreadX * pz);
            y = Math.round(rowY(z, 0));
            pctx.globalAlpha = (0.04 + 0.12 * nearness(z)) * fadeOf(z);
            pctx.fillRect(Math.round(W / 2) - half, y, half * 2, 1);
        }
        pctx.globalAlpha = 1;
    }
    function drawShape(s, now) {
        var a = shapeAlpha(s, now);
        if (a <= 0) return;
        var h = shapeH(s.z);
        var spr = sprite(s.kind, h);
        var cx = shapeX(s);
        var bottom = rowY(s.z, s.row);
        var x = Math.round(cx - spr.width / 2);
        var y = Math.round(bottom - spr.height);
        // Shadow on the ground under raised shapes.
        if (s.row > 0) {
            pctx.globalAlpha = a * 0.25;
            pctx.fillStyle = T.ground;
            var sw = Math.max(2, Math.round(spr.width * 0.7));
            pctx.fillRect(Math.round(cx - sw / 2), Math.round(rowY(s.z, 0)), sw, 1);
        }
        pctx.globalAlpha = a;
        pctx.drawImage(spr, x, y);
        if (s === target) {
            var pad = 2, len = Math.max(2, Math.round(spr.height * 0.18));
            var x0 = x - pad, y0 = y - pad, x1 = x + spr.width + pad - 1, y1 = y + spr.height + pad - 1;
            pctx.fillStyle = (now / 120 | 0) % 2 ? T.primaryCss : T.strongCss;
            pctx.fillRect(x0, y0, len, 1); pctx.fillRect(x0, y0, 1, len);
            pctx.fillRect(x1 - len + 1, y0, len, 1); pctx.fillRect(x1, y0, 1, len);
            pctx.fillRect(x0, y1, len, 1); pctx.fillRect(x0, y1 - len + 1, 1, len);
            pctx.fillRect(x1 - len + 1, y1, len, 1); pctx.fillRect(x1, y1 - len + 1, 1, len);
        }
        pctx.globalAlpha = 1;
    }
    function drawWheel(cx, cy, r, ang, pal) {
        var n = Math.max(16, Math.round(r * 8));
        var k, a, i;
        pctx.fillStyle = pal[2];
        for (k = 0; k < n; k++) {
            a = k / n * Math.PI * 2;
            pctx.fillRect(Math.round(cx + Math.cos(a) * r - 0.5), Math.round(cy + Math.sin(a) * r - 0.5), 1, 1);
            pctx.fillRect(Math.round(cx + Math.cos(a) * (r - 1) - 0.5), Math.round(cy + Math.sin(a) * (r - 1) - 0.5), 1, 1);
        }
        pctx.fillStyle = pal[0];
        for (k = 0; k < 3; k++) {
            a = ang + k * Math.PI / 3;
            var c = Math.cos(a), s = Math.sin(a);
            for (i = -(r - 2); i <= r - 2; i++) pctx.fillRect(Math.round(cx + c * i - 0.5), Math.round(cy + s * i - 0.5), 1, 1);
        }
        pctx.fillStyle = pal[3];
        pctx.fillRect(Math.round(cx) - 1, Math.round(cy) - 1, 2, 2);
    }
    function drawCannon(now) {
        if (!cannonSprite) buildCannon();
        var pal = PAL.cannon.css;
        var px0 = cannonX, py0 = pivotY();
        var len = barrelLen * (1 - recoil * 0.25);
        var sx = Math.sin(aim), cy = -Math.cos(aim);
        var i;
        pctx.fillStyle = pal[2];
        for (i = 0; i <= len; i++) {
            pctx.fillRect(Math.round(px0 + sx * i - (barrelW + 2) / 2), Math.round(py0 + cy * i - (barrelW + 2) / 2), barrelW + 2, barrelW + 2);
        }
        pctx.fillStyle = pal[0];
        for (i = 0; i <= len; i++) {
            pctx.fillRect(Math.round(px0 + sx * i - barrelW / 2), Math.round(py0 + cy * i - barrelW / 2), barrelW, barrelW);
        }
        pctx.fillStyle = pal[3];
        for (i = 2; i <= len - 1; i++) {
            pctx.fillRect(Math.round(px0 + sx * i - cy - 1), Math.round(py0 + cy * i + sx - 1), 1, 1);
        }
        pctx.drawImage(cannonSprite, Math.round(cannonX - cannonW / 2), cannonY - cannonH);
        // Cart: a deck with a wheel at each end.
        var deckW = Math.round(cannonW * 1.25);
        var dx = Math.round(cannonX - deckW / 2);
        pctx.fillStyle = pal[2];
        pctx.fillRect(dx - 1, cannonY - 2, deckW + 2, 4);
        pctx.fillStyle = pal[1];
        pctx.fillRect(dx, cannonY - 1, deckW, 2);
        var ang = cam * WHEEL_TURN / Math.max(3, wheelR);
        drawWheel(dx + wheelR, cannonY, wheelR, ang, PAL.cannon.css);
        drawWheel(dx + deckW - wheelR, cannonY, wheelR, ang, PAL.cannon.css);
        if (now < flashUntil) {
            var mx = Math.round(muzzleX()), my = Math.round(muzzleY());
            pctx.fillStyle = T.whiteCss;
            pctx.fillRect(mx - 2, my - 2, 5, 5);
            pctx.fillStyle = T.primaryCss;
            pctx.fillRect(mx - 4, my, 9, 1);
            pctx.fillRect(mx, my - 4, 1, 9);
        }
    }
    function drawShots(now) {
        for (var i = 0; i < shots.length; i++) {
            var b = shots[i];
            var tx = shapeX(b.shape), ty = shapeCY(b.shape);
            for (var tr = 3; tr >= 0; tr--) {
                var t = clamp((now - b.t) / SHOT_MS - tr * 0.08, 0, 1);
                var x = b.sx + (tx - b.sx) * t, y = b.sy + (ty - b.sy) * t;
                pctx.globalAlpha = 1 - tr * 0.25;
                pctx.fillStyle = tr ? T.primaryCss : T.whiteCss;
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
        pctx.fillStyle = T.whiteCss;
        for (var r = 0; r < rings.length; r++) {
            var ring = rings[r];
            pctx.globalAlpha = Math.max(0, ring.life);
            for (var k = 0; k < 18; k++) {
                var a = k / 18 * Math.PI * 2;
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
            var a = shapeAlpha(s, now);
            if (a <= 0) continue;
            var n = Math.min(1, nearness(s.z));
            var size = Math.round((11 + 8 * n) * dpr);
            wctx.font = '700 ' + size + 'px ' + fontStack;
            var x = shapeX(s) * scale;
            var y = rowY(s.z, s.row) * scale + 4 * dpr;
            var full = wctx.measureText(s.word).width;
            var done = s.word.slice(0, s.typed);
            var rest = s.word.slice(s.typed);
            var doneW = done ? wctx.measureText(done).width : 0;
            var left = Math.round(x - full / 2);
            wctx.globalAlpha = a * (s === target ? 1 : 0.55 + 0.45 * n);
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
    function byDepth(a, b) { return b.z - a.z; }
    function draw(now) {
        pctx.clearRect(0, 0, W, H);
        var shake = now < shakeUntil ? Math.round((Math.random() - 0.5) * 3) : 0;
        pctx.save();
        pctx.translate(shake, 0);
        drawGround();
        shapes.sort(byDepth);
        for (var i = 0; i < shapes.length; i++) drawShape(shapes[i], now);
        drawShots(now);
        drawCannon(now);
        drawBlasts();
        pctx.restore();
        drawWords(now);
    }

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
            li('<img alt="" src="' + heartIcon() + '" width="22" height="20">', 'Your cannon rolls forward. Roll past a shape and you lose a heart.') +
            li('', 'Type a word to lock on and fire. Backspace to step back. Tab restarts.');
    }

    // ── Start / restart ──
    function beginRun() {
        var now = performance.now();
        shapes = [];
        shots = [];
        target = null;
        rings = [];
        for (var i = 0; i < PARTICLES; i++) pLife[i] = 0;
        lives = LIVES; level = 1; kills = 0; coins = 0;
        killsBy = { tri: 0, dia: 0, orb: 0 };
        correctKeys = 0; wrongKeys = 0; missed = 0; wordsDone = 0; playMs = 0;
        aim = 0; recoil = 0;
        cam = 0;
        var p = levelParams(1);
        speed = 1 / p.travel;
        spawnAt(0.95, now);
        nextSpawnW = 0.95 + p.spawn * speed;
        runId = uuid();
        claimed = false;
        ensureLists();
        renderHud();
        state = 'wait';
        setHint('Start typing to roll · Esc to pause · Tab to restart');
    }
    function startRun() {
        settleRun();
        clearTimeout(overTimer);
        readTheme(); // pick up a theme changed since the last run
        heartUrl = null;
        level = 1;
        loadList(0).then(function () {
            if (!el) return;
            show('game');
            resize();
            beginRun();
            if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        });
    }
    function pause() {
        if (state !== 'run' && state !== 'reset' && state !== 'rewind') return;
        pausedFrom = state;
        pausedAt = performance.now();
        state = 'paused';
        setHint('Paused · press Esc or type to go on');
    }
    function resume() {
        if (state !== 'paused') return;
        state = pausedFrom;
        animStart += performance.now() - pausedAt;
        setHint('');
        lastFrame = performance.now();
    }
    function gameOver() {
        state = 'over';
        target = null;
        setHint('');
        overTimer = later(function () { showStats(); }, 1100);
    }

    // ── Rewards ──
    async function claimRewards(run) {
        var auth = window.usertypoAuth;
        if (!auth || !window.usertypoDb) return { guest: true };
        try { await auth.ready(); } catch (e) { return { guest: true }; }
        var st = auth.getState();
        if (!st || !st.isSignedIn || !st.user) return { guest: true };
        var client = await window.usertypoDb.getClient();
        var res = await client.rpc('claim_minigame_rewards', {
            p_run_id: run.id,
            p_game: GAME_ID,
            p_level_id: 'solo',
            p_coin_tiles: run.coins,
            p_xp_tiles: 0,
            p_duration_seconds: Math.round(run.ms / 100) / 10,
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
        return claimRewards({ id: runId, coins: coins, ms: playMs }).catch(function (err) {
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
            if (!res) box.innerHTML = rewardsHtml(earned, '');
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
            if (view === 'game' && state !== 'idle') rewind();
            else startRun();
            return;
        }
        if (view === 'intro' || view === 'stats') {
            if (e.key === 'Enter') { e.preventDefault(); startRun(); }
            return;
        }
        if (state === 'rewind') { e.preventDefault(); return; }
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
            resizeObs = new ResizeObserver(resize);
            resizeObs.observe(el.field);
        } else {
            window.addEventListener('resize', resize, { signal: signal });
        }

        level = 1;
        loadList(0);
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

    // Read-only snapshot for debugging from the console.
    function peek() {
        return {
            state: state, level: level, lives: lives, kills: kills, coins: coins, cam: cam,
            shapes: shapes.map(function (s) { return { word: s.word, kind: s.kind, row: s.row, z: Math.round(s.z * 100) / 100, st: s.st }; }),
        };
    }

    window.usertypoTypeShooter = { mount: mount, unmount: unmount, peek: peek };
})();
