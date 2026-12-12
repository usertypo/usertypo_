"""Import the two supplied Gaban EX images, preserving every artwork pixel."""
import hashlib
import json
import shutil
import subprocess
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path('/Users/diddikarthik/Desktop/Pixel Characters/gaban')
atlas_path = ROOT / 'public/assets/fighters/frames.json'
atlas = json.loads(atlas_path.read_text())
gaban = atlas['gaban']
actions = gaban.setdefault('actions', {})
# Body anchors follow Gaban's torso and lowest boot, excluding the energy arcs.
for number, anchor_x, boot_y, head_y in [(1, 620, 1001, 182), (2, 450, 988, 160)]:
    source = SOURCE / f'EX attack {number}.png'
    if not source.exists():
        continue
    slug = 'ex-one' if number == 1 else 'ex-two'
    original = ROOT / f'original-assets/fighters/gaban-{slug}.png'
    output = ROOT / f'public/assets/fighters/gaban-{slug}.webp'
    shutil.copy2(source, original)
    subprocess.run(['/opt/homebrew/bin/cwebp', '-quiet', '-lossless', '-exact',
                    str(source), '-o', str(output)], check=True)
    image = Image.open(source).convert('RGBA')
    converted = Image.open(output).convert('RGBA')
    assert image.size == converted.size and image.tobytes() == converted.tobytes()
    # Keep the whole image so transparent glow is never clipped by an alpha crop.
    actions[slug] = {
        'sheet': f'/assets/fighters/gaban-{slug}.webp',
        'sheetWidth': image.width, 'sheetHeight': image.height,
        'facesLeft': False,
        'sourceSha256': hashlib.sha256(source.read_bytes()).hexdigest(),
        'frame': dict(x=0, y=0, width=image.width, height=image.height,
                      originX=anchor_x / image.width, originY=boot_y / image.height,
                      offsetY=0, contactY=boot_y,
                      scale=gaban['frames']['idle']['contactY'] / (boot_y-head_y)),
    }
    print(f'Gaban {slug}: original pixels and transparency verified')
atlas_path.write_text(json.dumps(atlas, indent=2) + '\n')
