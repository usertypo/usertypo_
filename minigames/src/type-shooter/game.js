/**
 * Type Shooter (solo), in the spirit of Smash Hit: a cannon on a wheeled cart
 * rolls forward through a corridor of gates toward glass shapes that float,
 * spin and wait at three heights (ground, middle, top). Each shape carries a
 * word. Every correct letter fires a ball that cracks the glass; the last
 * letter shatters it. Rolling past a shape costs a heart.
 *
 *   triangle  3-4 letters  3 coins
 *   diamond   5-6 letters  5 coins
 *   spiky orb 7+ letters   8 coins
 *
 * Loading: the router loads this file only on /minigames/type-shooter
 * (ensureRouteScripts). The page fragment is an empty <main>; this file brings
 * its own CSS and markup. destroy() (called by the page cleanup when you leave)
 * removes the CSS, markup, audio, caches, word lists, the global and the
 * <script> tag itself, so nothing of the game stays behind; loadScriptOnce in
 * js/router.js loads it again on the next visit.
 *
 * World: each shape has a fixed depth `wz`; the camera (the cannon) sits at
 * `cam` and moves forward, so a shape's distance is z = wz - cam (1 = far
 * end, 0 = the cannon). After a lost heart the cart rolls back until the
 * nearest shape is well away and waits for typing; Tab rolls all the way back
 * and starts again.
 *
 * Words: the home page's English lists only. Level 1 uses `english`; later
 * levels add english_1k, _2k, _5k and _10k (each fetched shortly before it is
 * needed).
 *
 * Rendering: everything but the words is drawn on a low-resolution canvas
 * scaled up with crisp pixels; words go on a full-resolution canvas on top.
 * Sprites are rasterised once per size and cached. One rAF loop.
 */
(function () {
    'use strict';

    if (window.usertypoTypeShooter) return;

    var GAME_ID = 'type-shooter';
    var SCRIPT_MATCH = 'type-shooter/game.js';
    var STORE_KEY = 'usertypo_mg_type_shooter';
    var LIVES = 3;
    var KINDS = ['tri', 'dia', 'orb'];
    var KIND = {
        tri: { coins: 3, min: 3, max: 4, label: 'Triangle' },
        dia: { coins: 5, min: 5, max: 6, label: 'Diamond' },
        orb: { coins: 8, min: 7, max: 14, label: 'Spiky orb' },
    };
    var KILLS_PER_LEVEL = 8;
    var ROWS = 3;
    var DEPTH = 4;          // perspective: a shape at the cannon is 5x its size at the far end
    var NEAR_SIZE = 0.17;   // shape height at the cannon, as a share of the field height
    var VIEW_FAR = 1;
    var FADE_FAR = 1.18;    // shapes fade in between FADE_FAR and VIEW_FAR
    var NEUTRAL_Z = 0.72;
    var IMPACT_Z = 0.06;    // this close, a shape stops waiting and flies into the cart
    var IMPACT_MS = 340;    // its flight into the cart
    var HURT_MS = 650;      // the cart blinks red after a hit
    var RESET_MS = 750;
    var REWIND_MS = 560;
    var REWIND_BACK = 1.6;  // Tab rolls back at least this far (world units)
    var GEM_FACETS = 8;     // the diamond is a faceted gem that turns in 3D
    var GEM_FRAMES = 12;    // pre-drawn turn steps per facet (the turn repeats every facet)
    var FADE_IN_MS = 300;
    var SHOT_MS = 150;
    var PARTICLES = 500;
    var GROUND_STEP = 0.1;
    var GATE_STEP = 0.6;
    var TREAD_SPEED = 140;  // tyre tread pixels per world unit rolled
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
        // The cart rolls fast from the start; difficulty comes from how close
        // together the shapes are, which starts sparse and tightens per level.
        return {
            travel: Math.max(3.2, 6.5 * Math.pow(0.93, l)), // s to roll from the far end to a shape
            gap: Math.max(0.16, 0.62 * Math.pow(0.86, l)),  // world units between shapes
            maxAlive: Math.min(9, 2 + l),
            mix: l === 0 ? [0.75, 0.25, 0] : l === 1 ? [0.6, 0.3, 0.1] : l < 5 ? [0.45, 0.35, 0.2] : [0.35, 0.38, 0.27],
        };
    }

    // ── Page CSS and markup (injected on mount, removed on destroy) ──
    var CSS = `
.ts-page {
    position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column;
    width: 100%; max-width: 96rem; margin: 0 auto; padding: 1rem 3rem 1.5rem; user-select: none;
}
.ts-top { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 1rem; padding: 0.2rem 0 0.8rem; }
.ts-title { display: flex; flex-direction: column; gap: 0.15rem; }
.ts-back { display: inline-flex; align-items: center; gap: 0.25rem; font-size: 0.72rem; font-weight: 600;
    color: var(--theme-text-muted, #94a3b8); transition: color 0.2s ease; }
.ts-back:hover, .ts-back:focus-visible { color: var(--theme-primary, #fff); outline: none; }
.ts-back .material-symbols-outlined { font-size: 0.95rem; }
.ts-title h1 { margin: 0; font-size: 1.3rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.ts-hud-mid { text-align: center; }
.ts-score { font-size: 2.1rem; font-weight: 800; line-height: 1; color: var(--theme-primary, #fff); font-variant-numeric: tabular-nums; }
.ts-level { margin-top: 0.2rem; font-size: 0.62rem; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase;
    color: var(--theme-text-muted, #94a3b8); }
.ts-hud-right { display: flex; align-items: center; justify-content: flex-end; gap: 1rem; }
.ts-lives { display: flex; gap: 3px; }
.ts-lives img { display: block; image-rendering: pixelated; }
.ts-lives img.is-lost { opacity: 0.2; }
.ts-coins { display: inline-flex; align-items: center; gap: 0.3rem; font-size: 0.85rem; font-weight: 700;
    color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums; }
.ts-hud-right[hidden], .ts-hud-mid[hidden] { visibility: hidden; }
.ts-view { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.ts-view[hidden] { display: none !important; }
.ts-field { position: relative; flex: 1; min-height: 14rem; overflow: hidden; }
.ts-field canvas { position: absolute; left: 0; top: 0; }
.ts-pixels { image-rendering: pixelated; image-rendering: crisp-edges; }
.ts-hint { flex-shrink: 0; height: 1.1rem; line-height: 1.1rem; margin: 0.6rem 0 0; overflow: hidden; white-space: nowrap;
    font-size: 0.75rem; color: var(--theme-text-muted, #94a3b8); text-align: center; }
.ts-hint.is-alert { color: var(--theme-error, #ff4444); font-weight: 700; }
.ts-banner { position: absolute; left: 50%; top: 30%; padding: 0.5rem 1.1rem; font-size: 1.05rem; font-weight: 800; white-space: nowrap;
    color: var(--theme-fg-strong, #fff); border-radius: var(--theme-box-radius, 1.375rem);
    background: var(--theme-menu-bg, rgba(68, 68, 68, 0.4)); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px);
    border: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.2); transform: translate(-50%, -50%);
    pointer-events: none; opacity: 0; }
.ts-banner.is-on { animation: tsBanner 1.4s cubic-bezier(0.22, 1, 0.36, 1) both; }
@keyframes tsBanner {
    0% { opacity: 0; transform: translate(-50%, -30%) scale(0.9); }
    15% { opacity: 1; transform: translate(-50%, -50%) scale(1.04); }
    25% { transform: translate(-50%, -50%) scale(1); }
    80% { opacity: 1; }
    100% { opacity: 0; transform: translate(-50%, -60%); }
}
.ts-intro { align-items: center; justify-content: center; gap: 1.2rem; text-align: center; }
.ts-intro h2 { margin: 0; font-size: 1.6rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.ts-rules { display: grid; gap: 0.6rem; margin: 0; padding: 0; list-style: none; text-align: left; font-size: 0.85rem;
    color: var(--theme-text, #cbd5e1); }
.ts-rules li { display: flex; align-items: center; gap: 0.7rem; }
.ts-rules img { image-rendering: pixelated; flex-shrink: 0; }
.ts-rules b { color: var(--theme-fg-strong, #fff); }
.ts-modes { display: flex; gap: 0.6rem; margin-top: 0.4rem; }
.ts-btn { display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; padding: 0.5rem 1.1rem;
    border-radius: 9999px; font-size: 0.8rem; font-weight: 700; cursor: pointer; white-space: nowrap;
    color: var(--theme-text, #cbd5e1); background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.04);
    border: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.14);
    transition: background 0.2s ease, border-color 0.2s ease, color 0.2s ease, filter 0.2s ease; }
.ts-btn:hover, .ts-btn:focus-visible { outline: none; color: var(--theme-primary, #fff);
    background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.08); border-color: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.35); }
.ts-btn.is-primary { color: var(--theme-on-primary, #000); background: var(--theme-primary, #fff); border-color: var(--theme-primary, #fff); }
.ts-btn.is-primary:hover, .ts-btn.is-primary:focus-visible { color: var(--theme-on-primary, #000); filter: brightness(1.08); }
.ts-btn:disabled { cursor: default; opacity: 0.45; filter: none; }
.ts-btn kbd { font: inherit; font-size: 0.62rem; opacity: 0.7; }
.ts-stats { align-items: center; justify-content: center; padding: 1rem 0; text-align: center; overflow-y: auto;
    animation: tsStatsIn 0.45s cubic-bezier(0.22, 1, 0.36, 1) both; }
@keyframes tsStatsIn { from { opacity: 0; transform: translate3d(0, 0.6rem, 0); } to { opacity: 1; transform: none; } }
.ts-stats-kicker { font-size: 0.7rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--theme-error, #ff4444); }
.ts-stats-sub { margin: 0.3rem 0 0.9rem; font-size: 1.3rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.ts-stats-score { font-size: 4.2rem; font-weight: 800; line-height: 1; color: var(--theme-primary, #fff); font-variant-numeric: tabular-nums; }
.ts-stats-best { min-height: 1.1rem; margin-top: 0.35rem; font-size: 0.75rem; font-weight: 700; color: var(--theme-text-muted, #94a3b8); }
.ts-stats-best.is-new { color: var(--theme-primary, #fff); }
.ts-stats-kills { display: flex; justify-content: center; gap: 1.6rem; margin: 1.1rem 0 0.9rem; }
.ts-stats-kills span { display: inline-flex; align-items: center; gap: 0.45rem; font-size: 1rem; font-weight: 800;
    color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums; }
.ts-stats-kills img { image-rendering: pixelated; }
.ts-stats-rewards { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 0.5rem 1.4rem; min-height: 1.6rem;
    font-size: 1rem; font-weight: 800; color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums; }
.ts-stats-rewards span { display: inline-flex; align-items: center; gap: 0.35rem; }
.ts-stats-rewards small { font-size: 0.72rem; font-weight: 600; color: var(--theme-text-muted, #94a3b8); }
.ts-stats-row { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); width: min(36rem, 100%); margin: 1.6rem 0 0; padding: 1rem 0;
    border-top: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.1); border-bottom: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.1); }
.ts-stat { display: flex; flex-direction: column; align-items: center; gap: 0.2rem; }
.ts-stat + .ts-stat { border-left: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.08); }
.ts-stat b { font-size: 1.4rem; font-weight: 800; color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums; }
.ts-stat span { font-size: 0.6rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--theme-text-muted, #94a3b8); }
.ts-stats-actions { display: flex; justify-content: center; gap: 0.6rem; margin-top: 1.6rem; }
@media (max-width: 700px) {
    .ts-page { padding: 0.6rem 1rem 1rem; }
    .ts-stats-row { grid-template-columns: repeat(3, minmax(0, 1fr)); row-gap: 1rem; }
    .ts-stat:nth-child(4) { border-left: 0; }
}
@media (prefers-reduced-motion: reduce) {
    .ts-banner.is-on { animation-duration: 0.01s; opacity: 1; }
    .ts-stats { animation: none; }
}
`;
    var MARKUP = `
<div class="ts-top">
    <div class="ts-title">
        <a href="/minigames" data-spa-link class="ts-back"><span class="material-symbols-outlined" aria-hidden="true">arrow_back</span>Minigames</a>
        <h1>Type Shooter</h1>
    </div>
    <div id="ts-hud-mid" class="ts-hud-mid" hidden>
        <div id="ts-score" class="ts-score">0</div>
        <div id="ts-level" class="ts-level">Level 1</div>
    </div>
    <div id="ts-hud-right" class="ts-hud-right" hidden>
        <span id="ts-coins" class="ts-coins" title="Coins this run"></span>
        <div id="ts-lives" class="ts-lives" aria-label="Lives"></div>
    </div>
</div>
<div id="ts-intro" class="ts-view ts-intro">
    <h2>Smash them before you roll past</h2>
    <ul id="ts-rules" class="ts-rules"></ul>
    <div class="ts-modes">
        <button type="button" class="ts-btn is-primary" id="ts-solo">Solo <kbd>Enter</kbd></button>
        <button type="button" class="ts-btn" disabled title="Coming soon">2 players · soon</button>
    </div>
</div>
<div id="ts-game" class="ts-view" hidden>
    <div id="ts-field" class="ts-field">
        <canvas id="ts-pixels" class="ts-pixels" aria-hidden="true"></canvas>
        <canvas id="ts-words" aria-label="Shapes and their words"></canvas>
        <div id="ts-banner" class="ts-banner" aria-live="polite"></div>
    </div>
    <p id="ts-hint" class="ts-hint" aria-live="polite"></p>
</div>
<div id="ts-stats" class="ts-view ts-stats" hidden aria-live="polite"></div>
`;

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
                    if (L.promise) L.buckets = b;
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
    var PAL = {};           // palettes: [base, light, dark, highlight] (+ .css)
    function palette(base) {
        var p = [base, mix(base, WHITE, 0.35), mix(base, BLACK, 0.45), mix(base, WHITE, 0.75)];
        p.css = p.map(function (c) { return css(c); });
        return p;
    }
    function readTheme() {
        var cs = getComputedStyle(document.documentElement);
        T.primary = parseColor(cs.getPropertyValue('--theme-primary'), '#ffffff');
        T.error = parseColor(cs.getPropertyValue('--theme-error'), '#ff4444');
        T.text = parseColor(cs.getPropertyValue('--theme-text'), '#cccccc');
        T.strong = parseColor(cs.getPropertyValue('--theme-fg-strong'), '#ffffff');
        T.bg = parseColor(cs.getPropertyValue('--theme-bg'), '#111111');
        PAL.tri = palette(T.primary);
        PAL.dia = palette([64, 140, 255]);          // always blue
        PAL.orb = palette(T.error);
        PAL.cannon = palette(mix(T.primary, T.text, 0.35));
        PAL.hurt = palette(T.error);
        T.primaryCss = css(T.primary);
        T.textCss = css(T.text);
        T.strongCss = css(T.strong);
        T.errorCss = css(T.error);
        T.whiteCss = css(WHITE);
        T.outline = css(T.bg, 0.85);
        T.ground = css(T.text);
        T.gate = css(mix(T.primary, T.text, 0.5));
        T.tyre = css(mix(T.text, BLACK, 0.7));
        T.tread = css(mix(T.text, BLACK, 0.35));
        spriteCache = {};
        cannonSprite = null;
        hurtSprite = null;
    }

    // ── Pixel sprites, rasterised per size ──
    // Each pixel is classed: 0 empty, 1 base, 2 light, 3 edge, 4 highlight.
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
    // Glass: see-through body, bright edges and glints. Solid: the cannon.
    function paint(cls, w, h, pal, glass) {
        var c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        var g = c.getContext('2d');
        var img = g.createImageData(w, h);
        var edge = glass ? mix(pal[0], WHITE, 0.55) : pal[2];
        var alpha = glass ? [0, 105, 150, 255, 245] : [0, 255, 255, 255, 255];
        for (var i = 0; i < cls.length; i++) {
            var k = cls[i];
            if (!k) continue;
            var col = k === 1 ? pal[0] : k === 2 ? pal[1] : k === 3 ? edge : pal[3];
            img.data[i * 4] = col[0];
            img.data[i * 4 + 1] = col[1];
            img.data[i * 4 + 2] = col[2];
            img.data[i * 4 + 3] = alpha[k];
        }
        g.putImageData(img, 0, 0);
        return c;
    }
    function buildSprite(kind, h) {
        var w, cls;
        if (kind === 'tri') {
            w = Math.max(3, Math.round(h * 0.58));
            cls = rasterise(w, h, function (x, y) {
                return Math.abs(x - w / 2) <= (w / 2) * (1 - y / h) + 0.25;
            }, function (x, y) {
                if (y < Math.max(2, h * 0.12)) return 4;
                if (Math.abs(x - (w * 0.35 + y * 0.12)) < 0.8 && y < h * 0.6) return 4; // glint
                return x < w / 2 ? 2 : 1;
            });
        } else {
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
        return paint(cls, w, h, PAL[kind], true);
    }
    // The diamond: a faceted gem (crown on top, long pavilion below) seen
    // turning about its upright axis. Each pixel is mapped to the facet it
    // shows at turn `frame`, shaded by how that facet faces the light, with
    // bright lines where facets meet. Drawn once per size and turn step.
    function buildGem(h, frame) {
        var w = Math.max(3, Math.round(h * 0.62));
        var mid = h * 0.34;
        var step = Math.PI * 2 / GEM_FACETS;
        var theta = frame / GEM_FRAMES * step;
        var pal = PAL.dia;
        var n = w * h;
        var idx = new Int16Array(n).fill(-1);
        var lum = new Float32Array(n);
        var x, y, i;
        for (y = 0; y < h; y++) {
            var py = y + 0.5;
            var hw = py < mid ? (w / 2) * (py / mid) : (w / 2) * (1 - (py - mid) / (h - mid));
            for (x = 0; x < w; x++) {
                var dx = x + 0.5 - w / 2;
                if (Math.abs(dx) > hw + 0.25) continue;
                var u = clamp(dx / Math.max(hw, 0.5), -1, 1);
                var k = Math.floor((Math.asin(u) + theta + 20 * Math.PI) / step);
                var top = py < mid;
                i = y * w + x;
                idx[i] = (k % GEM_FACETS) * 2 + (top ? 1 : 0);
                var facing = Math.cos((k + 0.5) * step - theta - 20 * Math.PI + 0.8); // light from the upper left
                lum[i] = top ? 0.45 + 0.55 * (0.5 + 0.5 * facing) : 0.12 + 0.6 * (0.5 + 0.5 * facing);
            }
        }
        var c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        var g = c.getContext('2d');
        var img = g.createImageData(w, h);
        var rim = mix(pal[0], WHITE, 0.65);
        var seam = mix(pal[0], WHITE, 0.4);
        for (y = 0; y < h; y++) {
            for (x = 0; x < w; x++) {
                i = y * w + x;
                if (idx[i] < 0) continue;
                var outer = x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
                    idx[i - 1] < 0 || idx[i + 1] < 0 || idx[i - w] < 0 || idx[i + w] < 0;
                var joint = !outer && (idx[i + 1] !== idx[i] || idx[i + w] !== idx[i]);
                var col, a;
                if (outer) { col = rim; a = 255; }
                else if (joint) { col = seam; a = 225; }
                else {
                    var b = lum[i];
                    col = b < 0.5 ? mix(pal[2], pal[0], b * 2) : mix(pal[0], pal[3], (b - 0.5) * 2);
                    a = Math.round(140 + 95 * b);
                }
                img.data[i * 4] = col[0];
                img.data[i * 4 + 1] = col[1];
                img.data[i * 4 + 2] = col[2];
                img.data[i * 4 + 3] = a;
            }
        }
        g.putImageData(img, 0, 0);
        return c;
    }
    function sprite(kind, h, frame) {
        h = Math.max(3, Math.min(160, Math.round(h)));
        if (kind === 'dia') {
            frame = frame | 0;
            var gk = 'dia' + h + '_' + frame;
            return spriteCache[gk] || (spriteCache[gk] = buildGem(h, frame));
        }
        var key = kind + h;
        return spriteCache[key] || (spriteCache[key] = buildSprite(kind, h));
    }
    function gemFrame(s) {
        var step = Math.PI * 2 / GEM_FACETS;
        var a = clock * s.spin * 1.6 + s.phase;
        var m = ((a % step) + step) % step;
        return Math.floor(m / step * GEM_FRAMES) % GEM_FRAMES;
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
    function tone(type, f0, f1, dur, gain, delay) {
        if (!ensureAudio()) return;
        var t = audio.currentTime + (delay || 0);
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
    function soundShot() { tone('square', 700, 260, 0.07, 0.05); }
    function soundChip() { tone('triangle', 2600 + Math.random() * 600, 1900, 0.05, 0.05, SHOT_MS / 1000); }
    function soundMiss() { tone('square', 140, 55, 0.22, 0.16); }
    function soundRollBack() { tone('sawtooth', 220, 70, 0.45, 0.05); }
    function soundShatter() {
        if (!ensureAudio()) return;
        var t = audio.currentTime;
        var src = audio.createBufferSource();
        src.buffer = noise;
        var hp = audio.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 2200;
        var g = audio.createGain();
        g.gain.setValueAtTime(0.3, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
        src.connect(hp);
        hp.connect(g);
        g.connect(master);
        src.start(t);
        src.stop(t + 0.4);
        for (var i = 0; i < 4; i++) {
            var f = 2200 + Math.random() * 2600;
            tone('sine', f, f * 0.98, 0.12 + Math.random() * 0.12, 0.05, i * 0.03 + Math.random() * 0.03);
        }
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
    var state = 'idle';     // run | impact | reset | rewind | wait | paused | over | idle
    var pausedFrom = null;
    var pausedAt = 0;
    var shapes = [];        // { kind, word, typed, wx, row, wz, z, st: live|shot, err, born, phase, spin, cracks }
    var target = null;
    var shots = [];         // { shape, sx, sy, t, final }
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
    var cam = 0;
    var speed = 0;
    var camFrom = 0, camTo = 0, animStart = 0;
    var nextSpawnW = 0;
    var overTimer = 0;
    var runId = null;
    var claimed = true;
    var aim = 0;
    var recoil = 0;
    var flashUntil = 0;
    var shakeUntil = 0;
    var clock = 0;          // time of the current frame (ms)

    // Shards: flat typed arrays, no allocation per hit.
    var pX = new Float32Array(PARTICLES), pY = new Float32Array(PARTICLES);
    var pVX = new Float32Array(PARTICLES), pVY = new Float32Array(PARTICLES);
    var pLife = new Float32Array(PARTICLES), pMax = new Float32Array(PARTICLES);
    var pAng = new Float32Array(PARTICLES), pSpin = new Float32Array(PARTICLES);
    var pLen = new Uint8Array(PARTICLES), pCol = new Array(PARTICLES);
    var pNext = 0;
    var rings = [];

    // ── Geometry (low-res pixel space) ──
    var PX = 3, W = 0, H = 0, cssW = 0, cssH = 0, dpr = 1;
    var horizonY = 0, groundY = 0, rowStep = 0, spreadX = 0, nearH = 0;
    var cannonX = 0, cannonY = 0, wheelR = 0;
    var pctx = null, wctx = null;
    var fontStack = 'monospace';
    var hurtSprite = null;
    var hurtUntil = 0, redUntil = 0;
    var impactShape = null;
    var cannonSprite = null, cannonW = 0, cannonH = 0, barrelLen = 0, barrelW = 0;
    var P_FAR = 1 / (1 + DEPTH);
    function persp(z) { return 1 / (1 + DEPTH * Math.max(z, -0.15)); }
    function nearness(z) { return clamp((persp(z) - P_FAR) / (1 - P_FAR), 0, 1.3); }
    function fadeOf(z) { return clamp((FADE_FAR - z) / (FADE_FAR - VIEW_FAR), 0, 1); }
    // Screen y of the floor line of a row (0 ground .. 2 top) at depth z.
    function rowY(z, row) { return horizonY + (groundY - horizonY - row * rowStep) * persp(z); }
    function shapeH(z) { return nearH * persp(z); }
    function shapeX(s) { return W / 2 + s.wx * spreadX * persp(s.z); }
    function bob(s) { return Math.sin(clock * 0.0017 + s.phase) * shapeH(s.z) * 0.07; }
    // Centre of a shape: it hovers a little above its row line and bobs.
    function shapeCY(s) { var h = shapeH(s.z); return rowY(s.z, s.row) - h * 0.6 + bob(s); }
    function shapeAlpha(s) { return fadeOf(s.z) * Math.min(1, (clock - s.born) / FADE_IN_MS); }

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
        rowStep = (groundY - H * 0.29) / 2;
        spreadX = W * 0.5;
        cannonW = clamp(Math.round(W * 0.07), 16, 44);
        cannonH = Math.round(cannonW * 0.55);
        wheelR = Math.max(3, Math.round(cannonH * 0.34));
        cannonX = Math.round(W / 2);
        cannonY = H - 2 - wheelR;
        barrelLen = Math.round(cannonW * 0.62);
        barrelW = Math.max(3, Math.round(cannonW * 0.2));
        cannonSprite = null;
    }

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
        cannonSprite = paint(cls, w, h, PAL.cannon, false);
        hurtSprite = paint(cls, w, h, PAL.hurt, false);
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
            var list = pools[(Math.random() * pools.length) | 0];
            var w = list[(Math.random() * list.length) | 0];
            if (w && !used[w[0]]) return w;
        }
        return null;
    }
    function spawnAt(wz) {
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
        shapes.push({
            kind: kind, word: word, typed: 0, wx: wx, row: row, wz: wz, z: wz - cam, st: 'live', err: 0, born: clock,
            phase: Math.random() * Math.PI * 2,
            spin: (0.0009 + Math.random() * 0.0008) * (Math.random() < 0.5 ? -1 : 1),
            cracks: [],
        });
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

    // ── Typing: every correct letter fires a ball ──
    function lockOn(k) {
        var best = null;
        for (var i = 0; i < shapes.length; i++) {
            var s = shapes[i];
            if (s.st === 'live' && s.z < FADE_FAR && s.word[0] === k && (!best || s.z < best.z)) best = s;
        }
        return best;
    }
    function onLetter(k) {
        if (target && target.st !== 'live') target = null;
        if (!target) {
            target = lockOn(k);
            if (!target) {
                wrongKeys++;
                shakeUntil = clock + 160;
                return;
            }
            target.typed = 0;
        }
        if (target.word[target.typed] !== k) {
            wrongKeys++;
            target.err = clock;
            return;
        }
        target.typed++;
        correctKeys++;
        var final = target.typed >= target.word.length;
        fire(target, final);
        if (final) {
            target.st = 'shot';
            target = null;
            wordsDone++;
        }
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
    function barrelReach() { return barrelLen * (1 - recoil * 0.22); }
    function muzzleX() { return cannonX + Math.sin(aim) * barrelReach(); }
    function muzzleY() { return pivotY() - Math.cos(aim) * barrelReach(); }
    function fire(s, final) {
        shots.push({ shape: s, sx: muzzleX(), sy: muzzleY(), t: clock, final: final });
        recoil = final ? 1 : 0.6;
        flashUntil = clock + 60;
        soundShot();
        if (!final) soundChip();
    }

    function emit(x, y, vx, vy, life, len, col) {
        var j = pNext;
        pNext = (pNext + 1) % PARTICLES;
        pX[j] = x; pY[j] = y; pVX[j] = vx; pVY[j] = vy;
        pMax[j] = pLife[j] = life;
        pLen[j] = len;
        pAng[j] = Math.random() * Math.PI;
        pSpin[j] = (Math.random() - 0.5) * 14;
        pCol[j] = col;
    }
    // A ball hit the glass: a crack and a few chips.
    function chip(s) {
        var h = shapeH(s.z);
        var x = shapeX(s), y = shapeCY(s);
        var last = s.cracks.length ? s.cracks[s.cracks.length - 1] : null;
        var ox = last ? last[2] : (Math.random() - 0.5) * 0.2;
        var oy = last ? last[3] : (Math.random() - 0.5) * 0.2;
        for (var c = 0; c < 2; c++) {
            var a = Math.random() * Math.PI * 2, l = 0.12 + Math.random() * 0.16;
            var ex = clamp(ox + Math.cos(a) * l, -0.32, 0.32), ey = clamp(oy + Math.sin(a) * l, -0.38, 0.38);
            s.cracks.push([ox, oy, ex, ey]);
            if (c === 0) { ox = ex; oy = ey; }
        }
        var pal = PAL[s.kind].css;
        for (var i = 0; i < 5; i++) {
            var an = Math.random() * Math.PI * 2, v = 20 + h * 1.2 * Math.random();
            emit(x, y, Math.cos(an) * v, Math.sin(an) * v - 10, 0.25 + Math.random() * 0.2, 1, i % 2 ? T.whiteCss : pal[3]);
        }
    }
    // The last ball: the shape shatters into spinning shards.
    function shatter(s) {
        var x = shapeX(s), y = shapeCY(s), h = shapeH(s.z);
        var pal = PAL[s.kind].css;
        var n = s.kind === 'orb' ? 56 : s.kind === 'dia' ? 44 : 34;
        var sp = 30 + h * 2.4;
        var maxLen = clamp(Math.round(h / 6), 2, 6);
        for (var i = 0; i < n; i++) {
            var a = Math.random() * Math.PI * 2;
            var v = sp * (0.3 + Math.random() * 0.8);
            emit(x + (Math.random() - 0.5) * h * 0.5, y + (Math.random() - 0.5) * h * 0.5,
                Math.cos(a) * v, Math.sin(a) * v - sp * 0.25, 0.45 + Math.random() * 0.55,
                1 + ((Math.random() * maxLen) | 0),
                i % 4 === 0 ? T.whiteCss : pal[i % 3 === 0 ? 1 : i % 3 === 1 ? 0 : 3]);
        }
        rings.push({ x: x, y: y, r: h * 0.2, max: h * 1.1, life: 1 });
        kills++;
        killsBy[s.kind]++;
        coins += KIND[s.kind].coins;
        soundShatter();
        var newLevel = 1 + Math.floor(kills / KILLS_PER_LEVEL);
        if (newLevel > level) {
            var listsBefore = unlockedLists();
            level = newLevel;
            ensureLists();
            banner('Level ' + level + ' · faster' + (unlockedLists() > listsBefore ? ' · new words' : '') + '!');
        }
        renderHud();
    }
    function landShot(b) {
        if (shapes.indexOf(b.shape) < 0) return;
        if (b.final) {
            shatter(b.shape);
            removeShape(b.shape);
        } else {
            chip(b.shape);
        }
    }
    function landFinalShots() {
        for (var i = 0; i < shots.length; i++) if (shots[i].final) landShot(shots[i]);
        shots.length = 0;
    }
    function removeShape(s) {
        var i = shapes.indexOf(s);
        if (i >= 0) shapes.splice(i, 1);
    }

    // ── A shape reached the cart: it flies in and crashes into it ──
    function startImpact(s) {
        landFinalShots();
        target = null;
        s.st = 'hit';
        s.hx = shapeX(s);
        s.hy = shapeCY(s);
        s.hh = shapeH(s.z);
        impactShape = s;
        animStart = clock;
        state = 'impact';
        setHint('');
        tone('sawtooth', 300, 900, IMPACT_MS / 1000, 0.04);
    }
    // A crashing shape speeds from where it was into the turret, growing.
    function impactPos(s) {
        var t = clamp((clock - animStart) / IMPACT_MS, 0, 1), e = t * t;
        return { x: s.hx + (cannonX - s.hx) * e, y: s.hy + (pivotY() - 2 - s.hy) * e, h: s.hh * (1 + 0.7 * e) };
    }
    function finishImpact() {
        var s = impactShape;
        impactShape = null;
        var x = cannonX, y = pivotY();
        var pal = s ? PAL[s.kind].css : PAL.hurt.css;
        for (var i = 0; i < 60; i++) {
            var a = -Math.PI * Math.random();             // up and sideways
            var v = 40 + Math.random() * 90;
            emit(x + (Math.random() - 0.5) * cannonW, y + (Math.random() - 0.5) * cannonH,
                Math.cos(a) * v, Math.sin(a) * v, 0.5 + Math.random() * 0.6, 1 + ((Math.random() * 4) | 0),
                i % 3 === 0 ? T.whiteCss : i % 3 === 1 ? PAL.hurt.css[1] : pal[i % 2]);
        }
        rings.push({ x: x, y: y, r: cannonW * 0.3, max: cannonW * 1.6, life: 1 });
        if (s) removeShape(s);
        recoil = 1;
        aim = (Math.random() - 0.5) * 0.8;
        hurtUntil = clock + HURT_MS;
        redUntil = clock + 380;
        shakeUntil = clock + 420;
        soundMiss();
        soundShatter();
        lives--;
        missed++;
        renderHud();
        if (lives <= 0) {
            gameOver();
            return;
        }
        target = null;
        for (var k = 0; k < shapes.length; k++) shapes[k].typed = 0;
        var near = nearestLiveZ();
        camFrom = cam;
        camTo = cam - (near === Infinity ? 0 : Math.max(0, NEUTRAL_Z - near));
        animStart = clock;
        state = 'reset';
        if (camTo < camFrom) soundRollBack();
    }

    // ── Tab: roll all the way back, then a fresh run ──
    function rewind() {
        if (state === 'rewind') return;
        if (impactShape) { removeShape(impactShape); impactShape = null; }
        settleRun();
        clearTimeout(overTimer);
        shots.length = 0;
        for (var i = shapes.length - 1; i >= 0; i--) if (shapes[i].st !== 'live') shapes.splice(i, 1);
        target = null;
        for (var k = 0; k < shapes.length; k++) shapes[k].typed = 0;
        var near = nearestLiveZ();
        camFrom = cam;
        camTo = cam - Math.max(REWIND_BACK, near === Infinity ? 0 : FADE_FAR + 0.3 - near);
        animStart = performance.now();
        state = 'rewind';
        soundRollBack();
        setHint('');
    }

    // ── Update ──
    function update(dt) {
        var i;
        if (state === 'run') {
            playMs += dt * 1000;
            var p = levelParams(level);
            var want = 1 / p.travel;
            speed += (want - speed) * Math.min(1, dt * 1.5);
            cam += speed * dt;
            syncZ();
            if (cam + FADE_FAR >= nextSpawnW) {
                if (liveCount() < p.maxAlive && spawnAt(nextSpawnW)) nextSpawnW += p.gap;
                else nextSpawnW = cam + FADE_FAR + 0.05;
            }
            for (i = shapes.length - 1; i >= 0; i--) {
                var s = shapes[i];
                if (s && s.st === 'live' && s.z < IMPACT_Z) {
                    startImpact(s);
                    break;
                }
            }
            if (state === 'run') {
                for (i = 0; i < shots.length; i++) {
                    if (clock - shots[i].t >= SHOT_MS) {
                        landShot(shots[i]);
                        shots.splice(i, 1);
                        i--;
                    }
                }
            }
        } else if (state === 'impact') {
            if (clock - animStart >= IMPACT_MS) finishImpact();
        } else if (state === 'reset' || state === 'rewind') {
            var dur = state === 'reset' ? RESET_MS : REWIND_MS;
            var t = Math.min(1, (clock - animStart) / dur);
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

        // The barrel turns to the target (or the shape it is shooting), else points ahead.
        var aimAt = target || (shots.length ? shots[shots.length - 1].shape : null);
        var wantAim = 0;
        if (aimAt && (state === 'run' || state === 'over')) {
            wantAim = clamp(Math.atan2(shapeX(aimAt) - cannonX, pivotY() - shapeCY(aimAt)), -1.35, 1.35);
        }
        aim += (wantAim - aim) * Math.min(1, dt * 16);
        recoil = Math.max(0, recoil - dt * 7);

        for (i = 0; i < PARTICLES; i++) {
            if (pLife[i] <= 0) continue;
            pLife[i] -= dt;
            pX[i] += pVX[i] * dt;
            pY[i] += pVY[i] * dt;
            pVX[i] *= 1 - dt * 1.6;
            pVY[i] = pVY[i] * (1 - dt * 1.6) + 70 * dt;
            pAng[i] += pSpin[i] * dt;
        }
        for (i = rings.length - 1; i >= 0; i--) {
            rings[i].life -= dt * 3.2;
            rings[i].r += (rings[i].max - rings[i].r) * Math.min(1, dt * 9);
            if (rings[i].life <= 0) rings.splice(i, 1);
        }
    }

    // ── Draw ──
    function drawWorld() {
        var i, z, pz, y;
        // Floor edges and cross lines that slide toward you as the cart rolls.
        pctx.fillStyle = T.ground;
        var steps = 70;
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
        // Gates the cart rolls through.
        pctx.fillStyle = T.gate;
        first = Math.ceil((cam - 0.12) / GATE_STEP);
        last = Math.floor((cam + FADE_FAR) / GATE_STEP);
        for (i = first; i <= last; i++) {
            z = i * GATE_STEP - cam;
            pz = persp(z);
            var gx0 = Math.round(W / 2 - spreadX * 1.06 * pz);
            var gx1 = Math.round(W / 2 + spreadX * 1.06 * pz);
            var gy0 = Math.round(rowY(z, 2.75));
            var gy1 = Math.round(rowY(z, 0));
            var th = Math.max(1, Math.round(2 * pz));
            pctx.globalAlpha = (0.06 + 0.3 * Math.min(1, nearness(z))) * fadeOf(z);
            pctx.fillRect(gx0, gy0, gx1 - gx0 + th, th);
            pctx.fillRect(gx0, gy0, th, gy1 - gy0);
            pctx.fillRect(gx1, gy0, th, gy1 - gy0);
        }
        pctx.globalAlpha = 1;
    }
    function drawShape(s) {
        var hit = s.st === 'hit';
        var a = hit ? 1 : shapeAlpha(s);
        if (a <= 0) return;
        var h, cx, cy;
        if (hit) {
            var ip = impactPos(s);
            h = ip.h; cx = Math.round(ip.x); cy = Math.round(ip.y);
        } else {
            h = shapeH(s.z); cx = Math.round(shapeX(s)); cy = Math.round(shapeCY(s));
        }
        var spr = sprite(s.kind, h, s.kind === 'dia' ? gemFrame(s) : 0);
        if (!hit) {
            // Shadow on the floor.
            pctx.globalAlpha = a * (s.row ? 0.22 : 0.3);
            pctx.fillStyle = T.ground;
            var sw = Math.max(2, Math.round(spr.width * 0.7));
            pctx.fillRect(cx - (sw >> 1), Math.round(rowY(s.z, 0)), sw, 1);
        }

        // Orbs roll; the diamond turns through its pre-drawn 3D steps;
        // triangles turn about their upright axis.
        var sx = 1, rot;
        if (s.kind === 'orb') {
            rot = clock * s.spin;
        } else if (s.kind === 'dia') {
            rot = Math.sin(clock * 0.0011 + s.phase) * 0.1;
        } else {
            var c = Math.cos(clock * s.spin + s.phase);
            sx = (c < 0 ? -1 : 1) * (0.22 + 0.78 * Math.abs(c));
            rot = Math.sin(clock * 0.0011 + s.phase) * 0.12;
        }
        pctx.globalAlpha = a;
        pctx.save();
        pctx.translate(cx, cy);
        pctx.rotate(rot);
        pctx.scale(sx, 1);
        pctx.drawImage(spr, -(spr.width >> 1), -(spr.height >> 1));
        pctx.restore();

        // Cracks, in the same turn as the glass.
        if (s.cracks.length) {
            var cr = Math.cos(rot), sr = Math.sin(rot);
            pctx.fillStyle = T.whiteCss;
            pctx.globalAlpha = a * 0.9;
            for (var k = 0; k < s.cracks.length; k++) {
                var seg = s.cracks[k];
                var n = Math.max(2, Math.round(h * 0.3));
                for (var j = 0; j <= n; j++) {
                    var t = j / n;
                    var lx = (seg[0] + (seg[2] - seg[0]) * t) * h * sx * (s.kind === 'tri' ? 0.6 : s.kind === 'dia' ? 0.62 : 1);
                    var ly = (seg[1] + (seg[3] - seg[1]) * t) * h;
                    pctx.fillRect(Math.round(cx + lx * cr - ly * sr), Math.round(cy + lx * sr + ly * cr), 1, 1);
                }
            }
        }

        if (s === target) {
            var hw = Math.ceil(spr.width / 2) + 2, hh = Math.ceil(spr.height / 2) + 2;
            var len = Math.max(2, Math.round(spr.height * 0.18));
            var x0 = cx - hw, y0 = cy - hh, x1 = cx + hw, y1 = cy + hh;
            pctx.globalAlpha = 1;
            pctx.fillStyle = (clock / 120 | 0) % 2 ? T.primaryCss : T.strongCss;
            pctx.fillRect(x0, y0, len, 1); pctx.fillRect(x0, y0, 1, len);
            pctx.fillRect(x1 - len + 1, y0, len, 1); pctx.fillRect(x1, y0, 1, len);
            pctx.fillRect(x0, y1, len, 1); pctx.fillRect(x0, y1 - len + 1, 1, len);
            pctx.fillRect(x1 - len + 1, y1, len, 1); pctx.fillRect(x1, y1 - len + 1, 1, len);
        }
        pctx.globalAlpha = 1;
    }
    // A tyre seen from behind: a narrow upright band. Its back face moves up
    // as the cart rolls forward, so the tread lines slide upward.
    function drawTyre(x, top) {
        var tw = Math.max(3, Math.round(wheelR * 0.9));
        var th = wheelR * 2;
        pctx.fillStyle = T.tyre;
        pctx.fillRect(x + 1, top, tw - 2, 1);
        pctx.fillRect(x, top + 1, tw, th - 2);
        pctx.fillRect(x + 1, top + th - 1, tw - 2, 1);
        pctx.fillStyle = T.tread;
        var gap = 3;
        var off = ((cam * TREAD_SPEED) % gap + gap) % gap;
        for (var y = gap - off; y < th - 1; y += gap) {
            pctx.fillRect(x + 1, top + Math.round(y), tw - 2, 1);
        }
    }
    function drawCannon() {
        if (!cannonSprite) buildCannon();
        var hurt = clock < hurtUntil && ((clock / 90) | 0) % 2 === 0;
        var pal = hurt ? PAL.hurt.css : PAL.cannon.css;
        // Cart: axle, tyres at each side, deck.
        var deckW = Math.round(cannonW * 1.3);
        var dx = Math.round(cannonX - deckW / 2);
        var tw = Math.max(3, Math.round(wheelR * 0.9));
        pctx.fillStyle = pal[2];
        pctx.fillRect(dx - tw, cannonY - 1, deckW + tw * 2, 2);
        drawTyre(dx - tw - 1, cannonY - wheelR);
        drawTyre(dx + deckW + 1, cannonY - wheelR);
        pctx.fillStyle = pal[2];
        pctx.fillRect(dx - 1, cannonY - 3, deckW + 2, 4);
        pctx.fillStyle = pal[1];
        pctx.fillRect(dx, cannonY - 2, deckW, 2);
        pctx.drawImage(hurt ? hurtSprite : cannonSprite, Math.round(cannonX - cannonW / 2), cannonY - 2 - cannonH);

        // Barrel: wide at the turret, narrow at the muzzle, so it reads as
        // pointing ahead into the distance rather than straight up.
        var px0 = cannonX, py0 = pivotY() - 2;
        var len = barrelReach();
        var ux = Math.sin(aim), uy = -Math.cos(aim);
        var nx = -uy, ny = ux;
        var baseW = barrelW * 1.6, tipW = Math.max(2, barrelW * 0.7);
        var i, t, w;
        pctx.fillStyle = pal[2];
        for (i = 0; i <= len; i++) {
            t = i / len; w = Math.round(baseW + (tipW - baseW) * t) + 2;
            pctx.fillRect(Math.round(px0 + ux * i - w / 2), Math.round(py0 + uy * i - w / 2), w, w);
        }
        pctx.fillStyle = pal[0];
        for (i = 0; i <= len; i++) {
            t = i / len; w = Math.round(baseW + (tipW - baseW) * t);
            pctx.fillRect(Math.round(px0 + ux * i - w / 2), Math.round(py0 + uy * i - w / 2), w, w);
        }
        pctx.fillStyle = pal[3];
        for (i = 1; i <= len - 2; i++) {
            t = i / len; w = baseW + (tipW - baseW) * t;
            pctx.fillRect(Math.round(px0 + ux * i - nx * w * 0.25), Math.round(py0 + uy * i - ny * w * 0.25), 1, 1);
        }
        // Muzzle ring.
        var mx = px0 + ux * len, my = py0 + uy * len;
        var rw = Math.round(tipW) + 2;
        pctx.fillStyle = pal[1];
        pctx.fillRect(Math.round(mx - rw / 2), Math.round(my - rw / 2), rw, rw);
        pctx.fillStyle = pal[2];
        pctx.fillRect(Math.round(mx - 1), Math.round(my - 1), 2, 2);
        if (clock < flashUntil) {
            pctx.fillStyle = T.whiteCss;
            pctx.fillRect(Math.round(mx) - 2, Math.round(my) - 2, 4, 4);
            pctx.fillStyle = T.primaryCss;
            pctx.fillRect(Math.round(mx + ux * 3) - 1, Math.round(my + uy * 3) - 1, 3, 3);
        }
    }
    // Balls fly in a slight arc and shrink with distance.
    function drawShots() {
        for (var i = 0; i < shots.length; i++) {
            var b = shots[i];
            var tx = shapeX(b.shape), ty = shapeCY(b.shape);
            var arc = Math.min(H * 0.08, Math.abs(ty - b.sy) * 0.25);
            for (var tr = 2; tr >= 0; tr--) {
                var t = clamp((clock - b.t) / SHOT_MS - tr * 0.1, 0, 1);
                var x = b.sx + (tx - b.sx) * t;
                var y = b.sy + (ty - b.sy) * t - Math.sin(t * Math.PI) * arc;
                var r = Math.max(1, Math.round((b.final ? 3 : 2) * (1 - t * 0.5)));
                pctx.globalAlpha = 1 - tr * 0.35;
                pctx.fillStyle = tr ? T.primaryCss : T.whiteCss;
                pctx.fillRect(Math.round(x) - (r >> 1), Math.round(y) - r, r, r * 2);
                pctx.fillRect(Math.round(x) - r, Math.round(y) - (r >> 1), r * 2, r);
            }
        }
        pctx.globalAlpha = 1;
    }
    function drawShards() {
        for (var i = 0; i < PARTICLES; i++) {
            if (pLife[i] <= 0) continue;
            pctx.globalAlpha = Math.min(1, pLife[i] / pMax[i] * 1.6);
            pctx.fillStyle = pCol[i];
            var c = Math.cos(pAng[i]), s = Math.sin(pAng[i]);
            for (var k = 0; k < pLen[i]; k++) pctx.fillRect(Math.round(pX[i] + c * k), Math.round(pY[i] + s * k), 1, 1);
        }
        pctx.fillStyle = T.whiteCss;
        for (var r = 0; r < rings.length; r++) {
            var ring = rings[r];
            pctx.globalAlpha = Math.max(0, ring.life);
            for (var k2 = 0; k2 < 18; k2++) {
                var a = k2 / 18 * Math.PI * 2;
                pctx.fillRect(Math.round(ring.x + Math.cos(a) * ring.r), Math.round(ring.y + Math.sin(a) * ring.r), 1, 1);
            }
        }
        pctx.globalAlpha = 1;
    }
    function drawWords() {
        wctx.clearRect(0, 0, el.words.width, el.words.height);
        var scale = PX * dpr;
        for (var i = 0; i < shapes.length; i++) {
            var s = shapes[i];
            if (s.st !== 'live') continue;
            var a = shapeAlpha(s);
            if (a <= 0) continue;
            var n = Math.min(1, nearness(s.z));
            var size = Math.round((11 + 8 * n) * dpr);
            wctx.font = '700 ' + size + 'px ' + fontStack;
            var x = shapeX(s) * scale;
            var y = (rowY(s.z, s.row) + shapeH(s.z) * 0.08) * scale + 3 * dpr;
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
            wctx.fillStyle = s.err && clock - s.err < 160 ? T.errorCss : s === target ? T.strongCss : T.textCss;
            wctx.fillText(rest, left + doneW, y);
        }
        wctx.globalAlpha = 1;
    }
    function byDepth(a, b) { return b.z - a.z; }
    function draw() {
        pctx.clearRect(0, 0, W, H);
        var shake = clock < shakeUntil ? Math.round((Math.random() - 0.5) * 3) : 0;
        pctx.save();
        pctx.translate(shake, 0);
        drawWorld();
        shapes.sort(byDepth);
        for (var i = 0; i < shapes.length; i++) drawShape(shapes[i]);
        drawShots();
        drawCannon();
        drawShards();
        pctx.restore();
        if (clock < redUntil) {
            pctx.globalAlpha = 0.28 * (redUntil - clock) / 380;
            pctx.fillStyle = T.errorCss;
            pctx.fillRect(0, 0, W, H);
            pctx.globalAlpha = 1;
        }
        drawWords();
    }

    // ── Loop ──
    var raf = 0;
    var lastFrame = 0;
    function frame(now) {
        if (!el) { raf = 0; return; }
        raf = requestAnimationFrame(frame);
        var dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
        lastFrame = now;
        clock = now;
        if (state !== 'paused') update(dt);
        draw();
    }
    function startLoop() {
        if (raf) return;
        lastFrame = clock = performance.now();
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
            li('<img alt="" src="' + heartIcon() + '" width="22" height="20">', 'Your cart rolls forward. A shape that reaches it crashes in and costs a heart.') +
            li('', 'Every letter fires a ball; the last one shatters the glass. Tab restarts.');
    }

    // ── Start / restart ──
    function beginRun() {
        clock = performance.now();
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
        spawnAt(0.95);
        nextSpawnW = 0.95 + p.gap;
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
        readTheme();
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
        if (state !== 'run' && state !== 'impact' && state !== 'reset' && state !== 'rewind') return;
        pausedFrom = state;
        pausedAt = performance.now();
        state = 'paused';
        setHint('Paused · press Esc or type to go on');
    }
    function resume() {
        if (state !== 'paused') return;
        var gap = performance.now() - pausedAt;
        state = pausedFrom;
        animStart += gap;
        for (var i = 0; i < shots.length; i++) shots[i].t += gap;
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
        clock = performance.now();
        onLetter(k);
    }

    // ── Mount / unmount / destroy ──
    var styleEl = null;
    function mount(root) {
        if (el) unmount();
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'ts-style';
            styleEl.textContent = CSS;
            document.head.appendChild(styleEl);
        }
        root.classList.add('ts-page');
        root.innerHTML = MARKUP;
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
        target = null;
        el = null;
        pctx = wctx = null;
    }

    // Leaving the game: drop everything, including this script, so nothing of
    // it stays loaded. The router loads it again on the next visit.
    function destroy() {
        unmount();
        if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
        styleEl = null;
        if (audio && audio.close) audio.close().catch(function () { /* ignore */ });
        audio = master = noise = null;
        spriteCache = {};
        cannonSprite = null;
        heartUrl = null;
        fallbackBuckets = null;
        LISTS.forEach(function (L) { L.promise = null; L.buckets = null; });
        for (var i = 0; i < PARTICLES; i++) pCol[i] = null;
        document.querySelectorAll('script[data-usertypo-lazy*="' + SCRIPT_MATCH + '"]').forEach(function (s) {
            if (s.parentNode) s.parentNode.removeChild(s);
        });
        if (window.usertypoTypeShooter === api) delete window.usertypoTypeShooter;
    }

    // Read-only snapshot for debugging from the console.
    function peek() {
        return {
            state: state, level: level, lives: lives, kills: kills, coins: coins, cam: cam,
            shapes: shapes.map(function (s) {
                return { word: s.word, kind: s.kind, row: s.row, z: Math.round(s.z * 100) / 100, st: s.st, cracks: s.cracks.length };
            }),
        };
    }

    var api = { mount: mount, unmount: unmount, destroy: destroy, peek: peek };
    window.usertypoTypeShooter = api;
})();
