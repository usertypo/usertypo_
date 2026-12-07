"""
Generate the extra built-in background images in assets/theme-bgs/ (1280x720 JPEG).

Every image is drawn from code (no outside assets), with a fixed seed so re-running
gives the same files. Usage:  python scripts/generate-theme-bgs.py
"""
import math
import os
import random

from PIL import Image, ImageChops, ImageDraw, ImageFilter

W, H = 1280, 720
OUT = os.path.join(os.path.dirname(__file__), '..', 'assets', 'theme-bgs')


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def vgradient(stops, w=W, h=H):
    """Vertical gradient through (position 0..1, rgb) stops."""
    col = Image.new('RGB', (1, h))
    px = col.load()
    for y in range(h):
        t = y / (h - 1)
        for i in range(len(stops) - 1):
            p0, c0 = stops[i]
            p1, c1 = stops[i + 1]
            if p0 <= t <= p1:
                px[0, y] = lerp(c0, c1, (t - p0) / max(1e-6, p1 - p0))
                break
    return col.resize((w, h))


def glow(img, xy, radius, color, strength=1.0):
    layer = Image.new('RGB', img.size, (0, 0, 0))
    d = ImageDraw.Draw(layer)
    x, y = xy
    d.ellipse((x - radius, y - radius, x + radius, y + radius), fill=tuple(int(c * strength) for c in color))
    layer = layer.filter(ImageFilter.GaussianBlur(radius * 0.6))
    return ImageChops.add(img, layer)


def noise_l(rng, cells_w, cells_h, blur):
    small = Image.new('L', (cells_w, cells_h))
    small.putdata([rng.randint(0, 255) for _ in range(cells_w * cells_h)])
    return small.resize((W, H), Image.BICUBIC).filter(ImageFilter.GaussianBlur(blur))


def stars(img, rng, count, max_y=H, bright=255):
    d = ImageDraw.Draw(img)
    for _ in range(count):
        x, y = rng.randrange(W), rng.randrange(max_y)
        b = rng.randint(bright // 3, bright)
        r = rng.choice([0, 0, 0, 1])
        d.ellipse((x - r, y - r, x + r, y + r), fill=(b, b, min(255, b + 20)))
    return img


def ridge(rng, base_y, amp, rough, w=W):
    pts = []
    y = base_y
    for x in range(0, w + 20, 20):
        y += rng.uniform(-rough, rough)
        y = max(base_y - amp, min(base_y + amp, y))
        pts.append((x, y))
    return pts


# ── 1. Synthwave: retro sun over a neon grid ────────────────────────────────
def synthwave(rng):
    img = vgradient([(0, (18, 4, 40)), (0.5, (120, 20, 110)), (0.62, (255, 110, 90)), (0.62, (20, 4, 36)), (1, (8, 0, 20))])
    stars(img, rng, 160, max_y=int(H * 0.45), bright=200)
    sun = Image.new('L', (W, H), 0)
    sd = ImageDraw.Draw(sun)
    cx, cy, r = W // 2, int(H * 0.5), 170
    sd.ellipse((cx - r, cy - r, cx + r, cy + r), fill=255)
    for i in range(7):  # horizontal cuts across the lower half of the sun
        y = cy + 20 + i * 22
        sd.rectangle((0, y, W, y + 4 + i * 2), fill=0)
    sd.rectangle((0, int(H * 0.62), W, H), fill=0)
    sun_col = vgradient([(0, (255, 230, 120)), (0.5, (255, 120, 140)), (1, (200, 40, 160))])
    img = glow(img, (cx, cy), 230, (140, 30, 110), 0.8)
    img.paste(sun_col, (0, 0), sun)
    d = ImageDraw.Draw(img)
    horizon = int(H * 0.62)
    for i in range(1, 22):  # receding horizontal lines
        y = horizon + int((H - horizon) * (i / 21) ** 2.2)
        d.line((0, y, W, y), fill=(255, 60, 200), width=2)
    for i in range(-24, 25):  # converging verticals
        d.line((cx + i * 20, horizon, cx + i * 160, H), fill=(255, 60, 200), width=2)
    lines = img.crop((0, horizon, W, H)).filter(ImageFilter.GaussianBlur(3))
    img.paste(ImageChops.add(img.crop((0, horizon, W, H)), lines), (0, horizon))
    return img


# ── 2. Nebula: deep space clouds and stars ──────────────────────────────────
def nebula(rng):
    img = Image.new('RGB', (W, H), (4, 4, 14))
    for color, n in [((90, 30, 160), 6), ((20, 90, 170), 5), ((200, 50, 120), 4), ((40, 160, 170), 3)]:
        for _ in range(n):
            img = glow(img, (rng.randrange(W), rng.randrange(H)), rng.randint(120, 260), color, rng.uniform(0.35, 0.7))
    dust = noise_l(rng, 40, 24, 18).point(lambda v: max(0, v - 110) * 2)
    img = ImageChops.multiply(img, Image.merge('RGB', [dust.point(lambda v: 90 + v // 2)] * 3))
    stars(img, rng, 900)
    for _ in range(14):
        img = glow(img, (rng.randrange(W), rng.randrange(H)), rng.randint(4, 9), (255, 255, 255), 0.9)
    return img


# ── 3. Misty forest: layered pine ridges in fog ─────────────────────────────
def forest(rng):
    img = vgradient([(0, (170, 190, 190)), (0.6, (120, 145, 150)), (1, (60, 80, 85))])
    d = ImageDraw.Draw(img)
    layers = [(0.42, (105, 128, 132)), (0.52, (82, 104, 110)), (0.63, (58, 78, 84)), (0.76, (36, 52, 58)), (0.9, (18, 28, 32))]
    for li, (yfrac, col) in enumerate(layers):
        base = int(H * yfrac)
        d.rectangle((0, base, W, H), fill=col)
        x = -10
        while x < W + 20:
            h = rng.randint(40, 90) + li * 18
            w = h * rng.uniform(0.32, 0.42)
            d.polygon([(x, base + 4), (x + w / 2, base - h), (x + w, base + 4)], fill=col)
            x += w * rng.uniform(0.45, 0.8)
        fog = Image.new('RGB', (W, H), (190, 205, 205))
        mask = Image.new('L', (W, H), 0)
        ImageDraw.Draw(mask).rectangle((0, base - 60, W, base + 40), fill=60 - li * 8)
        img.paste(fog, (0, 0), mask.filter(ImageFilter.GaussianBlur(40)))
        d = ImageDraw.Draw(img)
    return img


# ── 4. Dunes: warm desert curves ────────────────────────────────────────────
def dunes(rng):
    img = vgradient([(0, (255, 214, 160)), (0.45, (250, 170, 110)), (1, (200, 110, 70))])
    img = glow(img, (int(W * 0.72), int(H * 0.28)), 70, (255, 250, 220), 0.9)
    d = ImageDraw.Draw(img)
    for i in range(6):
        base = int(H * (0.5 + i * 0.09))
        amp = 40 + i * 8
        phase = rng.uniform(0, math.tau)
        freq = rng.uniform(1.2, 2.2)
        pts = [(x, base + amp * math.sin(phase + freq * x / W * math.tau) * 0.6) for x in range(0, W + 10, 8)]
        light = lerp((236, 160, 100), (130, 60, 40), i / 5)
        d.polygon(pts + [(W, H), (0, H)], fill=light)
        shade = [(x, y + 6) for x, y in pts]
        d.line(shade, fill=lerp(light, (90, 40, 30), 0.35), width=6)
    return img.filter(ImageFilter.GaussianBlur(1.2))


# ── 5. Night city: skyline with lit windows ─────────────────────────────────
def skyline(rng):
    img = vgradient([(0, (6, 8, 26)), (0.6, (30, 24, 70)), (1, (70, 40, 90))])
    stars(img, rng, 120, max_y=int(H * 0.4), bright=170)
    img = glow(img, (int(W * 0.2), int(H * 0.18)), 40, (240, 240, 220), 0.8)
    for far in (True, False):
        d = ImageDraw.Draw(img)
        x = 0
        while x < W:
            bw = rng.randint(40, 110) if far else rng.randint(60, 150)
            bh = rng.randint(150, 330) if far else rng.randint(120, 420)
            top = H - bh - (60 if far else 0)
            col = (24, 22, 52) if far else (10, 10, 24)
            d.rectangle((x, top, x + bw, H), fill=col)
            for wy in range(top + 10, H - 10, 14):
                for wx in range(x + 6, x + bw - 6, 11):
                    if rng.random() < (0.18 if far else 0.32):
                        c = rng.choice([(255, 210, 120), (255, 190, 90), (150, 210, 255)])
                        if far:
                            c = lerp(c, col, 0.5)
                        d.rectangle((wx, wy, wx + 5, wy + 7), fill=c)
            x += bw + rng.randint(0, 10)
    haze = Image.new('L', (W, H), 0)
    ImageDraw.Draw(haze).rectangle((0, int(H * 0.55), W, H), fill=40)
    img.paste(Image.new('RGB', (W, H), (120, 70, 140)), (0, 0), haze.filter(ImageFilter.GaussianBlur(60)))
    return img


# ── 6. Sakura: soft pink bokeh and falling petals ───────────────────────────
def sakura(rng):
    img = vgradient([(0, (255, 228, 236)), (1, (232, 170, 196))])
    for _ in range(40):
        img = glow(img, (rng.randrange(W), rng.randrange(H)), rng.randint(20, 70), (40, 10, 25), rng.uniform(0.3, 0.7))
    petals = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    for _ in range(140):
        s = rng.randint(8, 22)
        p = Image.new('RGBA', (s * 2, s * 2), (0, 0, 0, 0))
        ImageDraw.Draw(p).ellipse((0, s // 2, s * 2, s * 2 - s // 2), fill=(255, 150 + rng.randint(0, 50), 185, rng.randint(150, 230)))
        p = p.rotate(rng.uniform(0, 360), expand=True)
        petals.alpha_composite(p, (rng.randrange(W), rng.randrange(H)))
    petals = petals.filter(ImageFilter.GaussianBlur(0.8))
    base = img.convert('RGBA')
    base.alpha_composite(petals)
    d = ImageDraw.Draw(base)
    for _ in range(3):  # a few dark branches from the corner
        x, y = -20, rng.randint(-40, 120)
        ang = rng.uniform(0.15, 0.5)
        for _ in range(26):
            nx, ny = x + 38 * math.cos(ang), y + 38 * math.sin(ang)
            d.line((x, y, nx, ny), fill=(70, 40, 50, 255), width=7)
            x, y, ang = nx, ny, ang + rng.uniform(-0.25, 0.25)
    return base.convert('RGB')


# ── 7. Topographic: contour lines ───────────────────────────────────────────
def topo(rng):
    field = noise_l(rng, 9, 6, 30)
    field = ImageChops.add(field, noise_l(rng, 20, 12, 12).point(lambda v: v // 4))
    lines = field.point(lambda v: 255 if v % 14 in (0, 1) else 0).filter(ImageFilter.GaussianBlur(0.7))
    major = field.point(lambda v: 255 if v % 70 in (0, 1, 2) else 0).filter(ImageFilter.GaussianBlur(0.9))
    img = vgradient([(0, (16, 30, 32)), (1, (10, 18, 22))])
    img.paste(Image.new('RGB', (W, H), (60, 160, 140)), (0, 0), lines.point(lambda v: v * 6 // 10))
    img.paste(Image.new('RGB', (W, H), (140, 230, 200)), (0, 0), major)
    return img


# ── 8. Ember: glowing cracks in dark stone ──────────────────────────────────
def ember(rng):
    field = noise_l(rng, 14, 8, 14)
    cracks = field.point(lambda v: 255 if abs(v - 128) < 4 else 0).filter(ImageFilter.GaussianBlur(1))
    halo = cracks.filter(ImageFilter.GaussianBlur(10)).point(lambda v: min(255, v * 4))
    img = Image.new('RGB', (W, H), (14, 8, 8))
    rock = noise_l(rng, 160, 90, 1.5).point(lambda v: 10 + v // 10)
    img = ImageChops.add(img, Image.merge('RGB', [rock, rock.point(lambda v: v * 8 // 10), rock.point(lambda v: v * 7 // 10)]))
    img.paste(Image.new('RGB', (W, H), (200, 50, 10)), (0, 0), halo)
    img.paste(Image.new('RGB', (W, H), (255, 200, 90)), (0, 0), cracks)
    d = ImageDraw.Draw(img)
    for _ in range(120):
        x, y = rng.randrange(W), rng.randrange(H)
        d.point((x, y), fill=(255, rng.randint(140, 220), 80))
    return img


# ── 9. Snow peaks: moonlit mountains ────────────────────────────────────────
def snowpeaks(rng):
    img = vgradient([(0, (10, 18, 40)), (0.55, (40, 70, 110)), (1, (120, 150, 180))])
    stars(img, rng, 260, max_y=int(H * 0.5), bright=210)
    img = glow(img, (int(W * 0.78), int(H * 0.2)), 46, (230, 240, 255), 1.0)
    d = ImageDraw.Draw(img)
    for i, (yf, col, snow) in enumerate([(0.5, (70, 90, 120), (190, 205, 225)), (0.62, (44, 60, 86), (215, 225, 240)), (0.78, (24, 34, 52), (235, 240, 250))]):
        base = int(H * yf)
        pts = [(0, base)]
        x = 0
        while x < W:
            peak_w = rng.randint(160, 320)
            peak_h = rng.randint(80, 200) - i * 10
            pts.append((x + peak_w / 2, base - peak_h))
            pts.append((x + peak_w, base - rng.randint(0, 40)))
            x += peak_w
        d.polygon(pts + [(W, H), (0, H)], fill=col)
        for j in range(1, len(pts) - 1, 2):  # snow caps
            px_, py_ = pts[j]
            cap = 0.32
            l = (px_ + (pts[j - 1][0] - px_) * cap, py_ + (pts[j - 1][1] - py_) * cap)
            r = (px_ + (pts[j + 1][0] - px_) * cap, py_ + (pts[j + 1][1] - py_) * cap)
            d.polygon([l, (px_, py_), r, ((l[0] + r[0]) / 2, (l[1] + r[1]) / 2 + 12)], fill=snow)
    return img


# ── 10. Circuit: PCB traces ─────────────────────────────────────────────────
def circuit(rng):
    img = vgradient([(0, (6, 26, 20)), (1, (2, 14, 12))])
    d = ImageDraw.Draw(img)
    g = 24
    for _ in range(170):
        x, y = rng.randrange(0, W, g), rng.randrange(0, H, g)
        col = rng.choice([(40, 170, 110), (30, 130, 90), (90, 220, 160)])
        dx, dy = rng.choice([(1, 0), (0, 1), (-1, 0), (0, -1)])
        pts = [(x, y)]
        for _ in range(rng.randint(3, 9)):
            steps = rng.randint(1, 6)
            x, y = x + dx * g * steps, y + dy * g * steps
            pts.append((x, y))
            if rng.random() < 0.5:  # 45° jog then turn
                jx, jy = (dy or rng.choice([-1, 1])), (dx or rng.choice([-1, 1]))
                x, y = x + jx * g, y + jy * g
                pts.append((x, y))
            dx, dy = rng.choice([(dy, dx), (-dy, -dx)])
        d.line(pts, fill=col, width=3, joint='curve')
        for px_, py_ in (pts[0], pts[-1]):
            d.ellipse((px_ - 6, py_ - 6, px_ + 6, py_ + 6), outline=col, width=3)
    for _ in range(14):  # chips
        x, y = rng.randrange(60, W - 160), rng.randrange(60, H - 120)
        w, h = rng.randint(70, 140), rng.randint(50, 90)
        d.rectangle((x, y, x + w, y + h), fill=(10, 18, 16), outline=(60, 200, 140), width=2)
        for k in range(x + 8, x + w - 4, 10):
            d.line((k, y - 8, k, y), fill=(160, 200, 180), width=3)
            d.line((k, y + h, k, y + h + 8), fill=(160, 200, 180), width=3)
    glow_layer = img.filter(ImageFilter.GaussianBlur(6))
    return ImageChops.add(img, glow_layer.point(lambda v: v // 2))


IMAGES = [
    ('synthwave', synthwave), ('nebula', nebula), ('forest', forest), ('dunes', dunes),
    ('skyline', skyline), ('sakura', sakura), ('topo', topo), ('ember', ember),
    ('snowpeaks', snowpeaks), ('circuit', circuit),
]

if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    for i, (name, fn) in enumerate(IMAGES):
        out = fn(random.Random(1000 + i))
        path = os.path.join(OUT, name + '.jpg')
        out.convert('RGB').save(path, 'JPEG', quality=84, optimize=True, progressive=True)
        print('wrote', os.path.relpath(path), os.path.getsize(path) // 1024, 'KB')
