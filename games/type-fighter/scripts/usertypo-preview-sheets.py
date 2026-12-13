"""Small sprite sheets for the usertypo_ minigame previews (minigames/src/previews.js).

The game's own sheets are large (about 4 MB for a pair of fighters). The
previews on the Minigames page only need seven poses per fighter, so this cuts
those out of public/assets/fighters/, scales them to one size (SCALE sheet
pixels per arena unit, the arena being 960 wide), and writes
public/assets/fighters/<fighter>-preview.webp. It prints the frame table that
goes in previews.js (FIGHTER_SHEETS).

Needs ffmpeg. Run from games/type-fighter: python scripts/usertypo-preview-sheets.py
"""
import json, os, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
ART = os.path.join(HERE, '..', 'public', 'assets', 'fighters')
FIGHTER_SCALE = 0.48
SCALE = 1.5
POSES = ['idle', 'attack', 'windup', 'guard', 'special', 'knockdown', 'low']

atlas = json.load(open(os.path.join(ART, 'frames.json')))
table = {}
for name, a in atlas.items():
    parts = []
    for pose in POSES:
        if pose == 'idle' and a.get('stance'):
            src, fr, left = a['stance']['sheet'], a['stance']['frame'], a['stance'].get('facesLeft', False)
        elif pose == 'knockdown':
            src, fr, left = a['knockdown']['sheet'], a['knockdown']['frame'], False
        else:
            src, fr, left = a['sheet'], a['frames'][pose], False
        s = FIGHTER_SCALE * (fr.get('scale') or 1) * SCALE
        parts.append((os.path.join(ART, os.path.basename(src)), fr, round(fr['width'] * s), round(fr['height'] * s), left))
    hmax = max(p[3] for p in parts)
    inputs, filters, x, frames = [], [], 0, []
    for i, (src, fr, w, h, left) in enumerate(parts):
        inputs += ['-i', src]
        filters.append('[%d]crop=%d:%d:%d:%d,scale=%d:%d:flags=lanczos,format=rgba,pad=%d:%d:0:0:color=0x00000000[f%d]'
                       % (i, fr['width'], fr['height'], fr['x'], fr['y'], w, h, w, hmax, i))
        # [x, w, h, originX px, originY px, offsetY (arena units), faces left]
        frames.append([x, w, h, round(fr['originX'] * w), round(fr['originY'] * h), fr.get('offsetY', 0), 1 if left else 0])
        x += w
    filters.append(''.join('[f%d]' % i for i in range(len(parts))) + 'hstack=inputs=%d[out]' % len(parts))
    out = os.path.join(ART, name + '-preview.webp')
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y'] + inputs +
                   ['-filter_complex', ';'.join(filters), '-map', '[out]', '-c:v', 'libwebp', '-quality', '86', out], check=True)
    table[name] = frames
    print('%s: %d bytes' % (out, os.path.getsize(out)))
print('// SCALE %s px per arena unit; poses: %s' % (SCALE, ', '.join(POSES)))
print(json.dumps(table, separators=(',', ':')))
