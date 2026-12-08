# Minigames

The catalog is an SPA page (`pages/minigames.html`, route `/minigames`). It is
static data only: no game code, art or engine loads there.

Each game is its own document, outside the SPA:

| Game | Page | URL | Modes |
|------|------|-----|-------|
| Tile Type | `minigames/tile-type.html` | `/minigames/tile-type` | Solo |
| Tug of Type | `minigames/tug-of-type.html` | `/minigames/tug-of-type` | vs bot, 2 player |
| Type Shooter | `minigames/type-shooter.html` | `/minigames/type-shooter` | Solo, 2 player |
| Type Fighter | `minigames/type-fighter.html` | `/minigames/type-fighter` | Solo, 2 player |

Cards are plain links (no `data-spa-link`), so the router ignores them and the
browser does a full page load. Cloudflare Pages serves `/minigames/<slug>` from
`minigames/<slug>.html`; `server.js` has a matching route for local dev.

## Theme on game pages

Game pages never load `settings.js`. Whenever the site applies a theme,
`settings.js` saves a small snapshot to localStorage (`usertypo_mg_theme`):
palette, font and background image. `minigames/shared/theme.js` reads it and
sets the same `--theme-*` CSS variables, loads the font and lays out the
background image, so games float on the user's own background. Uploaded
(data:) backgrounds are not copied; theme.js reads them from `usertypo_settings`.

## Tile Type

Code in `minigames/src/tile-type/`: `songs.js` (melodies), `game.js`, `tile-type.css`.

- Songs are public-domain melodies written out for this game. Add one by
  appending to `songs.js` (format is documented at the top of that file).
- Laps 1-3 give stars, then a 5 s bonus round, then laps 4-6 give crowns.
  Each lap is faster (`LAP_SPEED` in game.js).
- 3 lives. A wrong key or a tile reaching the tape costs one.
- Words come from `/lang/english.json` (the home page's default list).
- Sound is synthesized with Web Audio; there are no audio files.
- Bests are saved per song in localStorage (`usertypo_mg_tile_type`).
- Plain canvas, no engine: it only draws rectangles and letters, so Phaser's
  ~350 KB would buy nothing here. Phaser is still the plan for the shooter and
  fighting games.

## Keeping the games and the site smooth

1. **Isolation.** A game page is a separate document. While it is open, none of
   the site's scripts run (router, chat socket, presence, typing test, 1.9 MB of
   page fragments). When the player goes back, the game's memory is freed and the
   SPA reloads from cache. The site never downloads game code.

2. **Engine: Phaser, self-hosted, game pages only.** Phaser gives sprite sheets,
   animation, arcade physics and collisions, WebGL batching (canvas fallback),
   scenes, a loader with progress and pooled groups. It is about 1 MB minified
   (roughly 350 KB gzipped), so it goes in `minigames/vendor/` with a `?v=` and
   is cached for a year by the existing `/*.js` immutable rule. All four games
   share that one cached file. The SPA never references it.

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
