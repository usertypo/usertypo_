"""Align texture origins to visible feet/body contact, leaving image pixels untouched."""
import json
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
p = ROOT / 'public/assets/fighters/frames.json'
atlas = json.loads(p.read_text())
# A weapon can extend below the boots; these strips isolate a planted foot.
FOOT_STRIPS = {('kurapika', 'low'): 80, ('scythe-warrior', 'low'): 110, ('spiked-club-fighter', 'low'): 110}
# Body support regions exclude weapons lying in front of the grounded character.
BODY_SUPPORT = {
    'kurapika': (480, 600, 700, 780),
    'scythe-warrior': (400, 400, 650, 635),
    'gaban': (780, 600, 1010, 835),
    'chainsaw-fighter': (300, 600, 740, 820),
    'spiked-club-fighter': (500, 600, 710, 825),
}
for fighter, data in atlas.items():
    sheet = Image.open(ROOT / ('public' + data['sheet'])).convert('RGBA')
    alpha = sheet.getchannel('A').point(lambda v: 255 if v > 160 else 0)
    for pose, frame in data['frames'].items():
        x, y, w, h = (frame[k] for k in ['x', 'y', 'width', 'height'])
        width = FOOT_STRIPS.get((fighter, pose), w)
        contact = alpha.crop((x, y, x + width, y + h)).getbbox()[3]
        frame['contactY'] = contact
        frame['originY'] = contact / h
    kd = data['knockdown']['frame']
    source = Image.open(ROOT / ('public' + data['knockdown']['sheet'])).convert('RGBA')
    a = source.getchannel('A').point(lambda v: 255 if v > 160 else 0)
    x0, y0, x1, y1 = BODY_SUPPORT[fighter]
    contact = y0 + a.crop((x0, y0, x1, y1)).getbbox()[3]
    kd['contactY'] = contact
    kd['originY'] = contact / kd['height']
    kd['offsetY'] = 0
    print(f'{fighter}: feet calibrated; knockdown body contact at {contact}')
p.write_text(json.dumps(atlas, indent=2) + '\n')
