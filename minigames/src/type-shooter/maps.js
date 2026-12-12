/**
 * Type Shooter maps: a pixel-art scene for each level, 1 to 10 (later levels
 * get a random one). Loaded by the router with game.js, only on
 * /minigames/type-shooter; game.js's destroy() removes this script and its
 * global too. previews.js (the hub background and the rules page preview)
 * doesn't use it.
 *
 * After level 10 each level gets a random map (never the one before).
 *
 *   1 Meadow at dawn     6 Volcano
 *   2 Desert canyon      7 Crystal cave
 *   3 Snowy pines        8 Blossom garden
 *   4 Neon city          9 Jungle ruins
 *   5 Coral reef        10 Space station
 *
 * The maps are a layer over the site's own background (theme colour or image),
 * on a fixed canvas behind the whole page, lined up with the game field. They
 * are recoloured from the theme: every colour is mapped by its brightness onto
 * a ramp from the theme background to the theme text, keeping a little of its
 * own colour (KEEP). Sky and floor are partly see-through, so on a black theme
 * a forest is mostly black with grey-green trees, and an image background
 * still shows through.
 *
 * Each map has three layers, all drawn at the game's low resolution so they
 * come out as crisp pixels:
 *   - the sky (or a cave ceiling) with far hills, skylines and so on, painted
 *     once per size into its own canvas;
 *   - the floor, worked out per pixel each frame from the world position under
 *     it (classic "mode 7"), so it slides toward you as the cannon rolls. The
 *     patterns come from hashes of world cells, not from a repeating tile, so
 *     the ground never repeats. Far away it fades into the horizon colour in a
 *     few dithered steps;
 *   - props beside the track (trees, cacti, lamps, crystals...), picked per
 *     slot by a hash of the slot's world position: which prop, how far out,
 *     how big and which way it faces. No stretch of road repeats.
 * Plus a few particles drifting in front (snow, bubbles, embers...).
 *
 * Cost: one floor pass per frame (about 50k pixels with a lookup each; the
 * fogged rows near the horizon are filled in one go, and a still camera skips
 * the pass), one sky drawImage and around 20 prop drawImages. During the 1.4 s
 * crossfade between two maps both are drawn. The next level's map is built a
 * moment after a level starts, so changing level doesn't stall.
 *
 * API: window.usertypoShooterMaps.create() returns a renderer:
 *   theme({ bg, text })     theme colours ([r, g, b]); rebuilds what depends on them
 *   place({ W, H, cx, horizonY, groundY, spreadX, depth })   the canvas size
 *                           and where the track is on it (cheap; call per frame)
 *   level(n, now)           pick level n's map (crossfades if it changed)
 *   back(ctx, cam, now)     sky and floor
 *   props(ctx, cam, zFrom, zTo)   props with zTo < z <= zFrom, far to near
 *   front(ctx, now)         particles
 *   gateCss()               the gates' colour for this map
 *   name(n)                 a level's map name
 *   FAR                     the farthest z a prop is drawn at
 *   destroy()
 */
(function () {
    'use strict';

    if (window.usertypoShooterMaps) return;

    var FADE_MS = 1400;
    var PROP_STEP = 0.11;       // world units between prop slots (each side)
    var PROP_FAR = 2.4;
    var FOG_FROM = 0.25, FOG_TO = 1.7;
    var KEEP = 0.28;            // how much of a map's own colour survives the theme
    var SKY_A = 0.85, FLOOR_A = 0.45, PART_A = 0.8;
    var WIDE = 1.4;             // props reach this much farther out (the backdrop is wider than the field)
    var BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(function (v) { return (v + 0.5) / 16; });

    // ── Small helpers ──
    function P(c, a) { return (((a == null ? 255 : a) << 24) | (c[2] << 16) | (c[1] << 8) | c[0]) >>> 0; }
    function mix(a, b, t) { return [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)]; }
    function css(c, a) { return a == null ? 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')' : 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; }
    function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

    // ── Theme colouring ──
    var TH = { bg: [0, 0, 0], text: [200, 200, 200] }, themeSig = '', tintCache = new Map(), inkCache = {};
    function tint(c) {
        var l = clamp((0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255 * 1.15, 0, 1);
        return mix(mix(TH.bg, TH.text, l), c, KEEP);
    }
    function tintPacked(c, alpha) {
        var a = c >>> 24;
        if (!a) return 0;
        var key = (c & 0xffffff) * 256 + Math.round(a * alpha);
        var out = tintCache.get(key);
        if (out === undefined) {
            out = P(tint([c & 255, (c >>> 8) & 255, (c >>> 16) & 255]), Math.round(a * alpha));
            tintCache.set(key, out);
        }
        return out;
    }
    // A particle colour ('rgb(r,g,b)') in theme colours.
    function ink(str) {
        var out = inkCache[str];
        if (!out) {
            var m = str.match(/\d+/g).map(Number);
            out = inkCache[str] = css(tint(m));
        }
        return out;
    }
    function hash(x, y, s) {
        var n = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(s | 0, 1442695041)) | 0;
        n = Math.imul(n ^ (n >>> 13), 1274126177);
        return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    }
    function cell(a, b, s) { return hash(Math.floor(a), Math.floor(b), s); }
    function frac(x) { return x - Math.floor(x); }
    function rng(seed) {
        var a = seed >>> 0;
        return function () {
            a = (a + 0x6D2B79F5) | 0;
            var t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }
    function vn1(x, s) {
        var i = Math.floor(x), f = x - i;
        f = f * f * (3 - 2 * f);
        var a = hash(i, 0, s), b = hash(i + 1, 0, s);
        return a + (b - a) * f;
    }
    function fbm1(x, s) { return vn1(x, s) * 0.6 + vn1(x * 2.3, s + 7) * 0.28 + vn1(x * 5.1, s + 13) * 0.12; }

    // ── A pixel buffer: sprites and skies are painted into these ──
    function Px(w, h) { this.w = w; this.h = h; this.d = new Uint32Array(w * h); }
    Px.prototype.set = function (x, y, c) {
        x = Math.floor(x); y = Math.floor(y);
        if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.d[y * this.w + x] = c;
    };
    Px.prototype.get = function (x, y) { return x >= 0 && y >= 0 && x < this.w && y < this.h ? this.d[y * this.w + x] : 0; };
    Px.prototype.rect = function (x, y, w, h, c) {
        x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
        for (var j = 0; j < h; j++) for (var i = 0; i < w; i++) this.set(x + i, y + j, c);
    };
    // Filled ellipse; with a light and a dark colour it is shaded from the top left.
    Px.prototype.ell = function (cx, cy, rx, ry, c, cl, cd) {
        for (var y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
            for (var x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
                var dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry;
                if (dx * dx + dy * dy > 1) continue;
                var col = c;
                if (cl != null) {
                    var n = -dx * 0.6 - dy * 0.8;
                    col = n > 0.45 ? cl : n < -0.35 ? cd : c;
                }
                this.set(x, y, col);
            }
        }
    };
    Px.prototype.tri = function (ax, ay, bx, by, cx, cy, c) {
        var x0 = Math.floor(Math.min(ax, bx, cx)), x1 = Math.ceil(Math.max(ax, bx, cx));
        var y0 = Math.floor(Math.min(ay, by, cy)), y1 = Math.ceil(Math.max(ay, by, cy));
        var area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        if (!area) return;
        for (var y = y0; y <= y1; y++) {
            for (var x = x0; x <= x1; x++) {
                var px = x + 0.5, py = y + 0.5;
                var w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
                var w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
                if (w0 >= 0 && w1 >= 0 && w0 + w1 <= 1) this.set(x, y, c);
            }
        }
    };
    Px.prototype.line = function (x0, y0, x1, y1, c, th) {
        th = th || 1;
        var steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
        for (var i = 0; i <= steps; i++) {
            var x = x0 + (x1 - x0) * i / steps, y = y0 + (y1 - y0) * i / steps;
            this.rect(x - (th - 1) / 2, y - (th - 1) / 2, th, th, c);
        }
    };
    // A dark rim around everything painted so far.
    Px.prototype.outline = function (c) {
        var w = this.w, h = this.h, src = this.d.slice();
        for (var y = 0; y < h; y++) {
            for (var x = 0; x < w; x++) {
                var i = y * w + x;
                if (src[i] >>> 24) continue;
                if ((x > 0 && src[i - 1] >>> 24 === 255) || (x < w - 1 && src[i + 1] >>> 24 === 255) ||
                    (y > 0 && src[i - w] >>> 24 === 255) || (y < h - 1 && src[i + w] >>> 24 === 255)) this.d[i] = c;
            }
        }
        return this;
    };
    // To a canvas in theme colours (alpha: how see-through; topFade: fade the
    // top part out, so the sky is faint behind the header).
    Px.prototype.canvas = function (flip, alpha, topFade) {
        var cv = document.createElement('canvas');
        cv.width = this.w;
        cv.height = this.h;
        var w = this.w, data = new Uint32Array(w * this.h);
        for (var y = 0; y < this.h; y++) {
            var a = (alpha == null ? 1 : alpha) * (topFade ? clamp(0.15 + (y / this.h) * 1.4, 0.15, 1) : 1);
            a = Math.round(a * 16) / 16;      // a few alpha steps keep the tint cache small
            for (var x = 0; x < w; x++) data[y * w + x] = tintPacked(this.d[y * w + (flip ? w - 1 - x : x)], a);
        }
        cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data.buffer), w, this.h), 0, 0);
        return cv;
    };
    // Sky: a vertical gradient through the stops, in dithered steps.
    Px.prototype.grad = function (stops) {
        for (var y = 0; y < this.h; y++) {
            var f = (y + 0.5) / this.h, k = 0;
            while (k < stops.length - 2 && f > stops[k + 1][0]) k++;
            var t = clamp((f - stops[k][0]) / (stops[k + 1][0] - stops[k][0]), 0, 1) * 4;
            var i0 = Math.min(3, Math.floor(t)), ft = t - i0;
            var c0 = P(mix(stops[k][1], stops[k + 1][1], i0 / 4)), c1 = P(mix(stops[k][1], stops[k + 1][1], (i0 + 1) / 4));
            for (var x = 0; x < this.w; x++) this.d[y * this.w + x] = ft > BAYER[((y & 3) << 2) + (x & 3)] ? c1 : c0;
        }
    };
    // A ridge of hills from `base` (px from the top) up by `amp`, filled to the bottom.
    Px.prototype.ridge = function (base, amp, scale, seed, c, sharp) {
        for (var x = 0; x < this.w; x++) {
            var n = fbm1(x / scale, seed);
            if (sharp) n = 1 - Math.abs(n * 2 - 1);
            var top = Math.round(base - amp * n);
            for (var y = Math.max(0, top); y < this.h; y++) this.d[y * this.w + x] = c;
        }
    };
    // A soft dithered halo.
    Px.prototype.glow = function (cx, cy, r, c, strength) {
        strength = strength || 0.7;
        for (var y = Math.floor(cy - r); y <= cy + r; y++) {
            for (var x = Math.floor(cx - r); x <= cx + r; x++) {
                var d = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy)) / r;
                if (d < 1 && (1 - d) * strength > BAYER[((y & 3) << 2) + (x & 3)]) this.set(x, y, c);
            }
        }
    };
    Px.prototype.stars = function (r, n, cols, maxY) {
        for (var i = 0; i < n; i++) {
            var x = r() * this.w, y = r() * maxY, c = P(cols[Math.floor(r() * cols.length)]);
            this.set(x, y, c);
            if (r() < 0.08) { this.set(x - 1, y, c); this.set(x + 1, y, c); this.set(x, y - 1, c); this.set(x, y + 1, c); }
        }
    };
    Px.prototype.cloud = function (r, cx, cy, size, light, dark) {
        var n = 3 + Math.floor(r() * 3);
        for (var i = 0; i < n; i++) {
            var ox = (i - (n - 1) / 2) * size * 0.8 + (r() - 0.5) * size * 0.4;
            var rr = size * (0.6 + r() * 0.5);
            this.ell(cx + ox, cy - rr * 0.3, rr * 1.2, rr * 0.7, P(light), P(light), P(dark));
        }
        this.rect(cx - n * size * 0.5, cy, n * size, 1, P(dark));
    };

    // ── Sprite builders shared by the maps ──
    var OUT = P([16, 14, 20]);
    function tree(r, w, h, trunk, leaf, leafL, leafD, extra) {
        var s = new Px(w, h), tw = Math.max(2, Math.round(w * 0.12));
        s.rect(w / 2 - tw / 2, h * 0.5, tw, h * 0.5, P(trunk));
        s.rect(w / 2 - tw / 2, h * 0.5, 1, h * 0.5, P(mix(trunk, [255, 255, 255], 0.2)));
        var n = 4 + Math.floor(r() * 3);
        for (var i = 0; i < n; i++) {
            var a = r() * Math.PI * 2, d = r() * w * 0.18;
            var rr = w * (0.18 + r() * 0.12);
            s.ell(w / 2 + Math.cos(a) * d * 1.3, h * 0.36 + Math.sin(a) * d, rr, rr * 0.9, P(leaf), P(leafL), P(leafD));
        }
        s.ell(w / 2, h * 0.3, w * 0.28, h * 0.22, P(leaf), P(leafL), P(leafD));
        if (extra) for (var k = 0; k < 14; k++) {
            var ex = w / 2 + (r() - 0.5) * w * 0.7, ey = h * 0.36 + (r() - 0.5) * h * 0.4;
            if (s.get(ex, ey)) s.set(ex, ey, P(extra));
        }
        return s.outline(OUT);
    }
    function rock(r, w, h, c, cl, cd, cap) {
        var s = new Px(w, h);
        s.ell(w / 2, h * 0.62, w * 0.46, h * 0.42, P(c), P(cl), P(cd));
        if (r() < 0.7) s.ell(w * (0.3 + r() * 0.4), h * 0.5, w * 0.24, h * 0.3, P(c), P(cl), P(cd));
        s.rect(0, h - 1, w, 1, 0);
        if (cap) for (var x = 0; x < w; x++) for (var y = 0; y < h; y++) if (s.get(x, y)) { s.set(x, y, P(cap)); s.set(x, y + 1, P(cap)); break; }
        return s.outline(OUT);
    }
    function pine(r, w, h, c, cl, cd, trunk, snow) {
        var s = new Px(w, h), tiers = 3 + Math.floor(r() * 2);
        s.rect(w / 2 - 1.5, h * 0.82, 3, h * 0.18, P(trunk));
        for (var i = 0; i < tiers; i++) {
            var top = h * (0.02 + i * 0.2), bot = Math.min(h * 0.86, top + h * 0.34), half = w * (0.22 + i * 0.09);
            s.tri(w / 2, top, w / 2 - half, bot, w / 2, bot, P(cl));
            s.tri(w / 2, top, w / 2, bot, w / 2 + half, bot, P(c));
            s.rect(w / 2 - half, bot - 1, half * 2, 1, P(cd));
            if (snow) {
                for (var x = Math.floor(w / 2 - half); x < w / 2 + half; x++) {
                    var yy = bot - 2 - Math.abs(x - w / 2) * 0.1;
                    if (r() < 0.75) s.set(x, yy, P(snow));
                }
                s.set(w / 2, top, P(snow)); s.set(w / 2 - 1, top + 1, P(snow)); s.set(w / 2, top + 1, P(snow));
            }
        }
        return s.outline(OUT);
    }
    function poleLamp(w, h, pole, head, light) {
        var s = new Px(w, h);
        s.rect(w / 2 - 1, h * 0.12, 2, h * 0.88, P(pole));
        s.rect(w / 2 - 2, h - 3, 4, 3, P(pole));
        s.rect(w / 2 - 1, h * 0.12, w * 0.4, 2, P(pole));
        s.rect(w / 2 + w * 0.2, h * 0.12 + 2, w * 0.3, 2, P(head));
        s.glow(w / 2 + w * 0.35, h * 0.16 + 4, w * 0.5, P(light, 150), 0.9);
        s.rect(w / 2 + w * 0.22, h * 0.12 + 3, w * 0.26, 1, P(light));
        return s;
    }

    // ── The maps ──
    // floor(u, v, z, t) → index into pal. u: across (|u| < 1 is the track, the
    // gates stand at 1.06); v: world depth; z: distance from the cannon; t: ms.
    var MAPS = [
        {
            name: 'Meadow',
            gate: [240, 220, 170],
            paintSky: function (s, r) {
                var w = s.w, h = s.h;
                s.glow(w * 0.7, h * 0.86, h * 0.5, P([255, 220, 160]), 0.6);
                s.ell(w * 0.7, h * 0.86, h * 0.2, h * 0.2, P([255, 236, 180]));
                for (var i = 0; i < 4; i++) s.cloud(r, r() * w, h * (0.15 + r() * 0.35), h * (0.04 + r() * 0.04), [246, 206, 196], [190, 140, 160]);
                s.ridge(h * 0.86, h * 0.3, w / 6, 11, P([126, 140, 160]));
                s.ridge(h * 0.94, h * 0.2, w / 10, 12, P([86, 118, 100]));
                s.ridge(h * 1.0, h * 0.08, w / 16, 13, P([96, 128, 98]));
            },
            pal: [[52, 98, 50], [70, 125, 58], [92, 150, 70], [235, 130, 170], [245, 215, 90], [150, 112, 72], [124, 90, 58], [190, 170, 140], [80, 70, 50], [240, 240, 230]],
            floor: function (u, v, z) {
                var au = Math.abs(u), h;
                if (au < 0.94) {
                    if (z < 0.5 && cell(u * 60, v * 110, 5) < 0.02) return 7;
                    h = cell(u * 30, v * 52, 1);
                    return h < 0.35 ? 6 : 5;
                }
                if (au < 1.04) return cell(u * 30, v * 60, 2) < 0.5 ? 8 : 0;
                var band = Math.floor(v * 6) & 1;
                h = cell(u * 12, v * 20, 3);
                if (z < 0.6) {
                    var f = cell(u * 40, v * 70, 4);
                    if (f < 0.02) return f < 0.007 ? 3 : f < 0.014 ? 4 : 9;
                }
                return band ? (h < 0.25 ? 0 : 1) : (h < 0.25 ? 1 : 2);
            },
            density: 0.62,
            props: function (r) {
                var out = [], i;
                for (i = 0; i < 4; i++) out.push({ spr: tree(r, 34, 46, [110, 76, 50], [60, 130, 60], [100, 170, 80], [40, 90, 48], i & 1 ? [240, 120, 140] : null), h: 0.7, u0: 1.25, u1: 2.8, w: 3 });
                for (i = 0; i < 2; i++) {
                    var b = new Px(24, 13);
                    b.ell(8, 8, 7, 5, P([66, 140, 64]), P([104, 178, 86]), P([44, 98, 50]));
                    b.ell(16, 7, 8, 6, P([66, 140, 64]), P([104, 178, 86]), P([44, 98, 50]));
                    b.set(7, 5, P([250, 230, 120])); b.set(15, 4, P([240, 130, 160]));
                    out.push({ spr: b.outline(OUT), h: 0.16, u0: 1.12, u1: 2.2, w: 2 });
                }
                for (i = 0; i < 2; i++) out.push({ spr: rock(r, 18, 12, [140, 140, 136], [180, 178, 170], [96, 96, 96]), h: 0.11, u0: 1.12, u1: 2.4, w: 1 });
                return out;
            },
            particles: function (g, t, W, H, a) {      // pollen drifting in the light
                g.fillStyle = ink('rgb(255,236,160)');
                for (var i = 0; i < 36; i++) {
                    var x = (hash(i, 1, 1) * W + t * 0.006 * (0.5 + hash(i, 2, 1)) + Math.sin(t * 0.001 + i) * 6) % W;
                    var y = (hash(i, 3, 1) * H * 0.9 + Math.sin(t * 0.0013 + i * 2) * 8);
                    g.globalAlpha = a * (0.35 + 0.35 * Math.sin(t * 0.003 + i));
                    g.fillRect(Math.round(x), Math.round(y), 1, 1);
                }
            },
        },
        {
            name: 'Desert canyon',
            gate: [255, 220, 150],
            paintSky: function (s, r) {
                var w = s.w, h = s.h, i;
                s.glow(w * 0.28, h * 0.5, h * 0.42, P([255, 226, 160]), 0.7);
                s.ell(w * 0.28, h * 0.5, h * 0.15, h * 0.15, P([255, 244, 200]));
                // Mesas: flat-topped rocks with sloping sides.
                var cols = [[164, 92, 84], [140, 72, 64]];
                for (var layer = 0; layer < 2; layer++) {
                    for (i = 0; i < 4; i++) {
                        var cx = r() * w, mw = w * (0.08 + r() * 0.12), top = h * (0.45 + layer * 0.15 + r() * 0.15), slope = h * 0.25;
                        for (var y = Math.floor(top); y < h; y++) {
                            var grow = (y - top) / slope * mw * 0.3;
                            s.rect(cx - mw / 2 - grow, y, mw + grow * 2, 1, P(cols[layer]));
                        }
                        s.rect(cx - mw / 2, top, mw, 1, P(mix(cols[layer], [255, 200, 150], 0.35)));
                    }
                }
                s.ridge(h * 1.0, h * 0.1, w / 8, 21, P([214, 156, 104]));
            },
            pal: [[214, 170, 110], [232, 192, 130], [186, 140, 90], [160, 120, 85], [135, 100, 72], [110, 85, 65], [120, 90, 60], [240, 230, 210]],
            floor: function (u, v, z) {
                var au = Math.abs(u);
                if (au < 0.96) {
                    var cu = u * 6, cv = v * 10, h = cell(cu, cv, 5);
                    if (z < 0.9 && (frac(cu) < 0.05 || frac(cv) < 0.06) && h < 0.5) return 4;
                    return h < 0.3 ? 4 : 3;
                }
                if (au < 1.04) return 6;
                var rr = v * 14 + Math.sin(u * 2.2 + v * 1.3) * 0.8, f = frac(rr);
                if (z < 0.6 && cell(u * 40, v * 60, 6) < 0.012) return 5;
                return f < 0.18 ? 2 : f < 0.32 ? 1 : 0;
            },
            density: 0.42,
            props: function (r) {
                var out = [], i;
                for (i = 0; i < 3; i++) {
                    var s = new Px(22, 42), cG = P([70, 140, 80]), cL = P([110, 180, 100]), cD = P([46, 100, 60]);
                    s.rect(8, 4, 6, 38, cG); s.rect(8, 4, 2, 38, cL); s.rect(13, 4, 1, 38, cD); s.ell(11, 5, 3, 3, cG);
                    var ay = 14 + Math.floor(r() * 8);
                    s.rect(2, ay, 6, 4, cG); s.rect(2, ay - 10, 4, 12, cG); s.rect(2, ay - 10, 1, 12, cL); s.ell(4, ay - 10, 2, 2, cG);
                    if (r() < 0.8) { var by = 10 + Math.floor(r() * 10); s.rect(14, by, 6, 4, cG); s.rect(16, by - 8, 4, 10, cG); s.rect(19, by - 8, 1, 10, cD); s.ell(18, by - 8, 2, 2, cG); }
                    if (r() < 0.5) { s.set(11, 1, P([250, 120, 160])); s.set(10, 1, P([250, 120, 160])); }
                    out.push({ spr: s.outline(OUT), h: 0.55, u0: 1.2, u1: 2.6, w: 3 });
                }
                for (i = 0; i < 2; i++) out.push({ spr: rock(r, 26, 16, [176, 108, 80], [210, 146, 106], [130, 76, 60]), h: 0.2, u0: 1.15, u1: 2.6, w: 2 });
                var d = new Px(26, 16), bc = P([120, 90, 60]);
                for (i = 0; i < 6; i++) d.line(13, 15, 13 + (r() - 0.5) * 24, 2 + r() * 8, bc);
                out.push({ spr: d, h: 0.18, u0: 1.12, u1: 2.2, w: 1 });
                return out;
            },
            particles: function (g, t, W, H, a) {      // blowing sand
                g.fillStyle = ink('rgb(250,220,170)');
                for (var i = 0; i < 40; i++) {
                    var sp = 0.05 + hash(i, 1, 2) * 0.08;
                    var x = (hash(i, 2, 2) * W + t * sp) % (W + 20) - 10;
                    var y = H * (0.45 + hash(i, 3, 2) * 0.55) + Math.sin(t * 0.002 + i) * 3;
                    g.globalAlpha = a * 0.45;
                    g.fillRect(Math.round(x), Math.round(y), 2 + Math.round(hash(i, 4, 2) * 3), 1);
                }
            },
        },
        {
            name: 'Snowy pines',
            gate: [190, 230, 255],
            paintSky: function (s, r) {
                var w = s.w, h = s.h, x, y;
                s.stars(r, Math.round(w * h / 90), [[255, 255, 255], [190, 210, 255], [255, 240, 200]], h * 0.8);
                // Aurora: dithered curtains.
                for (x = 0; x < w; x++) {
                    var top = h * 0.18 + Math.sin(x * 0.03) * h * 0.08 + vn1(x / 30, 31) * h * 0.1, len = h * (0.15 + vn1(x / 18, 32) * 0.2);
                    for (y = 0; y < len; y++) if ((1 - y / len) * 0.55 > BAYER[(((Math.round(top) + y) & 3) << 2) + (x & 3)]) s.set(x, top + y, P(y < 2 ? [170, 255, 210] : [70, 210, 150]));
                }
                s.ell(w * 0.82, h * 0.3, h * 0.1, h * 0.1, P([230, 236, 255]));
                s.set(w * 0.82 - 2, h * 0.3 - 1, P([196, 204, 230])); s.set(w * 0.82 + 1, h * 0.3 + 2, P([196, 204, 230]));
                s.glow(w * 0.82, h * 0.3, h * 0.25, P([180, 200, 255]), 0.35);
                // Rows of pines on the hills.
                var rows = [[h * 0.78, [32, 56, 88]], [h * 0.9, [24, 42, 68]]];
                rows.forEach(function (row, k) {
                    s.ridge(row[0] + h * 0.06, h * 0.06, w / 10, 33 + k, P(row[1]));
                    for (x = -4; x < w + 4; x += 2 + r() * 4) {
                        var th = h * (0.08 + r() * 0.1);
                        s.tri(x, row[0] - th, x - th * 0.35, row[0] + 2, x + th * 0.35, row[0] + 2, P(row[1]));
                    }
                });
                s.ridge(h * 1.0, h * 0.06, w / 12, 35, P([96, 118, 160]));
            },
            pal: [[148, 166, 202], [178, 196, 228], [118, 136, 178], [116, 130, 170], [94, 108, 148], [240, 248, 255], [84, 96, 136], [150, 190, 220]],
            floor: function (u, v, z, t) {
                var au = Math.abs(u);
                if (au < 0.95) {
                    var lane = Math.abs(au - 0.45);
                    if (lane < 0.06) return 4;
                    if (z < 0.6 && cell(u * 14, v * 22, 7) < 0.06) return 4;
                    return 3;
                }
                if (au < 1.04) return 6;
                var sd = Math.sin(u * 3.1 + v * 2) + Math.sin(v * 7.3 - u * 1.7);
                if (z < 0.7) {
                    var sp = hash(Math.floor(u * 50), Math.floor(v * 80), Math.floor(t / 260));
                    if (sp < 0.006) return 5;
                }
                return sd > 1.1 ? 1 : sd < -1 ? 2 : 0;
            },
            anim: true,
            density: 0.66,
            props: function (r) {
                var out = [], i;
                for (i = 0; i < 4; i++) out.push({ spr: pine(r, 30, 56, [30, 90, 70], [50, 120, 90], [20, 60, 50], [90, 60, 40], [236, 244, 255]), h: 0.85, u0: 1.2, u1: 3, w: 4 });
                var sm = new Px(16, 24), wh = P([240, 246, 255]), wl = P([255, 255, 255]), wd = P([180, 196, 225]);
                sm.ell(8, 18, 6, 6, wh, wl, wd); sm.ell(8, 9, 4.5, 4.5, wh, wl, wd);
                sm.rect(4, 2, 8, 2, P([40, 40, 50])); sm.rect(5, 0, 6, 3, P([40, 40, 50]));
                sm.set(7, 8, OUT); sm.set(10, 8, OUT); sm.set(9, 10, P([255, 140, 40])); sm.set(10, 10, P([255, 140, 40]));
                sm.rect(3, 13, 10, 1, P([200, 60, 60]));
                out.push({ spr: sm.outline(OUT), h: 0.24, u0: 1.15, u1: 1.8, w: 1 });
                for (i = 0; i < 2; i++) out.push({ spr: rock(r, 20, 13, [110, 118, 140], [150, 158, 180], [80, 86, 106], [240, 246, 255]), h: 0.12, u0: 1.12, u1: 2.4, w: 1 });
                return out;
            },
            particles: function (g, t, W, H, a) {      // snowfall
                g.fillStyle = ink('rgb(245,250,255)');
                for (var i = 0; i < 80; i++) {
                    var sp = 0.012 + hash(i, 1, 3) * 0.02;
                    var x = ((hash(i, 2, 3) * W + Math.sin(t * 0.001 + i) * 5 + t * 0.004) % W + W) % W;
                    var y = (hash(i, 3, 3) * H + t * sp) % H;
                    var big = hash(i, 4, 3) < 0.3;
                    g.globalAlpha = a * (big ? 0.9 : 0.6);
                    g.fillRect(Math.round(x), Math.round(y), big ? 2 : 1, big ? 2 : 1);
                }
            },
        },
        {
            name: 'Neon city',
            gate: [255, 80, 200],
            paintSky: function (s, r) {
                var w = s.w, h = s.h, x, y;
                s.stars(r, Math.round(w * h / 200), [[255, 255, 255], [255, 180, 240]], h * 0.5);
                // A striped sunset sun.
                var cx = w * 0.5, cy = h * 0.8, rad = h * 0.34;
                for (y = Math.floor(cy - rad); y < h; y++) {
                    var dy = y + 0.5 - cy, f = (y - (cy - rad)) / (rad * 1.4);
                    if (dy > 0 && Math.floor(dy / 3) % 2 === 1 && dy / rad > 0.12) continue;
                    var span = Math.sqrt(Math.max(0, rad * rad - dy * dy));
                    s.rect(cx - span, y, span * 2, 1, P(mix([255, 230, 90], [255, 60, 150], clamp(f, 0, 1))));
                }
                // Skyline with lit windows.
                [[0.62, [30, 12, 54], 0.12], [0.78, [20, 8, 40], 0.2]].forEach(function (L, k) {
                    for (x = -10; x < w;) {
                        var bw = 8 + Math.floor(r() * 18), top = h * (L[0] - 0.05 + r() * 0.3) - (k ? 0 : h * 0.1);
                        s.rect(x, top, bw, h - top, P(L[1]));
                        if (r() < 0.3) s.rect(x + bw / 2, top - h * 0.08, 1, h * 0.08, P(L[1]));
                        for (var wy = top + 3; wy < h - 2; wy += 3) for (var wx = x + 2; wx < x + bw - 2; wx += 3) {
                            if (r() < L[2]) s.set(wx, wy, P(r() < 0.6 ? [255, 210, 110] : [100, 230, 255]));
                        }
                        x += bw + (r() < 0.3 ? 2 : 0);
                    }
                });
                s.rect(0, h - 2, w, 2, P([44, 18, 64]));
            },
            pal: [[26, 20, 38], [38, 30, 54], [255, 60, 180], [140, 40, 110], [80, 230, 255], [52, 44, 88], [255, 210, 90], [70, 64, 100]],
            floor: function (u, v, z) {
                var au = Math.abs(u);
                if (au < 1) {
                    var gu = frac(u * 4), gv = frac(v * 5);
                    if (gu < 0.07 || gv < 0.09) return z < 0.7 ? 2 : 3;
                    return 0;
                }
                if (au < 1.06) return (Math.floor(v * 10) & 1) ? 6 : 0;
                var h = cell(u * 2, v * 3, 8);
                if (h < 0.14) return cell(u * 30, v * 50, 9) < 0.05 ? 4 : 5;
                if (frac(u * 5) < 0.06 || frac(v * 8) < 0.07) return 7;
                return cell(u * 5, v * 8, 10) < 0.5 ? 0 : 1;
            },
            density: 0.8,
            props: function (r) {
                var out = [], i;
                for (i = 0; i < 4; i++) {
                    var bw = 30 + Math.floor(r() * 16), bh = 70 + Math.floor(r() * 50), b = new Px(bw, bh);
                    var body = P(i & 1 ? [36, 26, 66] : [30, 22, 52]), edge = P([60, 46, 100]);
                    b.rect(0, 6, bw, bh - 6, body); b.rect(0, 6, 2, bh - 6, edge); b.rect(2, 2, bw - 4, 4, body);
                    var neon = [[255, 70, 190], [90, 230, 255], [255, 210, 90]][Math.floor(r() * 3)];
                    b.rect(0, 8, bw, 1, P(neon));
                    for (var y = 12; y < bh - 6; y += 5) for (var x = 4; x < bw - 4; x += 5) {
                        var on = r(); b.rect(x, y, 3, 3, on < 0.35 ? P([255, 214, 120]) : on < 0.45 ? P([110, 230, 255]) : P([20, 16, 34]));
                    }
                    b.rect(bw / 2 - 4, bh - 8, 8, 8, P([16, 12, 26])); b.rect(bw / 2 - 4, bh - 8, 8, 1, P(neon));
                    out.push({ spr: b.outline(OUT), h: 1 + bh / 130, u0: 1.9, u1: 3, w: 4 });
                }
                out.push({ spr: poleLamp(16, 50, [70, 70, 90], [120, 120, 140], [255, 230, 150]), h: 0.75, u0: 1.12, u1: 1.3, w: 2 });
                for (i = 0; i < 2; i++) {
                    var sg = new Px(26, 40), nc = i ? [90, 230, 255] : [255, 70, 190];
                    sg.rect(12, 14, 2, 26, P([60, 60, 80]));
                    sg.rect(1, 1, 24, 14, P([20, 14, 34])); sg.rect(1, 1, 24, 1, P(nc)); sg.rect(1, 14, 24, 1, P(nc)); sg.rect(1, 1, 1, 14, P(nc)); sg.rect(24, 1, 1, 14, P(nc));
                    for (var k = 0; k < 4; k++) sg.rect(4 + k * 5, 5 + (k & 1), 3, 4, P(nc));
                    sg.glow(13, 8, 16, P(nc, 90), 0.5);
                    out.push({ spr: sg, h: 0.6, u0: 1.15, u1: 1.6, w: 1 });
                }
                return out;
            },
            particles: function (g, t, W, H, a) {      // rain
                g.fillStyle = ink('rgb(170,190,255)');
                for (var i = 0; i < 70; i++) {
                    var sp = 0.25 + hash(i, 1, 4) * 0.15;
                    var y = (hash(i, 3, 4) * H + t * sp) % H;
                    var x = ((hash(i, 2, 4) * W - y * 0.25) % W + W) % W;
                    g.globalAlpha = a * 0.35;
                    g.fillRect(Math.round(x), Math.round(y), 1, 3);
                }
            },
        },
        {
            name: 'Coral reef',
            gate: [150, 255, 230],
            paintSky: function (s, r) {
                var w = s.w, h = s.h, x, y;
                // Light from the surface: wobbly lines up top, slanted shafts below.
                for (x = 0; x < w; x++) for (y = 0; y < h * 0.12; y++) if (Math.sin(x * 0.2 + Math.sin(y * 0.8) * 2) > 0.85) s.set(x, y, P([120, 220, 230]));
                for (var k = 0; k < 6; k++) {
                    var sx = r() * w, sw = 4 + r() * 10;
                    for (y = 0; y < h; y++) for (x = 0; x < sw; x++) {
                        if ((1 - y / h) * 0.4 > BAYER[((y & 3) << 2) + (Math.round(sx + x + y * 0.4) & 3)]) s.set(sx + x + y * 0.4, y, P([70, 170, 190]));
                    }
                }
                s.ridge(h * 0.85, h * 0.35, w / 7, 41, P([20, 70, 100]), true);
                s.ridge(h * 1.0, h * 0.12, w / 12, 42, P([18, 60, 96]));
            },
            pal: [[150, 156, 132], [126, 134, 118], [172, 176, 148], [196, 226, 214], [70, 80, 96], [220, 150, 150], [140, 146, 124], [56, 120, 90]],
            floor: function (u, v, z, t) {
                var au = Math.abs(u);
                if (z < 0.9) {
                    var c = Math.sin(u * 16 + t * 0.0016 + Math.sin(v * 14) * 1.5) + Math.sin(v * 24 - t * 0.0013 + Math.sin(u * 11) * 1.5);
                    if (c > 1.7) return 3;
                }
                if (au < 1) return cell(u * 16, v * 26, 11) < 0.25 ? 0 : 6;
                if (au < 1.06) return cell(u * 30, v * 40, 12) < 0.6 ? 4 : 1;
                var h = cell(u * 10, v * 16, 13);
                if (z < 0.6 && cell(u * 40, v * 60, 14) < 0.01) return 5;
                if (h < 0.08) return 7;
                return h < 0.4 ? 1 : h < 0.85 ? 0 : 2;
            },
            anim: true,
            density: 0.68,
            props: function (r) {
                var out = [], i, j;
                for (i = 0; i < 3; i++) {
                    var kp = new Px(14, 64), kc = P([50, 150, 90]), kl = P([90, 200, 120]);
                    for (j = 0; j < 2 + (i & 1); j++) {
                        var off = 3 + j * 4, ph = r() * 6;
                        for (var y = 63; y > 4 + j * 6; y--) {
                            var x = off + Math.sin(y * 0.18 + ph) * 2;
                            kp.rect(x, y, 2, 1, kc); kp.set(x, y, kl);
                            if (y % 9 === 0) kp.rect(x + 2, y, 2, 2, kc);
                        }
                    }
                    out.push({ spr: kp.outline(OUT), h: 0.85, u0: 1.15, u1: 2.6, w: 3 });
                }
                for (i = 0; i < 3; i++) {
                    var cr = new Px(28, 26), col = [[250, 110, 120], [255, 170, 80], [190, 110, 230]][i];
                    var grow = function (x, y, a, len, d) {
                        var x2 = x + Math.cos(a) * len, y2 = y + Math.sin(a) * len;
                        cr.line(x, y, x2, y2, P(col), 2);
                        if (d > 0) { grow(x2, y2, a - 0.5 - r() * 0.3, len * 0.72, d - 1); grow(x2, y2, a + 0.5 + r() * 0.3, len * 0.72, d - 1); }
                        else cr.ell(x2, y2, 1.6, 1.6, P(mix(col, [255, 255, 255], 0.4)));
                    };
                    grow(14, 25, -Math.PI / 2, 8, 3);
                    out.push({ spr: cr.outline(OUT), h: 0.32, u0: 1.12, u1: 2.2, w: 2 });
                }
                var bc = new Px(20, 13);
                bc.ell(10, 8, 9, 6, P([230, 150, 110]), P([255, 200, 160]), P([180, 100, 80]));
                for (j = 0; j < 4; j++) bc.line(3 + j * 4, 4, 5 + j * 4, 12, P([180, 100, 80]));
                out.push({ spr: bc.outline(OUT), h: 0.14, u0: 1.12, u1: 2.2, w: 1 });
                out.push({ spr: rock(r, 22, 14, [80, 96, 110], [110, 130, 140], [56, 66, 80]), h: 0.16, u0: 1.12, u1: 2.6, w: 1 });
                return out;
            },
            particles: function (g, t, W, H, a) {      // bubbles
                g.fillStyle = ink('rgb(200,245,255)');
                for (var i = 0; i < 34; i++) {
                    var sp = 0.02 + hash(i, 1, 5) * 0.03;
                    var y = H - (hash(i, 3, 5) * H + t * sp) % H;
                    var x = hash(i, 2, 5) * W + Math.sin(t * 0.003 + i) * 2;
                    var big = hash(i, 4, 5) < 0.35;
                    g.globalAlpha = a * 0.7;
                    if (big) { g.fillRect(Math.round(x), Math.round(y) - 1, 2, 1); g.fillRect(Math.round(x) - 1, Math.round(y), 1, 2); g.fillRect(Math.round(x) + 2, Math.round(y), 1, 2); g.fillRect(Math.round(x), Math.round(y) + 2, 2, 1); }
                    else g.fillRect(Math.round(x), Math.round(y), 1, 1);
                }
            },
        },
        {
            name: 'Volcano',
            gate: [255, 150, 60],
            paintSky: function (s, r) {
                var w = s.w, h = s.h, y, i;
                for (i = 0; i < 6; i++) s.cloud(r, r() * w, h * (0.08 + r() * 0.3), h * (0.05 + r() * 0.04), [70, 40, 44], [40, 22, 26]);
                // The volcano, with lava running down.
                var cx = w * 0.62, top = h * 0.2, base = h, topW = w * 0.06, baseW = w * 0.5;
                s.glow(cx, top, h * 0.4, P([255, 110, 40]), 0.5);
                for (y = Math.floor(top); y < h; y++) {
                    var f = (y - top) / (base - top), half = topW + (baseW - topW) * Math.pow(f, 0.8);
                    s.rect(cx - half / 2, y, half, 1, P([48, 26, 26]));
                    s.rect(cx - half / 2, y, Math.max(1, half * 0.12), 1, P([70, 38, 34]));
                }
                s.rect(cx - topW / 2, top, topW, 2, P([255, 180, 70]));
                for (i = 0; i < 3; i++) {
                    var x = cx + (r() - 0.5) * topW * 0.8, len = h * (0.25 + r() * 0.45);
                    for (y = top; y < top + len; y++) { x += (r() - 0.5) * 1.2; s.set(x, y, P(y - top < len * 0.6 ? [255, 150, 50] : [200, 70, 30])); }
                }
                s.ridge(h * 0.94, h * 0.12, w / 10, 51, P([56, 28, 26]), true);
                s.ridge(h * 1.0, h * 0.06, w / 14, 52, P([70, 32, 28]));
            },
            pal: [[40, 30, 32], [58, 44, 44], [28, 20, 22], [255, 110, 30], [255, 210, 90], [150, 45, 20], [72, 56, 52], [56, 42, 40], [92, 80, 78]],
            floor: function (u, v, z, t) {
                var au = Math.abs(u);
                if (au < 1) {
                    var su = u * 3, sv = v * 5 + (Math.floor(su) & 1) * 0.5;
                    if (frac(su) < 0.05 || frac(sv) < 0.06) return 2;
                    return cell(su, sv, 15) < 0.5 ? 6 : 7;
                }
                if (au < 1.06) return 2;
                var cy = Math.floor(v * 7), cxp = u * 4 + (cy & 1) * 0.5, fu = frac(cxp), fv = frac(v * 7);
                var e = Math.min(fu, 1 - fu, fv * 1.4, (1 - fv) * 1.4);
                var hc = hash(Math.floor(cxp), cy, 16);
                if (e < 0.07 + hc * 0.04) {
                    var glow = Math.sin(t * 0.004 + hc * 6.3 + v);
                    return glow > 0.5 ? 4 : glow > -0.4 ? 3 : 5;
                }
                if (z < 0.5 && cell(u * 30, v * 50, 17) < 0.03) return 8;
                return hc < 0.3 ? 2 : hc < 0.8 ? 0 : 1;
            },
            anim: true,
            density: 0.48,
            props: function (r) {
                var out = [], i;
                for (i = 0; i < 3; i++) {
                    var sp = new Px(20, 52), c = P([60, 40, 40]), cl = P([90, 60, 56]), cd = P([36, 24, 24]);
                    var lean = (r() - 0.5) * 6;
                    sp.tri(10 + lean, 0, 1, 52, 10, 52, cl); sp.tri(10 + lean, 0, 10, 52, 19, 52, c);
                    sp.tri(6, 20, 2, 52, 8, 52, cd);
                    for (var k = 0; k < 4; k++) sp.set(6 + r() * 8, 20 + r() * 30, P([255, 120, 40]));
                    out.push({ spr: sp.outline(OUT), h: 0.75, u0: 1.2, u1: 2.8, w: 3 });
                }
                var vent = new Px(28, 20);
                vent.glow(14, 4, 12, P([255, 140, 50], 170), 0.9);
                vent.tri(14, 3, 1, 19, 27, 19, P([56, 34, 32])); vent.tri(14, 3, 1, 19, 14, 19, P([80, 50, 46]));
                vent.rect(11, 3, 6, 2, P([255, 200, 80])); vent.rect(12, 5, 4, 1, P([255, 120, 40]));
                out.push({ spr: vent, h: 0.24, u0: 1.12, u1: 2.2, w: 2 });
                for (i = 0; i < 2; i++) {
                    var bt = new Px(26, 40), bc = P([30, 22, 22]);
                    bt.line(13, 39, 13, 8, bc, 2);
                    for (var b = 0; b < 4; b++) {
                        var by = 12 + b * 6, dir = b & 1 ? 1 : -1;
                        bt.line(13, by, 13 + dir * (5 + r() * 7), by - 4 - r() * 6, bc);
                    }
                    out.push({ spr: bt, h: 0.55, u0: 1.15, u1: 2.4, w: 1 });
                }
                return out;
            },
            particles: function (g, t, W, H, a) {      // embers
                for (var i = 0; i < 46; i++) {
                    var sp = 0.02 + hash(i, 1, 6) * 0.03;
                    var y = H - (hash(i, 3, 6) * H + t * sp) % H;
                    var x = hash(i, 2, 6) * W + Math.sin(t * 0.002 + i * 1.7) * 6;
                    g.fillStyle = hash(i, 4, 6) < 0.5 ? ink('rgb(255,200,90)') : ink('rgb(255,110,40)');
                    g.globalAlpha = a * (0.4 + 0.5 * Math.max(0, Math.sin(t * 0.01 + i)));
                    g.fillRect(Math.round(x), Math.round(y), 1, 1);
                }
            },
        },
        {
            name: 'Crystal cave',
            gate: [140, 230, 255],
            paintSky: function (s, r) {
                var w = s.w, h = s.h, x, i;
                // Far wall crystals glowing in the dark.
                for (i = 0; i < 14; i++) {
                    var cx = r() * w, cy = h * (0.45 + r() * 0.45), cc = r() < 0.5 ? [120, 220, 255] : [230, 130, 255], ch = 2 + r() * 5;
                    s.glow(cx, cy, ch * 2.5, P(mix(cc, [26, 18, 44], 0.5)), 0.5);
                    s.tri(cx, cy - ch, cx - ch * 0.4, cy, cx + ch * 0.4, cy, P(cc));
                }
                s.ridge(h * 1.0, h * 0.25, w / 9, 61, P([38, 28, 58]), true);
                s.ridge(h * 1.0, h * 0.1, w / 14, 62, P([46, 34, 70]));
                // Stalactites from the ceiling.
                for (x = -2; x < w; x += 3 + r() * 8) {
                    var len = h * (0.1 + r() * 0.45), sw = 2 + r() * 5;
                    s.tri(x - sw, 0, x + sw, 0, x + (r() - 0.5) * 2, len, P([22, 16, 36]));
                    s.tri(x - sw, 0, x - sw * 0.3, 0, x, len * 0.8, P([34, 26, 52]));
                }
                s.rect(0, 0, w, 2, P([16, 12, 28]));
            },
            pal: [[60, 45, 80], [78, 60, 100], [42, 32, 60], [120, 230, 255], [230, 130, 255], [72, 60, 94], [30, 22, 45], [60, 90, 110], [255, 255, 255]],
            floor: function (u, v, z, t) {
                var au = Math.abs(u);
                if (au < 1) {
                    var su = u * 4, sv = v * 6;
                    if (frac(su) < 0.06 || frac(sv) < 0.07) return 6;
                    return cell(su, sv, 18) < 0.5 ? 5 : 1;
                }
                if (au < 1.06) return 6;
                var cy = Math.floor(v * 9), cxp = u * 6 + (cy & 1) * 0.5, hc = hash(Math.floor(cxp), cy, 19);
                if (frac(cxp) < 0.08 || frac(v * 9) < 0.1) return 6;
                if (z < 0.8) {
                    var g = hash(Math.floor(u * 40), Math.floor(v * 70), 20);
                    if (g < 0.012) return (Math.floor(t / 300 + g * 999) & 3) === 0 ? 8 : g < 0.006 ? 3 : 4;
                }
                if (hc < 0.1) return 7;
                return hc < 0.4 ? 2 : hc < 0.85 ? 0 : 1;
            },
            anim: true,
            density: 0.64,
            props: function (r) {
                var out = [], i;
                for (i = 0; i < 4; i++) {
                    var cs = new Px(28, 36), cc = i & 1 ? [120, 220, 255] : [220, 130, 255];
                    cs.glow(14, 22, 16, P(cc, 80), 0.6);
                    var n = 3 + Math.floor(r() * 3);
                    for (var k = 0; k < n; k++) {
                        var bx = 6 + r() * 16, ht = 12 + r() * 22, tilt = (bx - 14) * 0.5, bw = 2.5 + r() * 2.5;
                        cs.tri(bx + tilt, 35 - ht, bx - bw, 35, bx, 35, P(mix(cc, [255, 255, 255], 0.45)));
                        cs.tri(bx + tilt, 35 - ht, bx, 35, bx + bw, 35, P(mix(cc, [40, 20, 70], 0.25)));
                    }
                    out.push({ spr: cs.outline(OUT), h: 0.48, u0: 1.15, u1: 2.6, w: 3 });
                }
                for (i = 0; i < 2; i++) {
                    var sg = new Px(16, 44);
                    sg.tri(8, 0, 1, 44, 8, 44, P([70, 56, 96])); sg.tri(8, 0, 8, 44, 15, 44, P([50, 40, 72]));
                    out.push({ spr: sg.outline(OUT), h: 0.65, u0: 1.2, u1: 2.8, w: 2 });
                }
                var mu = new Px(16, 16);
                mu.glow(8, 6, 9, P([120, 255, 200], 90), 0.7);
                mu.rect(7, 8, 2, 8, P([220, 220, 200]));
                mu.ell(8, 6, 7, 4, P([80, 230, 180]), P([170, 255, 220]), P([40, 150, 120]));
                mu.set(5, 5, P([230, 255, 240])); mu.set(10, 4, P([230, 255, 240]));
                out.push({ spr: mu.outline(OUT), h: 0.18, u0: 1.12, u1: 2, w: 2 });
                return out;
            },
            particles: function (g, t, W, H, a) {      // floating sparkles
                for (var i = 0; i < 40; i++) {
                    var x = (hash(i, 2, 7) * W + Math.sin(t * 0.0007 + i) * 10) % W;
                    var y = hash(i, 3, 7) * H + Math.cos(t * 0.0009 + i * 1.3) * 8;
                    var tw = Math.sin(t * 0.004 + i * 2.1);
                    if (tw < 0.2) continue;
                    g.fillStyle = hash(i, 4, 7) < 0.5 ? ink('rgb(150,235,255)') : ink('rgb(240,170,255)');
                    g.globalAlpha = a * tw;
                    g.fillRect(Math.round(x), Math.round(y), 1, 1);
                    if (tw > 0.85) { g.fillRect(Math.round(x) - 1, Math.round(y), 3, 1); g.fillRect(Math.round(x), Math.round(y) - 1, 1, 3); }
                }
            },
        },
        {
            name: 'Blossom garden',
            gate: [255, 190, 215],
            paintSky: function (s, r) {
                var w = s.w, h = s.h, y;
                s.stars(r, Math.round(w * h / 300), [[255, 240, 250]], h * 0.35);
                // A big snow-capped mountain.
                var mx = w * 0.35, top = h * 0.2, base = h * 0.95, half = w * 0.4;
                for (y = Math.floor(top); y < h; y++) {
                    var f = (y - top) / (base - top), span = half * f;
                    var jag = Math.round(vn1(y / 3, 71) * 3);
                    s.rect(mx - span - jag, y, span * 2 + jag * 2, 1, P(f < 0.28 ? [236, 226, 240] : [112, 90, 140]));
                }
                s.ridge(h * 0.9, h * 0.18, w / 9, 72, P([88, 90, 110]));
                s.ridge(h * 1.0, h * 0.1, w / 14, 73, P([70, 96, 80]));
            },
            pal: [[50, 90, 60], [70, 115, 72], [38, 70, 48], [250, 180, 200], [176, 170, 164], [146, 140, 136], [126, 120, 126], [156, 150, 156], [92, 86, 94]],
            floor: function (u, v, z) {
                var au = Math.abs(u);
                if (au < 1) {
                    // Stepping stones on raked gravel.
                    var sv = v * 5.5, k = Math.floor(sv), side = (k & 1) ? 0.22 : -0.22;
                    var dx = (u - side) / 0.3, dy = (frac(sv) - 0.5) / 0.38;
                    if (dx * dx + dy * dy < 1) return dx * dx + dy * dy > 0.7 ? 8 : (dx + dy < -0.4 ? 7 : 6);
                    var rake = Math.sin(u * 40 + Math.sin(v * 3) * 2);
                    return rake > 0.6 ? 5 : 4;
                }
                if (au < 1.05) return 8;
                if (z < 0.8 && cell(u * 34, v * 54, 21) < 0.05) return 3;
                var h = cell(u * 9, v * 14, 22);
                return h < 0.3 ? 2 : h < 0.85 ? 0 : 1;
            },
            density: 0.64,
            props: function (r) {
                var out = [], i;
                for (i = 0; i < 4; i++) out.push({ spr: tree(r, 40, 46, [90, 56, 50], [236, 150, 186], [255, 200, 222], [190, 100, 140], [255, 255, 255]), h: 0.75, u0: 1.25, u1: 2.8, w: 3 });
                var ln = new Px(14, 26), st = P([150, 146, 150]), sl = P([186, 182, 186]), sd = P([110, 106, 112]);
                ln.rect(5, 16, 4, 10, st); ln.rect(2, 24, 10, 2, sd);
                ln.rect(1, 8, 12, 2, sl); ln.tri(7, 3, 0, 9, 14, 9, sl);
                ln.rect(3, 10, 8, 6, st); ln.rect(5, 11, 4, 4, P([255, 210, 120])); ln.glow(7, 13, 6, P([255, 220, 140], 110), 0.6);
                out.push({ spr: ln.outline(OUT), h: 0.3, u0: 1.12, u1: 1.5, w: 2 });
                for (i = 0; i < 2; i++) {
                    var bm = new Px(16, 64);
                    for (var k = 0; k < 3; k++) {
                        var bx = 3 + k * 4 + r(), top = 4 + r() * 16;
                        bm.rect(bx, top, 2, 64 - top, P([96, 160, 80])); bm.rect(bx, top, 1, 64 - top, P([140, 200, 110]));
                        for (var y = top + 6; y < 64; y += 7 + Math.floor(r() * 3)) bm.rect(bx, y, 2, 1, P([60, 110, 56]));
                        bm.line(bx + 1, top + 10, bx + 5, top + 6, P([110, 180, 90]));
                    }
                    out.push({ spr: bm.outline(OUT), h: 0.95, u0: 1.2, u1: 2.4, w: 2 });
                }
                return out;
            },
            particles: function (g, t, W, H, a) {      // falling petals
                g.fillStyle = ink('rgb(255,190,215)');
                for (var i = 0; i < 44; i++) {
                    var sp = 0.012 + hash(i, 1, 8) * 0.014;
                    var y = (hash(i, 3, 8) * H + t * sp) % H;
                    var x = ((hash(i, 2, 8) * W + t * 0.01 + Math.sin(t * 0.002 + i) * 8) % W + W) % W;
                    g.globalAlpha = a * 0.85;
                    g.fillRect(Math.round(x), Math.round(y), Math.sin(t * 0.006 + i) > 0 ? 2 : 1, 1);
                }
            },
        },
        {
            name: 'Jungle ruins',
            gate: [220, 210, 160],
            paintSky: function (s, r) {
                var w = s.w, h = s.h, x, i;
                for (i = 0; i < 5; i++) s.cloud(r, r() * w, h * (0.1 + r() * 0.3), h * (0.05 + r() * 0.05), [150, 168, 160], [110, 130, 124]);
                // Broken towers far off.
                for (i = 0; i < 5; i++) {
                    var tx = r() * w, tw = 6 + r() * 10, top = h * (0.35 + r() * 0.3);
                    s.rect(tx, top, tw, h - top, P([92, 106, 100]));
                    for (x = 0; x < tw; x++) s.rect(tx + x, top - Math.floor(r() * 4), 1, 4, P([92, 106, 100]));
                    s.rect(tx + 2, top + 6, 2, 3, P([60, 70, 66]));
                }
                s.ridge(h * 0.92, h * 0.22, w / 18, 81, P([50, 80, 58]));
                s.ridge(h * 1.0, h * 0.1, w / 24, 82, P([58, 86, 62]));
            },
            pal: [[108, 106, 90], [128, 126, 106], [88, 86, 74], [60, 62, 52], [70, 110, 60], [50, 85, 45], [60, 95, 50], [80, 120, 60], [44, 46, 40]],
            floor: function (u, v, z) {
                var au = Math.abs(u);
                if (au < 1) {
                    var su = u * 3, sv = v * 4.5 + (Math.floor(u * 3) & 1) * 0.5, hc = cell(su, sv, 23);
                    if (hc < 0.07) return 4;
                    if (frac(su) < 0.05 || frac(sv) < 0.06) return hc < 0.4 ? 4 : 3;
                    if (z < 0.7 && cell(u * 60, v * 90, 24) < 0.015) return 8;
                    return hc < 0.35 ? 2 : hc < 0.85 ? 0 : 1;
                }
                if (au < 1.06) return 5;
                var h = cell(u * 10, v * 16, 25);
                if (h < 0.04) return 2;
                return h < 0.3 ? 5 : h < 0.8 ? 6 : 7;
            },
            density: 0.6,
            props: function (r) {
                var out = [], i;
                for (i = 0; i < 3; i++) {
                    var cl = new Px(16, 52), st = P([150, 146, 122]), sl = P([186, 180, 150]), sd = P([110, 106, 90]);
                    var top = 6 + Math.floor(r() * 18);
                    cl.rect(1, 48, 14, 4, sd); cl.rect(3, top, 10, 48 - top, st);
                    cl.rect(3, top, 2, 48 - top, sl); cl.rect(10, top, 1, 48 - top, sd); cl.rect(7, top, 1, 48 - top, sd);
                    for (var x = 3; x < 13; x++) cl.rect(x, top - Math.floor(r() * 4), 1, 4, st);
                    if (r() < 0.5) { cl.rect(1, top - 2, 14, 3, st); }
                    for (var k = 0; k < 8; k++) cl.set(3 + r() * 10, top + r() * (48 - top), P([70, 120, 60]));
                    cl.line(4, top + 4, 11, 46, P([60, 110, 56]));
                    out.push({ spr: cl.outline(OUT), h: 0.75, u0: 1.15, u1: 2.4, w: 3 });
                }
                for (i = 0; i < 2; i++) out.push({ spr: tree(r, 36, 58, [86, 70, 50], [40, 110, 56], [80, 150, 70], [28, 76, 42]), h: 1, u0: 1.4, u1: 3, w: 2 });
                var rb = new Px(26, 12);
                for (i = 0; i < 4; i++) rb.rect(r() * 18, 4 + r() * 5, 5 + r() * 4, 4 + r() * 3, P([136, 132, 112]));
                out.push({ spr: rb.outline(OUT), h: 0.1, u0: 1.12, u1: 2, w: 1 });
                return out;
            },
            particles: function (g, t, W, H, a) {      // fireflies
                for (var i = 0; i < 28; i++) {
                    var x = hash(i, 2, 9) * W + Math.sin(t * 0.0008 + i * 3) * 20;
                    var y = H * (0.35 + hash(i, 3, 9) * 0.6) + Math.cos(t * 0.0011 + i) * 10;
                    var on = Math.sin(t * 0.003 + i * 1.9);
                    if (on < 0) continue;
                    g.fillStyle = ink('rgb(220,255,120)');
                    g.globalAlpha = a * on;
                    g.fillRect(Math.round(x), Math.round(y), 1, 1);
                    g.globalAlpha = a * on * 0.3;
                    g.fillRect(Math.round(x) - 1, Math.round(y) - 1, 3, 3);
                }
            },
        },
        {
            name: 'Space station',
            gate: [100, 230, 255],
            paintSky: function (s, r) {
                var w = s.w, h = s.h, x, y, i;
                // Nebula.
                for (i = 0; i < 3; i++) {
                    var nx = r() * w, ny = r() * h * 0.6, nr = h * (0.3 + r() * 0.3), nc = i === 1 ? [40, 60, 140] : [110, 40, 120];
                    s.glow(nx, ny, nr, P(nc), 0.4);
                }
                s.stars(r, Math.round(w * h / 60), [[255, 255, 255], [180, 200, 255], [255, 220, 200]], h);
                // A ringed planet and a moon.
                var px = w * 0.24, py = h * 0.42, pr = h * 0.26;
                var ring = function (front) {
                    for (var a = 0; a < Math.PI * 2; a += 0.01) {
                        var rx = Math.cos(a) * pr * 1.9, ry = Math.sin(a) * pr * 0.35;
                        if ((ry > 0) !== front) continue;
                        s.set(px + rx, py + ry, P([220, 196, 160])); s.set(px + rx * 0.92, py + ry * 0.92, P([170, 140, 110]));
                    }
                };
                ring(false);
                for (y = Math.floor(py - pr); y <= py + pr; y++) for (x = Math.floor(px - pr); x <= px + pr; x++) {
                    var dx = (x + 0.5 - px) / pr, dy = (y + 0.5 - py) / pr;
                    if (dx * dx + dy * dy > 1) continue;
                    var band = Math.floor((dy + 1) * 5 + Math.sin(dx * 3) * 0.4) & 1, lit = -dx * 0.7 - dy * 0.4;
                    var c = band ? [206, 146, 96] : [176, 112, 76];
                    s.set(x, y, P(lit > 0.35 ? mix(c, [255, 230, 190], 0.3) : lit < -0.3 ? mix(c, [20, 10, 30], 0.5) : c));
                }
                ring(true);
                s.ell(w * 0.8, h * 0.2, h * 0.06, h * 0.06, P([170, 176, 196]), P([220, 224, 236]), P([100, 104, 126]));
                // Station structures on the horizon.
                for (x = 0; x < w;) {
                    var bw = 6 + Math.floor(r() * 20), top = h * (0.82 + r() * 0.14);
                    s.rect(x, top, bw, h - top, P([32, 30, 54]));
                    if (r() < 0.3) { s.rect(x + bw / 2, top - 6, 1, 6, P([32, 30, 54])); s.set(x + bw / 2, top - 7, P([255, 70, 70])); }
                    if (r() < 0.5) s.set(x + 2, top + 2, P([100, 230, 255]));
                    x += bw;
                }
            },
            pal: [[70, 75, 95], [92, 98, 120], [50, 54, 72], [30, 32, 45], [140, 145, 170], [90, 230, 255], [40, 90, 110], [255, 200, 60], [40, 40, 50]],
            floor: function (u, v, z, t) {
                var au = Math.abs(u);
                if (au < 1) {
                    if (au < 0.025) {
                        var k = Math.floor(v * 10);
                        if (frac(v * 10) < 0.3) return ((k - Math.floor(t / 90)) % 12 + 12) % 12 === 0 ? 5 : 6;
                    }
                    if (au > 0.86) return (Math.floor(u * 14 + v * 14) & 1) ? 7 : 8;
                    var pu = u * 2.4, pv = v * 4;
                    if (frac(pu) < 0.04 || frac(pv) < 0.05) return 3;
                    if (z < 0.6 && (frac(pu) < 0.12 || frac(pu) > 0.92) && (frac(pv) < 0.14 || frac(pv) > 0.9)) return 4;
                    return cell(pu, pv, 26) < 0.5 ? 0 : 1;
                }
                if (au < 1.06) return 3;
                var ou = u * 2, ov = v * 3;
                if (frac(ou) < 0.05 || frac(ov) < 0.06) return 3;
                var hc = cell(ou, ov, 27);
                if (z < 0.8 && hc < 0.06 && frac(ou) > 0.4 && frac(ou) < 0.6 && frac(ov) > 0.4 && frac(ov) < 0.6) return (Math.floor(t / 500 + hc * 99) & 1) ? 5 : 6;
                return hc < 0.5 ? 2 : 0;
            },
            anim: true,
            density: 0.56,
            props: function (r) {
                var out = [], i;
                for (i = 0; i < 2; i++) {
                    var an = new Px(16, 64), mc = P([130, 136, 160]), md = P([80, 84, 104]);
                    an.line(8, 2, 2, 63, mc); an.line(8, 2, 14, 63, md);
                    for (var y = 8; y < 64; y += 6) { var sp = (y / 64) * 6; an.line(8 - sp, y, 8 + sp, y + 6, md); an.line(8 + sp, y, 8 - sp, y + 6, md); }
                    an.rect(7, 0, 2, 3, P([255, 70, 70])); an.glow(8, 1, 5, P([255, 80, 80], 120), 0.8);
                    out.push({ spr: an.outline(OUT), h: 1, u0: 1.3, u1: 2.8, w: 2 });
                }
                var di = new Px(30, 30);
                di.rect(14, 16, 3, 12, P([100, 104, 126])); di.rect(9, 27, 13, 3, P([80, 84, 104]));
                di.ell(13, 11, 12, 9, P([200, 206, 222]), P([240, 244, 250]), P([140, 146, 170]));
                di.ell(14, 11, 8, 6, P([170, 176, 196]));
                di.line(14, 11, 22, 4, P([120, 124, 146])); di.set(22, 3, P([100, 230, 255]));
                out.push({ spr: di.outline(OUT), h: 0.45, u0: 1.2, u1: 2.6, w: 2 });
                for (i = 0; i < 2; i++) {
                    var cr = new Px(24, 22), cc = i ? [200, 140, 60] : [110, 120, 150];
                    var box = function (x, y, w, h) {
                        cr.rect(x, y, w, h, P(cc)); cr.rect(x, y, w, 1, P(mix(cc, [255, 255, 255], 0.35)));
                        cr.rect(x, y + h - 1, w, 1, P(mix(cc, [0, 0, 0], 0.35))); cr.line(x, y, x + w - 1, y + h - 1, P(mix(cc, [0, 0, 0], 0.25)));
                    };
                    box(0, 10, 12, 12); box(12, 10, 12, 12); if (r() < 0.7) box(5, 0, 12, 10);
                    out.push({ spr: cr.outline(OUT), h: 0.26, u0: 1.12, u1: 2, w: 1 });
                }
                var py = new Px(8, 30);
                py.rect(3, 4, 2, 26, P([110, 116, 140])); py.rect(1, 27, 6, 3, P([80, 84, 104]));
                py.rect(2, 0, 4, 4, P([100, 230, 255])); py.glow(4, 2, 6, P([100, 230, 255], 120), 0.8);
                out.push({ spr: py, h: 0.4, u0: 1.1, u1: 1.25, w: 2 });
                return out;
            },
            particles: function (g, t, W, H, a) {      // stars streaking past
                g.fillStyle = ink('rgb(220,235,255)');
                var cx = W / 2, cy = H * 0.3;
                for (var i = 0; i < 40; i++) {
                    var ang = hash(i, 1, 10) * Math.PI * 2, life = (hash(i, 2, 10) + t * 0.00035 * (0.6 + hash(i, 3, 10))) % 1;
                    var d = life * life * W * 0.7;
                    var x = cx + Math.cos(ang) * d, y = cy + Math.sin(ang) * d * 0.6;
                    if (y > H * 0.36 + 2 && Math.sin(ang) > 0) continue;
                    g.globalAlpha = a * life * 0.9;
                    g.fillRect(Math.round(x), Math.round(y), life > 0.6 ? 2 : 1, 1);
                }
            },
        },
    ];

    // ── One built map: sprites (any size), and sky/floor canvases for the current size and theme ──
    function build(index) {
        var def = MAPS[index], r = rng(1000 + index * 7919);
        var props = def.props(r).map(function (p) {
            return { spr: p.spr, a: null, b: null, ar: p.spr.w / p.spr.h, h: p.h, u0: p.u0, u1: p.u1 + WIDE, w: p.w };
        });
        var total = 0;
        props.forEach(function (p) { total += p.w; });
        return { def: def, index: index, props: props, total: total, pal: new Uint32Array(64), sig: '', sky: null, skyW: 0, skyH: 0,
            floorCv: null, fctx: null, fimg: null, f32: null, lastCam: NaN, lastT: 0, lastTop: NaN, gate: def.gate, gateTint: def.gate };
    }
    // Make what depends on the theme and the canvas size.
    function prepare(m, geo) {
        if (m.sig !== themeSig) {
            m.sig = themeSig;
            m.props.forEach(function (p) { p.a = p.spr.canvas(false); p.b = p.spr.canvas(true); });
            for (var lv = 0; lv < 4; lv++) for (var k = 0; k < 16; k++) {
                m.pal[lv * 16 + k] = P(tint(m.def.pal[k] || [0, 0, 0]), Math.round(255 * FLOOR_A * (1 - lv / 3)));
            }
            m.gateTint = tint(m.gate);
            m.sky = null;
            m.lastCam = NaN;
        }
        // The sky sits on the horizon; repaint it when the horizon moved a lot (resize, scrolling).
        var sh = Math.max(8, Math.round(geo.horizonY) + 1);
        if (!m.sky || m.skyW !== geo.W || Math.abs(m.skyH - sh) > 24) {
            var s = new Px(geo.W, sh);
            m.def.paintSky(s, rng(5000 + m.index * 104729), geo.cx);
            m.sky = s.canvas(false, SKY_A, true);
            m.skyW = geo.W;
            m.skyH = sh;
        }
        if (!m.floorCv || m.floorCv.width !== geo.W || m.floorCv.height !== geo.H) {
            m.floorCv = document.createElement('canvas');
            m.floorCv.width = geo.W;
            m.floorCv.height = geo.H;
            m.fctx = m.floorCv.getContext('2d');
            m.fimg = m.fctx.createImageData(geo.W, geo.H);
            m.f32 = new Uint32Array(m.fimg.data.buffer);
            m.lastCam = NaN;
        }
    }

    function create() {
        var geo = null, built = {}, cur = null, prev = null, fadeAt = 0, fadeK = 1, prefetchTimer = 0;

        function persp(z) { return 1 / (1 + geo.depth * Math.max(z, -0.15)); }
        function get(i) {
            if (!built[i]) built[i] = build(i);
            return built[i];
        }
        // Levels 1-10 have their own map; after that each level picks one at
        // random (never the same as the level before).
        var picks = {};
        function indexFor(level) {
            level = Math.max(1, level | 0);
            if (level <= MAPS.length) return level - 1;
            if (picks[level] == null) {
                var before = indexFor(level - 1), n;
                do { n = Math.floor(Math.random() * MAPS.length); } while (n === before);
                picks[level] = n;
            }
            return picks[level];
        }

        // The floor from the horizon down, per pixel; returns how many rows.
        function renderFloor(m, cam, t) {
            var W = geo.W, top = Math.floor(geo.horizonY) + 1, rows = Math.max(0, geo.H - top);
            var still = m.lastCam === cam && m.lastTop === top && m.lastW === W;
            if (still && (!m.def.anim || t - m.lastT < 60)) return rows;
            m.lastCam = cam;
            m.lastT = t;
            m.lastTop = top;
            m.lastW = W;
            var out = m.f32, pal = m.pal, fl = m.def.floor, span = geo.groundY - geo.horizonY, cx = geo.cx;
            for (var y = 0; y < rows; y++) {
                var p = (top + y + 0.5 - geo.horizonY) / span;
                var z = Math.max(-0.15, (1 / p - 1) / geo.depth);
                var fog = clamp((z - FOG_FROM) / (FOG_TO - FOG_FROM), 0, 1) * 3, row = y * W;
                if (fog >= 3) { out.fill(0, row, row + W); continue; }
                var v = cam + z, inv = 1 / (geo.spreadX * p), b = (y & 3) << 2;
                for (var x = 0; x < W; x++) {
                    var lv = (fog + BAYER[b + (x & 3)]) | 0;
                    out[row + x] = lv > 2 ? 0 : pal[lv * 16 + fl((x + 0.5 - cx) * inv, v, z, t)];
                }
            }
            if (rows) m.fctx.putImageData(m.fimg, 0, 0, 0, 0, W, rows);
            return rows;
        }
        function drawBack(g, m, cam, t, a) {
            prepare(m, geo);
            g.globalAlpha = a;
            g.drawImage(m.sky, 0, Math.round(geo.horizonY) + 1 - m.skyH);
            var rows = renderFloor(m, cam, t), top = Math.floor(geo.horizonY) + 1;
            if (rows) g.drawImage(m.floorCv, 0, 0, geo.W, rows, 0, top, geo.W, rows);
        }
        function drawProps(g, m, cam, zFrom, zTo, a) {
            if (!m.props.length || a <= 0) return;
            prepare(m, geo);
            var seed = 777 + m.index * 31, iFar = Math.floor((cam + zFrom) / PROP_STEP), iNear = Math.ceil((cam + zTo) / PROP_STEP);
            for (var i = iFar; i >= iNear; i--) {
                var z = i * PROP_STEP - cam;
                if (z > zFrom || z <= zTo || z < -0.1 || z > PROP_FAR) continue;
                var p = persp(z), fade = clamp((PROP_FAR - z) / 0.9, 0, 1) * clamp((z + 0.1) / 0.08, 0, 1);
                var gy = geo.horizonY + (geo.groundY - geo.horizonY) * p;
                for (var side = -1; side <= 1; side += 2) {
                    if (hash(i, side, seed) > m.def.density) continue;
                    var pick = hash(i, side + 5, seed) * m.total, pr = m.props[0];
                    for (var k = 0; k < m.props.length; k++) { pick -= m.props[k].w; if (pick < 0) { pr = m.props[k]; break; } }
                    var u = pr.u0 + hash(i, side + 9, seed) * (pr.u1 - pr.u0);
                    var ht = pr.h * (0.8 + 0.4 * hash(i, side + 13, seed)) * geo.fieldH * p;
                    if (ht < 1.5) continue;
                    var wd = ht * pr.ar, x = geo.cx + side * u * geo.spreadX * p;
                    if (x + wd / 2 < 0 || x - wd / 2 > geo.W || gy - ht > geo.H) continue;
                    g.globalAlpha = a * fade;
                    g.drawImage(hash(i, side + 17, seed) < 0.5 ? pr.a : pr.b, Math.round(x - wd / 2), Math.round(gy - ht), Math.max(1, Math.round(wd)), Math.round(ht));
                }
            }
        }

        var api = {
            FAR: PROP_FAR,
            count: MAPS.length,
            name: function (level) { return MAPS[indexFor(level)].name; },
            theme: function (t) {
                var sig = String(t.bg) + '|' + String(t.text);
                if (sig === themeSig) return;
                TH = { bg: t.bg.slice(0, 3), text: t.text.slice(0, 3) };
                themeSig = sig;
                tintCache = new Map();
                inkCache = {};
            },
            place: function (g) {
                geo = { W: g.W, H: g.H, cx: g.cx, horizonY: g.horizonY, groundY: g.groundY, spreadX: g.spreadX, depth: g.depth,
                    fieldH: g.fieldH || g.H };
            },
            level: function (level, now) {
                if (!geo) return;
                var idx = indexFor(level);
                if (cur && idx === cur.index) return;
                var next = get(idx);
                if (!cur) { cur = next; fadeK = 1; prev = null; }
                else { prev = fadeK < 0.5 && prev ? prev : cur; cur = next; fadeAt = now; fadeK = 0; }
                // Keep this map, the one fading out and the next one; drop the rest.
                Object.keys(built).forEach(function (k) {
                    var m = built[k];
                    if (m !== cur && m !== prev && +k !== idx + 1) delete built[k];
                });
                clearTimeout(prefetchTimer);
                if (idx + 1 < MAPS.length) prefetchTimer = setTimeout(function () { if (geo) prepare(get(idx + 1), geo); }, 1500);
            },
            back: function (g, cam, now) {
                if (!cur || !geo) return;
                if (prev) {
                    fadeK = clamp((now - fadeAt) / FADE_MS, 0, 1);
                    if (fadeK >= 1) prev = null;
                }
                if (prev) drawBack(g, prev, cam, now, 1 - fadeK);
                drawBack(g, cur, cam, now, prev ? fadeK : 1);
                g.globalAlpha = 1;
            },
            props: function (g, cam, zFrom, zTo) {
                if (!cur || !geo) return;
                if (prev) drawProps(g, prev, cam, zFrom, zTo, 1 - fadeK);
                drawProps(g, cur, cam, zFrom, zTo, prev ? fadeK : 1);
                g.globalAlpha = 1;
            },
            front: function (g, now) {
                if (!cur || !geo) return;
                if (prev) prev.def.particles(g, now, geo.W, geo.H, (1 - fadeK) * PART_A);
                cur.def.particles(g, now, geo.W, geo.H, (prev ? fadeK : 1) * PART_A);
                g.globalAlpha = 1;
            },
            gateCss: function () {
                if (!cur) return '#fff';
                return css(prev ? mix(prev.gateTint, cur.gateTint, fadeK) : cur.gateTint);
            },
            current: function () { return cur ? cur.index + 1 : 0; },
            // The map the vehicle should suit: it switches halfway through a crossfade.
            vehicleMap: function () { return prev && fadeK < 0.5 ? prev.index + 1 : cur ? cur.index + 1 : 1; },
            destroy: function () {
                clearTimeout(prefetchTimer);
                built = {};
                cur = prev = null;
                geo = null;
            },
        };
        return api;
    }

    window.usertypoShooterMaps = { create: create, count: MAPS.length, names: MAPS.map(function (m) { return m.name; }) };
})();
