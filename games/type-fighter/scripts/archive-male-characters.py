"""Copy all five supplied male character collections and record exact source hashes."""
import hashlib
import json
from pathlib import Path
import shutil
import sys

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path(sys.argv[1]) if len(sys.argv) > 1 else Path.home() / 'Desktop/Pixel Characters'
FOLDERS = {
    'kurapika': ('Kurapika', 'Kurapika'),
    'scythe-warrior': ('Scythe Warrior', 'Scythe Warrior'),
    'gaban': ('Gaban', 'gaban'),
    'chainsaw-fighter': ('Chainsaw Fighter', 'Chainsaw Fighter'),
    'spiked-club-fighter': ('Spiked Club Fighter', 'Spiked Club Fighter'),
}
SUFFIXES = {
    'character.png': 'portrait',
    'action-poses.png': 'poses',
    'knockdown.png': 'knockdown',
    'fighting pose.png': 'stance',
    'running left.png': 'run-left',
    'running right.png': 'run-right',
    'EX attack 1.png': 'ex-one',
    'EX attack 2.png': 'ex-two',
}
manifest = {'version': 1, 'characters': []}
for fighter, (name, folder) in FOLDERS.items():
    character = {'id': fighter, 'name': name, 'sourceFolder': folder, 'files': []}
    for source in sorted((SOURCE / folder).glob('*.png')):
        suffix = SUFFIXES[source.name]
        target = ROOT / f'original-assets/fighters/{fighter}-{suffix}.png'
        shutil.copy2(source, target)
        assert target.read_bytes() == source.read_bytes()
        character['files'].append({
            'sourceName': source.name,
            'path': str(target.relative_to(ROOT)),
            'sha256': hashlib.sha256(source.read_bytes()).hexdigest(),
            'bytes': source.stat().st_size,
            'usage': 'archived-source' if suffix.startswith('run-') else 'runtime-source',
        })
    manifest['characters'].append(character)
    print(f'{name}: {len(character["files"])} original PNGs verified')
(ROOT / 'original-assets/fighters/male-characters.json').write_text(json.dumps(manifest, indent=2) + '\n')
