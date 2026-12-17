"""Draw the usertypo_ Type Fighter roster: original pixel-art fighters.

Every fighter here is drawn by this script (no outside artwork). Each one is a
small skeleton (hips, spine, head, two arms, two legs) posed per pose; arms and
legs are solved from where the hands and feet go (two-bone IK). The body parts
are painted as flat colour regions on a low-resolution grid, then shaded like
hand pixel art (light top-left edges, shadow bottom-right, dark lines where a
part overlaps another, a dark outline around the whole figure) and scaled up
PX times with hard edges.

Writes to games/type-fighter/public/assets/fighters/ (copied to the site by
`npm run build:fighter`):
  <id>-poses.webp      six poses: idle, attack, windup, guard, special, low
  <id>-knockdown.webp  lying on the ground
  <id>-card.webp       the picker card (the idle pose, bigger)
  frames.json          the atlas the arena reads (frames, origins, contacts)

Run: python games/type-fighter/scripts/usertypo-fighters.py
Needs Pillow and numpy.
"""
import json
import math
import os

import numpy as np
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "public", "assets", "fighters")
PX = 5                # sheet pixels per art pixel (FIGHTER_SCALE 0.48: ~94 art px = ~225 arena units)
CW, CH = 190, 132     # the drawing grid for one pose, in art pixels
RX, G = 70, 124       # where the fighter stands on that grid (root x, ground y)
OUTLINE = (20, 14, 28)
POSES = ["idle", "attack", "windup", "guard", "special", "low"]


def hexc(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def mix(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def ramp(base, warm=(255, 236, 200), cool=(30, 20, 60)):
    """A three-tone ramp (shadow, base, light) from one colour, hue-shifted like pixel art."""
    b = hexc(base)
    return (mix(b, cool, 0.38), b, mix(b, warm, 0.32))


def rot(v, deg):
    r = math.radians(deg)
    c, s = math.cos(r), math.sin(r)
    return (v[0] * c - v[1] * s, v[0] * s + v[1] * c)


def add(a, b):
    return (a[0] + b[0], a[1] + b[1])


def sub(a, b):
    return (a[0] - b[0], a[1] - b[1])


def mul(a, k):
    return (a[0] * k, a[1] * k)


def length(a):
    return math.hypot(a[0], a[1])


def norm(a):
    d = length(a) or 1
    return (a[0] / d, a[1] / d)


def ik(a, target, l1, l2, bend):
    """Two-bone IK: the middle joint for a limb from a to target; bend +1/-1 picks the side."""
    d = sub(target, a)
    dist = max(0.01, min(length(d), l1 + l2 - 0.01))
    cos_a = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist)
    ang = math.acos(max(-1, min(1, cos_a)))
    base = math.atan2(d[1], d[0])
    t = base + ang * bend
    mid = (a[0] + math.cos(t) * l1, a[1] + math.sin(t) * l1)
    end = add(a, mul(norm(d), dist))
    return mid, end


class Canvas:
    def __init__(self, w, h, mats):
        self.w, self.h = w, h
        self.mats = mats                      # name -> (shadow, base, light)
        self.names = list(mats.keys())
        self.mat = np.zeros((h, w), np.int16)
        self.part = np.zeros((h, w), np.int16)
        self.n = 0
        self.details = []

    def _commit(self, img, mat):
        m = np.array(img) > 0
        self.n += 1
        self.mat[m] = self.names.index(mat) + 1
        self.part[m] = self.n

    def poly(self, mat, pts):
        img = Image.new("L", (self.w, self.h), 0)
        ImageDraw.Draw(img).polygon([(round(x), round(y)) for x, y in pts], fill=255)
        self._commit(img, mat)

    def ellipse(self, mat, c, rx, ry):
        img = Image.new("L", (self.w, self.h), 0)
        ImageDraw.Draw(img).ellipse([round(c[0] - rx), round(c[1] - ry), round(c[0] + rx), round(c[1] + ry)], fill=255)
        self._commit(img, mat)

    def capsule(self, mat, a, b, wa, wb=None):
        """A limb segment from a to b, wa wide at a and wb at b, with round ends."""
        wb = wa if wb is None else wb
        u = norm(sub(b, a))
        n = (-u[1], u[0])
        img = Image.new("L", (self.w, self.h), 0)
        d = ImageDraw.Draw(img)
        pts = [add(a, mul(n, wa / 2)), add(b, mul(n, wb / 2)), add(b, mul(n, -wb / 2)), add(a, mul(n, -wa / 2))]
        d.polygon([(round(x), round(y)) for x, y in pts], fill=255)
        for c, w in ((a, wa), (b, wb)):
            r = max(0.5, w / 2 - 0.3)
            d.ellipse([round(c[0] - r), round(c[1] - r), round(c[0] + r), round(c[1] + r)], fill=255)
        self._commit(img, mat)

    def dot(self, p, color):
        """A detail pixel (eyes, buckles), painted after shading."""
        self.details.append((round(p[0]), round(p[1]), color))

    def render(self):
        h, w = self.h, self.w
        out = np.zeros((h, w, 4), np.uint8)
        filled = self.mat > 0
        part = self.part
        pad = np.pad(part, 2, constant_values=0)

        def nb(dy, dx):
            return pad[2 + dy:2 + dy + h, 2 + dx:2 + dx + w]

        lut = np.zeros((len(self.names) + 1, 3, 3), np.uint8)
        for i, name in enumerate(self.names):
            lut[i + 1] = np.array(self.mats[name], np.uint8)
        tone = np.ones((h, w), np.int8)                                 # 0 shadow, 1 base, 2 light
        shadow = (nb(1, 0) != part) | (nb(2, 0) != part) | (nb(0, 1) != part)
        light = (nb(-1, 0) != part) | (nb(0, -1) != part)
        tone[shadow] = 0
        tone[light & ~(nb(1, 0) != part)] = 2
        rgb = lut[self.mat, tone]
        # Where a part lies over one drawn before it: a dark line on its edge.
        inner = np.zeros((h, w), bool)
        mpad = np.pad(self.mat, 2, constant_values=0)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            q = nb(dy, dx)
            qm = mpad[2 + dy:2 + dy + h, 2 + dx:2 + dx + w]
            inner |= (q > 0) & (q < part) & (qm != self.mat)
        line = (lut[self.mat, 0].astype(np.int32) * 0.55).astype(np.uint8)
        rgb[inner] = line[inner]
        out[..., :3] = rgb
        out[..., 3] = np.where(filled, 255, 0)
        # The outline around the whole figure.
        fpad = np.pad(filled, 1)
        edge = ~filled & (fpad[:-2, 1:-1] | fpad[2:, 1:-1] | fpad[1:-1, :-2] | fpad[1:-1, 2:])
        out[edge] = (*OUTLINE, 255)
        for x, y, c in self.details:
            if 0 <= x < w and 0 <= y < h and filled[y, x]:
                out[y, x] = (*c, 255)
        return Image.fromarray(out, "RGBA")


# ── The body ──────────────────────────────────────────────────────────────
BASE = dict(thigh=21, shin=20, upper=15, fore=14, spine=26, head_w=15, head_h=17,
            chest=24, waist=18, arm_w=8, fore_w=7, thigh_w=10, shin_w=8, neck=2)


def body(c, ch, p):
    """Pose the fighter ch on canvas c. p: hip (x, height), lean, feet and hands (x, height up from the ground)."""
    B = dict(BASE, **ch.get("body", {}))
    at = lambda q: (RX + q[0], G - q[1])
    hip = at(p["hip"])
    lean = p.get("lean", 0)
    neck = add(hip, rot((0, -B["spine"]), lean))
    head = add(neck, rot((0, -(B["neck"] + B["head_h"] / 2)), lean + p.get("tilt", 0)))
    sh_f = add(neck, rot((2, 3), lean))
    sh_b = add(neck, rot((-2, 3), lean))
    hip_f, hip_b = add(hip, rot((2, 0), lean)), add(hip, rot((-2, 0), lean))
    knee_bend = p.get("knee", -1)
    kf, ff = ik(hip_f, at(p["ff"]), B["thigh"], B["shin"], knee_bend)
    kb, bf = ik(hip_b, at(p["bf"]), B["thigh"], B["shin"], knee_bend)
    ef, hf = ik(sh_f, at(p["fh"]), B["upper"], B["fore"], p.get("elbow_f", 1))
    eb, hb = ik(sh_b, at(p["bh"]), B["upper"], B["fore"], p.get("elbow_b", 1))
    J = dict(hip=hip, neck=neck, head=head, sh_f=sh_f, sh_b=sh_b, kf=kf, ff=ff, kb=kb, bf=bf,
             ef=ef, hf=hf, eb=eb, hb=hb, lean=lean, tilt=p.get("tilt", 0), B=B, p=p)

    def leg(side):
        k, f, h = (kf, ff, hip_f) if side == "f" else (kb, bf, hip_b)
        sfx = "" if side == "f" else "_b"
        c.capsule("pants" + sfx, h, k, B["thigh_w"], B["thigh_w"] - 1)
        boot_top = add(k, mul(sub(f, k), ch.get("boot_from", 0.45)))
        c.capsule("pants" + sfx, k, boot_top, B["thigh_w"] - 1, B["shin_w"])
        c.capsule("boots" + sfx, boot_top, f, B["shin_w"] + 1, B["shin_w"])
        toe_dir = p.get("toe_" + side, 1)
        fl = ch.get("foot", 7)
        heel = add(f, (-2 * toe_dir, 1))
        toe = add(f, (fl * toe_dir, 1))
        if p.get("lying"):
            toe = add(f, (2, -fl))
            heel = add(f, (-1, 1))
        c.capsule("boots" + sfx, heel, toe, 4, 4)

    def arm(side):
        s, e, h = (sh_f, ef, hf) if side == "f" else (sh_b, eb, hb)
        sfx = "" if side == "f" else "_b"
        c.capsule(ch.get("sleeve", "skin") + sfx, s, e, B["arm_w"] + 2, B["arm_w"] - 1)
        c.capsule(ch.get("forearm", "skin") + sfx, e, h, B["fore_w"], B["fore_w"] + 1)
        c.ellipse(ch.get("hand", "skin") + sfx, h, 3.2, 3.2)

    def torso():
        up = norm(sub(neck, hip))
        n = (-up[1], up[0])
        chest_at = add(neck, mul(up, -4))
        pts = [add(hip, mul(n, B["waist"] / 2)), add(chest_at, mul(n, B["chest"] / 2)),
               add(neck, mul(n, B["chest"] / 2 - 3)), add(neck, mul(n, -(B["chest"] / 2 - 3))),
               add(chest_at, mul(n, -B["chest"] / 2)), add(hip, mul(n, -B["waist"] / 2))]
        c.poly("shirt", pts)
        if ch.get("collar"):
            c.poly(ch["collar"], [add(neck, mul(n, 4)), add(add(neck, mul(up, -9)), mul(n, 0)), add(neck, mul(n, -4))])
        if ch.get("belt"):
            c.capsule("belt", add(hip, mul(n, B["waist"] / 2 + 0.5)), add(hip, mul(n, -B["waist"] / 2 - 0.5)), 4)

    def head_part():
        c.capsule("skin", neck, add(neck, rot((0, -B["neck"] - 2), lean)), 6)
        c.ellipse("skin", head, B["head_w"] / 2, B["head_h"] / 2)
        face = rot((1, 0), lean + J["tilt"])
        eye = add(head, add(mul(face, 3), rot((0, -0.5), lean + J["tilt"])))
        ch["face"](c, J, eye, face)
        L2 = lean + J["tilt"]
        if not ch.get("masked"):
            c.dot(add(head, rot((B["head_w"] / 2, 1), L2)), ch["mats"]["skin"][0])
            c.dot(add(head, rot((B["head_w"] / 2 - 2, 4), L2)), mix(ch["mats"]["skin"][0], (40, 20, 30), 0.4))

    order = ch.get("order", lambda c, J, parts: [f() for f in parts])
    J["parts"] = dict(leg=leg, arm=arm, torso=torso, head=head_part)
    ch["draw"](c, J)
    return J


def weapon_line(J, grip, angle, back, front):
    """Points along a weapon held at grip, pointing at angle (0 = forward, -90 = up)."""
    d = rot((1, 0), angle)
    return add(grip, mul(d, -back)), add(grip, mul(d, front)), d


def standard(c, J, ch, weapon=None, behind=None, front_extra=None):
    """The usual layer order, back to front."""
    P = J["parts"]
    P["arm"]("b")
    P["leg"]("b")
    if behind:
        behind(c, J)
    P["torso"]()
    P["leg"]("f")
    P["head"]()
    if weapon:
        weapon(c, J)
    P["arm"]("f")
    if front_extra:
        front_extra(c, J)


# ── The roster ────────────────────────────────────────────────────────────
def eyes(c, J, eye, face, color=(30, 20, 30), brow=None):
    c.dot(eye, color)
    c.dot(add(eye, (0, 1)), color)
    if brow:
        c.dot(add(eye, (-1, -2)), brow)
        c.dot(add(eye, (0, -2)), brow)
        c.dot(add(eye, (1, -2)), brow)


# Kael Ember: a fire monk with a long iron-capped staff.
def kael_face(c, J, eye, face):
    h, L = J["head"], J["lean"] + J["tilt"]
    # Spiky red hair, a headband with trailing tails.
    spikes = [(-8, -1), (-9, -10), (-5, -9), (-4, -15), (0, -11), (3, -14), (5, -10), (8, -9), (7, -5), (-7, 3)]
    c.poly("hair", [add(h, rot(q, L)) for q in spikes])
    c.capsule("band", add(h, rot((-8, -5), L)), add(h, rot((7, -6), L)), 3)
    c.capsule("band", add(h, rot((-8, -5), L)), add(h, rot((-14, -1), L)), 2, 1)
    c.capsule("band", add(h, rot((-8, -4), L)), add(h, rot((-13, 2), L)), 2, 1)
    eyes(c, J, eye, face, brow=(90, 30, 20))
    c.dot(add(h, rot((4, 4), L)), (120, 60, 40))


def kael_staff(c, J):
    p = J["p"]
    a, b, d = weapon_line(J, J["hf"], p["w"], p.get("wb", 30), p.get("wf", 26))
    c.capsule("wood", a, b, 3)
    c.capsule("metal", a, add(a, mul(d, 4)), 4)
    c.capsule("metal", b, add(b, mul(d, -4)), 4)


def kael_draw(c, J):
    ch = ROSTER["kael"]

    def sash(c, J):
        up = norm(sub(J["neck"], J["hip"]))
        c.capsule("belt", J["hip"], add(J["hip"], add(mul(up, -2), (-9, 6))), 3, 2)
    standard(c, J, ch, weapon=kael_staff, behind=sash)


# Mira Tide: a sea guardian with a golden trident and a long coat.
def mira_face(c, J, eye, face):
    h, L = J["head"], J["lean"] + J["tilt"]
    c.poly("hair", [add(h, rot(q, L)) for q in [(-7, 3), (-8, -5), (-4, -9), (3, -9), (7, -5), (6, -2), (1, -5), (-3, -2), (-4, 4)]])
    # A long ponytail swinging behind.
    sway = J["p"].get("tail", 0)
    c.capsule("hair", add(h, rot((-6, -4), L)), add(h, rot((-13 - sway, 6), L)), 4, 3)
    c.capsule("hair", add(h, rot((-13 - sway, 6), L)), add(h, rot((-16 - sway * 1.5, 16), L)), 3, 2)
    eyes(c, J, eye, face, brow=(40, 30, 60))
    c.dot(add(h, rot((5, 4), L)), (150, 70, 70))


def mira_trident(c, J):
    p = J["p"]
    a, b, d = weapon_line(J, J["hf"], p["w"], p.get("wb", 30), p.get("wf", 30))
    n = (-d[1], d[0])
    c.capsule("wood", a, b, 3)
    c.capsule("gold", add(b, mul(n, -5)), add(b, mul(n, 5)), 3)
    for o, ln in ((-5, 7), (0, 10), (5, 7)):
        base = add(b, mul(n, o))
        c.poly("gold", [add(base, mul(n, -1.5)), add(base, add(mul(d, ln), mul(n, -0.2))), add(base, mul(d, ln + 2)), add(base, mul(n, 1.5))])
    c.capsule("gold", a, add(a, mul(d, 3)), 4)


def mira_draw(c, J):
    ch = ROSTER["mira"]

    def coat(c, J):
        hip, L = J["hip"], J["lean"]
        flare = J["p"].get("coat", 0)
        pts = [add(hip, rot((6, -6), L)), add(hip, rot((-8, -8), L)), add(hip, rot((-14 - flare, 14), L)),
               add(hip, rot((-4 - flare * 0.5, 18), L)), add(hip, rot((4, 6), L))]
        c.poly("coat", pts)
    standard(c, J, ch, weapon=mira_trident, behind=coat)


# Brakka Ironhide: a bearded armoured brute with a war hammer.
def brakka_face(c, J, eye, face):
    h, L = J["head"], J["lean"] + J["tilt"]
    c.poly("helm", [add(h, rot(q, L)) for q in [(-7, -1), (-7, -6), (-3, -9), (4, -9), (7, -5), (7, -2)]])
    c.capsule("helm", add(h, rot((2, -9), L)), add(h, rot((2, -12), L)), 2)
    # A big red beard with two braids.
    c.poly("hair", [add(h, rot(q, L)) for q in [(-4, 1), (7, 1), (7, 7), (3, 12), (-2, 10), (-5, 5)]])
    c.capsule("hair", add(h, rot((1, 10), L)), add(h, rot((0, 16), L)), 3, 2)
    c.capsule("hair", add(h, rot((5, 9), L)), add(h, rot((5, 15), L)), 3, 2)
    eyes(c, J, eye, face, brow=(110, 40, 20))


def brakka_hammer(c, J):
    p = J["p"]
    a, b, d = weapon_line(J, J["hf"], p["w"], p.get("wb", 14), p.get("wf", 26))
    n = (-d[1], d[0])
    c.capsule("wood", a, b, 3)
    head = [add(b, add(mul(d, -6), mul(n, -10))), add(b, add(mul(d, 6), mul(n, -10))),
            add(b, add(mul(d, 7), mul(n, 10))), add(b, add(mul(d, -7), mul(n, 10)))]
    c.poly("metal", head)
    for o in (-10, 10):
        c.poly("helm", [add(b, add(mul(d, -7), mul(n, o))), add(b, add(mul(d, 7), mul(n, o))),
                        add(b, add(mul(d, 6), mul(n, o + (2 if o > 0 else -2)))), add(b, add(mul(d, -6), mul(n, o + (2 if o > 0 else -2))))])


def brakka_draw(c, J):
    ch = ROSTER["brakka"]

    P = J["parts"]
    P["arm"]("b")
    P["leg"]("b")
    P["torso"]()
    P["leg"]("f")
    # Steel shoulder plates, then the head over them.
    for s in (J["sh_b"], J["sh_f"]):
        c.ellipse("metal", add(s, rot((0, 2), J["lean"])), 7, 5)
    P["head"]()
    brakka_hammer(c, J)
    P["arm"]("f")
    s = J["sh_f"]
    c.ellipse("metal", add(s, rot((1, 3), J["lean"])), 6, 4)
    c.capsule("gold", add(s, rot((-5, 6), J["lean"])), add(s, rot((6, 6), J["lean"])), 2)


# Vex Nightshade: a masked shadow ninja with twin daggers and a long scarf.
def vex_face(c, J, eye, face):
    h, L = J["head"], J["lean"] + J["tilt"]
    c.poly("hood", [add(h, rot(q, L)) for q in [(-8, 4), (-8, -4), (-4, -9), (3, -9), (7, -5), (7, -2), (-1, -2), (-2, 5)]])
    c.poly("mask", [add(h, rot(q, L)) for q in [(-2, 1), (7, 0), (7, 5), (3, 8), (-2, 7)]])
    c.dot(eye, (240, 220, 255))
    c.dot(add(eye, (1, 0)), (180, 120, 255))
    c.dot(add(eye, (-1, -1)), (40, 20, 50))
    c.dot(add(eye, (0, -1)), (40, 20, 50))


def vex_daggers(c, J):
    p = J["p"]
    for hand, ang in (("hf", p["w"]), ("hb", p.get("w2", p["w"] + 30))):
        a, b, d = weapon_line(J, J[hand], ang, 3, 13)
        n = (-d[1], d[0])
        c.capsule("grip", a, add(J[hand], mul(d, 2)), 3)
        c.capsule("gold", add(J[hand], add(mul(d, 2), mul(n, -2.5))), add(J[hand], add(mul(d, 2), mul(n, 2.5))), 2)
        tip = b
        c.poly("blade", [add(J[hand], add(mul(d, 3), mul(n, -1.8))), add(tip, mul(n, -0.4)), add(tip, mul(d, 2)), add(J[hand], add(mul(d, 3), mul(n, 1.8)))])


def vex_draw(c, J):
    ch = ROSTER["vex"]
    P = J["parts"]
    p = J["p"]
    # The back dagger is held in the far hand, behind the body.
    P["arm"]("b")
    a, b, d = weapon_line(J, J["hb"], p.get("w2", p["w"] + 30), 3, 13)
    n = (-d[1], d[0])
    c.capsule("grip_b", a, add(J["hb"], mul(d, 2)), 3)
    c.poly("blade_b", [add(J["hb"], add(mul(d, 3), mul(n, -1.8))), add(b, mul(n, -0.4)), add(b, mul(d, 2)), add(J["hb"], add(mul(d, 3), mul(n, 1.8)))])
    P["leg"]("b")
    # The scarf streams back from the neck.
    nk, L = J["neck"], J["lean"]
    flow = p.get("scarf", 0)
    for k, (dx, dy) in enumerate(((-8, 9), (-11, 6))):
        s1 = add(nk, rot((dx - flow * 0.5, dy + 3), L))
        s2 = add(nk, rot((dx * 1.4 - flow * 1.2, dy + 11 - flow * 0.5), L))
        s3 = add(nk, rot((dx * 1.7 - flow * 1.8, dy + 18 - flow), L))
        c.capsule("scarf", add(nk, (-1, 1)), s1, 5 - k, 4 - k)
        c.capsule("scarf", s1, s2, 4 - k, 3 - k)
        c.capsule("scarf", s2, s3, 3 - k, 2)
    P["torso"]()
    P["leg"]("f")
    P["head"]()
    c.capsule("scarf", add(nk, rot((-3, 1), L)), add(nk, rot((4, 1), L)), 4)
    a, b, d = weapon_line(J, J["hf"], p["w"], 3, 13)
    n = (-d[1], d[0])
    c.capsule("grip", a, add(J["hf"], mul(d, 2)), 3)
    c.poly("blade", [add(J["hf"], add(mul(d, 3), mul(n, -1.8))), add(b, mul(n, -0.4)), add(b, mul(d, 2)), add(J["hf"], add(mul(d, 3), mul(n, 1.8)))])
    P["arm"]("f")


# Sora Thorn: a hooded forest ranger with a crescent glaive.
def sora_face(c, J, eye, face):
    h, L = J["head"], J["lean"] + J["tilt"]
    c.poly("hair", [add(h, rot(q, L)) for q in [(-6, 3), (-7, -4), (-3, -8), (3, -8), (7, -4), (7, -2), (2, -4), (-2, -1), (-3, 4)]])
    c.poly("hood", [add(h, rot(q, L)) for q in [(-9, 6), (-9, -4), (-5, -10), (2, -10), (6, -8), (2, -7), (-4, -5), (-5, 7)]])
    c.capsule("hair", add(h, rot((-4, 4), L)), add(h, rot((-6, 13), L)), 3, 2)
    eyes(c, J, eye, face, color=(30, 60, 30), brow=(140, 100, 40))
    c.dot(add(h, rot((4, 4), L)), (190, 100, 90))


def sora_glaive(c, J):
    p = J["p"]
    a, b, d = weapon_line(J, J["hf"], p["w"], p.get("wb", 24), p.get("wf", 24))
    n = (-d[1], d[0])
    c.capsule("wood", a, b, 3)
    c.capsule("gold", add(b, mul(n, -3)), add(b, mul(n, 3)), 2)
    blade = [add(b, mul(n, 2)), add(b, add(mul(d, 6), mul(n, 6))), add(b, add(mul(d, 15), mul(n, 5))),
             add(b, add(mul(d, 21), mul(n, -1))), add(b, add(mul(d, 12), mul(n, 0))), add(b, mul(n, -2))]
    c.poly("blade", blade)


def sora_draw(c, J):
    ch = ROSTER["sora"]

    def cape(c, J):
        nk, L = J["neck"], J["lean"]
        flare = J["p"].get("coat", 0)
        c.poly("hood", [add(nk, rot((3, 1), L)), add(nk, rot((-5, 0), L)), add(nk, rot((-13 - flare, 24), L)),
                        add(nk, rot((-4 - flare * 0.6, 30), L)), add(nk, rot((2, 14), L))])
    standard(c, J, ch, weapon=sora_glaive, behind=cape)


def mats(d):
    out = {}
    for k, v in d.items():
        r = ramp(v)
        out[k] = r
        # The far-side copy of each colour, a step darker (back arm, back leg).
        out[k + "_b"] = tuple(mix(t, (25, 18, 45), 0.3) for t in r)
    return out


ROSTER = {
    "kael": dict(
        name="Kael Ember", tag="Staff of the burning monk", color="#ff9b5a",
        mats=mats(dict(skin="#c98b5e", hair="#d8452e", band="#f4d35e", shirt="#e8743b", belt="#2b2233",
                       pants="#5a3a2e", boots="#e9d8b4", wood="#8a5a33", metal="#9aa3b5", sleeve="#e8743b")),
        sleeve="skin", forearm="boots", body=dict(chest=24, waist=17), face=kael_face, collar="skin", draw=kael_draw, belt=True,
        boot_from=0.62, foot=6,
    ),
    "mira": dict(
        name="Mira Tide", tag="Trident of the deep", color="#6fd3ff",
        mats=mats(dict(skin="#9a6440", hair="#24346e", shirt="#2f9fa8", coat="#1f6f86", belt="#d9b45a",
                       pants="#2c2a40", boots="#6b4126", wood="#d9b45a", gold="#f0c64a", sleeve="#2f9fa8")),
        sleeve="sleeve", forearm="skin", body=dict(chest=21, waist=16, arm_w=7, fore_w=6, thigh_w=9, shin_w=7, head_w=14),
        collar="skin", face=mira_face, draw=mira_draw, belt=True, boot_from=0.25,
    ),
    "brakka": dict(
        name="Brakka Ironhide", tag="Hammer of the mountain", color="#e8c67c",
        mats=mats(dict(skin="#e0a98a", hair="#b8402a", helm="#8e97a8", shirt="#7a4f32", belt="#4a3a2a",
                       pants="#5d6270", boots="#7c8494", wood="#6e4528", metal="#a9b2c2", gold="#e8c67c", sleeve="#e0a98a")),
        sleeve="skin", forearm="skin", body=dict(chest=31, waist=25, arm_w=10, fore_w=9, thigh_w=12, shin_w=10, spine=27, head_w=16), collar="skin",
        face=brakka_face, draw=brakka_draw, belt=True, boot_from=0.35, foot=8,
    ),
    "vex": dict(
        name="Vex Nightshade", tag="Twin daggers in the dark", color="#b58cff",
        mats=mats(dict(skin="#d8b090", hood="#3a2a5a", mask="#2a2040", shirt="#40305e", belt="#7d5cc4",
                       pants="#2e2444", boots="#1e1a2a", grip="#5b3fa0", blade="#d8dcef", gold="#b58cff",
                       scarf="#8a4fd8", sleeve="#40305e")),
        sleeve="sleeve", forearm="boots", hand="boots", body=dict(chest=21, waist=15, arm_w=7, fore_w=6, thigh_w=9, shin_w=7, head_w=14),
        masked=True, face=vex_face, draw=vex_draw, belt=True, boot_from=0.5,
    ),
    "sora": dict(
        name="Sora Thorn", tag="Glaive of the wild wood", color="#8fe07a",
        mats=mats(dict(skin="#f0c8a0", hair="#f2c94c", hood="#3f7d3a", shirt="#8a6a3e", belt="#5a3e22",
                       pants="#2f5a34", boots="#6b4a2a", wood="#7a5530", gold="#d8b86a", blade="#dfe8e0", sleeve="#3f7d3a")),
        sleeve="sleeve", forearm="skin", body=dict(chest=21, waist=16, arm_w=7, fore_w=6, thigh_w=9, shin_w=7, head_w=14),
        collar="hood", face=sora_face, draw=sora_draw, belt=True, boot_from=0.3,
    ),
}

# ── The poses: hip (x, height), lean, feet and hands (x, height above the ground) ──
# w = the weapon's angle (0 forward, -90 up, 90 down); each fighter adjusts the shared set.
COMMON = {
    "idle": dict(hip=(0, 40), lean=5, ff=(11, 0), bf=(-11, 0), fh=(13, 50), bh=(5, 48), w=-40),
    "attack": dict(hip=(7, 36), lean=18, ff=(24, 0), bf=(-15, 0), fh=(32, 58), bh=(22, 56), w=-4, toe_b=1),
    "windup": dict(hip=(-3, 40), lean=-10, ff=(13, 0), bf=(-13, 0), fh=(-6, 78), bh=(2, 72), w=-130, tilt=6),
    "guard": dict(hip=(-2, 38), lean=-2, ff=(9, 0), bf=(-13, 0), fh=(11, 66), bh=(8, 60), w=-75),
    "special": dict(hip=(0, 58), lean=12, ff=(14, 32), bf=(-6, 27), fh=(16, 88), bh=(8, 84), w=-55, toe_f=1),
    "low": dict(hip=(4, 25), lean=26, ff=(26, 0), bf=(-12, 0), fh=(31, 26), bh=(22, 28), w=14),
    "knockdown": dict(hip=(-2, 7), lean=-96, ff=(36, 3), bf=(32, 8), fh=(-14, 18), bh=(-30, 4), w=176, lying=True, tilt=-6, knee=1),
}
OVERRIDES = {
    "kael": {
        "idle": dict(fh=(14, 50), bh=(4, 46), w=-55, wb=28, wf=28),
        "attack": dict(w=-2, wb=30, wf=30, fh=(30, 56), bh=(18, 55)),
        "windup": dict(w=-150, fh=(-4, 80), bh=(6, 70)),
        "guard": dict(w=-95, fh=(12, 64), bh=(10, 50), wb=26, wf=30),
        "special": dict(w=-20, fh=(18, 86), bh=(4, 82)),
        "low": dict(w=10, fh=(30, 24), bh=(20, 28), wb=24, wf=34),
    },
    "mira": {
        "idle": dict(w=-62, wb=24, wf=36, tail=0, coat=0),
        "attack": dict(w=0, wb=26, wf=40, fh=(33, 57), bh=(14, 55), tail=4, coat=6),
        "windup": dict(w=-165, wb=20, wf=36, tail=-2, coat=2),
        "guard": dict(w=-88, wb=26, wf=32),
        "special": dict(w=20, wb=22, wf=38, tail=3, coat=8),
        "low": dict(w=6, wb=22, wf=40, coat=4),
    },
    "brakka": {
        "idle": dict(hip=(0, 41), w=-60, wb=12, wf=26, fh=(13, 48), bh=(8, 44)),
        "attack": dict(w=20, fh=(30, 54), bh=(24, 50), wb=12),
        "windup": dict(w=-150, fh=(-8, 82), bh=(0, 76)),
        "guard": dict(w=-100, fh=(12, 66), bh=(10, 54)),
        "special": dict(w=-110, fh=(10, 92), bh=(4, 88)),
        "low": dict(w=40, fh=(28, 28), bh=(22, 30)),
        "knockdown": dict(w=170),
    },
    "vex": {
        "idle": dict(lean=10, hip=(0, 37), ff=(13, 0), bf=(-12, 0), fh=(15, 52), bh=(2, 46), w=-10, w2=20, scarf=1),
        "attack": dict(w=-6, w2=30, fh=(34, 58), bh=(14, 46), scarf=4),
        "windup": dict(w=-150, w2=-100, scarf=2),
        "guard": dict(w=-60, w2=-120, fh=(12, 64), bh=(10, 60)),
        "special": dict(w=40, w2=70, scarf=6),
        "low": dict(w=10, w2=40, scarf=5),
        "knockdown": dict(w=150, w2=200),
    },
    "sora": {
        "idle": dict(w=-58, wb=22, wf=24, coat=0),
        "attack": dict(w=-8, wb=24, wf=24, coat=6),
        "windup": dict(w=-150, coat=2),
        "guard": dict(w=-95, wb=22, wf=22),
        "special": dict(w=-30, coat=8),
        "low": dict(w=20, coat=5),
    },
}


def pose_of(fid, name):
    p = dict(COMMON[name])
    p.update(OVERRIDES.get(fid, {}).get(name, {}))
    return p


def render_pose(fid, name):
    ch = ROSTER[fid]
    c = Canvas(CW, CH, ch["mats"])
    body(c, ch, pose_of(fid, name))
    img = c.render()
    box = img.getbbox()
    x0, y0, x1, y1 = box[0] - 1, box[1] - 1, box[2] + 1, min(CH, box[3] + 1)
    if y1 > G - 8:
        y1 = max(y1, G + 1)       # standing: the crop always reaches the floor row
    crop = img.crop((x0, y0, x1, y1))
    big = crop.resize((crop.width * PX, crop.height * PX), Image.NEAREST)
    # The body's point on the ground: the root, under the hips (pixel centre).
    ox = (RX - x0 + 0.5) * PX
    oy = (G - y0 + 0.5) * PX
    render_pose.small[(fid, name)] = (crop, RX - x0 + 0.5, G - y0 + 0.5)
    return big, ox, oy


render_pose.small = {}
PREVIEW_PX = 4        # preview sheet pixels per art pixel (previews.js FT_SHEET_SCALE = PREVIEW_PX / (PX * 0.48))
PREVIEW_POSES = ["idle", "attack", "windup", "guard", "special", "knockdown", "low"]


def preview_sheet(fid):
    """The small sheet for minigames/src/previews.js: seven poses, and its frame table
    [x, w, h, originX, originY, offsetY, facesLeft]."""
    crops = [render_pose.small[(fid, n)] for n in PREVIEW_POSES]
    w = sum(c[0].width * PREVIEW_PX for c in crops)
    h = max(c[0].height * PREVIEW_PX for c in crops)
    sheet = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    x, table = 0, []
    for crop, ox, oy in crops:
        im = crop.resize((crop.width * PREVIEW_PX, crop.height * PREVIEW_PX), Image.NEAREST)
        sheet.paste(im, (x, 0))
        table.append([x, im.width, im.height, round(ox * PREVIEW_PX), round(oy * PREVIEW_PX), 0, 0])
        x += im.width
    return sheet, table


def pack(images):
    """Six poses side by side, 8px apart."""
    w = sum(i[0][0].width for i in images) + 8 * (len(images) + 1)
    h = max(i[0][0].height for i in images) + 16
    sheet = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    frames, x = {}, 8
    for (img, ox, oy), name in images:
        y = 8
        sheet.paste(img, (x, y))
        # A jump (the floor below the drawing): anchor at its lowest pixel and lift it
        # with offsetY (sheet pixels; the arena scales it like the sprite).
        lift = max(0.0, oy - img.height)
        frames[name] = dict(x=x, y=y, width=img.width, height=img.height, originX=ox / img.width,
                            originY=(oy - lift) / img.height, offsetY=-lift if lift else 0, contactY=oy - lift)
        x += img.width + 8
    return sheet, frames


def card(fid):
    img, ox, oy = render_pose(fid, "idle")
    k = min(300 / img.width, 450 / img.height)
    big = img.resize((round(img.width * k), round(img.height * k)), Image.NEAREST)
    out = Image.new("RGBA", (320, 480), (0, 0, 0, 0))
    out.paste(big, ((320 - big.width) // 2, 470 - big.height), big)
    return out


def portrait(fid):
    """Head and shoulders, 256 x 256 (the standalone game's menus)."""
    crop = render_pose.small[(fid, "idle")][0]
    bbox = crop.getbbox()
    side = round(crop.width * 0.95)
    x0 = max(0, (bbox[0] + bbox[2]) // 2 - side // 2)
    head = crop.crop((x0, bbox[1], x0 + side, bbox[1] + side))
    return head.resize((256, 256), Image.NEAREST)


def main():
    os.makedirs(OUT, exist_ok=True)
    atlas, previews = {}, {}
    for fid, ch in ROSTER.items():
        sheet, frames = pack([(render_pose(fid, n), n) for n in POSES])
        sheet.save(os.path.join(OUT, f"{fid}-poses.webp"), lossless=True)
        kd, ox, oy = render_pose(fid, "knockdown")
        kd.save(os.path.join(OUT, f"{fid}-knockdown.webp"), lossless=True)
        card(fid).save(os.path.join(OUT, f"{fid}-card.webp"), lossless=True)
        portrait(fid).save(os.path.join(OUT, f"{fid}-portrait.webp"), lossless=True)
        pv, table = preview_sheet(fid)
        pv.save(os.path.join(OUT, f"{fid}-preview.webp"), lossless=True)
        previews[fid] = table
        atlas[fid] = dict(
            name=ch["name"], sheet=f"/assets/fighters/{fid}-poses.webp", sheetWidth=sheet.width, sheetHeight=sheet.height,
            portrait=f"/assets/fighters/{fid}-portrait.webp", sourceScale=1, frames=frames,
            knockdown=dict(sheet=f"/assets/fighters/{fid}-knockdown.webp", sheetWidth=kd.width, sheetHeight=kd.height,
                           frame=dict(x=0, y=0, width=kd.width, height=kd.height, originX=ox / kd.width,
                                      originY=oy / kd.height, offsetY=0, scale=1, contactY=oy)),
        )
        print(fid, sheet.size, kd.size)
    with open(os.path.join(OUT, "frames.json"), "w") as f:
        json.dump(atlas, f, indent=2)
    # The table for previews.js (FT_SHEETS).
    print("FT_SHEETS = " + json.dumps(previews, separators=(",", ":")))


if __name__ == "__main__":
    main()
