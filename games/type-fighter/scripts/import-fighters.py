"""Import the user's original PNGs and lossless game textures without resampling."""
import json
import argparse
import shutil
import subprocess
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path('/Users/diddikarthik/Desktop/Pixel Characters')
# Each entry maps the sheet's six cells to the appropriate combat pose and body anchor.
FIGHTERS = {
    'scythe-warrior': ('Scythe Warrior', 550, ['idle', 'windup', 'special', 'attack', 'low', 'guard'], [252, 742, 1270, 250, 755, 1270]),
    'gaban': ('gaban', 512, ['idle', 'attack', 'special', 'windup', 'low', 'guard'], [278, 785, 1280, 275, 790, 1300]),
    'chainsaw-fighter': ('Chainsaw Fighter', 512, ['idle', 'attack', 'special', 'windup', 'low', 'guard'], [268, 765, 1280, 262, 735, 1280]),
    'spiked-club-fighter': ('Spiked Club Fighter', 528, ['idle', 'attack', 'special', 'windup', 'low', 'guard'], [265, 780, 1250, 230, 685, 1280]),
}
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('fighters', nargs='*', choices=list(FIGHTERS))
args = parser.parse_args()
atlas_path = ROOT / 'public/assets/fighters/frames.json'
atlas = json.loads(atlas_path.read_text())
for slug, (folder, split, poses, anchors) in FIGHTERS.items():
    if args.fighters and slug not in args.fighters:
        continue
    images = {}
    for original, suffix in [('character', 'portrait'), ('action-poses', 'poses'), ('knockdown', 'knockdown')]:
        src = SOURCE / folder / f'{original}.png'
        shutil.copy2(src, ROOT / f'original-assets/fighters/{slug}-{suffix}.png')
        out = ROOT / f'public/assets/fighters/{slug}-{suffix}.webp'
        subprocess.run(['/opt/homebrew/bin/cwebp', '-quiet', '-lossless', '-exact', str(src), '-o', str(out)], check=True)
        im = Image.open(src).convert('RGBA')
        converted = Image.open(out).convert('RGBA')
        assert im.size == converted.size and im.tobytes() == converted.tobytes(), f'{slug}/{suffix} changed pixels'
        images[suffix] = im
    sheet = images['poses']
    alpha = sheet.getchannel('A').point(lambda v: 255 if v > 128 else 0)
    frames = {}
    for i, (pose, anchor) in enumerate(zip(poses, anchors)):
        row, col = divmod(i, 3)
        # Include Gaban's extended axe and the Chainsaw Fighter's long blade.
        mid = 1080 if slug == 'gaban' and row else 524 if slug == 'chainsaw-fighter' and row else 1024
        columns = [0, 512 if slug != 'chainsaw-fighter' or not row else 524, mid, sheet.width]
        # Keep the running pose's trailing club out of the idle frame.
        if slug == 'spiked-club-fighter' and not row: columns = [0, 480, 1024, sheet.width]
        # Chainsaw bottom-row columns are 0..524, 524..1024, 1024..1536.
        if slug == 'chainsaw-fighter' and row: columns = [0, 524, 1024, sheet.width]
        x0, x1 = columns[col], columns[col + 1]
        y0, y1 = (0, split) if row == 0 else (split, sheet.height)
        bbox = alpha.crop((x0, y0, x1, y1)).getbbox()
        assert bbox, f'{slug}/{pose} empty'
        x, y, r, b = bbox[0] + x0, bbox[1] + y0, bbox[2] + x0, bbox[3] + y0
        # Texture frames retain all sprite edges; source PNGs remain untouched.
        x, y, r, b = max(x0, x - 3), max(y0, y - 3), min(x1, r + 3), min(y1, b + 3)
        frames[pose] = dict(x=x, y=y, width=r-x, height=b-y,
            originX=round((anchor-x)/(r-x), 5), originY=1, offsetY=-55 if pose == 'special' else 0)
    kd = images['knockdown']
    atlas[slug] = dict(name='Gaban' if folder == 'gaban' else folder,
        sheet=f'/assets/fighters/{slug}-poses.webp', portrait=f'/assets/fighters/{slug}-portrait.webp',
        sheetWidth=sheet.width, sheetHeight=sheet.height,
        portraitWidth=images['portrait'].width, portraitHeight=images['portrait'].height,
        sourceScale=1, frames=frames,
        knockdown=dict(sheet=f'/assets/fighters/{slug}-knockdown.webp', sheetWidth=kd.width, sheetHeight=kd.height,
            frame=dict(x=0,y=0,width=kd.width,height=kd.height,originX=.5,originY=.94,offsetY=12,scale=.3)))
    print(f'{folder}: six poses + portrait + knockdown, exact pixels verified')
atlas_path.write_text(json.dumps(atlas, indent=2)+'\n')

# Recalibrate contact origins after replacing sheets.
import runpy
runpy.run_path(str(ROOT / 'scripts/align-ground.py'))
runpy.run_path(str(ROOT / 'scripts/import-standing-poses.py'))
runpy.run_path(str(ROOT / 'scripts/import-gaban-ex.py'))
