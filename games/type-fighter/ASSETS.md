# Character and stage assets

Artwork was supplied in the user's Desktop Pixel Characters collection. Source PNGs are copied unchanged into original-assets/fighters/; runtime textures are delivered from public/assets/fighters/. The original Desktop artwork is untouched. No license or attribution documents accompanied these character sources.

## Five male collections

The active roster is Kurapika, Scythe Warrior, Gaban, Chainsaw Fighter, and Spiked Club Fighter. [male-characters.json](original-assets/fighters/male-characters.json) lists all **32 source PNGs**, their original names, repository paths, byte counts, SHA-256 hashes, and uses.

Each collection includes a portrait, six-pose action sheet, knockdown, fighting stance, and separate left/right running images. Gaban also has two EX images. The archive script copies the complete collections and verifies byte equality:

```sh
python3 scripts/archive-male-characters.py "/path/to/Pixel Characters"
```

Without a path, it uses the Desktop collection. Separate running images are archived source assets; runtime approach animations currently use the action sheets. Removed fighters are absent from the playable roster, active atlas, and public fighter textures. Previously archived original artwork remains separate from game delivery assets.

## Lossless delivery and frame geometry

Runtime textures are lossless WebP copies; source PNGs remain in the repository. Current import scripts use cwebp with lossless/exact options and compare decoded RGBA pixels against the supplied PNGs. Alpha transparency is retained, including glow around Gaban's EX attacks.

Each action sheet contains six distinct poses rather than a uniform animation strip. Weapons may cross nominal cell boundaries. The atlas therefore defines custom texture rectangles, body origins, ground contacts, and scales. These are rendering metadata and do not crop or resample the underlying source artwork.

Pose associations are fighter-specific. Idle, attack, windup, low, special, and guard map supplied artwork to combat motion. The ground-alignment script calibrates visible foot/body support points so grounded poses and knockdowns share the arena floor.

## Default fighting stances

All five supplied fighting pose.png images have separate stance textures. The stance importer records source hashes, facing direction, boot midpoint, ground-contact origin, and scale. Left-facing artwork is mirrored for player one so fighters face each other. Visible height matches the existing game scale.

Fighters use these poses by default, between attacks, after recovery, and for a round win. Guard reactions remain distinct from the default pose.

## Gaban EX actions

The supplied EX attack 1.png and EX attack 2.png are preserved as gaban-ex-one.png and gaban-ex-two.png, with lossless WebP delivery copies. The Gaban EX importer verifies identical RGBA pixels and records body/boot anchors and hashes.

Both actions retain their full image bounds and transparent energy trails. They play as the red axe arc and crossing slash during Gaban's 1.3-second protected EX sequence. Controlled lifts belong to the attack animation; recovery returns to the normal floor and stance.

## Import tools

The source archive script needs Python 3. Texture and geometry import scripts also require Pillow and cwebp. Their source/executable defaults reflect the original macOS development machine and can be changed for another environment. Playing or building the checked-in game needs no image import tools.

- scripts/archive-male-characters.py: all five complete original collections and hash manifest.
- scripts/import-fighters.py: the four featured base action sheets, portraits, and knockdowns, followed by ground calibration, available male stances, and Gaban EX actions. Kurapika's base artwork remains checked in.
- scripts/import-standing-poses.py: separate default stance artwork for all five fighters.
- scripts/import-gaban-ex.py: Gaban's two new EX images.
- scripts/align-ground.py: shared floor-contact metadata.

## Sunset Temple arena

The supplied temple courtyard PNG is included unchanged in public/assets/stages/sunset-temple.png. It replaces the procedural rooftop stage. Rendering preserves its aspect ratio and aligns its bottom with the arena bottom. The shared stage module supplies the image path and stage name to the arena and VS intro.
