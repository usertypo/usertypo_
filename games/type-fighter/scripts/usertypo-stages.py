"""Paint the extra Type Fighter stages for usertypo_ (original pixel art).

The game picks a stage at random each match: Sunset Temple (the original one)
or one of these. Each is laid out like Sunset Temple so the site can line it up
the same way (minigames/src/type-fighter/game.js placeBackdrop): scenery in the
top 60 %, a railing, and a stone court in the lower third with an emblem in the
middle, where the fighters stand.

Painted on a 418 x 235 grid, scaled up 4x with hard edges to 1672 x 941.
Writes games/type-fighter/public/assets/stages/<id>.webp.
Run: python games/type-fighter/scripts/usertypo-stages.py   (needs Pillow, numpy)
"""
import math
import os
import random

import numpy as np
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "public", "assets", "stages")
W, H, K = 418, 235, 4
FLOOR = 156                  # where the court starts (two thirds down, as in Sunset Temple)
BAYER = np.array([[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]]) / 16


def hexc(h):
    h = h.lstrip("#")
    return np.array([int(h[i:i + 2], 16) for i in (0, 2, 4)], float)


def mix(a, b, t):
    return a + (b - a) * t


class Paint:
    def __init__(self, seed):
        self.img = np.zeros((H, W, 3), float)
        self.rng = random.Random(seed)

    def gradient(self, stops, y0=0, y1=H, steps=10):
        """A sky in bands, dithered between them like pixel art."""
        cols = [hexc(c) for c in stops]
        for y in range(y0, y1):
            t = (y - y0) / max(1, y1 - y0 - 1) * (len(cols) - 1)
            i = min(len(cols) - 2, int(t))
            f = t - i
            q = f * steps
            lo, hi = math.floor(q) / steps, math.ceil(q) / steps
            frac = q - math.floor(q)
            row_lo, row_hi = mix(cols[i], cols[i + 1], lo), mix(cols[i], cols[i + 1], hi)
            for x in range(W):
                self.img[y, x] = row_hi if frac > BAYER[y % 4, x % 4] else row_lo

    def mask(self, draw_fn):
        im = Image.new("L", (W, H), 0)
        draw_fn(ImageDraw.Draw(im))
        return np.array(im) > 0

    def fill(self, m, color, alpha=1.0):
        c = hexc(color) if isinstance(color, str) else color
        self.img[m] = self.img[m] * (1 - alpha) + c * alpha

    def poly(self, pts, color, alpha=1.0):
        self.fill(self.mask(lambda d: d.polygon([(round(x), round(y)) for x, y in pts], fill=255)), color, alpha)

    def rect(self, x0, y0, x1, y1, color, alpha=1.0):
        self.fill(self.mask(lambda d: d.rectangle([round(x0), round(y0), round(x1), round(y1)], fill=255)), color, alpha)

    def ellipse(self, cx, cy, rx, ry, color, alpha=1.0):
        self.fill(self.mask(lambda d: d.ellipse([round(cx - rx), round(cy - ry), round(cx + rx), round(cy + ry)], fill=255)), color, alpha)

    def line(self, pts, color, width=1, alpha=1.0):
        self.fill(self.mask(lambda d: d.line([(round(x), round(y)) for x, y in pts], fill=255, width=width)), color, alpha)

    def glow(self, cx, cy, r, color, strength=0.6, rings=5):
        """A soft glow in stepped rings (no smooth gradients: it stays pixel art)."""
        for i in range(rings, 0, -1):
            self.ellipse(cx, cy, r * i / rings * 2.2, r * i / rings * 2.2, color, strength / rings * 0.8)

    def ridge(self, y_base, amp, rough, color, top_color=None, seed=0, snow=0.0, x_step=3):
        """A mountain range: a random ridge line filled down to the floor."""
        rng = random.Random(seed)
        pts, y = [], y_base
        peaks = [(rng.uniform(0, W), rng.uniform(0.4, 1.0)) for _ in range(5)]
        for x in range(-4, W + 8, x_step):
            h = sum(p * amp * math.exp(-((x - px) / (W * 0.12)) ** 2) for px, p in peaks)
            y = y_base - h + rng.uniform(-rough, rough)
            pts.append((x, y))
        poly = pts + [(W + 8, FLOOR + 10), (-4, FLOOR + 10)]
        self.poly(poly, color)
        if top_color:
            # Light on the left-facing slopes.
            for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
                if y1 > y0 + 0.6:
                    self.poly([(x0, y0), (x1, y1), (x1, y1 + 5), (x0, y0 + 6)], top_color, 0.55)
        if snow:
            for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
                if y0 < y_base - amp * (1 - snow):
                    self.poly([(x0, y0), (x1, y1), (x1, y1 + 4 + (x1 % 3)), (x0, y0 + 3 + (x0 % 2))], "#f4f6ff")
        return pts

    def fog(self, y, height, color, alpha=0.45):
        for i in range(height):
            a = alpha * (1 - abs(i - height / 2) / (height / 2))
            self.rect(0, y + i, W, y + i, color, a)

    def cloud(self, cx, cy, w, color, light):
        rng = self.rng
        for i in range(6):
            x = cx + (i - 2.5) * w / 6 + rng.uniform(-2, 2)
            r = w / 6 * rng.uniform(0.8, 1.4)
            self.ellipse(x, cy + rng.uniform(-2, 2), r, r * 0.55, color)
        for i in range(4):
            x = cx + (i - 1.5) * w / 6
            self.ellipse(x, cy - w / 14, w / 9, w / 22, light)

    def stars(self, n, y1, color="#fff6e0"):
        for _ in range(n):
            x, y = self.rng.randrange(W), self.rng.randrange(y1)
            self.img[y, x] = mix(self.img[y, x], hexc(color), self.rng.uniform(0.4, 1))

    # ── The court: stone tiles in perspective, an emblem, a railing ──
    def court(self, base, grout, light, dark, accent, emblem, speck=None, speck_n=0):
        b, g, l, d = hexc(base), hexc(grout), hexc(light), hexc(dark)
        rows = []
        y, hgt = FLOOR, 4.0
        while y < H:
            rows.append((int(y), int(min(H, y + hgt))))
            y += hgt
            hgt *= 1.22
        vx = W / 2
        for r, (y0, y1) in enumerate(rows):
            depth = (y0 - FLOOR) / (H - FLOOR)
            n = 9 + r * 2
            off = 0.5 if r % 2 else 0
            for i in range(-n, n + 1):
                xa0 = vx + (i - 0.5 + off) * (W / n) * (0.55 + depth * 0.9)
                xa1 = vx + (i + 0.5 + off) * (W / n) * (0.55 + depth * 0.9)
                t = self.rng.uniform(-0.12, 0.12)
                col = mix(b, l if t > 0 else d, abs(t) * 2)
                self.img[y0:y1, max(0, int(xa0)):max(0, min(W, int(xa1)))] = col
                if 0 <= int(xa0) < W:
                    self.img[y0:y1, int(xa0)] = g
                # Light top edge on each tile.
                self.img[y0, max(0, int(xa0) + 1):max(0, min(W, int(xa1)))] = mix(col, l, 0.5)
            self.img[min(H - 1, y1 - 1), :] = g
        # Darker toward the front corners (vignette), lighter in the middle.
        yy, xx = np.mgrid[FLOOR:H, 0:W]
        v = ((xx - W / 2) / (W / 2)) ** 2 * 0.35 + ((yy - FLOOR) / (H - FLOOR)) * 0.15
        v = np.floor(v * 6) / 6
        self.img[FLOOR:H] = self.img[FLOOR:H] * (1 - v[..., None] * 0.6)
        # The emblem in the middle of the court.
        cx, cy = W / 2, FLOOR + (H - FLOOR) * 0.48
        for rr, col, a in ((92, dark, 0.55), (86, accent, 0.9), (82, dark, 0.5), (60, accent, 0.5)):
            m = self.mask(lambda dd: dd.ellipse([cx - rr, cy - rr * 0.28, cx + rr, cy + rr * 0.28], outline=255, width=2))
            self.fill(m, col, a)
        emblem(self, cx, cy)
        if speck:
            for _ in range(speck_n):
                x, y = self.rng.randrange(W), self.rng.randrange(FLOOR + 2, H)
                self.rect(x, y, x + self.rng.choice((0, 1, 2)), y, speck, 0.8)

    def railing(self, wood, cap, post_light, lanterns=None, glow="#ffb860"):
        top, bot = FLOOR - 20, FLOOR + 1
        self.rect(0, FLOOR - 3, W, FLOOR + 1, cap)
        self.rect(0, top + 2, W, top + 5, wood)
        self.rect(0, top + 1, W, top + 1, post_light)
        self.rect(0, top + 11, W, top + 12, wood)
        for x in range(4, W, 46):
            self.rect(x, top - 3, x + 9, bot, wood)
            self.rect(x, top - 3, x + 1, bot, post_light)
            self.rect(x - 1, top - 5, x + 10, top - 3, cap)
            for bx in range(x + 13, x + 44, 6):
                self.rect(bx, top + 6, bx + 2, top + 11, wood)
        if lanterns:
            for x in lanterns:
                self.glow(x + 4, top - 14, 7, glow, 0.7)
                self.rect(x, top - 22, x + 8, top - 6, "#3a2a24")
                self.rect(x + 1, top - 20, x + 7, top - 8, glow)
                self.rect(x + 2, top - 18, x + 5, top - 10, "#fff2c8")

    def save(self, name):
        img = Image.fromarray(np.clip(self.img, 0, 255).astype(np.uint8), "RGB")
        big = img.resize((W * K, H * K), Image.NEAREST)
        out = Image.new("RGB", (W * K, H * K + 1))
        out.paste(big, (0, 0))
        out.paste(big.crop((0, H * K - 1, W * K, H * K)), (0, H * K))
        os.makedirs(OUT, exist_ok=True)
        out.save(os.path.join(OUT, name + ".webp"), lossless=True)
        return out


# ── Emblems ──
def wave_emblem(p, cx, cy):
    for i in range(3):
        pts = [(cx - 60 + x, cy + 6 - i * 6 + math.sin(x / 7 + i) * 3 * 0.6) for x in range(0, 121, 3)]
        p.line(pts, "#cfe6ff", 2, 0.55)


def snow_emblem(p, cx, cy):
    for a in range(6):
        ang = a * math.pi / 3
        x1, y1 = cx + math.cos(ang) * 46, cy + math.sin(ang) * 46 * 0.28
        p.line([(cx, cy), (x1, y1)], "#eef4ff", 2, 0.6)
        for s in (0.5, 0.75):
            bx, by = cx + math.cos(ang) * 46 * s, cy + math.sin(ang) * 46 * 0.28 * s
            for da in (-0.6, 0.6):
                p.line([(bx, by), (bx + math.cos(ang + da) * 9, by + math.sin(ang + da) * 9 * 0.28)], "#eef4ff", 1, 0.6)


def sun_emblem(p, cx, cy):
    p.ellipse(cx, cy, 20, 6, "#ffd28a", 0.55)
    for a in range(12):
        ang = a * math.pi / 6
        p.line([(cx + math.cos(ang) * 26, cy + math.sin(ang) * 26 * 0.28), (cx + math.cos(ang) * 50, cy + math.sin(ang) * 50 * 0.28)], "#ffd28a", 2, 0.5)


# ── Moonlit Harbor: night over the sea, ships and lanterns ──
def harbor():
    p = Paint(11)
    p.gradient(["#0b1030", "#1c2456", "#3a3474", "#6a4a8a"], 0, 130)
    p.stars(260, 110)
    p.glow(300, 52, 22, "#cfd8ff", 0.5)
    p.ellipse(300, 52, 19, 19, "#f2f0ff")
    p.ellipse(306, 47, 5, 4, "#d8d6ee")
    p.ellipse(294, 58, 3, 3, "#dcdaf0")
    p.cloud(110, 44, 70, "#2c3266", "#46508a")
    p.cloud(370, 82, 60, "#363a72", "#525a96")
    p.ridge(112, 22, 1.5, "#232a5a", "#2e376e", seed=3)
    p.ridge(122, 12, 1.0, "#1a1f48", None, seed=5)
    # The sea, with the moon's reflection.
    p.gradient(["#1a2458", "#121a40"], 122, FLOOR)
    for y in range(124, FLOOR, 2):
        w = 6 + (y - 124) * 0.6
        for _ in range(3):
            x = 300 + p.rng.uniform(-w, w)
            p.rect(x - 3, y, x + 3, y, "#dcdcff", 0.7)
    for _ in range(90):
        x, y = p.rng.randrange(W), p.rng.randrange(126, FLOOR)
        p.rect(x, y, x + 4, y, "#3a4c8e", 0.8)
    # Ships at anchor.
    for sx, s in ((70, 1.0), (180, 0.7), (380, 0.85)):
        hy = 128
        p.poly([(sx - 26 * s, hy), (sx + 26 * s, hy), (sx + 20 * s, hy + 7 * s), (sx - 20 * s, hy + 7 * s)], "#120f24")
        p.rect(sx - 1, hy - 40 * s, sx + 1, hy, "#120f24")
        p.poly([(sx + 2, hy - 38 * s), (sx + 22 * s, hy - 8 * s), (sx + 2, hy - 6 * s)], "#d8d0c0", 0.85)
        p.poly([(sx - 2, hy - 30 * s), (sx - 18 * s, hy - 8 * s), (sx - 2, hy - 6 * s)], "#c4bcae", 0.8)
        p.glow(sx + 18 * s, hy - 2, 3, "#ffb860", 0.7)
        p.rect(sx + 17 * s, hy - 3, sx + 19 * s, hy - 1, "#ffd890")
    # A lighthouse on the rocks at the left.
    p.poly([(0, FLOOR), (0, 112), (20, 104), (44, 118), (58, FLOOR)], "#1b1a34")
    p.poly([(18, 106), (30, 106), (28, 60), (20, 60)], "#d8d2e4")
    for yy in (70, 86):
        p.rect(19, yy, 29, yy + 5, "#b03a48")
    p.rect(17, 52, 31, 60, "#2a2440")
    p.glow(24, 56, 9, "#fff0a0", 0.8)
    p.rect(20, 54, 28, 58, "#fff6c8")
    p.poly([(28, 55), (120, 40), (120, 70)], "#fff4c0", 0.12)
    p.court("#4a5070", "#262a40", "#6a7090", "#353a56", "#8aa4d8", wave_emblem, speck="#6a7aa8", speck_n=120)
    p.railing("#3a2a26", "#56403a", "#6a5048", lanterns=[96, 186, 278, 372])
    return p.save("moonlit-harbor")


# ── Frostpeak Shrine: snowy mountains in the morning ──
def frost():
    p = Paint(23)
    p.gradient(["#7fa6d8", "#a9c6ea", "#e8d8e6", "#f6dcc4"], 0, 140)
    p.glow(90, 40, 16, "#fff6e0", 0.55)
    p.ellipse(90, 40, 12, 12, "#fffaf0")
    p.cloud(220, 30, 80, "#eef2fb", "#ffffff")
    p.cloud(360, 50, 56, "#e4ebf8", "#ffffff")
    p.ridge(118, 70, 1.2, "#7d8fb8", "#9aaad0", seed=8, snow=0.45)
    p.fog(96, 20, "#e8eefa", 0.5)
    p.ridge(130, 34, 1.0, "#5d6e98", "#7484ae", seed=13, snow=0.35)
    p.fog(118, 18, "#f2f4fb", 0.55)
    # Snowy pines.
    for tx in list(range(0, 120, 13)) + list(range(300, 418, 12)):
        th = p.rng.uniform(18, 30)
        base = FLOOR - 18
        for k in range(3):
            w = (3 - k) * 5.5
            y = base - k * th / 3.4
            p.poly([(tx - w, y), (tx, y - th / 2.2), (tx + w, y)], "#2e4a44")
            p.poly([(tx - w * 0.6, y - th / 6), (tx, y - th / 2.2), (tx + w * 0.4, y - th / 5)], "#f4f8ff")
    # A shrine gate on the left, a shrine on the right.
    for gx in (40, 92):
        p.rect(gx, 72, gx + 6, FLOOR - 18, "#b8352e")
        p.rect(gx, 72, gx + 1, FLOOR - 18, "#d8564a")
    p.poly([(28, 66), (110, 66), (114, 60), (24, 60)], "#2a1c22")
    p.rect(30, 66, 108, 70, "#b8352e")
    p.rect(26, 58, 112, 60, "#f4f8ff")
    p.rect(36, 78, 102, 81, "#b8352e")
    sx = 300
    p.rect(sx, 92, sx + 90, FLOOR - 18, "#5a3a34")
    for i in range(6):
        p.rect(sx + 6 + i * 15, 98, sx + 14 + i * 15, FLOOR - 22, "#e8c98a", 0.9)
    p.poly([(sx - 14, 94), (sx + 104, 94), (sx + 86, 72), (sx + 4, 72)], "#3a2a30")
    p.poly([(sx - 14, 94), (sx + 104, 94), (sx + 96, 88), (sx - 6, 88)], "#f4f8ff")
    p.poly([(sx + 4, 72), (sx + 86, 72), (sx + 74, 62), (sx + 16, 62)], "#f4f8ff")
    for _ in range(260):
        x, y = p.rng.randrange(W), p.rng.randrange(H)
        p.rect(x, y, x, y, "#ffffff", 0.85)
    p.court("#8a909e", "#4e5260", "#b4b8c4", "#6a6e7c", "#e8eefa", snow_emblem, speck="#f4f8ff", speck_n=380)
    p.railing("#7a3a34", "#f0f4fb", "#9a5048", lanterns=[140, 236], glow="#ffcf80")
    return p.save("frostpeak-shrine")


# ── Ember Canyon: red rock and ruins at dusk ──
def canyon():
    p = Paint(37)
    p.gradient(["#2a1a4a", "#7a2e5a", "#e05a3a", "#ffb35a"], 0, 140)
    p.stars(60, 40)
    p.glow(210, 118, 26, "#ffcf6a", 0.6)
    p.ellipse(210, 118, 24, 24, "#ffe08a")
    for y in (108, 114, 120):
        p.rect(184, y, 236, y, "#ffb35a", 0.6)
    p.cloud(80, 50, 80, "#9a3a5a", "#d86a6a")
    p.cloud(330, 36, 70, "#8a3256", "#c85a62")
    # Mesas.
    for x0, x1, top, col, lit in ((-10, 90, 70, "#8a3a2e", "#b4553a"), (300, 430, 62, "#7a3228", "#a84a34"),
                                  (120, 170, 100, "#6a2c26", "#94402e"), (250, 300, 96, "#6e2e26", "#984430")):
        p.poly([(x0, FLOOR), (x0 + 8, top + 6), (x0 + 14, top), (x1 - 12, top), (x1 - 6, top + 8), (x1, FLOOR)], col)
        p.poly([(x0 + 14, top), (x1 - 12, top), (x1 - 14, top + 3), (x0 + 15, top + 3)], lit)
        for yy in range(top + 10, FLOOR, 9):
            p.rect(x0 + 6, yy, x1 - 6, yy, lit, 0.35)
    p.ridge(138, 10, 1.0, "#4a2030", None, seed=4)
    p.fog(122, 20, "#ff9a5a", 0.35)
    # Ruined columns and an arch.
    for cx, h in ((60, 70), (96, 54), (330, 64), (366, 80)):
        p.rect(cx, FLOOR - 20 - h, cx + 12, FLOOR - 18, "#c8925a")
        p.rect(cx, FLOOR - 20 - h, cx + 2, FLOOR - 18, "#e8b47a")
        p.rect(cx - 3, FLOOR - 24 - h, cx + 15, FLOOR - 20 - h, "#a8744a")
        for yy in range(FLOOR - 16 - h, FLOOR - 20, 7):
            p.rect(cx + 4, yy, cx + 8, yy, "#9a6a44")
    p.poly([(176, FLOOR - 18), (176, 96), (210, 84), (244, 96), (244, FLOOR - 18), (232, FLOOR - 18), (232, 102), (210, 94), (188, 102), (188, FLOOR - 18)], "#b07a4a")
    # Cacti.
    for x in (130, 270, 400):
        p.rect(x, FLOOR - 36, x + 4, FLOOR - 18, "#3e6a3a")
        p.rect(x - 5, FLOOR - 30, x - 2, FLOOR - 26, "#3e6a3a")
        p.rect(x - 5, FLOOR - 36, x - 3, FLOOR - 28, "#3e6a3a")
        p.rect(x + 6, FLOOR - 28, x + 8, FLOOR - 24, "#3e6a3a")
        p.rect(x + 7, FLOOR - 33, x + 9, FLOOR - 26, "#3e6a3a")
    p.court("#b07a52", "#6a4430", "#d09a6a", "#8a5a3c", "#ffd28a", sun_emblem, speck="#e8b47a", speck_n=200)
    p.railing("#7a4a30", "#c8925a", "#9a6a44", lanterns=[118, 290], glow="#ffcf6a")
    return p.save("ember-canyon")


if __name__ == "__main__":
    for fn in (harbor, frost, canyon):
        im = fn()
        print(fn.__name__, im.size)
