/**
 * Minigame previews: a small scene of each game playing by itself.
 *
 * One file draws the preview on a game's rules page and on its card in the
 * Minigames hub, so both show the same animation. The art and motion are
 * copied from each game's own drawing code (minigames/src/<game>/game.js):
 * when a game's look changes, change its scene here too.
 *
 *   var h = usertypoMinigamePreviews.attach(box, 'tug-of-type', { compact: true, fps: 30 });
 *   h.stop();
 *
 * `box` is a sized, position: relative element; the canvases fill it.
 * `compact` zooms the scene in for a small card; `fps` caps the frame rate.
 * `reel` (ms) plays a short scripted clip from the start and replays it every
 * `reel` ms: in Type Bomb a player blows up, in Tug of Type one side pulls the
 * other over the line, in Type Shooter a shape crashes into the cannon.
 *
 * Kept light so a page full of them stays smooth:
 * - One requestAnimationFrame loop for every preview on the page. It stops
 *   when none is on screen (IntersectionObserver) or the tab is hidden.
 * - Pixel scenes draw into a low-resolution canvas scaled up by CSS. Sprites
 *   are drawn once per size and theme and cached.
 * - Sizes come from a ResizeObserver, so a frame never reads layout.
 * - With "reduce motion" each preview shows one still frame.
 * - The theme is read once a second (five CSS variables) to follow changes.
 */
(function () {
    'use strict';

    if (window.usertypoMinigamePreviews) return;

    // ── Colour helpers ──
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
    function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
    function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
    function pick(list) { return list[(Math.random() * list.length) | 0]; }
    function px(g, x, y, w, h, c) {
        g.fillStyle = c;
        g.fillRect(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
    }

    // Falling bits for the reel endings: { x, y, vx, vy, life, max, size, col, grav, floor }.
    function stepSparks(list, dt) {
        for (var i = list.length - 1; i >= 0; i--) {
            var p = list[i];
            p.life += dt;
            if (p.life >= p.max) { list.splice(i, 1); continue; }
            p.x += p.vx * dt; p.y += p.vy * dt; p.vy += p.grav * dt;
            if (p.floor != null && p.y > p.floor - p.size) {
                p.y = p.floor - p.size;
                p.vy *= -0.35;
                p.vx *= 0.6;
            }
        }
    }
    function drawSparks(g, list) {
        for (var i = 0; i < list.length; i++) {
            var p = list[i], left = p.max - p.life;
            g.globalAlpha = left < 0.5 ? Math.max(0, left / 0.5) : 1;
            g.fillStyle = p.col;
            g.fillRect(Math.round(p.x), Math.round(p.y), p.size, p.size);
        }
        g.globalAlpha = 1;
    }
    function drawRings(g, list, dt) {
        for (var r = list.length - 1; r >= 0; r--) {
            var ring = list[r];
            ring.life -= dt * 2.2;
            ring.r += (ring.max - ring.r) * Math.min(1, dt * 8);
            if (ring.life <= 0) { list.splice(r, 1); continue; }
            g.globalAlpha = ring.life;
            g.fillStyle = ring.col;
            for (var k = 0; k < 28; k++) {
                var a = k / 28 * Math.PI * 2;
                g.fillRect(Math.round(ring.x + Math.cos(a) * ring.r), Math.round(ring.y + Math.sin(a) * ring.r), 1, 1);
            }
        }
        g.globalAlpha = 1;
    }

    var WHITE = [255, 255, 255], BLACK = [0, 0, 0];
    var OPP_RGB = [255, 138, 61];
    var FLAG_RGB = [232, 52, 64];

    // ── Theme (shared by every scene) ──
    var T = {};
    var themeSig = '';
    var themeAt = 0;
    var cache = {};             // sprites, cleared when the theme changes
    function charPal(shirt, hair) {
        return {
            H: css(hair), S: css([241, 194, 150]), E: css([30, 24, 24]),
            B: css(shirt), D: css(mix(shirt, BLACK, 0.28)),
            P: css([52, 62, 88]), K: css([28, 28, 32]),
        };
    }
    function palette(base) {
        var p = [base, mix(base, WHITE, 0.35), mix(base, BLACK, 0.45), mix(base, WHITE, 0.75)];
        p.css = p.map(function (c) { return css(c); });
        return p;
    }
    var THEME_VARS = ['--theme-primary', '--theme-error', '--theme-text', '--theme-fg-strong', '--theme-bg', '--theme-on-primary'];
    function readTheme(force) {
        var cs = getComputedStyle(document.documentElement);
        var vals = THEME_VARS.map(function (p) { return cs.getPropertyValue(p).trim(); });
        var sig = vals.join('|');
        if (sig === themeSig && !force) return false;
        themeSig = sig;
        var primary = parseColor(vals[0], '#ffffff');
        var error = parseColor(vals[1], '#ff4444');
        var text = parseColor(vals[2], '#cccccc');
        var strong = parseColor(vals[3], '#ffffff');
        var bg = parseColor(vals[4], '#111111');
        var onPrimary = parseColor(vals[5], '#000000');
        T.primary = primary;
        T.primaryCss = css(primary);
        T.strongCss = css(strong);
        T.textCss = css(text);
        T.whiteCss = css(WHITE);
        T.oppCss = css(OPP_RGB);
        T.outline = css(bg, 0.85);
        // Tug of Type and Type Bomb.
        T.ground = css(mix(text, bg, 0.55));
        T.groundTick = css(mix(text, bg, 0.72));
        T.midLine = css(FLAG_RGB);
        T.rope = [css([196, 150, 92]), css([150, 108, 60]), css([222, 186, 128])];
        T.flag = [css(FLAG_RGB), css(mix(FLAG_RGB, BLACK, 0.3)), css(mix(FLAG_RGB, WHITE, 0.3))];
        T.pole = css([120, 120, 128]);
        T.tape = css([250, 250, 250]);
        T.shadow = css(mix(text, bg, 0.78));
        T.wood = [css([150, 108, 60]), css([196, 150, 92]), css([110, 78, 42])];
        T.chars = [charPal(primary, [66, 46, 34]), charPal(OPP_RGB, [40, 34, 30])];
        // Type Shooter.
        T.pal = {
            tri: palette(primary),
            dia: palette([64, 140, 255]),
            orb: palette(error),
            cannon: palette(mix(primary, text, 0.35)),
            hurt: palette(error),
        };
        T.floor = css(text);
        T.gate = css(mix(primary, text, 0.5));
        T.tyre = css(mix(text, BLACK, 0.7));
        T.tread = css(mix(text, BLACK, 0.35));
        // Tile Type.
        T.tile = css(primary);
        T.tileHi = css(mix(primary, WHITE, 0.35));
        T.tileLo = css(mix(primary, BLACK, 0.3));
        T.letter = css(onPrimary);
        T.lane = css(text, 0.07);
        T.base = css(primary, 0.25);
        cache = {};
        return true;
    }

    // ── The characters (Tug of Type, Type Bomb) ──
    // H hair, S skin, E eye, B shirt, D sleeve, P trousers, K shoes. Facing right.
    var BODY = [
        '.....HHHH.....',
        '....HHHHHH....',
        '....HHSSSS....',
        '....HSSSES....',
        '.....SSSSS....',
        '......SS......',
        '....BBBBBB....',
        '...BBBBBBBB...',
        '...BBBBBBDDSSS',
        '...BBBBBDDDSSS',
        '...BBBBBBB....',
        '....BBBBBB....',
        '....PPPPPP....',
    ];
    var LEGS = [
        ['....PPPPPP....', '...PP....PP...', '...PP.....PP..', '..PP......PP..', '.KKK.....KKK..'],
        ['....PPPPPP....', '...PP...PP....', '..PP.....PP...', '..PP.....PP...', 'KKK.....KKK...'],
        ['....PPPPPP....', '....PP..PP....', '...PP...PP....', '...PP....PP...', '.KKK....KKK...'],
    ];
    var SEATED = BODY.slice(0, 12).concat([
        '....PPPPPPPPP.',
        '....PPPPPPPPP.',
        '..........PP..',
        '..........PP..',
        '.........KKKK.',
    ]);

    // ── Tug of Type: the rope slides a space one way, then the other ──
    function tugScene(compact, reel) {
        var SPACES = compact ? 2 : 6;
        var SLIDE_MS = 380;
        var CHAR_W = 14, CHAR_H = BODY.length + LEGS[0].length - 1, HAND_ROW = 9, HAND_COL = 13;
        var W = 0, H = 0, cx = 0, step = 0, s = 1, groundY = 0, ropeY = 0, platL = 0, platR = 0;
        var st = { shift: 0, at: -1e9, from: 0, to: 0, by: 0 };
        var reach = compact ? 1 : 2;

        function layout(w, h) {
            W = w; H = h;
            cx = Math.round(w / 2);
            step = Math.max(4, Math.floor(w / (SPACES * 4 + 7)));
            s = compact
                ? clamp(Math.round(Math.min(h * 0.55 / CHAR_H, step * 3.4 / CHAR_W)), 1, 7)
                : clamp(Math.round(Math.min(h * 1.25 * 0.32 / CHAR_H, step * 2.4 / CHAR_W)), 1, 7);
            // A full-screen reel stands them near the middle of the screen.
            groundY = Math.round(h * (compact ? 0.8 : reel ? 0.62 : 0.7));
            ropeY = groundY - Math.round((CHAR_H - HAND_ROW) * s);
            platL = cx - step * (SPACES * 2 + 2.5);
            platR = cx + step * (SPACES * 2 + 2.5);
        }
        function drawPlatform(g) {
            var t = Math.max(1, Math.round(s * 0.6));
            px(g, platL, groundY, platR - platL, t, T.ground);
            for (var k = -SPACES; k <= SPACES; k++) {
                var mx = cx + k * step;
                if (k === 0) px(g, mx - Math.max(1, s / 2), groundY - s, Math.max(2, s), s * 3 + t, T.midLine);
                else px(g, mx, groundY + t, 1, Math.max(2, s), T.groundTick);
            }
        }
        function ropeStrip(g, x0, x1, y) {
            var th = Math.max(2, s);
            var a = Math.round(Math.min(x0, x1)), b = Math.round(Math.max(x0, x1));
            for (var x = a; x <= b; x++) {
                var c = ((x + Math.round(y)) >> 1) % 3;
                px(g, x, y - th / 2, 1, th, T.rope[c < 0 ? 0 : c]);
            }
            px(g, a, y - th / 2, b - a + 1, 1, T.rope[2]);
        }
        function ropeTail(g, hx, dir) {
            var th = Math.max(2, s), run = step * 1.6, x1 = hx - dir * run;
            ropeStrip(g, hx, x1, ropeY);
            var steps = Math.max(4, Math.round((groundY - ropeY) / Math.max(1, th * 0.7)));
            for (var i = 0; i <= steps; i++) {
                var t = i / steps;
                var x = x1 - dir * (Math.sin(t * Math.PI * 0.5) * step * 0.9);
                var y = ropeY + (groundY - ropeY - th) * t * t;
                px(g, x - th / 2, y - th / 2, th, th, T.rope[i % 3]);
            }
            var cxl = x1 - dir * step * 0.9;
            px(g, cxl - step * 0.5, groundY - th, step * 0.9, th, T.rope[1]);
            px(g, cxl - step * 0.35, groundY - th * 2, step * 0.6, th, T.rope[0]);
        }
        function drawFlag(g, fx, t) {
            var th = Math.max(2, s);
            var poleH = Math.round(s * 5.5);
            px(g, fx - Math.max(1, s / 2), ropeY - th / 2, Math.max(1, s), poleH, T.pole);
            var fw = Math.round(s * 4.5), fh = Math.round(s * 3);
            var wave = Math.sin(t * 0.008);
            for (var i = 0; i < fw; i++) {
                var off = Math.round(Math.sin(t * 0.009 + i * 0.5) * s * 0.6 * (i / fw));
                var col = i < fw * 0.3 ? T.flag[1] : (wave > 0 && i % 3 === 0 ? T.flag[2] : T.flag[0]);
                px(g, fx + Math.max(1, s / 2) + i, ropeY + th / 2 + off + 1, 1, fh - Math.round(i * fh / fw / 3), col);
            }
        }
        function drawTape(g, x) {
            var th = Math.max(2, s);
            px(g, x - Math.max(1, s / 2), ropeY - th / 2 - 1, Math.max(2, s), th + 2, T.tape);
        }
        function drawChar(g, x, dir, pal, lean, legFrame) {
            var ox = x - dir * HAND_COL * s - (dir > 0 ? 0 : s);
            var top = groundY - CHAR_H * s;
            var rows = BODY.concat(LEGS[legFrame].slice(1));
            for (var r = 0; r < rows.length; r++) {
                var line = rows[r];
                var fromFeet = (rows.length - 1 - r) / (rows.length - 1);
                var sk = -dir * Math.round(lean * fromFeet) * s;
                var y = top + r * s;
                for (var c = 0; c < line.length; c++) {
                    var ch = line.charAt(c);
                    if (ch === '.') continue;
                    px(g, (dir > 0 ? ox + c * s : ox - c * s) + sk, y, s, s, pal[ch]);
                }
            }
        }
        function handX(side, shift) {
            return (side === 0 ? cx - SPACES * step : cx + SPACES * step) - shift * step;
        }

        // Reel: one side wins. The rope goes a space the wrong way, then the winner
        // pulls it a space at a time until the other one is over the middle line
        // and topples forward (same timing as the game's FALL_MS).
        var FALL_MS = 650;
        var win = Math.random() < 0.5 ? 0 : 1, wdir = win === 0 ? 1 : -1;
        var plan = [];
        if (reel) {
            var ks = [-1, 0];
            for (var k = 1; k <= SPACES; k++) ks.push(k);
            var gap = Math.min(480, 3000 / ks.length);
            ks.forEach(function (kk, i) { plan.push({ t: 250 + i * gap, shift: kk * wdir }); });
        }
        st.i = 0; st.overAt = 0; st.dust = false;
        var dust = [];

        function update(dt, now) {
            if (reel) {
                var next = plan[st.i];
                if (next && now >= next.t) {
                    st.from = st.shift;
                    st.to = next.shift;
                    st.at = now;
                    st.by = st.to > st.from ? 0 : 1;
                    st.i++;
                    if (st.i === plan.length) st.overAt = now + SLIDE_MS;
                }
            } else if (now - st.at > 1400) {
                st.from = st.shift;
                st.to = clamp(st.to + (Math.random() < 0.5 ? -1 : 1), -reach, reach);
                st.at = now;
                st.by = st.to > st.from ? 0 : 1;
            }
            st.shift = st.from + (st.to - st.from) * easeOut(clamp((now - st.at) / SLIDE_MS, 0, 1));
            stepSparks(dust, dt);
        }
        // Pulled over the line: a stumble, then a topple forward with a small bounce.
        function fallAngle(now) {
            if (!st.overAt) return 0;
            var since = now - st.overAt - 220;
            if (since <= 0) return 0;
            var k = clamp(since / FALL_MS, 0, 1);
            var a = k * k * (Math.PI / 2) * 1.04;
            if (k >= 1) a = Math.PI / 2 - Math.abs(Math.sin((since - FALL_MS) * 0.02)) * Math.exp(-(since - FALL_MS) / 120) * 0.25;
            if (k >= 1 && !st.dust) {
                st.dust = true;
                var hx = handX(1 - win, st.shift);
                for (var i = 0; i < 24; i++) {
                    var d = i % 2 ? 1 : -1;
                    dust.push({ x: hx + (Math.random() - 0.5) * step, y: groundY - 1, vx: d * (6 + Math.random() * 18) * s * 0.5,
                        vy: -(4 + Math.random() * 14) * s * 0.4, life: 0, max: 0.35 + Math.random() * 0.35,
                        size: Math.max(1, Math.round(s / 2)), col: T.ground, grav: 30 * s, floor: null });
                }
            }
            return Math.min(a, Math.PI / 2);
        }
        function ropeLine(g, x0, y0, x1, y1) {
            var th = Math.max(2, s), n = Math.max(1, Math.ceil(Math.abs(x1 - x0) + Math.abs(y1 - y0)));
            for (var i = 0; i <= n; i++) {
                var t = i / n, x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t + Math.sin(t * Math.PI) * th;
                px(g, x, y - th / 2, 1, th, T.rope[(i >> 1) % 3]);
            }
        }
        function drawFallen(g, x, dir, pal, a) {
            var px0 = x - dir * 3 * s, py0 = groundY;
            g.save();
            g.translate(px0, py0);
            g.rotate(dir * a);
            g.translate(-px0, -py0 - Math.sin(a) * 3 * s);
            drawChar(g, x, dir, pal, 0, 1);
            g.restore();
        }
        function draw(g, tg, now) {
            g.clearRect(0, 0, W, H);
            var over = !!st.overAt && now >= st.overAt;
            var yank = now - st.at < 420 ? 1 - (now - st.at) / 420 : 0;
            var lean = function (side) {
                if (over) return side === win ? 4 + Math.sin(now * 0.02) : -3;
                var l = 3 + Math.sin(now * 0.012 + side * 1.7) * 0.8;
                return st.by === side ? l + 2.5 * yank : l - 3.5 * yank;
            };
            var legs = function (side) {
                if (over) return side === win ? 0 : 1;
                return (Math.floor(now / 170 + side * 2) % 3 + 3) % 3;
            };
            var fa = fallAngle(now), lose = 1 - win;
            drawPlatform(g);
            var me = handX(0, st.shift), them = handX(1, st.shift), mid = cx - st.shift * step;
            if (!(fa && lose === 0)) ropeTail(g, me, 1);
            if (!(fa && lose === 1)) ropeTail(g, them, -1);
            var oldY = ropeY;
            if (!over) ropeY += Math.round(Math.sin(now * 0.05) * 0.6);
            if (fa) {
                // The fallen one let go: their end of the rope drops to the ground.
                var hold = lose === 0 ? them : me, loose = lose === 0 ? me : them;
                var sag = Math.min(1, fa / (Math.PI / 2));
                ropeLine(g, hold, ropeY, loose + (lose === 0 ? 1 : -1) * step * 0.3 * sag, ropeY + (groundY - ropeY - Math.max(2, s)) * sag);
            } else {
                ropeStrip(g, me, them, ropeY);
            }
            drawTape(g, me + step * 0.55);
            drawTape(g, them - step * 0.55);
            drawFlag(g, mid, now);
            ropeY = oldY;
            if (fa && lose === 0) drawFallen(g, me, 1, T.chars[0], fa); else drawChar(g, me, 1, T.chars[0], lean(0), legs(0));
            if (fa && lose === 1) drawFallen(g, them, -1, T.chars[1], fa); else drawChar(g, them, -1, T.chars[1], lean(1), legs(1));
            drawSparks(g, dust);
        }
        return { pixel: true, layout: layout, update: update, draw: draw };
    }

    // ── The bomb (Type Shooter's): a black ball with a red rim and glint, a cap and a fuse ──
    function buildBomb(h) {
        var w = h;
        var c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        var g = c.getContext('2d');
        var r = h * 0.36, bx = w * 0.46, by = h * 0.6;
        var body = [22, 20, 24], shade = [44, 40, 46], rim = [225, 38, 34], glint = [255, 120, 110];
        var put = function (x, y, col) { g.fillStyle = css(col); g.fillRect(x, y, 1, 1); };
        var x, y;
        for (y = 0; y < h; y++) {
            for (x = 0; x < w; x++) {
                var dx = x + 0.5 - bx, dy = y + 0.5 - by, d = Math.sqrt(dx * dx + dy * dy);
                if (d > r) continue;
                if (d > r - Math.max(1, h * 0.05)) put(x, y, rim);
                else if (Math.abs(dy - r * 0.05) < Math.max(0.6, h * 0.035)) put(x, y, [150, 22, 22]);
                else put(x, y, dx + dy < -r * 0.5 ? shade : body);
            }
        }
        var gx = Math.round(bx - r * 0.45), gy = Math.round(by - r * 0.5);
        put(gx, gy, glint);
        if (h >= 14) { put(gx + 1, gy, glint); put(gx, gy + 1, glint); }
        var capW = Math.max(2, Math.round(r * 0.6)), capH = Math.max(2, Math.round(h * 0.09));
        var capX = Math.round(bx + r * 0.42 - capW / 2), capY = Math.round(by - r * 0.92 - capH / 2);
        g.fillStyle = css([110, 110, 118]);
        g.fillRect(capX, capY, capW, capH);
        g.fillStyle = css([160, 160, 168]);
        g.fillRect(capX, capY, capW, 1);
        var fx0 = capX + capW / 2, fy0 = capY, len = Math.max(3, Math.round(h * 0.2));
        var tipX = fx0, tipY = fy0;
        g.fillStyle = css([200, 170, 120]);
        for (var i = 1; i <= len; i++) {
            var t = i / len;
            tipX = fx0 + t * h * 0.16;
            tipY = fy0 - Math.sin(t * Math.PI * 0.8) * h * 0.14 - t * h * 0.02;
            g.fillRect(Math.round(tipX), Math.round(tipY), 1, 1);
        }
        c.tipX = tipX;
        c.tipY = tipY;
        return c;
    }
    function bombSprite(h) {
        h = clamp(Math.round(h), 6, 120);
        var k = 'bomb' + h;
        return cache[k] || (cache[k] = buildBomb(h));
    }

    // ── Type Bomb: the two of them pass the bomb back and forth ──
    function bombScene(compact, reel) {
        var FLIGHT_MS = 550, PASS_MS = 1500;
        var CHAR_W = 14, CHAR_H = SEATED.length, UPPER = 12;
        var W = 0, H = 0, cx = 0, s = 1, groundY = 0, gapX = 0, bombH = 8;
        var st = { at: -1e9, from: 0, to: 1 };

        function layout(w, h) {
            W = w; H = h;
            cx = Math.round(w / 2);
            s = clamp(Math.round(Math.min(h * 1.5 * 0.34 / CHAR_H, w * (compact ? 0.26 : 0.11) / CHAR_W)), 1, 8);
            groundY = Math.round(h * (reel ? 0.62 : 0.86));
            gapX = Math.max(s * 9, Math.round(w * 0.13));
            bombH = Math.max(8, s * 9);
        }
        function dirOf(side) { return side === 0 ? 1 : -1; }
        function handX(side) { return side === 0 ? cx - gapX : cx + gapX; }
        function cellX(side, c) {
            var hx = handX(side);
            return side === 0 ? hx - 14 * s + c * s : hx + 13 * s - c * s;
        }
        function drawGround(g) {
            var t = Math.max(1, Math.round(s * 0.6));
            var half = gapX + 22 * s;
            px(g, cx - half, groundY, half * 2, t, T.ground);
        }
        function drawStool(g, side) {
            var top = groundY - CHAR_H * s + 14 * s;
            var a = cellX(side, side === 0 ? 2 : 9), b = cellX(side, side === 0 ? 9 : 2);
            px(g, a, top, b - a + s, s, T.wood[1]);
            px(g, a, top + s, b - a + s, Math.max(1, Math.round(s / 2)), T.wood[2]);
            px(g, cellX(side, 3), top + s, s, groundY - top - s, T.wood[0]);
            px(g, cellX(side, 8), top + s, s, groundY - top - s, T.wood[0]);
        }
        function drawChar(g, side, pal, pose) {
            var dir = dirOf(side), top = groundY - CHAR_H * s;
            eachCell(side, pose, function (x, y, ch) { px(g, x, y, s, s, pal[ch]); });
        }
        function eachCell(side, pose, fn) {
            var dir = dirOf(side), top = groundY - CHAR_H * s + (pose.hop || 0);
            for (var r = 0; r < SEATED.length; r++) {
                var line = SEATED[r], upper = r < UPPER;
                var sk = upper ? -dir * Math.round((pose.lean || 0) * (UPPER - 1 - r) / (UPPER - 1)) * s : 0;
                var y = top + r * s;
                for (var c = 0; c < line.length; c++) {
                    var ch = line.charAt(c);
                    if (ch !== '.') fn(cellX(side, c) + sk, y, ch);
                }
            }
        }
        function heldAt(side, pose) {
            var dir = dirOf(side);
            var lean = -dir * Math.round((pose.lean || 0) * (UPPER - 9.5) / (UPPER - 1)) * s;
            var handY = groundY - CHAR_H * s + 9 * s;
            return { x: handX(side) - dir * bombH * 0.1 + lean, y: handY - bombH * 0.28 };
        }
        function arcAt(a, b, p) {
            var hgt = Math.max(bombH * 1.6, gapX * 0.55);
            return { x: a.x + (b.x - a.x) * p, y: a.y + (b.y - a.y) * p - Math.sin(Math.PI * p) * hgt };
        }
        function drawBomb(g, x, y, rot, held, now) {
            var spr = bombSprite(bombH);
            var pulse = 0.5 + 0.5 * Math.sin(now * 0.014);
            g.globalAlpha = 0.16 + 0.22 * pulse;
            g.fillStyle = 'rgb(235,45,40)';
            g.beginPath();
            g.arc(x - spr.width * 0.04, y + spr.height * 0.1, spr.height * (0.46 + 0.08 * pulse), 0, Math.PI * 2);
            g.fill();
            g.globalAlpha = 1;
            var jx = held ? Math.round((Math.random() - 0.5) * Math.max(1, bombH * 0.05)) : 0;
            g.save();
            g.translate(Math.round(x + jx), Math.round(y));
            g.rotate(rot + (held ? Math.sin(now * 0.02) * 0.12 : 0));
            g.drawImage(spr, -(spr.width >> 1), -(spr.height >> 1));
            var tx = spr.tipX - (spr.width >> 1), ty = spr.tipY - (spr.height >> 1);
            var cols = ['rgb(255,240,150)', 'rgb(255,170,40)', 'rgb(255,80,40)', '#fff'];
            for (var i = 0; i < 4; i++) {
                g.fillStyle = cols[(Math.random() * 4) | 0];
                g.fillRect(Math.round(tx + (Math.random() - 0.5) * 4), Math.round(ty - Math.random() * 3), 1, 1);
            }
            g.restore();
        }
        // Reel: two passes, then it blows up in the holder's hands. They burst into
        // pixels that bounce on the ground, and the other one hops for joy.
        var REEL_PASS_MS = 1300, BOOM_T = 3500;
        var sparks = [], rings = [];
        st.boomAt = 0; st.boomSide = -1; st.shakeUntil = 0;
        function pose(side, now) {
            var po = { lean: Math.sin(now * 0.004 + side * 1.3) * 0.4, hop: 0 };
            if (side === st.from && now - st.at < 320) po.lean -= 1.8 * (1 - (now - st.at) / 320);
            if (st.boomAt) {
                var t = now - st.boomAt;
                if (t < 320) po.lean += 2.5 * (1 - t / 320);
                else if (side !== st.boomSide) po.hop = -Math.round(Math.abs(Math.sin((t - 320) * 0.011)) * s * 3);
            }
            return po;
        }
        function boom(now) {
            var side = st.to, po = pose(side, now), at = heldAt(side, po), k = Math.max(1, s / 2);
            var cols = ['#fff', 'rgb(255,200,60)', 'rgb(255,140,30)', 'rgb(235,45,40)', 'rgb(30,28,32)'];
            for (var i = 0; i < 120; i++) {
                var an = Math.random() * Math.PI * 2, v = (30 + Math.random() * 150) * k;
                sparks.push({ x: at.x + (Math.random() - 0.5) * bombH * 0.5, y: at.y + (Math.random() - 0.5) * bombH * 0.5,
                    vx: Math.cos(an) * v, vy: Math.sin(an) * v - 30 * k, life: 0, max: 0.4 + Math.random() * 0.8,
                    size: Math.max(1, Math.round(k * (1 + Math.random() * 2))), col: cols[i % 5], grav: 50 * k, floor: null });
            }
            for (var j = 0; j < 26; j++) {
                sparks.push({ x: at.x + (Math.random() - 0.5) * bombH, y: at.y + (Math.random() - 0.5) * bombH * 0.5,
                    vx: (Math.random() - 0.5) * 22 * k, vy: -(8 + Math.random() * 22) * k, life: 0, max: 1.1 + Math.random() * 0.9,
                    size: Math.max(2, Math.round(k * (2 + Math.random() * 3))), col: j % 2 ? 'rgb(90,90,96)' : 'rgb(60,58,64)', grav: -6 * k, floor: null });
            }
            var pal = T.chars[side];
            eachCell(side, po, function (x, y, ch) {
                sparks.push({ x: x, y: y, vx: (x - at.x) * 1.8 + (Math.random() - 0.5) * 50 * k, vy: -(40 + Math.random() * 80) * k + (y - at.y) * 0.8,
                    life: 0, max: 1.8 + Math.random() * 0.6, size: s, col: pal[ch], grav: 150 * k, floor: groundY });
            });
            rings.push({ x: at.x, y: at.y, r: bombH * 0.3, max: bombH * 4.5, life: 1, col: 'rgb(255,200,80)' });
            rings.push({ x: at.x, y: at.y, r: bombH * 0.2, max: bombH * 2.6, life: 0.8, col: 'rgb(255,90,40)' });
            st.boomAt = now;
            st.boomSide = side;
            st.shakeUntil = now + 650;
        }
        var ringDt = 0;
        function update(dt, now) {
            ringDt = dt;
            if (reel) {
                if (!st.boomAt) {
                    if (now - st.at > REEL_PASS_MS && now <= BOOM_T - 800) { st.from = st.to; st.to = 1 - st.to; st.at = now; }
                    else if (now >= BOOM_T && now - st.at >= FLIGHT_MS) boom(now);
                }
                stepSparks(sparks, dt);
                return;
            }
            if (now - st.at > PASS_MS) { st.from = st.to; st.to = 1 - st.to; st.at = now; }
        }
        function draw(g, tg, now) {
            g.clearRect(0, 0, W, H);
            g.save();
            if (now < st.shakeUntil) g.translate(Math.round((Math.random() - 0.5) * s * 2), Math.round((Math.random() - 0.5) * s * 2));
            var p = clamp((now - st.at) / FLIGHT_MS, 0, 1);
            var poses = [pose(0, now), pose(1, now)];
            drawGround(g);
            for (var side = 0; side < 2; side++) {
                drawStool(g, side);
                if (side !== st.boomSide) drawChar(g, side, T.chars[side], poses[side]);
            }
            if (!st.boomAt) {
                var a = heldAt(st.from, poses[st.from]), b = heldAt(st.to, poses[st.to]);
                var at = p < 1 ? arcAt(a, b, p) : b;
                drawBomb(g, at.x, at.y, p < 1 ? p * Math.PI * 2 * (st.to === 1 ? 1 : -1) : 0, p >= 1, now);
            }
            drawSparks(g, sparks);
            drawRings(g, rings, ringDt);
            g.restore();
        }
        return { pixel: true, layout: layout, update: update, draw: draw };
    }

    // ── Type Shooter sprites: glass shapes and the cannon ──
    // Each pixel is classed: 0 empty, 1 base, 2 light, 3 edge, 4 highlight.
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
    function buildShape(kind, h) {
        var w, cls;
        if (kind === 'tri') {
            w = Math.max(3, Math.round(h * 0.58));
            cls = rasterise(w, h, function (x, y) {
                return Math.abs(x - w / 2) <= (w / 2) * (1 - y / h) + 0.25;
            }, function (x, y) {
                if (y < Math.max(2, h * 0.12)) return 4;
                if (Math.abs(x - (w * 0.35 + y * 0.12)) < 0.8 && y < h * 0.6) return 4;
                return x < w / 2 ? 2 : 1;
            });
        } else {
            w = h;
            var cx = w / 2, cy = h / 2, core = h * 0.3, tip = h * 0.5, k = 8, half = Math.PI / k * 0.55;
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
        return paint(cls, w, h, T.pal[kind], true);
    }
    var GEM_FACETS = 8, GEM_FRAMES = 12;
    function buildGem(h, frame) {
        var w = Math.max(3, Math.round(h * 0.62));
        var mid = h * 0.34;
        var step = Math.PI * 2 / GEM_FACETS;
        var theta = frame / GEM_FRAMES * step;
        var pal = T.pal.dia;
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
                var facing = Math.cos((k + 0.5) * step - theta - 20 * Math.PI + 0.8);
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
    function shapeSprite(kind, h, frame) {
        h = Math.max(3, Math.min(160, Math.round(h)));
        var key = kind + h + (kind === 'dia' ? '_' + (frame | 0) : '');
        return cache[key] || (cache[key] = kind === 'dia' ? buildGem(h, frame | 0) : buildShape(kind, h));
    }
    function cannonSprite(w, h, hurt) {
        var key = (hurt ? 'hurt' : 'cannon') + w + 'x' + h;
        if (cache[key]) return cache[key];
        var cls = rasterise(w, h, function (x, y) {
            if (y > h * 0.72) return true;
            var dx = (x - w / 2) / (w * 0.42), dy = (y - h * 0.72) / (h * 0.72);
            return dx * dx + dy * dy <= 1;
        }, function (x, y) {
            if (y > h * 0.72) return 1;
            return x < w / 2 ? 4 : 2;
        });
        return (cache[key] = paint(cls, w, h, hurt ? T.pal.hurt : T.pal.cannon, false));
    }

    // ── Type Shooter: the cart rolls up the corridor and smashes the glass ──
    function shooterScene(compact, reel) {
        var DEPTH = compact ? 2.5 : 3, NEAR_SIZE = compact ? 0.3 : 0.3, FADE_FAR = 1.18, VIEW_FAR = 1;
        var GROUND_STEP = 0.1, GATE_STEP = 0.6, TREAD_SPEED = 140, SHOT_MS = 150, FADE_IN_MS = 300;
        var P_FAR = 1 / (1 + DEPTH);
        var WORDS = {
            tri: ['cat', 'sun', 'tree', 'blue', 'fish', 'star', 'glow', 'moon', 'leaf', 'kite'],
            dia: ['light', 'stone', 'river', 'dream', 'quick', 'brave', 'silver', 'garden', 'planet', 'rocket'],
            orb: ['thunder', 'mountain', 'keyboard', 'crystal', 'shimmer', 'lantern'],
        };
        var W = 0, H = 0, ps = 2, dpr = 1, font = 'monospace';
        var horizonY = 0, groundY = 0, rowStep = 0, spreadX = 0, nearH = 0;
        var cannonX = 0, cannonY = 0, wheelR = 0, cannonW = 0, cannonH = 0, barrelLen = 0, barrelW = 0;
        var cam = 0, clock = 0, lastWz = 0, lastRow = -1;
        var shapes = [], shots = [], bits = [], rings = [];
        var target = null, aim = 0, recoil = 0, flash = 0, nextKey = 0;
        // Reel: from STALL_AT the typist gets stuck two letters short on one shape,
        // which reaches the cart, flies into the cannon and makes it blink red.
        var STALL_AT = 2000, IMPACT_Z = 0.06, IMPACT_MS = 340, HURT_MS = 650;
        var victim = null, impact = null, impactDone = false, hurtUntil = 0, shakeUntil = 0;

        function persp(z) { return 1 / (1 + DEPTH * Math.max(z, -0.15)); }
        function nearness(z) { return clamp((persp(z) - P_FAR) / (1 - P_FAR), 0, 1.3); }
        function fadeOf(z) { return clamp((FADE_FAR - z) / (FADE_FAR - VIEW_FAR), 0, 1); }
        function rowY(z, row) { return horizonY + (groundY - horizonY - row * rowStep) * persp(z); }
        function shapeH(z) { return nearH * persp(z); }
        function shapeX(sh) { return W / 2 + sh.wx * spreadX * persp(sh.z); }
        function bob(sh) { return Math.sin(clock * 0.0017 + sh.phase) * shapeH(sh.z) * 0.07; }
        function shapeCY(sh) { return rowY(sh.z, sh.row) - shapeH(sh.z) * 0.6 + bob(sh); }
        function shapeAlpha(sh) { return fadeOf(sh.z) * Math.min(1, (clock - sh.born) / FADE_IN_MS); }
        function pivotY() { return cannonY - cannonH * 0.72; }

        function layout(w, h, info) {
            W = w; H = h; ps = info.ps; dpr = info.dpr; font = info.font;
            horizonY = Math.round(H * 0.36);
            groundY = Math.round(H * 0.84);
            nearH = Math.max(10, Math.round(H * NEAR_SIZE));
            rowStep = (groundY - H * 0.29) / 2;
            spreadX = W * 0.5;
            cannonW = clamp(Math.round(W * (compact ? 0.11 : 0.07)), 16, 44);
            cannonH = Math.round(cannonW * 0.55);
            wheelR = Math.max(3, Math.round(cannonH * 0.34));
            cannonX = Math.round(W / 2);
            cannonY = H - 2 - wheelR;
            barrelLen = Math.round(cannonW * 0.62);
            barrelW = Math.max(3, Math.round(cannonW * 0.2));
            if (!shapes.length) { lastWz = cam + 0.32; for (var i = 0; i < 4; i++) spawn(); }
        }
        function spawn() {
            var r = Math.random();
            var kind = r < 0.45 ? 'tri' : r < 0.8 ? 'dia' : 'orb';
            var row;
            do { row = (Math.random() * 3) | 0; } while (row === lastRow);
            lastRow = row;
            shapes.push({
                kind: kind, word: pick(WORDS[kind]), typed: 0, row: row,
                wx: (Math.random() < 0.5 ? -1 : 1) * (0.25 + Math.random() * 0.55), wz: lastWz, z: lastWz - cam,
                spin: (Math.random() < 0.5 ? -1 : 1) * (0.0012 + Math.random() * 0.0012),
                phase: Math.random() * 6.28, born: clock - FADE_IN_MS, cracks: [], st: 'live',
            });
            lastWz += (compact ? 0.4 : 0.32) + Math.random() * 0.14;
        }
        function emit(x, y, vx, vy, life, len, col) {
            if (bits.length > 220) return;
            bits.push({ x: x, y: y, vx: vx, vy: vy, life: life, max: life, len: len, col: col, ang: Math.random() * 6.28, spin: (Math.random() - 0.5) * 12 });
        }
        function chip(sh) {
            var last = sh.cracks.length ? sh.cracks[sh.cracks.length - 1] : null;
            var ox = last ? last[2] : (Math.random() - 0.5) * 0.2;
            var oy = last ? last[3] : (Math.random() - 0.5) * 0.2;
            for (var c = 0; c < 2; c++) {
                var a = Math.random() * Math.PI * 2, l = 0.12 + Math.random() * 0.16;
                var ex = clamp(ox + Math.cos(a) * l, -0.32, 0.32), ey = clamp(oy + Math.sin(a) * l, -0.38, 0.38);
                sh.cracks.push([ox, oy, ex, ey]);
                if (c === 0) { ox = ex; oy = ey; }
            }
            var h = shapeH(sh.z), x = shapeX(sh), y = shapeCY(sh), pal = T.pal[sh.kind].css;
            for (var i = 0; i < 4; i++) {
                var an = Math.random() * Math.PI * 2, v = 20 + h * 1.2 * Math.random();
                emit(x, y, Math.cos(an) * v, Math.sin(an) * v - 10, 0.25 + Math.random() * 0.2, 1, i % 2 ? T.whiteCss : pal[3]);
            }
        }
        function shatter(sh) {
            var x = shapeX(sh), y = shapeCY(sh), h = shapeH(sh.z);
            var pal = T.pal[sh.kind].css;
            var n = sh.kind === 'orb' ? 40 : sh.kind === 'dia' ? 32 : 24;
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
            sh.st = 'gone';
        }
        function update(dt, now) {
            clock = now;
            cam += dt * 0.26;
            if (reel && !impactDone) {
                if (!victim && clock >= STALL_AT) {
                    victim = target;
                    for (var v = 0; !victim && v < shapes.length; v++) {
                        var cand = shapes[v];
                        if (cand.st === 'live' && cand.z > IMPACT_Z + 0.05 && (!victim || cand.z < victim.z)) victim = cand;
                    }
                    if (!victim) {
                        for (v = 0; v < shapes.length; v++) {
                            if (shapes[v].st === 'live' && shapes[v].z > IMPACT_Z && (!victim || shapes[v].z < victim.z)) victim = shapes[v];
                        }
                    }
                    if (victim) { target = victim; nextKey = Math.max(nextKey, clock + 120); }
                }
                if (victim && !impact && clock > 3200) cam += dt * 0.5;   // make sure it lands in time
                if (victim && !impact && victim.st === 'live' && victim.z < IMPACT_Z) {
                    impact = victim;
                    impact.st = 'hit';
                    impact.hx = shapeX(impact); impact.hy = shapeCY(impact); impact.hh = shapeH(impact.z);
                    impact.hitAt = clock;
                    shapes.splice(shapes.indexOf(impact), 1);
                    target = null;
                    shots.length = 0;
                }
                if (impact && clock - impact.hitAt >= IMPACT_MS) finishImpact();
            }
            while (lastWz < cam + FADE_FAR + 0.05) spawn();
            var i;
            for (i = shapes.length - 1; i >= 0; i--) {
                var sh = shapes[i];
                sh.z = sh.wz - cam;
                if (sh.st === 'gone' || sh.z < -0.12) { shapes.splice(i, 1); if (sh === target) target = null; }
            }
            // The typist: the nearest shape first, a letter at a time.
            var stalled = reel && (victim || impactDone);
            if (stalled && victim && !impact) target = victim;
            if (!target && !stalled) {
                for (i = 0; i < shapes.length; i++) {
                    var c = shapes[i];
                    if (c.st === 'live' && c.z > 0.08 && c.z < 0.34 && (!target || c.z < target.z)) target = c;
                }
                if (target) nextKey = Math.max(nextKey, clock + 120);
            }
            if (target && stalled && target.typed >= Math.max(1, target.word.length - 2)) target = null;
            if (target && clock >= nextKey) {
                target.typed++;
                var mx = cannonX + Math.sin(aim) * barrelLen, my = pivotY() - 2 - Math.cos(aim) * barrelLen;
                var final = target.typed >= target.word.length;
                shots.push({ t: clock, sx: mx, sy: my, shape: target, final: final });
                recoil = 1;
                flash = clock + 60;
                nextKey = clock + 1000 / (7 + Math.random() * 4);
                if (final) { target.st = 'done'; target = null; nextKey += 220; }
            }
            for (i = shots.length - 1; i >= 0; i--) {
                var b = shots[i];
                if (clock - b.t < SHOT_MS) continue;
                shots.splice(i, 1);
                if (b.shape.st === 'gone') continue;
                if (b.final) shatter(b.shape); else chip(b.shape);
            }
            var aimAt = target || (shots.length ? shots[shots.length - 1].shape : null);
            if (aimAt && aimAt.st !== 'gone') {
                var ta = Math.atan2(shapeX(aimAt) - cannonX, pivotY() - shapeCY(aimAt));
                aim += (ta - aim) * Math.min(1, dt * 16);
            } else {
                aim += (0 - aim) * Math.min(1, dt * 4);
            }
            recoil = Math.max(0, recoil - dt * 7);
            for (i = bits.length - 1; i >= 0; i--) {
                var p = bits[i];
                p.life -= dt;
                if (p.life <= 0) { bits.splice(i, 1); continue; }
                p.x += p.vx * dt;
                p.y += p.vy * dt;
                p.vx *= 1 - dt * 1.6;
                p.vy = p.vy * (1 - dt * 1.6) + 70 * dt;
                p.ang += p.spin * dt;
            }
            for (i = rings.length - 1; i >= 0; i--) {
                rings[i].life -= dt * 3.2;
                rings[i].r += (rings[i].max - rings[i].r) * Math.min(1, dt * 9);
                if (rings[i].life <= 0) rings.splice(i, 1);
            }
        }

        function finishImpact() {
            var x = cannonX, y = pivotY(), pal = T.pal[impact.kind].css;
            for (var i = 0; i < 60; i++) {
                var a = -Math.PI * Math.random(), v = 40 + Math.random() * 90;
                emit(x + (Math.random() - 0.5) * cannonW, y + (Math.random() - 0.5) * cannonH,
                    Math.cos(a) * v, Math.sin(a) * v, 0.5 + Math.random() * 0.6, 1 + ((Math.random() * 4) | 0),
                    i % 3 === 0 ? T.whiteCss : i % 3 === 1 ? T.pal.hurt.css[1] : pal[i % 2]);
            }
            rings.push({ x: x, y: y, r: cannonW * 0.3, max: cannonW * 1.6, life: 1 });
            recoil = 1;
            aim = (Math.random() - 0.5) * 0.8;
            hurtUntil = clock + HURT_MS;
            shakeUntil = clock + 360;
            impact = null;
            victim = null;
            impactDone = true;
        }
        // The crashing shape speeds from where it was into the turret, growing.
        function drawImpact(g) {
            if (!impact) return;
            var t = clamp((clock - impact.hitAt) / IMPACT_MS, 0, 1), e = t * t;
            var x = impact.hx + (cannonX - impact.hx) * e, y = impact.hy + (pivotY() - 2 - impact.hy) * e;
            var spr = shapeSprite(impact.kind, impact.hh * (1 + 0.7 * e), impact.kind === 'dia' ? gemFrame(impact) : 0);
            g.save();
            g.translate(Math.round(x), Math.round(y));
            g.rotate(clock * 0.02);
            g.drawImage(spr, -(spr.width >> 1), -(spr.height >> 1));
            g.restore();
        }
        function drawWorld(g) {
            var i, z, pz, y;
            g.fillStyle = T.floor;
            var steps = 70;
            for (i = 0; i <= steps; i++) {
                z = FADE_FAR - i * (FADE_FAR + 0.15) / steps;
                pz = persp(z);
                y = Math.round(rowY(z, 0));
                g.globalAlpha = 0.12 + 0.18 * nearness(z) * fadeOf(z);
                g.fillRect(Math.round(W / 2 - spreadX * pz), y, 1, 1);
                g.fillRect(Math.round(W / 2 + spreadX * pz), y, 1, 1);
            }
            var first = Math.ceil((cam - 0.15) / GROUND_STEP);
            var last = Math.floor((cam + FADE_FAR) / GROUND_STEP);
            for (i = first; i <= last; i++) {
                z = i * GROUND_STEP - cam;
                pz = persp(z);
                var half = Math.round(spreadX * pz);
                y = Math.round(rowY(z, 0));
                g.globalAlpha = (0.04 + 0.12 * nearness(z)) * fadeOf(z);
                g.fillRect(Math.round(W / 2) - half, y, half * 2, 1);
            }
            g.fillStyle = T.gate;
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
                g.globalAlpha = (0.06 + 0.3 * Math.min(1, nearness(z))) * fadeOf(z);
                g.fillRect(gx0, gy0, gx1 - gx0 + th, th);
                g.fillRect(gx0, gy0, th, gy1 - gy0);
                g.fillRect(gx1, gy0, th, gy1 - gy0);
            }
            g.globalAlpha = 1;
        }
        function gemFrame(sh) {
            var step = Math.PI * 2 / GEM_FACETS;
            var a = clock * sh.spin * 1.6 + sh.phase;
            var m = ((a % step) + step) % step;
            return Math.floor(m / step * GEM_FRAMES) % GEM_FRAMES;
        }
        function drawShape(g, sh) {
            var a = shapeAlpha(sh);
            if (a <= 0) return;
            var h = shapeH(sh.z), cx = Math.round(shapeX(sh)), cy = Math.round(shapeCY(sh));
            var spr = shapeSprite(sh.kind, h, sh.kind === 'dia' ? gemFrame(sh) : 0);
            g.globalAlpha = a * (sh.row ? 0.22 : 0.3);
            g.fillStyle = T.floor;
            var sw = Math.max(2, Math.round(spr.width * 0.7));
            g.fillRect(cx - (sw >> 1), Math.round(rowY(sh.z, 0)), sw, 1);
            var sx = 1, rot;
            if (sh.kind === 'orb') {
                rot = clock * sh.spin;
            } else if (sh.kind === 'dia') {
                rot = Math.sin(clock * 0.0011 + sh.phase) * 0.1;
            } else {
                var c = Math.cos(clock * sh.spin + sh.phase);
                sx = (c < 0 ? -1 : 1) * (0.22 + 0.78 * Math.abs(c));
                rot = Math.sin(clock * 0.0011 + sh.phase) * 0.12;
            }
            g.globalAlpha = a;
            g.save();
            g.translate(cx, cy);
            g.rotate(rot);
            g.scale(sx, 1);
            g.drawImage(spr, -(spr.width >> 1), -(spr.height >> 1));
            g.restore();
            if (sh.cracks.length) {
                var cr = Math.cos(rot), sr = Math.sin(rot);
                g.fillStyle = T.whiteCss;
                g.globalAlpha = a * 0.9;
                for (var k = 0; k < sh.cracks.length; k++) {
                    var seg = sh.cracks[k];
                    var n = Math.max(2, Math.round(h * 0.3));
                    for (var j = 0; j <= n; j++) {
                        var t = j / n;
                        var lx = (seg[0] + (seg[2] - seg[0]) * t) * h * sx * (sh.kind === 'tri' ? 0.6 : sh.kind === 'dia' ? 0.62 : 1);
                        var ly = (seg[1] + (seg[3] - seg[1]) * t) * h;
                        g.fillRect(Math.round(cx + lx * cr - ly * sr), Math.round(cy + lx * sr + ly * cr), 1, 1);
                    }
                }
            }
            if (sh === target) {
                var hw = Math.ceil(spr.width / 2) + 2, hh = Math.ceil(spr.height / 2) + 2;
                var len = Math.max(2, Math.round(spr.height * 0.18));
                var x0 = cx - hw, y0 = cy - hh, x1 = cx + hw, y1 = cy + hh;
                g.globalAlpha = 1;
                g.fillStyle = (clock / 120 | 0) % 2 ? T.primaryCss : T.strongCss;
                g.fillRect(x0, y0, len, 1); g.fillRect(x0, y0, 1, len);
                g.fillRect(x1 - len + 1, y0, len, 1); g.fillRect(x1, y0, 1, len);
                g.fillRect(x0, y1, len, 1); g.fillRect(x0, y1 - len + 1, 1, len);
                g.fillRect(x1 - len + 1, y1, len, 1); g.fillRect(x1, y1 - len + 1, 1, len);
            }
            g.globalAlpha = 1;
        }
        function drawTyre(g, x, top) {
            var tw = Math.max(3, Math.round(wheelR * 0.9));
            var th = wheelR * 2;
            g.fillStyle = T.tyre;
            g.fillRect(x + 1, top, tw - 2, 1);
            g.fillRect(x, top + 1, tw, th - 2);
            g.fillRect(x + 1, top + th - 1, tw - 2, 1);
            g.fillStyle = T.tread;
            var gap = 3;
            var off = ((cam * TREAD_SPEED) % gap + gap) % gap;
            for (var y = gap - off; y < th - 1; y += gap) g.fillRect(x + 1, top + Math.round(y), tw - 2, 1);
        }
        function drawCannon(g) {
            var hurt = clock < hurtUntil && ((clock / 90) | 0) % 2 === 0;
            var pal = hurt ? T.pal.hurt.css : T.pal.cannon.css;
            var cx = cannonX;
            var deckW = Math.round(cannonW * 1.05);
            var dx = Math.round(cx - deckW / 2);
            var tw = Math.max(3, Math.round(wheelR * 0.9));
            var span = Math.round(cannonW * 0.72);
            var lx = Math.round(cx - span / 2) - tw, rx = Math.round(cx + span / 2);
            g.fillStyle = pal[2];
            g.fillRect(lx, cannonY - 1, rx + tw - lx, 2);
            drawTyre(g, lx, cannonY - wheelR);
            drawTyre(g, rx, cannonY - wheelR);
            g.fillStyle = pal[2];
            g.fillRect(dx - 1, cannonY - 3, deckW + 2, 4);
            g.fillStyle = pal[1];
            g.fillRect(dx, cannonY - 2, deckW, 2);
            g.drawImage(cannonSprite(cannonW, cannonH, hurt), Math.round(cx - cannonW / 2), cannonY - 2 - cannonH);
            var px0 = cx, py0 = pivotY() - 2;
            var len = barrelLen * (1 - recoil * 0.22);
            var ux = Math.sin(aim), uy = -Math.cos(aim);
            var nx = -uy, ny = ux;
            var baseW = barrelW * 1.6, tipW = Math.max(2, barrelW * 0.7);
            var i, t, w;
            g.fillStyle = pal[2];
            for (i = 0; i <= len; i++) {
                t = i / len; w = Math.round(baseW + (tipW - baseW) * t) + 2;
                g.fillRect(Math.round(px0 + ux * i - w / 2), Math.round(py0 + uy * i - w / 2), w, w);
            }
            g.fillStyle = pal[0];
            for (i = 0; i <= len; i++) {
                t = i / len; w = Math.round(baseW + (tipW - baseW) * t);
                g.fillRect(Math.round(px0 + ux * i - w / 2), Math.round(py0 + uy * i - w / 2), w, w);
            }
            g.fillStyle = pal[3];
            for (i = 1; i <= len - 2; i++) {
                t = i / len; w = baseW + (tipW - baseW) * t;
                g.fillRect(Math.round(px0 + ux * i - nx * w * 0.25), Math.round(py0 + uy * i - ny * w * 0.25), 1, 1);
            }
            var mx = px0 + ux * len, my = py0 + uy * len;
            var rw = Math.round(tipW) + 2;
            g.fillStyle = pal[1];
            g.fillRect(Math.round(mx - rw / 2), Math.round(my - rw / 2), rw, rw);
            g.fillStyle = pal[2];
            g.fillRect(Math.round(mx - 1), Math.round(my - 1), 2, 2);
            if (clock < flash) {
                g.fillStyle = T.whiteCss;
                g.fillRect(Math.round(mx) - 2, Math.round(my) - 2, 4, 4);
                g.fillStyle = T.primaryCss;
                g.fillRect(Math.round(mx + ux * 3) - 1, Math.round(my + uy * 3) - 1, 3, 3);
            }
        }
        function drawShots(g) {
            for (var i = 0; i < shots.length; i++) {
                var b = shots[i];
                var tx = shapeX(b.shape), ty = shapeCY(b.shape);
                var arc = Math.min(H * 0.08, Math.abs(ty - b.sy) * 0.25);
                for (var tr = 2; tr >= 0; tr--) {
                    var t = clamp((clock - b.t) / SHOT_MS - tr * 0.1, 0, 1);
                    var x = b.sx + (tx - b.sx) * t;
                    var y = b.sy + (ty - b.sy) * t - Math.sin(t * Math.PI) * arc;
                    var r = Math.max(1, Math.round((b.final ? 3 : 2) * (1 - t * 0.5)));
                    g.globalAlpha = 1 - tr * 0.35;
                    g.fillStyle = tr ? T.primaryCss : T.whiteCss;
                    g.fillRect(Math.round(x) - (r >> 1), Math.round(y) - r, r, r * 2);
                    g.fillRect(Math.round(x) - r, Math.round(y) - (r >> 1), r * 2, r);
                }
            }
            g.globalAlpha = 1;
        }
        function drawBits(g) {
            for (var i = 0; i < bits.length; i++) {
                var p = bits[i];
                g.globalAlpha = Math.min(1, p.life / p.max * 1.6);
                g.fillStyle = p.col;
                var c = Math.cos(p.ang), s = Math.sin(p.ang);
                for (var k = 0; k < p.len; k++) g.fillRect(Math.round(p.x + c * k), Math.round(p.y + s * k), 1, 1);
            }
            g.fillStyle = T.whiteCss;
            for (var r = 0; r < rings.length; r++) {
                var ring = rings[r];
                g.globalAlpha = Math.max(0, ring.life);
                for (var k2 = 0; k2 < 18; k2++) {
                    var a = k2 / 18 * Math.PI * 2;
                    g.fillRect(Math.round(ring.x + Math.cos(a) * ring.r), Math.round(ring.y + Math.sin(a) * ring.r), 1, 1);
                }
            }
            g.globalAlpha = 1;
        }
        function drawWords(tg) {
            var cw = tg.canvas.width, ch = tg.canvas.height;
            tg.clearRect(0, 0, cw, ch);
            var scale = ps * dpr;
            tg.textBaseline = 'top';
            for (var i = 0; i < shapes.length; i++) {
                var sh = shapes[i];
                if (sh.st !== 'live') continue;
                var a = shapeAlpha(sh);
                if (a <= 0) continue;
                var n = Math.min(1, nearness(sh.z));
                var size = Math.round((compact ? 9 + 5 * n : 11 + 8 * n) * dpr);
                tg.font = '700 ' + size + 'px ' + font;
                var x = shapeX(sh) * scale;
                var y = (rowY(sh.z, sh.row) + shapeH(sh.z) * 0.08) * scale + 3 * dpr;
                var full = tg.measureText(sh.word).width;
                var done = sh.word.slice(0, sh.typed);
                var rest = sh.word.slice(sh.typed);
                var doneW = done ? tg.measureText(done).width : 0;
                var left = Math.round(x - full / 2);
                tg.globalAlpha = a * (sh === target ? 1 : 0.55 + 0.45 * n);
                tg.lineWidth = 3 * dpr;
                tg.strokeStyle = T.outline;
                tg.strokeText(sh.word, left, y);
                if (done) {
                    tg.fillStyle = T.primaryCss;
                    tg.fillText(done, left, y);
                }
                tg.fillStyle = sh === target ? T.strongCss : T.textCss;
                tg.fillText(rest, left + doneW, y);
            }
            tg.globalAlpha = 1;
        }
        function byDepth(a, b) { return b.z - a.z; }
        function draw(g, tg) {
            g.clearRect(0, 0, W, H);
            g.save();
            if (clock < shakeUntil) g.translate(Math.round((Math.random() - 0.5) * 4), Math.round((Math.random() - 0.5) * 4));
            drawWorld(g);
            shapes.sort(byDepth);
            for (var i = 0; i < shapes.length; i++) if (shapes[i].st !== 'gone') drawShape(g, shapes[i]);
            drawShots(g);
            drawImpact(g);
            drawCannon(g);
            drawBits(g);
            g.restore();
            drawWords(tg);
        }
        return { pixel: true, text: true, psDiv: 300, layout: layout, update: update, draw: draw };
    }

    // ── Tile Type: tiles slide to the line and are typed away ──
    function tileScene(compact) {
        var LANES = 4;
        var TEXT = 'type the tiles before they reach the line and the song plays as fast as you can type ';
        var W = 0, H = 0, laneSize = 0, cell = 0, P = 2, visible = 4, font = 'monospace';
        var tiles = [], scroll = 0, nextRow = 1.2, ci = 0, lastLane = -1, clock = 0, hitAt = 0;
        var R = { x: 0, y: 0, w: 0, h: 0 };

        function layout(w, h, info) {
            W = w; H = h;
            laneSize = H / LANES;
            cell = Math.min(laneSize * 1.15, W / 4);
            visible = W / cell;
            P = Math.max(2, Math.round(Math.min(laneSize, cell) / 40));
            font = '700 ' + Math.round(Math.min(laneSize, cell) * 0.42) + 'px ' + info.font;
        }
        function place(lane, pos) {
            R.x = pos * cell + P; R.y = lane * laneSize + P; R.w = cell - 2 * P; R.h = laneSize - 2 * P;
            return R;
        }
        function drawTile(g, x, y, w, h, body, hi, lo) {
            x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
            g.fillStyle = body;
            g.fillRect(x + P, y, w - 2 * P, h);
            g.fillRect(x, y + P, w, h - 2 * P);
            g.fillStyle = hi;
            g.fillRect(x + P, y + P, w - 3 * P, P);
            g.fillRect(x + P, y + 2 * P, P, h - 4 * P);
            g.fillStyle = lo;
            g.fillRect(x + 2 * P, y + h - 2 * P, w - 3 * P, P);
            g.fillRect(x + w - 2 * P, y + 2 * P, P, h - 4 * P);
        }
        function drawLetter(g, ch, cx, cy, w) {
            g.fillStyle = T.letter;
            if (ch === ' ') {
                var bw = Math.round(w * 0.36), u = P * 2, bh = u * 3;
                var bx = Math.round(cx - bw / 2), by = Math.round(cy + bh / 2);
                g.fillRect(bx, by, bw, u);
                g.fillRect(bx, by - bh + u, u, bh);
                g.fillRect(bx + bw - u, by - bh + u, u, bh);
                return;
            }
            g.fillText(ch, Math.round(cx), Math.round(cy + P / 2));
        }
        function update(dt, now) {
            clock = now;
            if (!W) return;
            scroll += dt * (compact ? 2.3 : 2.6);
            while (nextRow < scroll + visible + 1) {
                var lane;
                do { lane = (Math.random() * LANES) | 0; } while (lane === lastLane);
                lastLane = lane;
                tiles.push({ row: nextRow, lane: lane, ch: TEXT.charAt(ci % TEXT.length), ci: ci, st: 'live', t: 0 });
                ci++;
                nextRow += Math.random() < 0.15 ? 2 : 1;
            }
            // The typist presses the front tile as it nears the line.
            for (var i = 0; i < tiles.length; i++) {
                var t = tiles[i];
                if (t.st !== 'live') continue;
                if (t.row - scroll < 0.35 + Math.random() * 0.5 && now - hitAt > 70) { t.st = 'hit'; t.t = now; hitAt = now; }
                break;
            }
            while (tiles.length && tiles[0].row - scroll < -1.5) tiles.shift();
        }
        function draw(g) {
            g.clearRect(0, 0, W, H);
            g.fillStyle = T.lane;
            var lw = Math.max(1, Math.round(P / 2));
            for (var l = 1; l < LANES; l++) g.fillRect(0, Math.round(l * laneSize - lw / 2), W, lw);
            g.fillStyle = T.base;
            for (var d = 0; d < H; d += P * 4) g.fillRect(0, d, P, P * 2);
            g.textAlign = 'center';
            g.textBaseline = 'middle';
            g.font = font;
            // Tiles past the word being typed are dimmed.
            var hlEnd = Infinity;
            for (var i = 0; i < tiles.length; i++) {
                if (tiles[i].st !== 'live') continue;
                for (var j = i; j < tiles.length; j++) if (tiles[j].ch === ' ') { hlEnd = tiles[j].ci + 1; break; }
                break;
            }
            for (var k = 0; k < tiles.length; k++) {
                var t = tiles[k];
                var pos = t.row - scroll;
                if (pos >= visible) break;
                var r = place(t.lane, pos);
                if (t.st === 'live') {
                    if (t.ci >= hlEnd) g.globalAlpha = 0.35;
                    drawTile(g, r.x, r.y, r.w, r.h, T.tile, T.tileHi, T.tileLo);
                    drawLetter(g, t.ch, r.x + r.w / 2, r.y + r.h / 2, r.w);
                    g.globalAlpha = 1;
                } else {
                    var a = 1 - (clock - t.t) / 240;
                    if (a <= 0) continue;
                    g.globalAlpha = a * 0.4;
                    var grow = (1 - a) * P * 2;
                    drawTile(g, r.x - grow, r.y - grow, r.w + grow * 2, r.h + grow * 2, T.tile, T.tile, T.tile);
                    g.globalAlpha = 1;
                }
            }
        }
        return { pixel: false, layout: layout, update: update, draw: draw };
    }

    // ── Type Fighter: both type the same word; whoever is ahead attacks ──
    // The art is the game's own (minigames/type-fighter-game/assets/fighters),
    // seven poses per fighter cut into a small sheet by
    // games/type-fighter/scripts/usertypo-preview-sheets.py, which also prints
    // this table: per pose [x, w, h, originX, originY, offsetY, facesLeft],
    // 1.5 sheet pixels per arena unit (the game's arena is 960 x 480, floor at 410).
    var FT_ART = '/minigames/type-fighter-game/assets/fighters/';
    var FT_SHEET_SCALE = 4 / (5 * 0.48);   // preview sheet pixels per arena unit (usertypo-fighters.py PREVIEW_PX / (PX * FIGHTER_SCALE))
    var FT_POSES = { idle: 0, attack: 1, windup: 2, guard: 3, special: 4, knockdown: 5, low: 6 };
    var FT_SHEETS = {"kael":[[0,208,404,70,378,0,0],[208,340,380,82,354,0,0],[548,228,416,122,390,0,0],[776,160,420,82,394,0,0],[936,244,364,58,446,0,0],[1180,388,128,218,98,0,0],[1568,344,328,74,302,0,0]],"mira":[[0,236,400,70,378,0,0],[236,432,356,82,334,0,0],[668,312,408,218,386,0,0],[980,176,472,90,450,0,0],[1156,368,336,106,422,0,0],[1524,404,128,234,98,0,0],[1928,424,304,82,282,0,0]],"brakka":[[0,240,400,74,374,0,0],[240,352,372,86,342,0,0],[592,276,472,178,442,0,0],[868,172,440,82,410,0,0],[1040,184,424,66,502,0,0],[1224,392,144,218,114,0,0],[1616,328,316,78,286,0,0]],"vex":[[0,220,364,90,342,0,0],[220,288,356,82,334,0,0],[508,212,380,118,358,0,0],[720,188,368,98,346,0,0],[908,240,336,122,422,0,0],[1148,372,124,202,94,0,0],[1520,280,304,86,282,0,0]],"sora":[[0,232,388,70,366,0,0],[232,396,360,82,338,0,0],[628,284,440,190,418,0,0],[912,160,468,78,446,0,0],[1072,316,368,90,454,0,0],[1388,416,128,246,98,0,0],[1804,380,308,74,286,0,0]]};
    var FT_NAMES = { kael: 'Kael Ember', mira: 'Mira Tide', brakka: 'Brakka Ironhide', vex: 'Vex Nightshade', sora: 'Sora Thorn' };
    // Each fighter's weapon: which pose strikes, which approaches, and its reach
    // (games/type-fighter/shared/male-attacks.ts).
    var FT_PROFILE = {
        kael: ['attack', 'guard', 160], mira: ['attack', 'guard', 185], brakka: ['attack', 'windup', 150],
        vex: ['attack', 'low', 135], sora: ['attack', 'windup', 165],
    };
    // The eight moves (same file): steps [ms, pose, advance, lift, impact]; S = the
    // fighter's strike pose, A = its approach pose; impact 1 = the hit, 2 = a second hit.
    var FT_MOVES = {
        jab: [[0, 'guard', -5], [90, 'S', 45, 0, 1], [240, 'guard', 25], [340, 'idle', 0]],
        thrust: [[0, 'guard', -10], [105, 'A', 25], [185, 'S', 80, 0, 1], [345, 'guard', 40], [450, 'idle', 0]],
        sweep: [[0, 'guard', -8], [150, 'low', 65, 0, 1], [345, 'guard', 30], [455, 'idle', 0]],
        overhead: [[0, 'guard', -12], [125, 'S', 20], [235, 'low', 75, 0, 1], [435, 'guard', 35], [550, 'idle', 0]],
        launcher: [[0, 'low', -8], [150, 'S', 70, 0, 1], [340, 'guard', 35], [470, 'idle', 0]],
        dash: [[0, 'guard', -10], [100, 'A', 45], [195, 'S', 100, 0, 1], [350, 'guard', 55], [475, 'idle', 0]],
        double: [[0, 'guard', -8], [120, 'S', 55, 0, 1], [290, 'guard', 45], [390, 'low', 85, 0, 2], [550, 'guard', 40], [675, 'idle', 0]],
        aerial: [[0, 'low', -8], [150, 'special', 45, 24], [285, 'low', 80, 0, 1], [490, 'guard', 40], [620, 'idle', 0]],
    };
    var FT_MOVE_LIST = Object.keys(FT_MOVES);
    // Heavy moves knock the rival down; the rest push them back.
    var FT_KNOCKDOWN = { sweep: true, launcher: true };
    // Move names (games/type-fighter/shared/moves.ts FIGHTER_STYLES).
    var FT_MOVE_NAMES = {
        kael: { jab: 'Ember tap', thrust: 'Iron point', sweep: 'Ash sweep', overhead: 'Kiln breaker', launcher: 'Rising flame' },
        mira: { jab: 'Spray jab', thrust: 'Riptide lunge', sweep: 'Undertow', overhead: 'Breaker crash', launcher: 'Waterspout' },
        brakka: { jab: 'Haft punch', thrust: 'Bull rush', sweep: 'Rockslide', overhead: 'Anvil drop', launcher: 'Mountain heave' },
        vex: { jab: 'Shadow nick', thrust: 'Viper strike', sweep: 'Low fang', overhead: 'Dusk drop', launcher: 'Night rise' },
        sora: { jab: 'Thorn flick', thrust: 'Bramble lunge', sweep: 'Reaping wind', overhead: 'Oak splitter', launcher: 'Spring bloom' },
    };
    // Each fighter's moves by attack size (games/type-fighter/src/Arena.tsx FIGHTER_TIER_MOVES).
    var FT_FIGHTER_TIERS = {
        kael: [null, ['jab', 'double', 'thrust'], ['dash', 'sweep', 'double'], ['launcher', 'aerial']],
        mira: [null, ['thrust', 'jab'], ['dash', 'thrust', 'sweep'], ['launcher', 'dash', 'aerial']],
        brakka: [null, ['jab', 'overhead'], ['overhead', 'sweep'], ['aerial', 'overhead', 'launcher']],
        vex: [null, ['double', 'jab'], ['dash', 'double'], ['aerial', 'dash', 'launcher']],
        sora: [null, ['jab', 'thrust', 'sweep'], ['sweep', 'overhead', 'dash'], ['launcher', 'aerial']],
    };
    var FT_EFFECT = { jab: 'jab', thrust: 'thrust', sweep: 'sweep', overhead: 'overhead', launcher: 'launcher', dash: 'thrust', double: 'jab', aerial: 'overhead' };
    var FT_EXTRA_NAMES = { dash: 'Dash cut', double: 'Double strike', aerial: 'Short-hop cleave' };
    var FT_TEMPO = 1.3;   // as in the game: moves play slower than the original's
    // The game's rules (minigames/src/type-fighter/game.js): attack sizes by the lead.
    var FT_TIER_MOVES = [null, ['jab', 'double', 'thrust'], ['dash', 'sweep', 'overhead'], ['launcher', 'aerial', 'overhead']];
    var FT_TIER_DAMAGE = [0, 2, 3, 5];
    var FT_EX_MAX = 20, FT_EX_DAMAGE = 15;
    // The words: the home page's English list (lang/english.json), as in the game.
    var ftWords = ['time', 'people', 'world', 'house', 'place', 'right', 'small', 'large', 'water', 'number',
        'great', 'point', 'little', 'night', 'think', 'light', 'never', 'between'];
    var ftWordsAsked = false;
    function ftLoadWords() {
        if (ftWordsAsked || typeof fetch !== 'function') return;
        ftWordsAsked = true;
        fetch('/lang/english.json?v=2').then(function (r) { return r.ok ? r.json() : null; }).then(function (data) {
            var list = data && Array.isArray(data.words) ? data.words : Array.isArray(data) ? data : [];
            var ok = list.filter(function (w) { return typeof w === 'string' && /^[a-z]{3,9}$/.test(w); });
            if (ok.length >= 50) ftWords = ok;
        }).catch(function () { /* keep the short list */ });
    }
    var ftImages = {};
    function ftImage(name) {
        if (!ftImages[name]) {
            var im = new Image();
            im.decoding = 'async';
            im.src = FT_ART + name + '-preview.webp?v=3';
            ftImages[name] = im;
        }
        return ftImages[name];
    }

    function fighterScene(compact, reel) {
        ftLoadWords();
        var names = Object.keys(FT_SHEETS);
        var a = pick(names), b = pick(names.filter(function (n) { return n !== a; }));
        var fighters = [
            { name: a, img: ftImage(a), base: 310, dir: 1, hp: 100, ex: 0, move: null, queued: null, react: null, x: 310 },
            { name: b, img: ftImage(b), base: 650, dir: -1, hp: 100, ex: 0, move: null, queued: null, react: null, x: 650 },
        ];
        var W = 0, H = 0, z = 1, gy = 0, cx = 0, dpr = 1, font = 'monospace';
        var word = pick(ftWords), typed = [0, 0], nextAt = 0, lead = 0;
        var charge = [0, 0], strikes = [0, 0], streak = [0, 0], typeAt = [0, 0], gaps = [120, 170];
        var caret = [null, null];                 // the carets' drawn x (they slide)
        var pops = [], labels = [], sparks = [];
        var win = Math.random() < 0.5 ? 0 : 1;
        var koAt = 0, lastMove = '';
        var shake = { amp: 0, at: 0, ms: 1 }, flash = { a: 0, at: 0, ms: 1 };
        var ex = null;                            // the EX playing: { by, at, landed }
        var EX_DOWN = 300, EX_END = 1700;   // the EX lunge connects (white flash) at EX_DOWN

        function layout(w, h, info) {
            W = w; H = h;
            dpr = info.dpr || 1;
            font = info.font || 'monospace';
            cx = w / 2;
            caret = [null, null];
            // Arena units to canvas pixels: the pair fills a card; the rules and the hub show more room.
            if (compact) { z = Math.min(w / 560, h / 330); gy = Math.round(h * 0.86); }
            else if (reel) { z = Math.min(w / 900, h / 520); gy = Math.round(h * 0.8); }
            else {
                // The rules page: bars and the word along the top, the fighters under them.
                z = Math.min(w / 760, (h - 64 * dpr) / 260);
                gy = Math.round(h - 8 * dpr);
            }
        }
        function sx(wx) { return cx + (wx - 480) * z; }
        function barY() { return Math.round(compact ? H * 0.07 : reel ? Math.max(24 * dpr, gy - 360 * z) : 6 * dpr); }
        function bump(amp, ms, fl, now) {
            if (amp >= shake.amp * Math.max(0, 1 - (now - shake.at) / shake.ms)) shake = { amp: amp, at: now, ms: ms };
            if (fl) flash = { a: fl, at: now, ms: ms + 120 };
        }

        // An attack of size tier: a move from that tier's set; a fighter still swinging queues it.
        function attack(i, tier, dmg, now) {
            var f = fighters[i];
            streak[i] += 1;
            streak[1 - i] = 0;
            if (f.move) {
                if (f.queued) { f.queued.dmg += dmg; f.queued.tier = Math.max(f.queued.tier, tier); }
                else f.queued = { tier: tier, dmg: dmg };
                return;
            }
            startMove(i, tier, dmg, now);
        }
        function startMove(i, tier, dmg, now) {
            var f = fighters[i];
            var list = ((FT_FIGHTER_TIERS[f.name] || FT_TIER_MOVES)[tier]).filter(function (m) { return m !== lastMove; });
            var m = pick(list);
            lastMove = m;
            f.move = { name: m, at: now, dmg: dmg, tier: tier, hits: 0 };
            var nm = FT_EXTRA_NAMES[m] || FT_MOVE_NAMES[f.name][m];
            showLabel(i, streak[i] >= 2 ? nm + '  x' + streak[i] : nm, now, tier);
        }
        // One label at a time: the new one replaces the old.
        function showLabel(i, text, now, tier) {
            labels.length = 0;
            labels.push({ side: i, text: text, at: now, tier: tier });
        }
        function stepTarget(f, st) {
            var prof = FT_PROFILE[f.name];
            if (st[4]) {
                var dist = f.dir * (fighters[f.dir > 0 ? 1 : 0].base - f.base) - prof[2] - 35;
                return f.base + f.dir * Math.max(0, Math.min(170, dist));
            }
            return f.base + f.dir * st[2];
        }
        function poseName(f, p) { var prof = FT_PROFILE[f.name]; return p === 'S' ? prof[0] : p === 'A' ? prof[1] : p; }
        function land(i, now, main) {
            var f = fighters[i], t = fighters[1 - i], tier = f.move.tier;
            var dmg = main ? f.move.dmg : 0;
            if (dmg) {
                t.hp = Math.max(0, t.hp - dmg);
                pops.push({ x: t.base - f.dir * 30, y: -170, text: '−' + dmg, side: i, at: now, size: tier });
                bump([0, 2, 4, 7][tier] * dpr, [0, 150, 220, 320][tier], [0, 0, 0.1, 0.22][tier], now);
            }
            sparks.push({ x: t.base - f.dir * 36, y: f.move.name === 'sweep' ? -60 : -130, side: i, at: now, size: tier });
            if (t.hp <= 0) { t.react = { kind: 'ko', at: now }; koAt = now; bump(9 * dpr, 420, 0.3, now); return; }
            // The one hit defends: guard, pushed back further by bigger attacks.
            if (!t.move) t.react = { kind: 'push', at: now, push: [0, 14, 26, 44][tier] };
        }
        // Where a fighter is and which pose it shows right now.
        function poseOf(f, now) {
            var r = f.react;
            if (r) {
                var rt = now - r.at;
                var downMs = r.kind === 'ex' ? 1050 : 1100;
                if (r.kind === 'ko' || ((r.kind === 'down' || r.kind === 'ex') && rt < downMs)) {
                    if (r.kind !== 'ex' && rt < 120) return { pose: 'guard', x: f.base - f.dir * 22 * rt / 120, lift: 0 };
                    if (r.kind !== 'ko' && rt > downMs - 250) return { pose: 'low', x: f.base - f.dir * 46 * (1 - (rt - downMs + 250) / 250), lift: 0 };
                    return { pose: 'knockdown', x: f.base - f.dir * 46, lift: 0 };
                }
                var pm = 260 + (r.push || 14) * 4;
                if (r.kind === 'push' && rt < pm) return { pose: 'guard', x: f.base - f.dir * (r.push || 14) * Math.sin(Math.min(1, rt / pm) * Math.PI), lift: 0 };
                f.react = null;
            }
            if (f.exPose) {
                var et = now - f.exPose.at;
                if (et < 160) return { pose: 'windup', x: f.base - f.dir * 16 * et / 160, lift: 0 };
                if (et < EX_DOWN) return { pose: FT_PROFILE[f.name][0], x: f.base + f.dir * 150 * easeOut(clamp((et - 160) / 120, 0, 1)), lift: 0 };
                if (et < EX_DOWN + 650) return { pose: 'guard', x: f.base + f.dir * 40, lift: 0 };
                if (et < EX_DOWN + 900) return { pose: 'idle', x: f.base + f.dir * 40 * (1 - (et - EX_DOWN - 650) / 250), lift: 0 };
                f.exPose = null;
            }
            var m = f.move;
            if (!m) return { pose: 'idle', x: f.base, lift: 0 };
            var steps = FT_MOVES[m.name], t = (now - m.at) / FT_TEMPO, k = 0;
            while (k + 1 < steps.length && t >= steps[k + 1][0]) k++;
            var st = steps[k], prev = k ? steps[k - 1] : null;
            var from = prev ? stepTarget(f, prev) : f.base, to = stepTarget(f, st);
            var gap = (steps[k + 1] ? steps[k + 1][0] : st[0] + 90) - st[0];
            var e = easeOut(clamp((t - st[0]) / Math.min(105, gap), 0, 1));
            var lift = (prev && prev[3] ? prev[3] : 0) * (1 - e) + (st[3] || 0) * e;
            return { pose: poseName(f, st[1]), x: from + (to - from) * e, lift: lift };
        }

        function newWord(now) {
            nextAt = 0;
            var w = word;
            for (var n = 0; n < 5 && w === word; n++) w = pick(ftWords);
            word = w;
            typed = [0, 0];
            charge = [0, 0];
            streak = [0, 0];
            // Who types faster this word (the reel's winner mostly), and by how much.
            lead = reel ? (Math.random() < 0.8 ? win : 1 - win) : (Math.random() < 0.5 ? 0 : 1);
            gaps[lead] = 85 + Math.random() * 40;
            gaps[1 - lead] = 140 + Math.random() * 80;
            typeAt = [now + 80, now + 80 + Math.random() * 120];
        }
        // One correct letter (the game's referee rule: ahead → charge; every 2nd / 3rd letter, or finishing first, attacks).
        function typeLetter(i, now) {
            var o = 1 - i;
            typed[i] += 1;
            fighters[i].ex = Math.min(FT_EX_MAX, fighters[i].ex + 1);
            var lead = typed[i] - typed[o], done = typed[i] >= word.length;
            if (lead <= 0) charge[i] = 0;
            if (lead >= 0) charge[o] = 0;
            if (lead >= 1) {
                charge[i] += 1;
                if (done || charge[i] >= 2 + (strikes[i] % 2)) {
                    var tier = Math.min(3, lead), dmg = FT_TIER_DAMAGE[tier];
                    if (!reel) dmg = Math.min(dmg, Math.max(0, fighters[o].hp - 1));
                    strikes[i] += 1;
                    charge[i] = 0;
                    attack(i, tier, dmg, now);
                }
            }
            if (done) nextAt = now + 260;
        }
        function startEx(i, now) {
            var f = fighters[i];
            f.ex = 0;
            f.move = null;
            f.queued = null;
            fighters[1 - i].move = null;
            fighters[1 - i].queued = null;
            f.exPose = { at: now };
            ex = { by: i, at: now, landed: false };
            showLabel(i, 'EX', now, 4);
        }

        function update(dt, now) {
            // Moves: the hits land when the strike pose reaches the rival; a queued attack follows.
            for (var j = 0; j < 2; j++) {
                var f = fighters[j], m = f.move;
                if (!m) continue;
                var steps = FT_MOVES[m.name], t = (now - m.at) / FT_TEMPO;
                for (var s = 0; s < steps.length; s++) {
                    if (steps[s][4] && t >= steps[s][0] + 105 && m.hits < steps[s][4]) { m.hits = steps[s][4]; land(j, now, steps[s][4] === 1); }
                }
                if (m.hits && t > steps[steps.length - 1][0] - 60 && f.queued && !koAt) {
                    var qd = f.queued; f.queued = null; startMove(j, qd.tier, qd.dmg, now);
                } else if (t > steps[steps.length - 1][0] + 90) f.move = null;
            }
            // The EX: lunge, a white flash, the rival on the ground, then a new word.
            if (ex) {
                var et = now - ex.at, tgt = fighters[1 - ex.by];
                if (!ex.landed && et >= EX_DOWN) {
                    ex.landed = true;
                    var dmg = Math.min(FT_EX_DAMAGE, reel ? tgt.hp : Math.max(0, tgt.hp - 1));
                    tgt.hp = Math.max(0, tgt.hp - dmg);
                    tgt.react = { kind: tgt.hp <= 0 ? 'ko' : 'ex', at: now };
                    pops.push({ x: tgt.base - fighters[ex.by].dir * 40, y: -150, text: '−' + dmg, side: ex.by, at: now, size: 4 });
                    if (tgt.hp <= 0) koAt = now + 300;
                    bump(12 * dpr, 520, 0.9, now);
                }
                if (et >= EX_END) { ex = null; if (!koAt) newWord(now); }
            }
            if (koAt) {
                for (var q = pops.length - 1; q >= 0; q--) if (now - pops[q].at > 900) pops.splice(q, 1);
                for (var q2 = labels.length - 1; q2 >= 0; q2--) if (now - labels[q2].at > 1300) labels.splice(q2, 1);
                return;
            }
            if (!ex) {
                if (nextAt && now >= nextAt) newWord(now);
                // A full meter is spent soon after.
                for (var e = 0; e < 2; e++) {
                    if (fighters[e].ex >= FT_EX_MAX && (!fighters[e].move || fighters[e].move.hits) && !fighters[1 - e].move && !nextAt && typed[e] >= 2 && !(reel && e !== win)) { startEx(e, now); break; }
                }
            }
            if (!ex && !nextAt) {
                for (var i = 0; i < 2; i++) {
                    if (now < typeAt[i] || typed[i] >= word.length) continue;
                    typeAt[i] = now + gaps[i] * (0.75 + Math.random() * 0.5);
                    typeLetter(i, now);
                    if (nextAt) break;
                }
            }
            // Outside the reel nobody is knocked out: both get their health back.
            if (!reel && (fighters[0].hp < 25 || fighters[1].hp < 25)) { fighters[0].hp = 100; fighters[1].hp = 100; }
            for (var p = pops.length - 1; p >= 0; p--) if (now - pops[p].at > 900) pops.splice(p, 1);
            for (var l = labels.length - 1; l >= 0; l--) if (now - labels[l].at > 1300) labels.splice(l, 1);
            for (var c = sparks.length - 1; c >= 0; c--) if (now - sparks[c].at > 240) sparks.splice(c, 1);
        }

        function drawFighter(g, f, ps) {
            var frames = FT_SHEETS[f.name], im = f.img;
            if (!frames || !im.complete || !im.naturalWidth) return;
            var fr = frames[FT_POSES[ps.pose]] || frames[0];
            var k = z / FT_SHEET_SCALE;
            // Sheet poses face right; a pose marked facesLeft faces left.
            var flip = fr[6] ? f.dir > 0 : f.dir < 0;
            var x = sx(ps.x), y = gy + (fr[5] * 0.48 - ps.lift) * z;
            g.save();
            g.translate(Math.round(x), Math.round(y));
            if (flip) g.scale(-1, 1);
            g.drawImage(im, fr[0], 0, fr[1], fr[2], -fr[3] * k, -fr[4] * k, fr[1] * k, fr[2] * k);
            g.restore();
        }
        function drawBar(g, x, y, w, h, frac, col, right) {
            g.fillStyle = T.outline;
            g.fillRect(x - 1, y - 1, w + 2, h + 2);
            g.fillStyle = css(T.primary, 0.12);
            g.fillRect(x, y, w, h);
            g.fillStyle = col;
            var fw = Math.round(w * clamp(frac, 0, 1));
            g.fillRect(right ? x + w - fw : x, y, fw, h);
        }
        function draw(g, tg, now) {
            g.clearRect(0, 0, W, H);
            g.imageSmoothingEnabled = false;
            // Screen shake: the whole scene jolts, harder for bigger attacks.
            var sk = shake.amp * Math.max(0, 1 - (now - shake.at) / shake.ms);
            g.save();
            if (sk > 0.3) g.translate(Math.round((Math.random() * 2 - 1) * sk), Math.round((Math.random() * 2 - 1) * sk));
            var ps = [poseOf(fighters[0], now), poseOf(fighters[1], now)];
            for (var i = 0; i < 2; i++) {
                g.fillStyle = css(BLACK, 0.28);
                g.beginPath();
                g.ellipse(sx(ps[i].x), gy, 70 * z, 8 * z, 0, 0, Math.PI * 2);
                g.fill();
            }
            // The one that is striking is drawn in front.
            var front = ex ? ex.by : fighters[1].move && !fighters[0].move ? 1 : 0;
            drawFighter(g, fighters[1 - front], ps[1 - front]);
            drawFighter(g, fighters[front], ps[front]);
            // Sparks where a hit lands, bigger for bigger attacks.
            for (var s = 0; s < sparks.length; s++) {
                var sp = sparks[s], since = now - sp.at, big = 1 + (sp.size - 1) * 0.45;
                var hx = sx(sp.x), hy = gy + sp.y * z, r = (12 + since * 0.22) * z * big;
                g.strokeStyle = sp.side === 0 ? T.primaryCss : T.oppCss;
                g.globalAlpha = 1 - since / 240;
                g.lineWidth = Math.max(1, (2 + sp.size) * z);
                for (var q = 0; q < 6 + sp.size * 2; q++) {
                    var ang = q * Math.PI * 2 / (6 + sp.size * 2) + sp.side;
                    g.beginPath();
                    g.moveTo(hx + Math.cos(ang) * r * 0.4, hy + Math.sin(ang) * r * 0.4);
                    g.lineTo(hx + Math.cos(ang) * r, hy + Math.sin(ang) * r);
                    g.stroke();
                }
                g.globalAlpha = 1;
            }
            // Health bars (the left one is you, as in the game) and the EX meters under them.
            var bw = Math.round(W * (compact ? 0.36 : 0.3)), bh = Math.max(3, Math.round((compact ? 5 : 7) * dpr));
            var by = barY(), eh = Math.max(2, Math.round(bh * 0.45)), ey = by + bh + Math.max(2, Math.round(3 * dpr));
            var lx = Math.round(cx - bw - 12 * dpr), rx = Math.round(cx + 12 * dpr);
            drawBar(g, lx, by, bw, bh, fighters[0].hp / 100, T.primaryCss, true);
            drawBar(g, rx, by, bw, bh, fighters[1].hp / 100, T.oppCss, false);
            var glow = 0.65 + 0.35 * Math.sin(now / 120);
            for (var m = 0; m < 2; m++) {
                var full = fighters[m].ex >= FT_EX_MAX;
                g.globalAlpha = full ? glow : 1;
                drawBar(g, m ? rx : lx + Math.round(bw * 0.4), ey, Math.round(bw * 0.6), eh, fighters[m].ex / FT_EX_MAX, '#ffd166', !m);
                g.globalAlpha = 1;
            }
            if (reel) {
                g.font = '700 ' + Math.round(11 * dpr) + 'px ' + font;
                g.textBaseline = 'bottom';
                g.fillStyle = T.textCss;
                g.textAlign = 'right';
                g.fillText(FT_NAMES[fighters[0].name], cx - 12 * dpr, by - 4 * dpr);
                g.textAlign = 'left';
                g.fillText(FT_NAMES[fighters[1].name], cx + 12 * dpr, by - 4 * dpr);
            }
            // The one word, under the bars: your letters fill in; both carets slide along it.
            if (!ex) {
                var size = Math.round(compact ? clamp(H * 0.11, 9 * dpr, 20 * dpr) : clamp(z * 36, 12 * dpr, 34 * dpr));
                g.font = '600 ' + size + 'px ' + font;
                g.textBaseline = 'top';
                g.textAlign = 'left';
                var fullW = g.measureText(word).width, x0 = Math.round(cx - fullW / 2), wy = ey + eh + Math.round(size * 0.4);
                g.fillStyle = css(T.primary, 0.35);
                g.fillText(word, x0, wy);
                g.fillStyle = T.primaryCss;
                g.fillText(word.slice(0, typed[0]), x0, wy);
                var cw = Math.max(2, Math.round(g.measureText('m').width));
                for (var ci = 1; ci >= 0; ci--) {
                    var target = x0 + g.measureText(word.slice(0, typed[ci])).width;
                    if (caret[ci] === null || Math.abs(caret[ci] - target) > fullW + cw * 2) caret[ci] = target;
                    caret[ci] += (target - caret[ci]) * 0.28;          // slides to the next letter
                    var idle = now - typeAt[ci] > -gaps[ci] * 0.4 ? 0.55 + 0.45 * Math.cos(now / 180) : 1;
                    g.globalAlpha = ci === 0 ? Math.max(0.35, idle) : 0.85;
                    g.fillStyle = ci === 0 ? T.primaryCss : T.oppCss;
                    var ch = Math.max(1, Math.round(2.4 * dpr));
                    g.beginPath();
                    if (g.roundRect) g.roundRect(Math.round(caret[ci]), wy + size * 1.06, cw, ch, ch / 2);
                    else g.rect(Math.round(caret[ci]), wy + size * 1.06, cw, ch);
                    g.fill();
                    g.globalAlpha = 1;
                }
            }
            // Move names over the attacker, damage over the one hit.
            g.textAlign = 'center';
            g.textBaseline = 'middle';
            for (var l = 0; l < labels.length; l++) {
                var lb = labels[l], la = (now - lb.at) / 1300;
                if (compact && lb.tier < 3) continue;
                var exl = lb.tier === 4;
                g.globalAlpha = la < 0.75 ? 1 : (1 - la) * 4;
                var lsz = clamp((exl ? 26 : 12 + lb.tier * 2) * z + 3 * dpr, 9 * dpr, (exl ? 40 : 20) * dpr);
                g.font = '800 ' + Math.round(lsz * (exl ? 1.25 - 0.25 * easeOut(clamp(la * 4, 0, 1)) : 1)) + 'px ' + font;
                g.fillStyle = exl ? '#ffd166' : lb.tier >= 3 ? (lb.side === 0 ? T.primaryCss : T.oppCss) : T.textCss;
                g.fillText(lb.text, sx(fighters[lb.side].base), gy - (exl ? 290 : 250) * z);
            }
            for (var p = 0; p < pops.length; p++) {
                var pp = pops[p], age = (now - pp.at) / 900;
                if (age < 0) continue;
                g.globalAlpha = 1 - age;
                g.font = '800 ' + Math.round((16 + pp.size * 6) * z + 4 * dpr) + 'px ' + font;
                g.fillStyle = pp.size >= 4 ? '#ffd166' : pp.side === 0 ? T.primaryCss : T.oppCss;
                g.fillText(pp.text, sx(pp.x), gy + (pp.y - age * 40) * z);
            }
            g.globalAlpha = 1;
            g.restore();
            // A white flash on big hits and the EX.
            var fa = flash.a * Math.max(0, 1 - (now - flash.at) / flash.ms);
            if (fa > 0.01) { g.fillStyle = css(WHITE, fa); g.fillRect(0, 0, W, H); }
            if (koAt && now - koAt > 250) {
                var ka = clamp((now - koAt - 250) / 250, 0, 1);
                g.font = '800 ' + Math.round(clamp(H / 6, 18 * dpr, 110 * dpr) * (1.3 - 0.3 * easeOut(ka))) + 'px ' + font;
                g.textAlign = 'center';
                g.textBaseline = 'middle';
                g.globalAlpha = ka;
                g.fillStyle = fighters[win].dir > 0 ? T.primaryCss : T.oppCss;
                g.fillText('K.O.', cx, gy - 150 * z);
                g.globalAlpha = 1;
            }
        }
        // The reel (5 seconds): an EX early on, a run of attacks, and a knockout near the end.
        if (reel) { fighters[1 - win].hp = 36; fighters[win].ex = FT_EX_MAX - 3; lead = win; }
        else { fighters[0].ex = 8 + (Math.random() * 8 | 0); fighters[1].ex = 4 + (Math.random() * 10 | 0); }
        newWord(0);
        if (reel) { lead = win; gaps[win] = 85; gaps[1 - win] = 190; }
        return { pixel: false, layout: layout, update: update, draw: draw };
    }

    var SCENES = {
        'tug-of-type': tugScene,
        'type-bomb': bombScene,
        'type-shooter': shooterScene,
        'tile-type': tileScene,
        'type-fighter': fighterScene,
    };

    // ── The shared loop ──
    var entries = [];
    var raf = 0;
    var io = null;
    var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

    function entryFor(box) {
        for (var i = 0; i < entries.length; i++) if (entries[i].box === box) return entries[i];
        return null;
    }
    function observer() {
        if (io || typeof IntersectionObserver !== 'function') return io;
        io = new IntersectionObserver(function (list) {
            list.forEach(function (it) {
                var e = entryFor(it.target);
                if (!e) return;
                e.visible = it.isIntersecting;
                e.last = 0;
            });
            kick();
        }, { rootMargin: '80px' });
        return io;
    }
    function canvas(cls, crisp) {
        var c = document.createElement('canvas');
        c.className = cls;
        c.setAttribute('aria-hidden', 'true');
        c.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;' +
            (crisp ? 'image-rendering:pixelated;image-rendering:crisp-edges;' : '');
        return c;
    }
    function size(e) {
        e.sized = true;
        var cw = e.cssW, ch = e.cssH;
        if (!cw || !ch) { e.w = 0; return; }
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        var info = { dpr: dpr, ps: 1, font: getComputedStyle(e.box).fontFamily || 'monospace' };
        if (e.sc.pixel) {
            var ps = e.compact ? 2 : Math.max(2, Math.round(cw / (e.sc.psDiv || 300)));
            info.ps = ps;
            e.w = Math.ceil(cw / ps);
            e.h = Math.ceil(ch / ps);
            e.pix.width = e.w;
            e.pix.height = e.h;
            e.pix.style.width = e.w * ps + 'px';
            e.pix.style.height = e.h * ps + 'px';
        } else {
            e.w = Math.round(cw * dpr);
            e.h = Math.round(ch * dpr);
            e.pix.width = e.w;
            e.pix.height = e.h;
            e.pix.style.width = cw + 'px';
            e.pix.style.height = ch + 'px';
        }
        e.g = e.pix.getContext('2d');
        e.g.imageSmoothingEnabled = false;
        if (e.txt) {
            e.txt.width = Math.round(cw * dpr);
            e.txt.height = Math.round(ch * dpr);
            e.txt.style.width = cw + 'px';
            e.txt.style.height = ch + 'px';
            e.tg = e.txt.getContext('2d');
        }
        e.sc.layout(e.w, e.h, info);
        if (!e.warm) {
            // Start mid-play rather than on an empty scene (a reel starts at its beginning).
            e.warm = true;
            if (!e.reel) {
                for (var i = 0; i < 40; i++) { e.clock += 50; e.sc.update(0.05, e.clock); }
            }
        }
        e.still = false;
    }
    function frame(now) {
        raf = 0;
        if (now - themeAt > 1000) {
            themeAt = now;
            if (readTheme()) entries.forEach(function (e) { e.still = false; });
        }
        var any = false;
        for (var i = 0; i < entries.length; i++) {
            var e = entries[i];
            if (!e.visible) continue;
            if (!e.sized) size(e);
            if (!e.w) continue;
            if (reduce) {
                if (!e.still) { e.sc.draw(e.g, e.tg, e.clock); e.still = true; }
                continue;
            }
            any = true;
            if (e.last && now - e.last < 1000 / e.fps - 4) continue;
            var dt = e.last ? Math.min(0.1, (now - e.last) / 1000) : 1 / e.fps;
            e.last = now;
            e.clock += dt * 1000;
            var t0 = timing ? performance.now() : 0;
            e.sc.update(dt, e.clock);
            e.sc.draw(e.g, e.tg, e.clock);
            if (e.reel && e.clock >= e.reel) {
                // Replay the clip from its start.
                e.sc = e.make(e.compact, true);
                e.clock = 0;
                e.sized = false;
            }
            if (timing) (timing[e.slug] = timing[e.slug] || []).push(performance.now() - t0);
        }
        if (any && !document.hidden) raf = requestAnimationFrame(frame);
    }
    function kick() {
        if (!raf && entries.length && !document.hidden) raf = requestAnimationFrame(frame);
    }
    document.addEventListener('visibilitychange', function () {
        entries.forEach(function (e) { e.last = 0; });
        kick();
    });

    function detach(e) {
        var i = entries.indexOf(e);
        if (i < 0) return;
        entries.splice(i, 1);
        if (e.ro) e.ro.disconnect();
        if (io) io.unobserve(e.box);
        if (e.pix.parentNode) e.pix.parentNode.removeChild(e.pix);
        if (e.txt && e.txt.parentNode) e.txt.parentNode.removeChild(e.txt);
        if (!entries.length && raf) { cancelAnimationFrame(raf); raf = 0; }
    }

    function attach(box, slug, opts) {
        var make = SCENES[slug];
        if (!box || !make) return null;
        opts = opts || {};
        var old = entryFor(box);
        if (old) detach(old);
        if (!themeSig) readTheme(true);
        var reel = Math.max(0, Number(opts.reel) || 0);
        var sc = make(!!opts.compact, !!reel);
        var e = {
            box: box, slug: slug, sc: sc, make: make, reel: reel, compact: !!opts.compact, fps: opts.fps || 60,
            visible: typeof IntersectionObserver !== 'function', sized: false, warm: false, still: false,
            last: 0, clock: 0, w: 0, h: 0, cssW: box.clientWidth, cssH: box.clientHeight,
            g: null, tg: null, txt: null,
        };
        e.pix = canvas('mg-preview-pixels', sc.pixel);
        box.appendChild(e.pix);
        if (sc.text) { e.txt = canvas('mg-preview-text', false); box.appendChild(e.txt); }
        if (typeof ResizeObserver === 'function') {
            e.ro = new ResizeObserver(function (list) {
                var r = list[0].contentRect;
                if (Math.round(r.width) === e.cssW && Math.round(r.height) === e.cssH && e.sized) return;
                e.cssW = Math.round(r.width);
                e.cssH = Math.round(r.height);
                e.sized = false;
                kick();
            });
            e.ro.observe(box);
        }
        entries.push(e);
        var ob = observer();
        if (ob) ob.observe(box);
        kick();
        return { stop: function () { detach(e) } };
    }

    // Debugging: usertypoMinigamePreviews.timing(true) starts recording each scene's draw time (ms).
    var timing = null;
    window.usertypoMinigamePreviews = {
        timing: function (on) { var t = timing; timing = on ? {} : null; return t; },
        attach: attach,
        has: function (slug) { return !!SCENES[slug]; },
        count: function () { return entries.length; },
    };
})();
