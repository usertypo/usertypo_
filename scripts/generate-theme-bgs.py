"""
Generate the extra built-in background images in assets/theme-bgs/ (2560x1440 JPEG).

Every image is drawn from code (no outside assets), with a fixed seed so re-running
gives the same files. Shapes are laid out on a 1280x720 grid, drawn S times larger
and then scaled down to 2560x1440, so edges come out smooth and sharp on big screens.
Usage:  python scripts/generate-theme-bgs.py [name ...]
"""
import math
import os
import random
import sys

from PIL import Image, ImageChops, ImageDraw, ImageFilter

LW, LH = 1280, 720          # layout grid: positions and sizes below are in these units
S = 4                       # drawing scale: canvases are LW*S x LH*S
W, H = LW * S, LH * S
OUT_SIZE = (2560, 1440)     # saved size
OUT = os.path.join(os.path.dirname(__file__), '..', 'assets', 'theme-bgs')


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def blur(r):
    """Gaussian blur with a radius in layout units."""
    return ImageFilter.GaussianBlur(r * S)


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
    """Soft light blob. xy and radius are in canvas pixels; only the area around it is touched."""
    br = radius * 0.6
    m = int(radius + br * 3) + 2
    x, y = xy
    box = (int(x - m), int(y - m), int(x + m), int(y + m))
    layer = Image.new('RGB', (box[2] - box[0], box[3] - box[1]), (0, 0, 0))
    ImageDraw.Draw(layer).ellipse(
        (x - radius - box[0], y - radius - box[1], x + radius - box[0], y + radius - box[1]),
        fill=tuple(int(c * strength) for c in color))
    layer = layer.filter(ImageFilter.GaussianBlur(br))
    img.paste(ImageChops.add(img.crop(box), layer), box)
    return img


def noise_l(rng, cells_w, cells_h, radius):
    small = Image.new('L', (cells_w, cells_h))
    small.putdata([rng.randint(0, 255) for _ in range(cells_w * cells_h)])
    return small.resize((W, H), Image.BICUBIC).filter(blur(radius))


def pos(rng):
    """Random point on the layout grid, in canvas pixels."""
    return rng.randrange(LW) * S, rng.randrange(LH) * S


def stars(img, rng, count, max_y=LH, bright=255):
    d = ImageDraw.Draw(img)
    for _ in range(count):
        x, y = rng.randrange(LW) * S, rng.randrange(max_y) * S
        b = rng.randint(bright // 3, bright)
        r = (rng.choice([0, 0, 0, 1]) + 0.5) * S
        d.ellipse((x - r, y - r, x + r, y + r), fill=(b, b, min(255, b + 20)))
    return img


# ── 1. Synthwave: retro sun over a neon grid ────────────────────────────────
def synthwave(rng):
    img = vgradient([(0, (18, 4, 40)), (0.5, (120, 20, 110)), (0.62, (255, 110, 90)), (0.62, (20, 4, 36)), (1, (8, 0, 20))])
    stars(img, rng, 160, max_y=int(LH * 0.45), bright=200)
    sun = Image.new('L', (W, H), 0)
    sd = ImageDraw.Draw(sun)
    cx, cy, r = W // 2, int(LH * 0.5) * S, 170 * S
    sd.ellipse((cx - r, cy - r, cx + r, cy + r), fill=255)
    for i in range(7):  # horizontal cuts across the lower half of the sun
        y = cy + (20 + i * 22) * S
        sd.rectangle((0, y, W, y + (4 + i * 2) * S), fill=0)
    horizon = int(LH * 0.62) * S
    sd.rectangle((0, horizon, W, H), fill=0)
    sun_col = vgradient([(0, (255, 230, 120)), (0.5, (255, 120, 140)), (1, (200, 40, 160))])
    img = glow(img, (cx, cy), 230 * S, (140, 30, 110), 0.8)
    img.paste(sun_col, (0, 0), sun)
    d = ImageDraw.Draw(img)
    for i in range(1, 22):  # receding horizontal lines
        y = horizon + int((H - horizon) * (i / 21) ** 2.2)
        d.line((0, y, W, y), fill=(255, 60, 200), width=2 * S)
    for i in range(-24, 25):  # converging verticals
        d.line((cx + i * 20 * S, horizon, cx + i * 160 * S, H), fill=(255, 60, 200), width=2 * S)
    lines = img.crop((0, horizon, W, H)).filter(blur(3))
    img.paste(ImageChops.add(img.crop((0, horizon, W, H)), lines), (0, horizon))
    return img


# ── 2. Nebula: deep space clouds and stars ──────────────────────────────────
def nebula(rng):
    img = Image.new('RGB', (W, H), (4, 4, 14))
    for color, n in [((90, 30, 160), 6), ((20, 90, 170), 5), ((200, 50, 120), 4), ((40, 160, 170), 3)]:
        for _ in range(n):
            img = glow(img, pos(rng), rng.randint(120, 260) * S, color, rng.uniform(0.35, 0.7))
    dust = noise_l(rng, 40, 24, 18).point(lambda v: max(0, v - 110) * 2)
    img = ImageChops.multiply(img, Image.merge('RGB', [dust.point(lambda v: 90 + v // 2)] * 3))
    stars(img, rng, 900)
    for _ in range(14):
        img = glow(img, pos(rng), rng.randint(4, 9) * S, (255, 255, 255), 0.9)
    return img


# ── 3. Misty forest: layered pine ridges in fog ─────────────────────────────
def forest(rng):
    img = vgradient([(0, (170, 190, 190)), (0.6, (120, 145, 150)), (1, (60, 80, 85))])
    d = ImageDraw.Draw(img)
    layers = [(0.42, (105, 128, 132)), (0.52, (82, 104, 110)), (0.63, (58, 78, 84)), (0.76, (36, 52, 58)), (0.9, (18, 28, 32))]
    for li, (yfrac, col) in enumerate(layers):
        base = int(LH * yfrac) * S
        d.rectangle((0, base, W, H), fill=col)
        x = -10 * S
        while x < W + 20 * S:
            h = (rng.randint(40, 90) + li * 18) * S
            w = h * rng.uniform(0.32, 0.42)
            d.polygon([(x, base + 4 * S), (x + w / 2, base - h), (x + w, base + 4 * S)], fill=col)
            x += w * rng.uniform(0.45, 0.8)
        fog = Image.new('RGB', (W, H), (190, 205, 205))
        mask = Image.new('L', (W, H), 0)
        ImageDraw.Draw(mask).rectangle((0, base - 60 * S, W, base + 40 * S), fill=60 - li * 8)
        img.paste(fog, (0, 0), mask.filter(blur(40)))
        d = ImageDraw.Draw(img)
    return img


# ── 4. Dunes: warm desert curves ────────────────────────────────────────────
def dunes(rng):
    img = vgradient([(0, (255, 214, 160)), (0.45, (250, 170, 110)), (1, (200, 110, 70))])
    img = glow(img, (int(LW * 0.72) * S, int(LH * 0.28) * S), 70 * S, (255, 250, 220), 0.9)
    d = ImageDraw.Draw(img)
    for i in range(6):
        base = int(LH * (0.5 + i * 0.09)) * S
        amp = (40 + i * 8) * S
        phase = rng.uniform(0, math.tau)
        freq = rng.uniform(1.2, 2.2)
        pts = [(x, base + amp * math.sin(phase + freq * x / W * math.tau) * 0.6) for x in range(0, W + 10 * S, 4 * S)]
        light = lerp((236, 160, 100), (130, 60, 40), i / 5)
        d.polygon(pts + [(W, H), (0, H)], fill=light)
        shade = [(x, y + 6 * S) for x, y in pts]
        d.line(shade, fill=lerp(light, (90, 40, 30), 0.35), width=6 * S, joint='curve')
    return img.filter(blur(0.6))


# ── 5. Night city: skyline with lit windows ─────────────────────────────────
def skyline(rng):
    img = vgradient([(0, (6, 8, 26)), (0.6, (30, 24, 70)), (1, (70, 40, 90))])
    stars(img, rng, 120, max_y=int(LH * 0.4), bright=170)
    img = glow(img, (int(LW * 0.2) * S, int(LH * 0.18) * S), 40 * S, (240, 240, 220), 0.8)
    for far in (True, False):
        d = ImageDraw.Draw(img)
        x = 0
        while x < W:
            bw = (rng.randint(40, 110) if far else rng.randint(60, 150)) * S
            bh = (rng.randint(150, 330) if far else rng.randint(120, 420)) * S
            top = H - bh - (60 * S if far else 0)
            col = (24, 22, 52) if far else (10, 10, 24)
            d.rectangle((x, top, x + bw, H), fill=col)
            for wy in range(top + 10 * S, H - 10 * S, 14 * S):
                for wx in range(x + 6 * S, x + bw - 6 * S, 11 * S):
                    if rng.random() < (0.18 if far else 0.32):
                        c = rng.choice([(255, 210, 120), (255, 190, 90), (150, 210, 255)])
                        if far:
                            c = lerp(c, col, 0.5)
                        d.rectangle((wx, wy, wx + 5 * S, wy + 7 * S), fill=c)
            x += bw + rng.randint(0, 10) * S
    haze = Image.new('L', (W, H), 0)
    ImageDraw.Draw(haze).rectangle((0, int(LH * 0.55) * S, W, H), fill=40)
    img.paste(Image.new('RGB', (W, H), (120, 70, 140)), (0, 0), haze.filter(blur(60)))
    return img


# ── 6. Sakura: soft pink bokeh and falling petals ───────────────────────────
def sakura(rng):
    img = vgradient([(0, (255, 228, 236)), (1, (232, 170, 196))])
    for _ in range(40):
        img = glow(img, pos(rng), rng.randint(20, 70) * S, (40, 10, 25), rng.uniform(0.3, 0.7))
    petals = Image.new('RGBA', (W, H), (255, 170, 195, 0))
    for _ in range(140):
        s = rng.randint(8, 22) * S
        p = Image.new('RGBA', (s * 2, s * 2), (255, 170, 195, 0))  # petal-coloured, so edges have no dark fringe
        ImageDraw.Draw(p).ellipse((0, s // 2, s * 2, s * 2 - s // 2), fill=(255, 150 + rng.randint(0, 50), 185, rng.randint(150, 230)))
        p = p.rotate(rng.uniform(0, 360), resample=Image.BICUBIC, expand=True)
        petals.alpha_composite(p, pos(rng))
    petals = petals.filter(blur(0.8))
    base = img.convert('RGBA')
    base.alpha_composite(petals)
    d = ImageDraw.Draw(base)
    for _ in range(3):  # a few dark branches from the corner
        x, y = -20 * S, rng.randint(-40, 120) * S
        ang = rng.uniform(0.15, 0.5)
        for _ in range(26):
            nx, ny = x + 38 * S * math.cos(ang), y + 38 * S * math.sin(ang)
            d.line((x, y, nx, ny), fill=(70, 40, 50, 255), width=7 * S)
            r = 3.5 * S  # round joints between segments
            d.ellipse((nx - r, ny - r, nx + r, ny + r), fill=(70, 40, 50, 255))
            x, y, ang = nx, ny, ang + rng.uniform(-0.25, 0.25)
    return base.convert('RGB')


# ── 7. Topographic: contour lines ───────────────────────────────────────────
def topo(rng):
    field = noise_l(rng, 9, 6, 30)
    field = ImageChops.add(field, noise_l(rng, 20, 12, 12).point(lambda v: v // 4))
    lines = field.point(lambda v: 255 if v % 14 in (0, 1) else 0).filter(blur(0.7))
    major = field.point(lambda v: 255 if v % 70 in (0, 1, 2) else 0).filter(blur(0.9))
    img = vgradient([(0, (16, 30, 32)), (1, (10, 18, 22))])
    img.paste(Image.new('RGB', (W, H), (60, 160, 140)), (0, 0), lines.point(lambda v: v * 6 // 10))
    img.paste(Image.new('RGB', (W, H), (140, 230, 200)), (0, 0), major)
    return img


# ── 8. Ember: glowing cracks in dark stone ──────────────────────────────────
def ember(rng):
    field = noise_l(rng, 14, 8, 14)
    cracks = field.point(lambda v: 255 if abs(v - 128) < 4 else 0).filter(blur(1))
    halo = cracks.filter(blur(10)).point(lambda v: min(255, v * 4))
    img = Image.new('RGB', (W, H), (14, 8, 8))
    rock = noise_l(rng, 160, 90, 1.5).point(lambda v: 10 + v // 10)
    img = ImageChops.add(img, Image.merge('RGB', [rock, rock.point(lambda v: v * 8 // 10), rock.point(lambda v: v * 7 // 10)]))
    img.paste(Image.new('RGB', (W, H), (200, 50, 10)), (0, 0), halo)
    img.paste(Image.new('RGB', (W, H), (255, 200, 90)), (0, 0), cracks)
    d = ImageDraw.Draw(img)
    for _ in range(120):
        x, y = pos(rng)
        r = 0.6 * S
        d.ellipse((x - r, y - r, x + r, y + r), fill=(255, rng.randint(140, 220), 80))
    return img


# ── 9. Snow peaks: alpine range at golden hour ──────────────────────────
# Ridged-multifractal heightmap with cast shadows, rendered in perspective
# (voxel-space style) at 2x and downsampled. Takes ~40 s.
_SP_M = 1024  # heightmap size
_SP_W, _SP_H = OUT_SIZE  # rendered straight at the output size


def _sp_clamp(v, a=0.0, b=1.0):
    return a if v < a else b if v > b else v


def _sp_smooth(e0, e1, x):
    t = _sp_clamp((x - e0) / (e1 - e0))
    return t * t * (3 - 2 * t)


def _sp_mix(a, b, t):
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)


def _sp_octave(rng, cells, size):
    small = Image.new('L', (cells, cells))
    small.putdata([rng.randint(0, 255) for _ in range(cells * cells)])
    return small.resize((size, size), Image.BICUBIC)


def _sp_heightmap(rng):
    """Ridged multifractal: sharp crests and gullies like real alpine terrain."""
    weights = []
    layers = []
    cells, w = 4, 1.0
    for o in range(7):
        n = _sp_octave(rng, cells, _SP_M)
        ridged = n.point(lambda v: 255 - abs(2 * v - 255))          # crease at mid values
        ridged = ridged.point(lambda v: v * v // 255)                 # sharpen the crests
        layers.append(ridged)
        weights.append(w)
        cells *= 2
        w *= 0.5
    total = sum(weights)
    acc = None
    for img, wt in zip(layers, weights):
        part = img.point(lambda v, k=wt / total: int(v * k))
        acc = part if acc is None else ImageChops.add(acc, part)
    # big massif shape: low-frequency mask so there are distinct peaks and valleys
    mass = _sp_octave(rng, 3, _SP_M).filter(ImageFilter.GaussianBlur(40))
    acc = ImageChops.multiply(acc, mass.point(lambda v: min(255, 60 + v)))
    lo, hi = acc.getextrema()
    acc = acc.point(lambda v: int((v - lo) * 255 / max(1, hi - lo)))
    acc = acc.filter(ImageFilter.GaussianBlur(1.1))
    data = [v / 255.0 for v in acc.getdata()]
    # valley in front of the camera (bottom rows), the range rising behind it
    for y in range(_SP_M):
        f = 0.12 + 0.88 * _sp_smooth(_SP_M * 0.92, _SP_M * 0.45, y)
        row = y * _SP_M
        for x in range(_SP_M):
            data[row + x] *= f
    return data


_SP_HS = 210.0  # height scale in map units


def _sp_colour_map(hm, rng):
    snow_noise = _sp_octave(rng, 64, _SP_M).filter(ImageFilter.GaussianBlur(2))
    sn = [v / 255.0 for v in snow_noise.getdata()]
    fine = _sp_octave(rng, 256, _SP_M)
    fn = [v / 255.0 for v in fine.getdata()]
    # cast shadows: sun low on the left, sweep each row keeping the shadow line
    sun_slope = math.tan(math.radians(14))
    shadow = [0.0] * (_SP_M * _SP_M)
    for y in range(_SP_M):
        row = y * _SP_M
        line = -1e9
        for x in range(_SP_M):
            hh = hm[row + x] * _SP_HS
            line -= sun_slope
            if hh < line:
                shadow[row + x] = _sp_clamp((line - hh) / 6.0)
            else:
                line = hh
    sh = Image.new('L', (_SP_M, _SP_M))
    sh.putdata([int(v * 255) for v in shadow])
    sh = sh.filter(ImageFilter.GaussianBlur(1.2))
    shadow = [v / 255.0 for v in sh.getdata()]
    el = math.radians(26)
    light = (math.cos(el) * 0.92, -math.cos(el) * 0.39, math.sin(el))
    snow_lit, snow_shadow = (255, 243, 232), (104, 126, 178)
    rock_lit, rock_shadow = (150, 128, 112), (34, 38, 54)
    tree_lit, tree_shadow = (46, 62, 54), (14, 22, 30)
    out = [None] * (_SP_M * _SP_M)
    for y in range(_SP_M):
        row = y * _SP_M
        ym, yp = (max(0, y - 1)) * _SP_M, (min(_SP_M - 1, y + 1)) * _SP_M
        for x in range(_SP_M):
            i = row + x
            h = hm[i]
            dx = (hm[row + max(0, x - 1)] - hm[row + min(_SP_M - 1, x + 1)]) * _SP_HS * 0.5
            dy = (hm[ym + x] - hm[yp + x]) * _SP_HS * 0.5
            nl = math.sqrt(dx * dx + dy * dy + 1.0)
            nx, ny, nz = dx / nl, dy / nl, 1.0 / nl
            lam = _sp_clamp(nx * light[0] + ny * light[1] + nz * light[2])
            lit = lam * (1.0 - shadow[i] * 0.85)
            steep = 1.0 - nz
            f = fn[i] - 0.5
            snowy = _sp_smooth(0.28, 0.38, h + (sn[i] - 0.5) * 0.18 + f * 0.05) * (1.0 - _sp_smooth(0.50, 0.70, steep + f * 0.25))
            treey = (1.0 - _sp_smooth(0.12, 0.20, h + (sn[i] - 0.5) * 0.08)) * (1.0 - _sp_smooth(0.5, 0.7, steep))
            shade = _sp_clamp(0.10 + lit * 1.1 + f * 0.12)
            rock = _sp_mix(rock_shadow, rock_lit, shade)
            base = _sp_mix(rock, _sp_mix(tree_shadow, tree_lit, shade), treey)
            snow = _sp_mix(snow_shadow, snow_lit, _sp_clamp(0.05 + lit * 1.25 + f * 0.04))
            out[i] = _sp_mix(base, snow, snowy)
    im = Image.new('RGB', (_SP_M, _SP_M))
    im.putdata([(int(c[0]), int(c[1]), int(c[2])) for c in out])
    im = im.filter(ImageFilter.GaussianBlur(0.6))
    return [tuple(float(v) for v in c) for c in im.getdata()]


def _sp_sky(rng):
    img = Image.new('RGB', (_SP_W, _SP_H))
    px = img.load()
    top, mid, low = (22, 36, 74), (98, 120, 170), (240, 200, 182)
    for y in range(_SP_H):
        t = y / (_SP_H - 1)
        c = _sp_mix(top, mid, _sp_clamp(t / 0.42) ** 1.1) if t < 0.42 else _sp_mix(mid, low, _sp_clamp((t - 0.42) / 0.16))
        for x in range(_SP_W):
            px[x, y] = (int(c[0]), int(c[1]), int(c[2]))
    glow = Image.new('RGB', (_SP_W, _SP_H))
    ImageDraw.Draw(glow).ellipse((-240, 460, 840, 1040), fill=(150, 90, 50))
    img = ImageChops.add(img, glow.filter(ImageFilter.GaussianBlur(220)))
    # long thin clouds
    small = Image.new('L', (6, 40))
    small.putdata([rng.randint(0, 255) for _ in range(6 * 40)])
    cl = small.resize((_SP_W, _SP_H), Image.BICUBIC)
    small2 = Image.new('L', (14, 90))
    small2.putdata([rng.randint(0, 255) for _ in range(14 * 90)])
    cl = ImageChops.add(cl.point(lambda v: v * 6 // 10), small2.resize((_SP_W, _SP_H), Image.BICUBIC).point(lambda v: v * 4 // 10))
    cl = cl.point(lambda v: max(0, v - 160) * 3).filter(ImageFilter.GaussianBlur(4))
    band = Image.new('L', (_SP_W, _SP_H), 0)
    ImageDraw.Draw(band).rectangle((0, int(_SP_H * 0.08), _SP_W, int(_SP_H * 0.4)), fill=200)
    cl = ImageChops.multiply(cl, band.filter(ImageFilter.GaussianBlur(100)))
    img.paste(Image.new('RGB', (_SP_W, _SP_H), (246, 214, 214)), (0, 0), cl)
    return img


def _sp_render(rng):
    hm = _sp_heightmap(rng)
    cm = _sp_colour_map(hm, rng)
    sk = _sp_sky(rng)
    S = 2
    RW, RH = _SP_W * S, _SP_H * S
    img = sk.resize((RW, RH), Image.BICUBIC)
    px = img.load()
    haze = (196, 196, 214)
    cam_x, cam_y = _SP_M * 0.5, _SP_M * 0.995
    cam_h = 120.0
    horizon = RH * 0.40
    fov = math.tan(math.radians(34))
    focal = (RW / 2) / fov
    ybuf = [RH] * RW
    z, dz = 3.0, 0.15
    while z < _SP_M * 0.97:
        fog = 1.0 - math.exp(-z / 700.0)
        for sx in range(RW):
            if ybuf[sx] <= 0:
                continue
            u = (sx - RW / 2) / (RW / 2) * fov
            mx = cam_x + u * z
            my = cam_y - z
            if mx < 0 or mx >= _SP_M - 1 or my < 0:
                continue
            ix, iy = int(mx), int(my)
            if iy >= _SP_M - 1:
                continue
            fx, fy = mx - ix, my - iy
            i = iy * _SP_M + ix
            j = i + _SP_M
            h = (hm[i] * (1 - fx) + hm[i + 1] * fx) * (1 - fy) + (hm[j] * (1 - fx) + hm[j + 1] * fx) * fy
            sy = int(horizon + (cam_h - h * _SP_HS) / z * focal)
            if sy < ybuf[sx]:
                c = _sp_mix(_sp_mix(cm[i], cm[i + 1], fx), _sp_mix(cm[j], cm[j + 1], fx), fy)
                c = _sp_mix(c, haze, fog * 0.72)
                col = (int(c[0]), int(c[1]), int(c[2]))
                for yy in range(max(0, sy), ybuf[sx]):
                    px[sx, yy] = col
                ybuf[sx] = sy
        z += dz
        dz *= 1.004
    img = img.resize((_SP_W, _SP_H), Image.LANCZOS)
    mist = Image.new('L', (_SP_W, _SP_H), 0)
    ImageDraw.Draw(mist).rectangle((0, int(_SP_H * 0.80), _SP_W, _SP_H), fill=50)
    img.paste(Image.new('RGB', (_SP_W, _SP_H), (200, 204, 222)), (0, 0), mist.filter(ImageFilter.GaussianBlur(100)))
    vig = Image.new('L', (_SP_W, _SP_H), 0)
    ImageDraw.Draw(vig).ellipse((-_SP_W * 0.25, -_SP_H * 0.3, _SP_W * 1.25, _SP_H * 1.3), fill=255)
    vig = vig.filter(ImageFilter.GaussianBlur(240))
    img = Image.composite(img, Image.new('RGB', (_SP_W, _SP_H), (10, 14, 24)), vig.point(lambda v: 140 + v * 115 // 255))
    return img


def snowpeaks(rng):
    return _sp_render(rng)


# ── 10. Circuit: PCB traces ─────────────────────────────────────────────────
def circuit(rng):
    img = vgradient([(0, (6, 26, 20)), (1, (2, 14, 12))])
    d = ImageDraw.Draw(img)
    g = 24 * S
    for _ in range(170):
        x, y = rng.randrange(0, LW, 24) * S, rng.randrange(0, LH, 24) * S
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
        d.line(pts, fill=col, width=3 * S, joint='curve')
        for px_, py_ in (pts[0], pts[-1]):
            r = 6 * S
            d.ellipse((px_ - r, py_ - r, px_ + r, py_ + r), outline=col, width=3 * S)
    for _ in range(14):  # chips
        x, y = rng.randrange(60, LW - 160) * S, rng.randrange(60, LH - 120) * S
        w, h = rng.randint(70, 140) * S, rng.randint(50, 90) * S
        d.rectangle((x, y, x + w, y + h), fill=(10, 18, 16), outline=(60, 200, 140), width=2 * S)
        for k in range(x + 8 * S, x + w - 4 * S, 10 * S):
            d.line((k, y - 8 * S, k, y), fill=(160, 200, 180), width=3 * S)
            d.line((k, y + h, k, y + h + 8 * S), fill=(160, 200, 180), width=3 * S)
    glow_layer = img.filter(blur(6))
    return ImageChops.add(img, glow_layer.point(lambda v: v // 2))


IMAGES = [
    ('synthwave', synthwave), ('nebula', nebula), ('forest', forest), ('dunes', dunes),
    ('skyline', skyline), ('sakura', sakura), ('topo', topo), ('ember', ember),
    ('snowpeaks', snowpeaks), ('circuit', circuit),
]

if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    only = set(sys.argv[1:])
    for i, (name, fn) in enumerate(IMAGES):
        if only and name not in only:
            continue
        out = fn(random.Random(1000 + i)).convert('RGB')
        if out.size != OUT_SIZE:
            out = out.resize(OUT_SIZE, Image.LANCZOS)
        path = os.path.join(OUT, name + '.jpg')
        out.save(path, 'JPEG', quality=90, subsampling=0, optimize=True, progressive=True)
        print('wrote', os.path.relpath(path), out.size, os.path.getsize(path) // 1024, 'KB')
