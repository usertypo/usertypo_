# Type Fighter assets (usertypo_)

All fighter and stage art used by usertypo_ is original and made by scripts in
this folder. Nothing here comes from another game, show or artist.

## Fighters

Kael Ember (bo staff), Mira Tide (trident), Brakka Ironhide (war hammer),
Vex Nightshade (twin daggers) and Sora Thorn (glaive).

`scripts/usertypo-fighters.py` draws them as pixel art from simple shapes
(capsules for limbs, polygons for clothes and weapons), poses each frame with
two-bone IK, shades and outlines it, and scales it up 5x with hard edges. It
writes to `public/assets/fighters/`:

- `<id>-poses.webp`: idle, attack, windup, guard, special (jump) and low.
- `<id>-knockdown.webp`
- `<id>-card.webp` (site picker), `<id>-portrait.webp` (menus),
  `<id>-preview.webp` (site previews; the script prints the `FT_SHEETS` table
  for `minigames/src/previews.js`).
- `frames.json`, the atlas the arena reads. Standing poses have their feet on
  the floor (`contactY`); the jump is lifted with `offsetY`.

Run from the repo root: `python games/type-fighter/scripts/usertypo-fighters.py`
(needs Pillow and numpy).

## Stages

`public/assets/stages/sunset-temple.webp` is the original stage. The script
`scripts/usertypo-stages.py` paints Moonlit Harbor, Frostpeak Shrine and Ember
Canyon in the same layout (1672 x 941, scenery above, a railing, and a stone
court with an emblem in the lower third). The site picks one at random each
match.
