# Minigames

The catalog is an SPA page (`pages/minigames.html`, route `/minigames`). It is
static data only: no game code, art or engine loads there.

Each game is an SPA route, so it keeps the site's header, footer, theme,
coins and XP. Its code is not in the main bundle: `ensureRouteScripts` in
`js/router.js` loads a game's scripts only when its route opens, and the page
calls `mount()` / `unmount()` on it.

| Game | Route | Page | Modes |
|------|-------|------|-------|
| Tile Type | `/minigames/tile-type` | `pages/minigames/tile-type.html` | Solo |
| Tug of Type | `/minigames/tug-of-type` | `pages/minigames/coming-soon.html` | vs bot, 2 player online |
| Type Shooter | `/minigames/type-shooter` | `pages/minigames/coming-soon.html` | Solo, 2 player online |
| Type Fighter | `/minigames/type-fighter` | `pages/minigames/coming-soon.html` | Solo, 2 player online |

A new game route also goes in `SPA_ROUTES` (`server.js`, local dev) and
`spaShellRoutes` (`scripts/build-cloudflare.js`).

## Rewards

`claim_minigame_rewards(p_run_id, p_game, p_level_id, p_coin_tiles, p_xp_tiles,
p_duration_seconds)` (migration `20261224_minigame_rewards.sql`) pays coins and
XP for a run and records it in `minigame_runs`. It is idempotent per run id and
caps the claim by play time (at most 15 tiles a second, and no more time than
has passed since the user's last claim). Guests get nothing. XP goes through the
daily soft cap and level rewards like typing tests, but does not count as a test.
Accepted games: `tile-type`, and `type-shooter` since
`20261225_type_shooter_rewards.sql` (coins only, `p_xp_tiles = 0`).

## Tile Type

Code in `minigames/src/tile-type/`: `songs.js` (melodies) and `game.js`. Layout
and styles are in the page fragment: song list on the left (30%), game on the
right (70%), results in place of the game.

- Songs are public-domain melodies written out for this game. Add one by
  appending to `songs.js` (format is documented at the top of that file).
  `minSpeed` is the song's slowest speed in rows per second.
- Laps 1-3 give stars. The bonus round's columns are queued right behind the
  third lap and arrive at the same speed as the tiles; inside each column the
  letters go to the lanes in random order. After its 5 s, a 1 s pause, then
  laps 4-6 give crowns. The HUD and the results show stars or crowns, never both.
- Layout trial: tiles travel right to left in 4 lanes (`HORIZONTAL` in
  game.js). The field's CSS height sets the tile size. Set `HORIZONTAL` to
  `false` for the original top-to-bottom field.
- Tiles for the word being typed (and the space after it) are lit; the rest are dimmed.
- The caret follows the user's caret style and smoothness live (settings.js
  mirrors them onto `<body data-caret-style data-caret-smoothness>`).
- Tab rewinds the run: the tape and tiles slide back to the start, same words.
- Invincible (toggle in the HUD, saved in localStorage) gives unlimited hearts;
  a mistake still stops the tiles until the right letter is typed. A run that
  had it on at any point earns no coins or XP (nothing is claimed).
- Each tile is one unit (the song's most common note length). A longer note
  or a rest (`R:2` in `songs.js`) adds one silent tile per extra unit, so pauses
  in the melody last as long as they do in the song.
- Speed: each lap raises the floor (`LAP_SPEED`). When the player types ahead,
  the field catches up until the next tile is back at the middle of the field
  (not at the line), so fast typing keeps the tiles mid-field and the song
  plays as fast as they type; it never goes below the floor. The bonus round
  still catches up to `CATCH_UP_LEAD`.
- 3 hearts. A wrong key or a tile reaching the tape costs one. The tiles run
  down until that tile sits on the line, then wait for the right letter.
- Esc (or leaving the tab) freezes the tiles; the next letter or Esc goes on.
- The tape and caret move like the home page's letter tape and follow the
  user's caret style and smoothness settings.
- 1 coin per tile, bonus included. Crown laps also give 1 XP per tile. Rewards
  are claimed at the end of a run, or when the player quits or leaves mid-run.
- Words come from `/lang/english.json` (the home page's default list).
- Sound is synthesized with Web Audio and follows the site's click-sound switch
  (footer volume button) and master volume.
- Bests are saved per song in localStorage (`usertypo_mg_tile_type`).
- Plain canvas, no engine: it only draws rectangles and letters, so Phaser's
  ~350 KB would buy nothing here.

## Type Shooter (solo)

Code: `minigames/src/type-shooter/game.js`. Inspired by Smash Hit. Two players
(online) comes later.

- Loading: the router loads the script only on `/minigames/type-shooter`. The
  page fragment (`pages/minigames/type-shooter.html`) is an empty `<main>`; the
  script injects its own CSS and markup. Leaving the page calls `destroy()`,
  which removes the CSS, markup, audio context, sprite caches, word lists, the
  global and its own `<script>` tag. `loadScriptOnce` (js/router.js) loads a
  script again when its tag is gone.
- A cannon on a wheeled cart rolls forward through a corridor of gates toward
  glass shapes that stand still at three heights (ground, middle, top), spin
  and bob. Each shape has a fixed depth; the camera moves (`cam`), so a shape's
  distance is `wz - cam`. Seen from behind, the tyres are upright bands whose
  tread slides upward as the cart rolls forward. The barrel tapers toward the
  muzzle so it reads as pointing ahead.
- Triangle: 3-4 letter word, 3 coins. Diamond (always blue, a faceted gem
  that turns in 3D; `buildGem` pre-draws its turn steps per size): 5-6
  letters, 5 coins. Spiky orb: 7+ letters, 8 coins.
- Every correct letter fires a ball that cracks the glass; the last letter's
  ball shatters it into spinning shards.
- Words: only the home page's English lists. Levels 1-2 use `english`, then
  `english_1k` from level 3, `_2k` from 5, `_5k` from 7, `_10k` from 9. Each
  list is fetched one level band early. A word is drawn from a random unlocked
  list, so the small early list keeps showing up.
- The first letter locks onto the nearest shape with that first letter (shapes
  on screen never share one). Backspace steps back.
- The cart rolls fast from the start. Difficulty comes from spacing: level 1
  has few shapes far apart (`gap`, `maxAlive` in `levelParams`); every 8
  blasts the shapes come closer together, the cart speeds up a little, and
  longer words show up more. Level 1 is mostly triangles.
- 3 hearts. A shape that gets close (`IMPACT_Z`) flies into the cart and
  crashes: shards, a red flash, the cart blinks red and shakes, and a heart is
  lost. Then the cart rolls back until the nearest shape is 0.72 away and waits
  until the player types. Tab rolls quickly a long way back (at least
  `REWIND_BACK`; the shapes fade out in the distance) and starts again. Esc
  pauses.
- Plain canvas, no Phaser: sprites are rasterised once per size into a cache and
  drawn on a low-resolution canvas scaled up with crisp pixels; words go on a
  full-resolution canvas on top. Shards live in typed arrays.
- `usertypoTypeShooter.peek()` in the console returns a read-only snapshot of
  the run (state, level, lives, shapes) for debugging.

## Keeping the games and the site smooth

1. **Load on demand.** Game code loads only when its route opens and is cached
   after that. `unmount()` stops the game loop and removes every listener, so
   nothing keeps running after the player leaves. The rest of the site never
   downloads game code.

2. **Engine: Phaser, self-hosted, game pages only.** Phaser gives sprite sheets,
   animation, arcade physics and collisions, WebGL batching (canvas fallback),
   scenes, a loader with progress and pooled groups. It is about 1 MB minified
   (roughly 350 KB gzipped), so it goes in `minigames/vendor/` with a `?v=` and
   is cached for a year by the existing `/*.js` immutable rule. All four games
   share that one cached file, loaded only by game routes.

3. **Low internal resolution, integer scaling.** Render at a small fixed size
   (e.g. 320×180 or 480×270) with `pixelArt: true` and `roundPixels: true`, and
   scale up by a whole number. Pixel art stays crisp and the GPU fills about 1/20
   of the pixels of a native 1080p canvas, the biggest single performance win.

4. **Art packing.** One texture atlas (PNG + JSON) per game, made from the
   sprite frames, instead of many separate images: fewer requests and fewer GPU
   texture switches. Keep each game's art and sound under about 1 MB. Show a
   loading bar in a boot scene, then start.

5. **Text in the canvas.** Words to type, HUD and scores use a pixel bitmap font
   drawn in the canvas (Phaser `BitmapText`), not DOM elements updated every frame.

6. **No garbage per frame.** Pool bullets, enemies, words and particles (create
   once, reuse) and avoid making new objects or arrays inside `update()`. This
   prevents garbage-collection stutters.

7. **Fixed timestep for game logic.** Logic runs in fixed steps (e.g. 60 Hz)
   independent of the display rate, so 144 Hz and 60 Hz screens play the same
   and online 2 player stays in sync. Phaser pauses when the tab is hidden.

8. **Input.** One `keydown` listener feeds the game; no hidden text inputs.

9. **2 player online (when we get there).** Reuse the multiplayer worker's
   Durable Objects; send typed inputs and events, not positions every frame.

10. **Budget.** 60 fps on a low-end laptop, under about 4 ms of script per frame.
    Check with the Chrome Performance panel before shipping each game.

## Adding real thumbnails

Replace the placeholder in `cardHtml()` (`pages/minigames.html`) with a small
WebP or PNG per game (`loading="lazy"`, `image-rendering: pixelated`), stored in
`minigames/thumbs/`.
