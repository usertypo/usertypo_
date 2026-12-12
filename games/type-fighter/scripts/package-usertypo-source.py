"""Refresh the downloadable source for the imported AGPL minigames."""
from pathlib import Path
import json
import zipfile

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "public/vendor/usertypo"
manifest = json.loads((VENDOR / "IMPORT.json").read_text())
files = {ROOT / "public" / entry["local"] for entry in manifest["files"]}
files.update(VENDOR / name for name in ["index.html", "host.js", "host.css", "NOTICE.md", "IMPORT.json"])
files.update(ROOT / name for name in ["src/ImportedGame.tsx", "src/GamePreview.tsx", "src/GameHome.tsx", "src/main.tsx", "src/styles.css", "scripts/package-usertypo-source.py"])
archive = VENDOR / "source.zip"
with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as bundle:
    for file in sorted(files):
        bundle.write(file, file.relative_to(ROOT))
print(f"Packaged {len(files)} source files: {archive}")
