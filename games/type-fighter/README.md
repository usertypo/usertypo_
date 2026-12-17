# Keyclash — Type to Fight

> **usertypo_:** the fighters described below (and their imported artwork) were
> replaced with original pixel-art fighters: Kael Ember, Mira Tide, Brakka
> Ironhide, Vex Nightshade and Sora Thorn. See `ASSETS.md`. Notes below that
> name the old roster, stances or EX images are history.


A complete browser typing fighter using React, TypeScript, Vite, Phaser, and a Node.js/Colyseus multiplayer server. Uses five male characters from your Desktop Pixel Characters folder. No database or account is required.

The product idea and agreed gameplay direction are recorded in [GAME_IDEA.md](GAME_IDEA.md).

## Latest changes — 12 December 2026

- The roster contains five male fighters: Kurapika, Scythe Warrior, Gaban, Chainsaw Fighter, and Spiked Club Fighter. Removed fighters no longer appear in selection or delivered assets; old saved selections fall back safely to Gaban.
- All five supplied default fighting stances face the opponent and share the arena floor. Fighters return to these stances between moves and after recovery.
- Gaban's two new EX images play as a red axe arc followed by a crossing slash. At full charge, **Enter** immediately interrupts the current action and starts a protected **1.3-second EX**. The opponent cannot attack or counter with EX until it finishes. Normal combat then resumes.
- Health and EX bars are larger. The supplied Sunset Temple map opens after fighter selection, the VS screen, and the 3–2–1 countdown. The match has no bottom control strip; **Escape** returns to selection.
- Repeated heavy hits cannot continually restart knockdown recovery. Overdue motions recover instead of leaving a fighter stuck. Canvas resizing and typing focus recover across fullscreen changes.
- All **32 unchanged source PNGs** for the five male fighters are included, with a hash manifest. This includes left/right running poses and Gaban's EX images. Separate running PNGs are archived for future use; current approach animations use the action sheets.
- A local-only test command covers gameplay, assets, and EX interruption/protection/recovery. Multiplayer verification is separate.

## Play locally

Requires Node.js 22.14 or newer.

```sh
npm ci
npm run dev
```

Open http://localhost:5173. The web app runs on port 5173 and the arena server on port 2567. Practice runs entirely in the browser. Friend battles require the arena server.

For just the frontend and local practice, without starting the multiplayer server:

```sh
npm run dev:web
```

For a production build served together with the multiplayer server:

```sh
npm run build
npm start
```

Open http://localhost:2567. This single origin serves both the website and WebSockets.

## Play with friends

Select **Challenge a friend**, create a room, and copy the invitation. Your friend selects a fighter and joins using the invitation or room code. Both players press **Ready to fight**. Rematches require both players to request them.

Outside your local network, use a publicly hosted Node server or a temporary tunnel to port 2567. The temporary link prepared during this build depends on the running server and tunnel on this computer; it is not permanent hosting. Localhost links only work on this computer.

On the same Wi-Fi, run the production build with `npm start` and share `http://YOUR-MAC-IP:2567`. Both players must use that address; a room code alone does not make a localhost server reachable. The `Start Keyclash.command` launcher installs dependencies if needed, builds, and starts this server.

For separate frontend hosting, set `VITE_GAME_SERVER_URL` to the public HTTPS arena URL before `npm run build`. Add the frontend origin to the server's `ALLOWED_ORIGINS`. Set `VITE_PUBLIC_GAME_URL` to a publicly accessible game URL when the main frontend is private, so friend invitations point to the accessible game. When serving the production app from the arena itself, leave `VITE_GAME_SERVER_URL` unset to use the current origin.

## Gameplay

- Type Fighter opens a title menu with online play, versus-computer setup, controls, sound/difficulty options, local profile, and battle history. Arrow keys or W/S select an item; Enter confirms and Escape returns. Existing fonts are preserved. Room invitations bypass the title menu and open friend setup directly.
- The homepage lists Tile Type, Tug of Type, Type Bomb, Type Shooter, and Type Fighter. All five open their corresponding games. Type Fighter opens at `/#/type-fighter`; invite URLs with a room code open it directly. Its bundle loads only after entering Type Fighter.
- The first screen shows the full character roster and practice/friend setup. Starting a match opens a full-viewport arena and requests browser full screen where supported. The arena keeps its proportions without a bottom control strip. Escape returns to character selection (the browser may consume the first Escape to exit full screen); the result screen also has a Character selection button. Sound is set from the title menu. The canvas stays preloaded between screens and refits when the arena size changes. Typing works even after focus moves to the surrounding letterbox.
- Best of three, 100 health, 60-second rounds.
- Each new match and rematch opens with a full-viewport VS intro showing the selected fighters, names, and Sunset Temple stage. It follows the existing first-round countdown, including online matches, then hands keyboard focus to the active word. The intro uses a fixed 16:9 composition with full portraits, character colors, an inward slide and VS reveal, based on observation of [One Piexel](https://www.one-piexel.gg/?lang=en) and its publicly served rendering modules.
- Every round shuffles more than 400 unique words without replacement, including the opening word.
- Quick actions use a visible wind-up, weapon extension, and recovery. Incoming letters receive immediate visual feedback and feed one latest pending action. Fast typing can cancel recovery after the complete strike (including multi-hit swings) and a brief contact hold; it never cuts the strike itself. Pending typing older than 180 ms expires rather than replaying after typing stops. Finishers and knockdown reactions retain their full animations.
- Every correct letter moves your fighter; press Space to display the next word. A completed word stays visible until Space; Space also skips an unfinished word and resets the clean streak. Backspace corrects errors, but accepted letters cannot be deleted and counted again. Paste is disabled.
- The server compares each player's WPM over the most recent five seconds, with a one-second minimum at the start of a round. A correct letter deals damage only when its typist has the higher current WPM. Ties do not deal damage. Idle pace decays, so momentum can change hands.
- A jab deals one damage. Every sixth clean letter becomes a two-damage thrust; the twelfth a sweep, the sixteenth an overhead, and the twenty-fourth a three-damage launcher. A typo resets the clean-letter streak.
- A Tekken-inspired EX bar sits under each health bar. Forty correct letters fill it; press **Enter** (or tap the ready button) for an immediate six-damage special. EX interrupts pending attacks and protects its user for the 1.3-second animation: the opponent cannot attack or counter with EX, and regular attacks cannot queue on either side. Typing and charge still count during the animation. Gaban plays both supplied EX axe-slash poses in order. Normal combat resumes when EX ends. EX does not require a WPM lead or change your current word; it consumes the full charge once and resets each round. Practice bots use the same rules.
- The active word floats over your fighter and follows their motion. Only the word is shown, with correct and incorrect letters colored; tap the word or arena to focus typing.
- Fighters have identical combat statistics. Every original pose is used: idle, weapon strike, overhead wind-up, low sweep, aerial attack, and guard reaction.
- Male fighters use the supplied `fighting pose.png` artwork as their default fighting stance, facing the opponent at the existing arena scale and returning to it between actions. Reimport it with `/usr/local/bin/python3 scripts/import-standing-poses.py`.
- Grounded poses use visible foot/body contact points on a shared floor plane. Idle and victory stances stay planted; only attack lifts and knockback leave the ground. `scripts/align-ground.py` recalibrates origins without changing artwork.
- Five fighters are available: Kurapika, Scythe Warrior, Gaban, Chainsaw Fighter, and Spiked Club Fighter. All have supplied portraits, six action poses, and a knockdown pose. Practice opponents cycle through the complete roster.
- Regular attack animations cycle in order: quick strike, thrust, sweep, overhead, and rising attack, then repeat. Kurapika, Scythe Warrior, Gaban, Chainsaw Fighter, and Spiked Club Fighter add dash strike, double strike, and aerial slam before repeating. The extra animations combine the supplied poses without changing the artwork. Each fighter has an independent cycle that resets each round or when fighters change; coalesced typing does not skip actions. Charged finishers remain separate, and clean-letter milestones still determine authoritative damage and hit reactions. Move names, weapon trails, and impact sounds remain specific to each fighter. Kurapika uses chain links; the other fighters retain their weapon-specific trails.
- Male fighters use weapon-specific anticipation, contact hold, and recovery. Action-sheet running poses serve as approaches; chains, axes, scythes, saws, and clubs extend into range before contact effects. Regular attacks stay grounded apart from the 24-pixel short-hop cleave. Gaban's EX uses the supplied airborne artwork with controlled lifts. Regular hit reactions wait for the weapon's active frame; authoritative health is calculated separately.
- The four featured fighters in this iteration have distinct per-letter actions: Scythe Warrior sweeps a crescent, Gaban alternates red and green axe flashes, Chainsaw Fighter revs with a sawtooth spark, and Spiked Club Fighter pulses a spiked impact. Their original PNGs are preserved in `original-assets/fighters/`; lossless WebP textures preserve the supplied pixels and transparency.
- The Move lab lets you preview any attack or the new knockdown action, or play all actions in sequence without affecting health. Starting a match or switching fighters cancels old preview motions.
- Sweeps, launchers, and finishers use each fighter's supplied knockdown artwork. Other hits trigger guard reactions. Repeated knockdowns cannot restart an existing get-up timer indefinitely. Regular simultaneous attacks can trade; EX interrupts attacks and holds the opponent in a hit reaction until protection ends. Round endings keep the defeated fighter grounded.
- Attacks resolved within the same 50 ms combat window can trade. Double knockouts or equal health at timeout draw the round, which is replayed.
- Getting hit never blocks typing. The bot uses the same rules and has an adjustable target typing speed.

## Multiplayer and latency

The browser animates every correct local letter immediately. Colyseus validates ordered input edits, calculates rolling WPM and damage, and confirms hits to both players. Browser-reported damage, health, timestamps, and WPM are never accepted as authority.

Match state is published at most every 100 ms when changed; confirmed combat events are sent promptly. Both players use the server's word sequence and clock. Inputs carry a round ID, sequence number, and connection epoch. Duplicate inputs cannot cause duplicate hits. Reconnection changes the epoch so stale input cannot create offline attacks.

Connections have a ten-second recovery window; the fight continues during disconnection. Refreshing a tab can restore its seat using a session-scoped reconnect token. Leaving intentionally forfeits an active match. A server restart interrupts in-memory matches.

This is casual play. Browser code cannot prove that a physical human typed an input; do not introduce competitive rewards without additional abuse detection. Actual network delay remains, especially at round deadlines, which use server receive time.

## Local data

Player name, selected fighter, sound setting, and the last 100 completed match results are stored in this browser's localStorage under `keyclash:*`. Battle history is specific to this browser and origin. Clearing browser storage removes it.

The arena server also saves its last 1,000 completed online match snapshots to `data/matches.json`, using atomic file replacement and match ID deduplication. `DATA_DIRECTORY` can select a persistent directory. No public endpoint exposes the result file. Practice results stay in the browser.

No Supabase connection, database, or credentials are required.

## Five male character collections

All source artwork is included in `original-assets/fighters/`; playing a clone does not require the Desktop folder. [male-characters.json](original-assets/fighters/male-characters.json) maps every original filename to its repository copy, byte size, SHA-256 hash, and runtime/archive use.

| Fighter | ID | Source PNGs |
| --- | --- | ---: |
| Kurapika | `kurapika` | 6 |
| Scythe Warrior | `scythe-warrior` | 6 |
| Gaban | `gaban` | 8 |
| Chainsaw Fighter | `chainsaw-fighter` | 6 |
| Spiked Club Fighter | `spiked-club-fighter` | 6 |

Each collection contains a portrait, six-pose action sheet, knockdown, default stance, and separate left/right running images. Gaban additionally has two EX images. Lossless WebP delivery textures and frame metadata live in `public/assets/fighters/`. Separate running images are source assets and do not add unused game downloads.

To refresh the original collections from another location:

```sh
python3 scripts/archive-male-characters.py "/path/to/Pixel Characters"
```

Texture import scripts require Pillow and `cwebp` and preserve artwork pixels. See [ASSETS.md](ASSETS.md) for provenance and import details.

## Verification

```sh
npm run test:local
npm run build
```

The local suite covers combat/input rules, practice bots and rematches, attack pacing, EX interruption/protection expiry, roster migration, stance geometry, both Gaban EX actions, imported games, and hashes of all 32 male source images. The build command also type-checks the project and builds the browser and Node bundles.

`npm test` additionally starts temporary servers for multiplayer integration tests. Those tests were not run for this local gameplay update.

For manual latency checks, run the development server with `SIMULATED_LATENCY_MS=200`. This option is ignored in production. Browser QA should include practice, both sides of a friend match, refresh recovery, mobile layout, local history, and audio controls.

## Deploy the Node server

The included Dockerfile serves the website and game from port 2567. Mount `/app/data` to preserve online match records. Set `ALLOWED_ORIGINS` to your frontend's exact HTTPS origin(s), separated by commas. Put HTTPS/WSS in front of the service and keep one Node process initially; in-memory rooms cannot be distributed across unrelated autoscaled instances without Colyseus's shared presence/driver setup.

The separate Sites publication serves the frontend; its live multiplayer capability depends on the configured Node server remaining reachable. Practice remains usable without it.

## Imported minigames

Tile Type, Tug of Type, Type Bomb, and Type Shooter are available from the homepage
or directly at `/#/tile-type`, `/#/tug-of-type`, `/#/type-bomb`, and
`/#/type-shooter`. Their original game scripts are unchanged
copies from `usertypo/usertypo_`, branch `dev`, pinned to commit
`f4bf86b436689f0bf7968d28b53f2c49f3dcbef7`.

Tile Type supports solo with the original song list. Tug of Type and Type Bomb
support local bot matches. Type Shooter supports local solo and bot matches.
The original shared renderer animates all four homepage previews, with the
catalog's staggered fade-in and hover lift; the established fonts are unchanged.
The upstream online/auth/reward services are not configured here;
the existing Type Fighter multiplayer server remains separate and unchanged.

The games run in isolated frames, so their global keyboard listeners, canvas
rendering, and styles cannot affect Type Fighter. `src/ImportedGame.tsx` connects
their back links to the homepage; `public/vendor/usertypo/host.js` mounts their
original APIs. Game rules and drawing code were not rewritten.

The imported source is licensed under **AGPLv3**. Its license, attribution,
exact-source manifest, and downloadable corresponding source are provided under
`public/vendor/usertypo/`. Retain these when distributing or hosting the games.
After editing the imported host/integration, regenerate the source download with
`python3 scripts/package-usertypo-source.py` before building.

## Source layout

`shared/game.ts`: combat rules used by the bot and server. `shared/ex.ts`: EX protection/animation duration. `server/index.ts`: private rooms and local result persistence. `src/client.ts`: local/online transport and recovery. `src/Arena.tsx`: Phaser stage and fighter animation. `src/App.tsx`: typing, lobby, profile, history, and HUD. `public/assets/fighters/`: lossless WebP delivery copies and frame metadata. `original-assets/fighters/`: unchanged original PNG copies and the male collection manifest.
