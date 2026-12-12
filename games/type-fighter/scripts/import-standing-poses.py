"""Import supplied male fighting stances without changing artwork pixels."""
import hashlib
import json
import shutil
import subprocess
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path('/Users/diddikarthik/Desktop/Pixel Characters')
FOLDERS = {
    'kurapika': 'Kurapika',
    'scythe-warrior': 'Scythe Warrior',
    'gaban': 'gaban',
    'chainsaw-fighter': 'Chainsaw Fighter',
    'spiked-club-fighter': 'Spiked Club Fighter',
}
atlas_path = ROOT / 'public/assets/fighters/frames.json'
atlas = json.loads(atlas_path.read_text())
for fighter, folder in FOLDERS.items():
    source = SOURCE / folder / 'fighting pose.png'
    if not source.exists():
        continue
    original = ROOT / f'original-assets/fighters/{fighter}-stance.png'
    output = ROOT / f'public/assets/fighters/{fighter}-stance.webp'
    shutil.copy2(source, original)
    subprocess.run(['/opt/homebrew/bin/cwebp', '-quiet', '-lossless', '-exact',
                    str(source), '-o', str(output)], check=True)
    image = Image.open(source).convert('RGBA')
    converted = Image.open(output).convert('RGBA')
    assert image.size == converted.size and image.tobytes() == converted.tobytes()
    alpha = image.getchannel('A').point(lambda value: 255 if value > 160 else 0)
    left, top, right, bottom = alpha.getbbox()
    # Isolate boots from the weapons and use their midpoint as the body anchor.
    feet = alpha.crop((0, bottom - 32, image.width, bottom)).getbbox()
    anchor = (feet[0] + feet[2]) / 2
    x, y = max(0, left - 3), max(0, top - 3)
    width = min(image.width, right + 3) - x
    height = min(image.height, bottom + 3) - y
    contact = bottom - y
    # Match the existing stance height while keeping the new feet on the floor.
    old = atlas[fighter]['frames']['idle']
    atlas[fighter]['stance'] = {
        'sheet': f'/assets/fighters/{fighter}-stance.webp',
        'sheetWidth': image.width,
        'sheetHeight': image.height,
        'facesLeft': True,
        'sourceSha256': hashlib.sha256(source.read_bytes()).hexdigest(),
        'frame': dict(x=x, y=y, width=width, height=height,
                      originX=(anchor-x)/width, originY=contact/height,
                      offsetY=0, contactY=contact,
                      scale=old['contactY']/contact),
    }
    print(f'{folder}: new default fighting stance, original pixels verified')
atlas_path.write_text(json.dumps(atlas, indent=2) + '\n')
