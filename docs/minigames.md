# Minigames

The catalog is an SPA page (`pages/minigames.html`, route `/minigames`). It is
static data only: no game code, art or engine loads there.

The hub lists them in this order (the `GAMES` array in `pages/minigames.html`):
Type Fighter, Type Shooter, Type Bomb, Tug of Type, Tile Type.

Each game is an SPA route, so it keeps the site's header, footer, theme,
coins and XP. Its code is not in the main bundle: `ensureRouteScripts` in
`js/router.js` loads a game's scripts only when its route opens, and the page
calls `mount()` / `unmount()` on it.

| Game | Route | Page | Modes |
|------|-------|------|-------|
| Tile Type | `/minigames/tile-type` | `pages/minigames/tile-type.html` | Solo |
| Tug of Type | `/minigames/tug-of-type` | `pages/minigames/tug-of-type.html` | vs bot, 2 player online |
| Type Bomb | `/minigames/type-bomb` | `pages/minigames/type-bomb.html` | vs bot, 2 player online |
| Type Shooter | `/minigames/type-shooter` | `pages/minigames/type-shooter.html` | Solo, 2 player online |
| Type Fighter | `/minigames/type-fighter` | `pages/minigames/type-fighter.html` | vs bot, 2 player online |

Type Shooter, Tug of Type, Type Bomb and Type Fighter use `compact: false` routes: the whole page
scrolls, with the header and footer in the normal flow (no inner scroll box).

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
`20261225_type_shooter_rewards.sql`. For `type-shooter`, XP is capped by play
time like coins, not by the coins (`20261226_type_shooter_match_xp.sql`), since a
2-player loser earns XP without coins. `p_level_id` is `solo`, `bot` or `duel`.
`tug-of-type` is accepted since `20261227_tug_of_type_rewards.sql`, and
`type-bomb` since `20261228_type_bomb_rewards.sql`, both with the same
play-time XP cap.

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

## Type Shooter

Code: `minigames/src/type-shooter/game.js`. Inspired by Smash Hit. The intro has
two round buttons, Solo and 2-player.

### Solo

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
- Triangle: 3-4 letter word, 3 coins and 3 XP. Diamond (always blue, a faceted gem
  that turns in 3D; `buildGem` pre-draws its turn steps per size): 5-6
  letters, 5 coins. Spiky orb: 7+ letters, 8 coins. Every correct letter is
  1 XP and floats a "+1 XP" up from the shape; the coins float up when the
  word is done (popups fade in as they rise, then fade out).
- Every correct letter fires a ball that cracks the glass; the last letter's
  ball shatters it into spinning shards.
- Words: only the home page's English lists. Levels 1-2 use `english`, then
  `english_1k` from level 3, `_2k` from 5, `_5k` from 7, `_10k` from 9. Each
  list is fetched one level band early. A word is drawn from a random unlocked
  list, so the small early list keeps showing up.
- The first letter locks onto the nearest shape with that first letter (shapes
  on screen never share one). Backspace steps back; `\` drops the word you
  are on so you can pick another (a power-up cube, say).
- The rules page (the intro) lists shapes, power-ups, how it works and keys;
  its shapes float and turn as in the game (`drawIntro`, small canvases). Once
  you are in a game or its results, the top-left back link reads "Rules" and
  goes back there; on the rules it goes to Minigames. Leaving an online match
  that way forfeits it (the rival wins).
- Bombs (black and red, glowing, wobbling, a lit fuse): about 7% of shapes
  once the run is going (`BOMB_CHANCE`), with a 4+ letter word. Don't type
  them. Finishing one makes it fly into your cart and blow up: a heart in
  solo, frozen for 3 s in 2-player (`BOMB_FREEZE_MS`; the server refuses your
  keys). No coins or XP for its letters. A bomb nobody finishes fizzles out
  harmlessly. The bot never types bombs.
- Beside "Level N" a bar shows the progress to the next level
  (`KILLS_PER_LEVEL` blasts per level).
- The cart rolls fast from the start. Difficulty comes from spacing: level 1
  has few shapes far apart (`gap`, `maxAlive` in `levelParams`); every 8
  blasts the shapes come closer together, the cart speeds up a little, and
  longer words show up more. Level 1 is mostly triangles.
- 3 hearts. A shape that gets close (`IMPACT_Z`) flies into the cart and
  crashes: shards, the cart blinks red, dips and the field shakes, and a heart
  is lost. The hit knocks the cart back (fast, then slowing; at least 0.25)
  until the nearest shape is 0.72 away, and it waits until the player types. Tab rolls quickly a long way back (at least
  `REWIND_BACK`; the shapes fade out in the distance) and starts again. Esc
  pauses.
- Plain canvas, no Phaser: sprites are rasterised once per size into a cache and
  drawn on a low-resolution canvas scaled up with crisp pixels; words go on a
  full-resolution canvas on top. Shards live in typed arrays.
- `usertypoTypeShooter.peek()` in the console returns a read-only snapshot of
  the run (state, level, lives, shapes, match) for debugging.

### Maps

Code: `minigames/src/type-shooter/maps.js`, loaded by the router with
`game.js` (and removed with it by `destroy()`). Each level from 1 to 10 has its
own pixel-art map; from level 11 each level gets a random one (never the
same as the level before). Solo and 2-player
use the same maps (2-player levels come from how far the carts have rolled).

| Level | Map | Level | Map |
| --- | --- | --- | --- |
| 1 | Meadow at dawn | 6 | Volcano |
| 2 | Desert canyon | 7 | Crystal cave |
| 3 | Snowy pines | 8 | Blossom garden |
| 4 | Neon city | 9 | Jungle ruins |
| 5 | Coral reef | 10 | Space station |

- A map is a sky (or cave ceiling) painted once per size, a floor worked out
  per pixel every frame from the world position under it (so it slides toward
  you as the cannon rolls), props beside the track, and a few particles (snow,
  bubbles, embers...). It is drawn at the game's pixel size, so it stays
  pixelated.
- The map is a backdrop for the whole window: a fixed canvas (`.ts-bg`) behind
  the header, page and footer, lined up with the game field every frame (the
  track's vanishing point is the field's). The header, HUD and field stay where
  they are. Only the game view shows it.
- It is a layer over the site's own background, coloured by the theme: each
  colour is mapped by brightness onto a ramp from `--theme-bg` to
  `--theme-text`, keeping 28% of its own colour. The sky and floor are partly
  see-through and the sky fades out toward the top, so on Abyss a forest is
  black with grey-green trees. Under it the backdrop is the plain theme
  colour, so a background image is hidden while you play and comes back on
  the rules and results screens. A theme change while playing is picked up
  within a second.
- Nothing repeats: floor details and props come from hashes of their world
  position, not from a repeating tile or a fixed list. Each prop slot picks
  its prop, distance from the track, size and facing from its own hash.
- A new level crossfades to the next map in place over 1.4 s. The next level's
  map is built a moment after a level starts, so the change doesn't stall.
- Gates take the map's colour and fade out as they pass overhead.
- Cost: about 1 to 2.5 ms a frame at the window's pixel size (around 470 by
  270); both maps are drawn during a crossfade. A still camera skips the
  floor pass.
- The hub background and the rules page preview (`previews.js`) don't use the
  maps.

### Power-ups

- Green cubes come now and then (solo: every 15-28 s of play while you hold
  none). They move toward the cart faster than the shapes (`CUBE_SPEED`); a
  cube that gets through just vanishes. Type its word to grab a random
  power-up; you hold one at a time and use it with Enter. It is lost when the
  run or match ends.
- 2x coins (15 s), 2x XP (15 s), Freeze rival (3 s, 2-player only: their keys
  are refused and their cart turns icy), Unlimited ammo (5 s: the cannon types
  the nearest shapes by itself, one ball every 55 ms; these keys don't count
  for WPM).
- In a match, 2x coins pays the extra as bonus coins: they go to your wallet
  but not toward the goal. Cubes come only while at least one player has a
  free slot, so the other player can still get one; a player holding a
  power-up can't type a cube.
- The strip in the field's top-left shows what you hold, what is running and
  whether the rival holds one.

### 2-player (shared field race)

- The 2-player box: pick a coin goal on the slider (stops at 50/100/200/300), then find a random
  player, play a bot, join an open match (listed with its goal) or invite an
  online friend. While a random search or an invite is pending, the duel
  pending pill sits in the bottom-right corner and a solo run starts so the
  wait is not boring; when the match is found the solo run is settled and the
  match starts.
- Both carts roll side by side through the same shapes (twice as dense as
  solo, `gapFor`), at a speed set by time since the start (`camAt`), so both
  players see the same field. No hearts: a shape nobody finishes bumps off.
- Finishing a word blasts the shape: its coins go to whoever finished it.
  Every accepted letter is 1 XP for whoever typed it. First to the goal wins;
  after 5 minutes, more coins wins.
- Sabotage: the first to type on a shape leads it. If the other player gets
  strictly ahead on it, they take the lead and the old leader is shut out of
  that word: each further ball they fire meets a ball from the leader's cart
  halfway and both burst. Backspace lets go of a word (your letters on it
  stay); a letter for another word moves you on. The rival's progress shows as
  an orange underline under the word.
- Only your own blasts play the shatter sound; the rival's shatter silently.
- Rematch (Enter on the results): against the bot it starts at once with the
  same goal. Online it starts when both players press it (the other sees
  "<name> wants a rematch"); leaving the results tells the other there will be
  no rematch. "New match" opens the 2-player box.
- Online: the multiplayer worker builds the field and referees every letter
  (`workers/multiplayer/src/shooter.ts`, `shooter:*` events in `hub.ts`; see
  docs/workers/multiplayer.md). Bot matches run the same rules in the page
  (`refKey`). The bot types at about your own speed (a rolling WPM from your
  runs, x0.72-1.24), makes small pauses, sometimes goes for your word, so it
  wins some and loses some. Keep `shooter.ts` and the game's copies of
  `camAt`/`gapFor`/the referee in step.

## Tug of Type

Code: `minigames/src/tug-of-type/game.js`, loaded and removed like Type
Shooter's (`destroy()`). 2-player only: against a bot or a real player.

- Two pixel characters (yours always on the left, in the theme colour; the
  rival in orange) stand on a plain ground line holding a rope. The rope runs
  past their hands and drops to a coil behind them; a red flag hangs from its
  middle and white tape marks sit near each hand. The ground is marked in 12
  spaces, 6 per side, with a red middle line.
- A 3-2-1 countdown, then both lean back and heave (lean, shuffling legs). The
  same word shows under both characters, each with that player's progress.
- First to type the word pulls the rope one space their way: everything
  slides one space toward the winner (the winner yanks back, the other
  stumbles). The won word stays up for half a second (`NEXT_MS`), then the
  next word shows; keys in that pause are ignored, and the server refuses
  letters for the new word until then (`early`). While a word is typed the rope
  already creeps toward whoever is ahead on it, a small step per letter.
- Typing is the home page's: `.char` spans, `#caret` (your caret style and
  smoothness, from settings.js) and the rival's ghost caret `#bot-caret` as
  on the duel page. A wrong letter shows red and must be backspaced (Ctrl+
  Backspace or Tab clears the word; the line under the field says so). Key sounds are the site's sound pack
  (`playKeystrokeSound` / `playErrorSound`).
- Pull the rival onto the middle line (6 net pulls) to win; they topple
  over it face down and let go of the rope. After 3 minutes
  the side the rope is on wins; dead even is a draw.
- Words: the home page's `english` list, 3-9 letters.
- Rewards: 1 XP per correct letter, 2 coins per word won, 20 for the match.
- Bot: keeps pace with your speed in this match (letters a second from when
  each word shows, so your start-up time counts), times a per-match factor
  0.88-1.14, a bit faster when it is behind on the rope and slower when
  ahead, with the odd slip. It wins some and loses some.
- Looking for a random player or waiting on an invite starts a bot match so
  you have something to play; when the real match is found it takes over.
- Online: same 2-player box and lobby as Type Shooter (random player, open
  matches, friends), with `game: 'tug'`. Rematch with Enter (both must press
  it online); leaving a match forfeits it. Letters you type after finishing
  a word, before the server says who won it, carry over to the next word.
- `usertypoTugOfType.peek()` returns a snapshot for debugging.

## Type Bomb

Code: `minigames/src/type-bomb/game.js`, loaded and removed like the others
(`destroy()`). Hot potato with a word, 2-player only: against a bot or a real
player. It reuses Tug of Type's characters (sitting on stools, facing each
other), typing, lobby box, rewards and rematch, and Type Shooter's bomb sprite.

- The bomb waits in the middle. After 3-2-1 it is thrown to the round's first
  holder: random in round 1, then the other player each round.
- Only the holder sees the word, under their character (home-page typing:
  `#caret` from your caret settings, red wrong letters to backspace, Tab
  restarts the word, the site's key sounds). Typing it throws the bomb across
  (`FLIGHT_MS`, 550 ms); the other player then gets the same word. Once both
  have typed it the next word is dealt. Words get longer the longer the round
  lasts: 3-4 letters, then 4-5 from 8 s, 5-6 from 16 s, 6-7 from 24 s, 7-9
  from 32 s. Nobody sees the other player's progress.
- The fuse runs out at a random time 5-45 s after the first throw. Nobody is
  told when. The bomb blinks white-hot for the last second. If it is in the
  air when the fuse runs out, it lands and then goes off. The holder bursts
  with it (every pixel of the character flies off and bounces) and loses the
  round. Best of 3.
- Nobody may hold the bomb longer than 3 s (`HOLD_MS`, from when it lands in
  their hands). It blinks for the last of those seconds, then goes off in
  their hands ("Held it too long"), and they lose the round.
- Rewards: 1 XP per correct letter, 2 coins per word you pass, 20 for the
  match. WPM on the results counts only the time you held the bomb.
- Bot: types at your speed in this match (letters a second from when the bomb
  lands in your hands) times a per-match factor 0.88-1.14, a little faster
  when it is behind on rounds, with the odd slip.
- Bot matches run the server's rules locally (`localRound`, `refKey`,
  `localBoom`). Looking for a rival or waiting on an invite starts one.
- Online: `game: 'bomb'` in the shared lobby; see docs/workers/multiplayer.md.
- `usertypoTypeBomb.peek()` returns a snapshot for debugging (`fuseIn` only
  in bot matches).

Type Shooter, Tug of Type and Type Bomb hide the mouse pointer while you type
(`usertypoTypingCursor`; moving the mouse brings it back) and turn on the
edge scrollbar (`usertypoPageScrollbar`, as on the leaderboards page).

## Type Fighter

A typing fighting game. The fighters and their animation come from "Keyclash"
(React + Phaser, made separately in github.com/karthik2365/gamejam); the rest
is the site's own, built like Tug of Type.

- Code: `minigames/src/type-fighter/game.js` (`window.usertypoTypeFighter`),
  mounted by `pages/minigames/type-fighter.html`. Rules view with a preview,
  then Play a bot / 2-player → fighter picker (the bot gets a random fighter)
  → match (bot) or the shared 2-player box (online). Your pick is saved in
  `localStorage` (`usertypo_mg_type_fighter`).
- Rules (same in `game.js` and `workers/multiplayer/src/fighter.ts`, tested in
  `test/fighter-referee.test.js`): both players type the same word (from
  `lang/english.json`, as on the home page); the first to finish it moves both
  on (250 ms pause). Whoever is ahead in the word attacks: each correct letter
  typed while ahead adds to a charge, and an attack fires every 2nd, then 3rd,
  letter (alternating), and whenever you finish the word first. The attack's
  size is the lead (1, 2, 3+ letters): 2 / 3 / 5 damage, 2 / 4 / 6 XP, 1 / 2 / 3
  coins. Losing the lead or a wrong letter (red, must be backspaced) empties the
  charge. 20 correct letters fill the EX meter; Enter fires EX: 15 damage,
  12 XP, 5 coins, and both players move to a new word after 1.9 s. 100 HP, 60 s
  rounds, best of 3 (at most 5 rounds). Also 1 XP per letter, 5 coins per round
  won, 20 per match. Attack and EX rewards are paid as they happen (session
  wallet, header XP count-up, a "+XP +coins" pop over your fighter); the rest
  when the match ends.
- What you see: one word under the timer, with your caret and the rival's
  (orange); the one ahead is marked AHEAD +n next to their WPM. The attacker
  swings a move of its size (1: jab, double strike, thrust; 2: dash, sweep,
  overhead; 3: launcher, aerial slam, overhead), played 1.3x slower than the
  original (`TEMPO`); the one hit guards and is pushed back further by bigger
  attacks. The HP bar drops when the weapon connects; screen shake, a flash and
  phone vibration grow with the attack (`screenFx`). EX: the attacker lunges
  and connects with a white flash; the rival lies on the ground, gets up, and
  the next word shows.
- Sounds (`sfx` in `game.js`): swing whooshes, guard impacts (bigger with the
  attack), the EX wind-up and boom, the EX-ready chime and falls, all made with
  Web Audio when they play (no audio files, nothing to load). The context starts
  on the click that opens the match. They follow the site's click-sound switch
  and volume, like the other minigames.
- During a fight the page's title row is hidden (Esc leaves the match); the
  site header and footer stay. The fight area fits between them
  (`.tf-field`, 100svh - 24rem) and the scene's camera is zoomed 1.5x (`ZOOM`,
  `FOCUS_Y`) so the fighters show big; the stage background follows.
- The fight scene: `games/type-fighter/src/usertypo-arena.ts` mounts the original
  Phaser scene (`src/Arena.tsx`) on a transparent canvas, without the stage.
  `npm run build:fighter` (root) builds it to `minigames/type-fighter-game/arena.js`
  with its art (committed; Pages has no build step for it). `game.js` imports it
  when the picker opens. `games/` itself is not uploaded.
- The stage is the page background (`.tf-bg`, fixed behind header and footer),
  sized so its floor lines up with the fighters' feet. Each match picks one at
  random (`STAGES` in `game.js`, never the same twice in a row): Sunset Temple,
  Moonlit Harbor, Frostpeak Shrine, Ember Canyon. All are 1672 x 941 with the
  stone court in the lower third; `games/type-fighter/scripts/usertypo-stages.py`
  paints the three new ones.
- The fighters are original pixel art: Kael Ember (bo staff), Mira Tide
  (trident), Brakka Ironhide (war hammer), Vex Nightshade (twin daggers) and
  Sora Thorn (glaive). `games/type-fighter/scripts/usertypo-fighters.py` draws
  them (bodies from a few shapes, posed per frame, shaded and outlined, scaled
  up 5x with hard edges) and writes every image the game and site use: the
  arena's pose sheet, knockdown and `frames.json`, `<fighter>-card.webp`
  (picker), `-portrait.webp`, and `-preview.webp` (seven-pose sheets for
  `minigames/src/previews.js`; it prints the `FT_SHEETS` table to paste there).
  To change a fighter, edit its `ROSTER` entry or poses and run the script.
- Each fighter has its own moves: names and colour (`shared/moves.ts`
  `FIGHTER_STYLES`), reach and strike pose (`shared/male-attacks.ts`), which
  moves each attack size picks (`FIGHTER_TIER_MOVES` in `src/Arena.tsx`, mirrored
  as `FT_FIGHTER_TIERS` in `previews.js`) and a weapon trail and hit effect
  (staff rings and embers, trident prongs and splash, hammer shockwave, dagger
  cross-cuts, glaive crescent and leaves). Fighter ids are also listed in the
  multiplayer worker (`workers/multiplayer/src/fighter.ts`).
- Online: the multiplayer worker's shared lobby with game `fighter`; the room is
  refereed by `fighter.ts` (`fighter:key`, `fighter:miss`, `fighter:ex`; events
  `fighter:prog`, `fighter:ex`, `fighter:ko`, `fighter:reject`). The fighter is
  sent with `shooter:join`.
- The original game's own tests: `npm run test:local --prefix games/type-fighter`
  (7 fail only because they check artwork left out of the copy). Its Colyseus
  server is not used.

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

## Previews and thumbnails

`minigames/src/previews.js` draws a small scene of each game playing by itself:
Tile Type's tiles being typed away, Tug of Type's rope sliding back and forth,
Type Bomb's bomb being passed, Type Shooter's cart smashing glass. The same
scene is the preview on the game's rules page and the thumbnail on its card in
the Minigames hub (`compact: true` zooms it in for the card). The art and
motion are copied from each game's `game.js`: when a game's look changes,
change its scene in `previews.js` too.

- API: `usertypoMinigamePreviews.attach(box, slug, { compact, fps })` fills a
  sized, `position: relative` box with canvases and returns `{ stop() }`.
- Loading: the router loads it before a game's own script on the four game
  routes. The hub loads it itself after its cards are up
  (`usertypoLoadScriptOnce`, in idle time), so it never holds the page back;
  until then, and for games with no scene (Type Fighter), the card shows its
  icon.
- Performance: one animation loop for every preview on the page, running only
  while one is on screen (IntersectionObserver) and the tab is visible. Hub
  cards draw at 30 fps, rules pages at 60. Pixel scenes draw into a
  low-resolution canvas scaled up by CSS; sprites are cached per size and
  theme; sizes come from a ResizeObserver. Each scene costs well under 2 ms a
  frame. With "reduce motion" each preview is a still frame. The theme's
  colours are checked once a second.
- `usertypoMinigamePreviews.timing(true)` starts recording each scene's draw
  time; `timing(false)` returns the times.
