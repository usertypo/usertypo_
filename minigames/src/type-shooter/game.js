/**
 * Type Shooter (solo), in the spirit of Smash Hit: a cannon on a wheeled cart
 * rolls forward through a corridor of gates toward glass shapes that float,
 * spin and wait at three heights (ground, middle, top). Each shape carries a
 * word. Every correct letter fires a ball that cracks the glass; the last
 * letter shatters it. Rolling past a shape costs a heart.
 *
 *   triangle  3-4 letters  3 coins
 *   diamond   5-6 letters  5 coins
 *   spiky orb 7+ letters   8 coins
 *
 * Loading: the router loads this file only on /minigames/type-shooter
 * (ensureRouteScripts). The page fragment is an empty <main>; this file brings
 * its own CSS and markup. destroy() (called by the page cleanup when you leave)
 * removes the CSS, markup, audio, caches, word lists, the global and the
 * <script> tag itself, so nothing of the game stays behind; loadScriptOnce in
 * js/router.js loads it again on the next visit.
 *
 * World: each shape has a fixed depth `wz`; the camera (the cannon) sits at
 * `cam` and moves forward, so a shape's distance is z = wz - cam (1 = far
 * end, 0 = the cannon). After a lost heart the cart rolls back until the
 * nearest shape is well away and waits for typing; Tab rolls all the way back
 * and starts again.
 *
 * Words: the home page's English lists only. Level 1 uses `english`; later
 * levels add english_1k, _2k, _5k and _10k (each fetched shortly before it is
 * needed).
 *
 * Rendering: everything but the words is drawn on a low-resolution canvas
 * scaled up with crisp pixels; words go on a full-resolution canvas on top.
 * Sprites are rasterised once per size and cached. One rAF loop.
 *
 * Maps: each level from 1 to 10 has its own pixel-art scene (maps.js, loaded
 * with this file): sky, a floor that slides toward you as the cart rolls, and
 * props beside the track. A new level crossfades to the next map in place.
 * The map is drawn on its own canvas (.ts-bg), fixed behind the whole page
 * (header and footer included) and over the site background, at the field's
 * pixel size and lined up with the field each frame. Only the game view shows it.
 */
(function () {
    'use strict';

    if (window.usertypoTypeShooter) return;

    var GAME_ID = 'type-shooter';
    var SCRIPT_MATCH = 'type-shooter/game.js';
    var MAPS_MATCH = 'type-shooter/maps.js';
    var STORE_KEY = 'usertypo_mg_type_shooter';
    var LIVES = 3;
    var KINDS = ['tri', 'dia', 'orb'];
    // Each blast pays its coins and the same amount of XP.
    var KIND = {
        tri: { coins: 3, min: 3, max: 4, label: 'Triangle' },
        dia: { coins: 5, min: 5, max: 6, label: 'Diamond' },
        orb: { coins: 8, min: 7, max: 14, label: 'Spiky orb' },
    };
    var KILLS_PER_LEVEL = 8;
    // Bombs: never type them. Finish one and it flies into your cart.
    var BOMB_CHANCE = 0.07;
    var BOMB_FREEZE_MS = 3000;     // 2-player: the cart that set it off is frozen this long
    var ROWS = 3;
    var DEPTH = 4;          // perspective: a shape at the cannon is 5x its size at the far end
    var NEAR_SIZE = 0.17;   // shape height at the cannon, as a share of the field height
    var VIEW_FAR = 1;
    var FADE_FAR = 1.18;    // shapes fade in between FADE_FAR and VIEW_FAR
    var NEUTRAL_Z = 0.72;
    var IMPACT_Z = 0.06;    // this close, a shape stops waiting and flies into the cart
    var IMPACT_MS = 340;    // its flight into the cart
    var HURT_MS = 650;      // the cart blinks red after a hit
    var RESET_MS = 700;     // the crash pushes the cart back this long
    var REWIND_MS = 560;
    var REWIND_BACK = 1.6;  // Tab rolls back at least this far (world units)
    var GEM_FACETS = 8;     // the diamond is a faceted gem that turns in 3D
    var GEM_FRAMES = 12;    // pre-drawn turn steps per facet (the turn repeats every facet)
    var FADE_IN_MS = 300;
    var SHOT_MS = 150;
    var PARTICLES = 500;
    var GROUND_STEP = 0.1;
    var GATE_STEP = 0.6;
    var TREAD_SPEED = 140;  // tyre tread pixels per world unit rolled
    var LISTS = [
        { file: 'english', from: 1 },
        { file: 'english_1k', from: 3 },
        { file: 'english_2k', from: 5 },
        { file: 'english_5k', from: 7 },
        { file: 'english_10k', from: 9 },
    ];
    var FALLBACK_WORDS = ['cat', 'sun', 'tree', 'blue', 'light', 'stone', 'garden', 'planet', 'rocket',
        'thunder', 'mountain', 'keyboard', 'shadow', 'river', 'dream', 'quick', 'brave', 'castle', 'silver'];

    function levelParams(level) {
        var l = level - 1;
        // The cart rolls fast from the start; difficulty comes from how close
        // together the shapes are, which starts sparse and tightens per level.
        return {
            travel: Math.max(2.8, 5.2 * Math.pow(0.93, l)), // s to roll from the far end to a shape
            gap: Math.max(0.16, 0.62 * Math.pow(0.86, l)),  // world units between shapes
            maxAlive: Math.min(9, 2 + l),
            mix: l === 0 ? [0.75, 0.25, 0] : l === 1 ? [0.6, 0.3, 0.1] : l < 5 ? [0.45, 0.35, 0.2] : [0.35, 0.38, 0.27],
        };
    }

    // ── 2-player: a shared field, first to the coin goal wins ──
    // Keep these in step with workers/multiplayer/src/shooter.ts, which builds
    // the field and referees online matches. Bot matches run the same rules here.
    var GOALS = [50, 100, 200, 300];
    var MATCH_CAP_MS = 5 * 60000;
    var LEVEL_SPAN = 4;             // world units per level in a match
    var OPP_RGB = [255, 138, 61];   // the rival's cart, balls and underline
    var BOT_NAMES = ['TypeBot', 'KeyClaw', 'NeonType', 'SwiftKeys', 'PixelPace'];
    // Power-up cubes: green, faster than the shapes; type the word to grab one,
    // Enter to use it. One held at a time. Same indexes on the server.
    var CUBE_BASE = 100000;         // cube ids start here (shape ids are below)
    var CUBE_SPEED = 0.42;          // world units per second toward the cart
    var POWERS = [
        { name: '2x coins', ms: 15000 },
        { name: '2x XP', ms: 15000 },
        { name: 'Freeze rival', ms: 3000 },
        { name: 'Unlimited ammo', ms: 5000 },
    ];
    var SOLO_POWERS = [0, 1, 3];    // no rival to freeze in solo
    var AUTO_MS = 55;               // unlimited ammo: one ball this often
    function travelFor(lv) { return Math.max(2.8, 5.2 * Math.pow(0.93, lv - 1)); }
    function gapFor(lv) { return Math.max(0.08, 0.31 * Math.pow(0.86, lv - 1)); } // half the solo gap
    // How far both carts have rolled `ms` after the start: one speed per level.
    function camAt(ms) {
        var t = Math.max(0, ms) / 1000, c = 0;
        for (var lv = 1; lv < 200; lv++) {
            var span = LEVEL_SPAN * travelFor(lv);
            if (t <= span) return c + t / travelFor(lv);
            t -= span;
            c += LEVEL_SPAN;
        }
        return c;
    }

    // ── Page CSS and markup (injected on mount, removed on destroy) ──
    var CSS = `
.ts-page {
    position: relative; flex: 1 0 auto; display: flex; flex-direction: column;
    width: 100%; max-width: 96rem; margin: 0 auto; padding: 1rem 3rem 1.5rem; user-select: none;
}
.ts-bg { position: fixed; inset: 0; width: 100%; height: 100%; z-index: 0; pointer-events: none;
    image-rendering: pixelated; image-rendering: crisp-edges; background: var(--theme-bg, #000); }
.ts-bg[hidden] { display: none; }
.ts-page > .ts-top, .ts-page > .ts-view { position: relative; z-index: 1; }
.ts-top { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 1rem; padding: 0.2rem 0 0.8rem; }
.ts-title { display: flex; flex-direction: column; gap: 0.15rem; }
.ts-back { display: inline-flex; align-items: center; gap: 0.25rem; font-size: 0.72rem; font-weight: 600;
    color: var(--theme-text-muted, #94a3b8); transition: color 0.2s ease; }
.ts-back:hover, .ts-back:focus-visible { color: var(--theme-primary, #fff); outline: none; }
.ts-back .material-symbols-outlined { font-size: 0.95rem; }
.ts-title h1 { margin: 0; font-size: 1.3rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.ts-hud-mid { text-align: center; }
.ts-score { font-size: 2.1rem; font-weight: 800; line-height: 1; color: var(--theme-primary, #fff); font-variant-numeric: tabular-nums; }
.ts-level { font-size: 0.62rem; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase;
    color: var(--theme-text-muted, #94a3b8); }
.ts-level-row { display: flex; align-items: center; justify-content: center; gap: 0.55rem; margin-top: 0.3rem; }
.ts-lvbar { position: relative; width: 4.5rem; height: 0.3rem; overflow: hidden; border-radius: 9999px;
    background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.12); }
.ts-lvbar[hidden] { display: none; }
.ts-lvbar i { position: absolute; left: 0; top: 0; bottom: 0; width: 0; border-radius: inherit; background: var(--theme-primary, #fff);
    transition: width 0.35s cubic-bezier(0.22, 1, 0.36, 1); }
.ts-hud-right { display: flex; align-items: center; justify-content: flex-end; gap: 1rem; }
.ts-lives { display: flex; gap: 3px; }
.ts-lives img { display: block; image-rendering: pixelated; }
.ts-lives img.is-lost { opacity: 0.2; }
.ts-coins { display: inline-flex; align-items: center; gap: 0.3rem; font-size: 0.85rem; font-weight: 700;
    color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums; }
.ts-hud-right[hidden], .ts-hud-mid[hidden] { visibility: hidden; }
.ts-xp { display: inline-flex; align-items: center; gap: 0.3rem; font-size: 0.85rem; font-weight: 700;
    color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums; }
.ts-xp-tag { font-size: 0.62rem; font-weight: 800; letter-spacing: 0.06em; color: var(--theme-primary, #fff); }
.ts-pops { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
/* Popups fade in while they rise, in one smooth move, then fade out. */
.ts-pop { position: absolute; display: inline-flex; align-items: center; gap: 0.25rem; white-space: nowrap; pointer-events: none;
    font-size: 1.05rem; font-weight: 800; font-variant-numeric: tabular-nums; color: var(--theme-fg-strong, #fff);
    text-shadow: 0 2px 6px rgba(0, 0, 0, 0.6); transform: translate(-50%, -50%); opacity: 0; will-change: transform, opacity;
    --rise: 2.8rem; animation: tsRise 1.1s cubic-bezier(0.25, 0.7, 0.35, 1) both, tsFadeUp 1.1s linear both; }
.ts-pop small { font-size: 0.62rem; font-weight: 800; color: rgb(46, 204, 113); }
.ts-pop.is-xp { --rise: 1.9rem; font-size: 0.78rem; color: var(--theme-primary, #fff); animation-duration: 0.85s, 0.85s; }
.ts-pop.is-xp b { font-size: 0.56rem; letter-spacing: 0.06em; }
.ts-pop.is-opp { color: rgb(255, 138, 61); }
.ts-pop.is-power { font-size: 0.9rem; color: rgb(46, 204, 113); }
@keyframes tsRise { from { transform: translate(-50%, -50%); } to { transform: translate(-50%, calc(-50% - var(--rise))); } }
@keyframes tsFadeUp { 0% { opacity: 0; } 18% { opacity: 1; } 60% { opacity: 1; } 100% { opacity: 0; } }
.ts-power { position: absolute; left: 0.7rem; top: 0.6rem; display: flex; flex-direction: column; align-items: flex-start; gap: 0.35rem;
    pointer-events: none; }
.ts-power[hidden] { display: none; }
.ts-pw { display: inline-flex; align-items: center; gap: 0.45rem; padding: 0.3rem 0.75rem; border-radius: 9999px; font-size: 0.72rem;
    font-weight: 800; color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums;
    background: rgba(46, 204, 113, 0.14); border: 1px solid rgba(46, 204, 113, 0.45); }
.ts-pw kbd { padding: 0 0.3rem; font: inherit; font-size: 0.6rem; opacity: 0.8; border: 1px solid rgba(255, 255, 255, 0.25); border-radius: 0.3rem; }
.ts-pw.is-frozen { background: rgba(120, 190, 255, 0.14); border-color: rgba(120, 190, 255, 0.5); }
.ts-pw.is-opp { background: rgba(255, 138, 61, 0.12); border-color: rgba(255, 138, 61, 0.45); }
.ts-cube-ico { display: inline-block; width: 0.6rem; height: 0.6rem; flex-shrink: 0; background: rgb(46, 204, 113); transform: rotate(45deg);
    box-shadow: inset -2px -2px 0 rgba(0, 0, 0, 0.25), inset 2px 2px 0 rgba(255, 255, 255, 0.35); }
.ts-view { flex: 1 0 auto; display: flex; flex-direction: column; }
#ts-game { flex: 0 0 auto; height: clamp(24rem, calc(100svh - 12.5rem), 60rem); }
.ts-view[hidden] { display: none !important; }
.ts-field { position: relative; flex: 1; min-height: 14rem; overflow: hidden; }
.ts-field canvas { position: absolute; left: 0; top: 0; }
.ts-pixels { image-rendering: pixelated; image-rendering: crisp-edges; }
.ts-hint { flex-shrink: 0; height: 1.1rem; line-height: 1.1rem; margin: 0.6rem 0 0; overflow: hidden; white-space: nowrap;
    font-size: 0.75rem; color: var(--theme-text-muted, #94a3b8); text-align: center; }
.ts-hint.is-alert { color: var(--theme-error, #ff4444); font-weight: 700; }
.ts-banner { position: absolute; left: 50%; top: 30%; padding: 0.5rem 1.1rem; font-size: 1.05rem; font-weight: 800; white-space: nowrap;
    color: var(--theme-fg-strong, #fff); border-radius: var(--theme-box-radius, 1.375rem);
    background: var(--theme-menu-bg, rgba(68, 68, 68, 0.4)); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px);
    border: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.2); transform: translate(-50%, -50%);
    pointer-events: none; opacity: 0; }
.ts-banner.is-on { animation: tsBanner 1.4s cubic-bezier(0.22, 1, 0.36, 1) both; }
@keyframes tsBanner {
    0% { opacity: 0; transform: translate(-50%, -30%) scale(0.9); }
    15% { opacity: 1; transform: translate(-50%, -50%) scale(1.04); }
    25% { transform: translate(-50%, -50%) scale(1); }
    80% { opacity: 1; }
    100% { opacity: 0; transform: translate(-50%, -60%); }
}
.ts-intro { align-items: center; gap: 1.5rem; padding: 0.4rem 0 1rem; text-align: center; }
.ts-intro h2 { margin: 0; font-size: 1.9rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.ts-preview { width: min(36rem, 100%); height: 15rem; position: relative; }
.ts-guide { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.4rem 3rem; width: min(62rem, 100%); text-align: left; }
.ts-guide h4 { margin: 0 0 0.7rem; font-size: 0.7rem; font-weight: 800; letter-spacing: 0.12em; text-transform: uppercase;
    color: var(--theme-text-muted, #94a3b8); }
.ts-rules { display: grid; gap: 0.55rem; margin: 0; padding: 0; list-style: none; font-size: 0.98rem; line-height: 1.4;
    color: var(--theme-text, #cbd5e1); }
.ts-rules li { display: flex; align-items: center; gap: 0.9rem; }
.ts-rules b { color: var(--theme-fg-strong, #fff); }
.ts-rules.is-text li { align-items: flex-start; }
.ts-rules.is-text li::before { content: ''; flex-shrink: 0; width: 0.35rem; height: 0.35rem; margin: 0.55rem 0.25rem 0;
    border-radius: 9999px; background: var(--theme-primary, #fff); }
.ts-ico { flex-shrink: 0; width: 3rem; height: 3rem; display: inline-flex; align-items: center; justify-content: center; }
.ts-ico canvas { width: 3rem; height: 3rem; image-rendering: pixelated; image-rendering: crisp-edges; }
.ts-pu { width: 2.5rem; height: 2.5rem; margin: 0 0.25rem; display: inline-flex; align-items: center; justify-content: center; gap: 0.1rem;
    flex-shrink: 0; border-radius: 9999px; font-size: 0.78rem; font-weight: 800; color: rgb(70, 226, 136);
    background: rgba(46, 204, 113, 0.14); border: 1px solid rgba(46, 204, 113, 0.45); }
.ts-pu .material-symbols-outlined { font-size: 1.25rem; }
.ts-keys { display: grid; grid-template-columns: auto 1fr; gap: 0.5rem 0.9rem; align-items: center; font-size: 0.95rem;
    color: var(--theme-text, #cbd5e1); }
.ts-keys kbd { justify-self: start; min-width: 1.9rem; padding: 0.15rem 0.55rem; text-align: center; font: inherit; font-size: 0.8rem;
    font-weight: 700; color: var(--theme-fg-strong, #fff); border-radius: 0.45rem;
    background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.05); border: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.22); }
@media (max-width: 860px) { .ts-guide { grid-template-columns: minmax(0, 1fr); } }
.ts-modes { display: flex; justify-content: center; gap: 3.4rem; margin: 0.2rem 0 0.6rem; }
.ts-mode { display: flex; flex-direction: column; align-items: center; gap: 0.65rem; padding: 0; border: 0; background: none;
    font: inherit; color: inherit; cursor: pointer; outline: none; }
.ts-mode-btn { width: 4.75rem; height: 4.75rem; display: inline-flex; align-items: center; justify-content: center;
    border-radius: 9999px !important; color: #7c8591; transform: scale(1); transform-origin: center;
    transition: transform 0.26s ease, color 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease; }
.ts-mode-btn .material-symbols-outlined { font-size: 2.3rem; line-height: 1; }
.ts-page .ts-mode .ts-mode-btn.glass-panel { border-radius: 9999px !important; }
.ts-mode-label { font-size: 0.92rem; font-weight: 600; letter-spacing: 0.05em; color: #7c8591; transform: scale(1);
    font-family: ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace; transition: transform 0.26s ease, color 0.2s ease; }
.ts-mode:hover .ts-mode-btn, .ts-mode:focus-visible .ts-mode-btn { transform: scale(1.12); color: var(--theme-primary, #fff);
    border-color: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.35) !important;
    box-shadow: 0 0 14px rgba(var(--theme-primary-rgb, 255, 255, 255), 0.25) !important; }
.ts-mode:hover .ts-mode-label, .ts-mode:focus-visible .ts-mode-label { color: var(--theme-primary, #fff); transform: scale(1.12); }
.ts-box-wrap { position: absolute; inset: 0; z-index: 30; display: flex; align-items: center; justify-content: center; padding: 1rem; }
.ts-box-wrap[hidden] { display: none !important; }
@keyframes tsFade { from { opacity: 0; } to { opacity: 1; } }
.ts-box { width: min(31rem, 100%); max-height: 100%; overflow-y: auto; padding: 1.3rem 1.4rem 1.4rem; text-align: left;
    border-radius: var(--theme-box-radius, 1.375rem); background: var(--theme-menu-bg, rgba(34, 34, 34, 0.95));
    backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
    border: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.16); box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
    animation: tsFade 0.22s ease both; }
.ts-box-head { display: flex; align-items: center; justify-content: space-between; gap: 1rem; }
.ts-box-head h3 { margin: 0; font-size: 1.15rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.ts-box-sub { margin: 0.35rem 0 0; font-size: 0.78rem; line-height: 1.45; color: var(--theme-text-muted, #94a3b8); }
.ts-x { display: inline-flex; padding: 0.25rem; border: 0; border-radius: 9999px; background: none; cursor: pointer;
    color: var(--theme-text-muted, #94a3b8); }
.ts-x:hover, .ts-x:focus-visible { outline: none; color: var(--theme-primary, #fff); }
.ts-sec { margin-top: 1.15rem; }
.ts-sec-title { margin-bottom: 0.5rem; font-size: 0.62rem; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase;
    color: var(--theme-text-muted, #94a3b8); }
.ts-goal-now { display: inline-flex; align-items: center; gap: 0.25rem; margin-left: 0.4rem; font-size: 0.8rem; letter-spacing: 0;
    color: var(--theme-fg-strong, #fff); text-transform: none; }
.ts-slider { position: relative; padding: 0.2rem 0 1.5rem; }
.ts-range { -webkit-appearance: none; appearance: none; display: block; width: 100%; height: 1.4rem; margin: 0; background: none; cursor: pointer;
    --p: 0%; outline: none; }
.ts-range::-webkit-slider-runnable-track { height: 0.3rem; border-radius: 9999px;
    background: linear-gradient(to right, var(--theme-primary, #fff) var(--p), rgba(var(--theme-primary-rgb, 255, 255, 255), 0.15) var(--p)); }
.ts-range::-moz-range-track { height: 0.3rem; border-radius: 9999px; background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.15); }
.ts-range::-moz-range-progress { height: 0.3rem; border-radius: 9999px; background: var(--theme-primary, #fff); }
.ts-range::-webkit-slider-thumb { -webkit-appearance: none; width: 1.1rem; height: 1.1rem; margin-top: -0.4rem; border-radius: 9999px;
    background: var(--theme-primary, #fff); border: 3px solid var(--theme-menu-bg, #222); box-shadow: 0 0 0 1px var(--theme-primary, #fff);
    transition: transform 0.15s ease; }
.ts-range::-moz-range-thumb { width: 1.1rem; height: 1.1rem; box-sizing: border-box; border-radius: 9999px; background: var(--theme-primary, #fff);
    border: 3px solid var(--theme-menu-bg, #222); box-shadow: 0 0 0 1px var(--theme-primary, #fff); }
.ts-range:focus-visible::-webkit-slider-thumb, .ts-range:hover::-webkit-slider-thumb { transform: scale(1.15); }
.ts-tick { position: absolute; top: 0.2rem; display: flex; flex-direction: column; align-items: center; gap: 0.45rem; padding: 0;
    border: 0; background: none; cursor: pointer; transform: translateX(-50%); font: inherit; }
.ts-tick i { width: 0.4rem; height: 0.4rem; margin-top: 0.5rem; border-radius: 9999px; pointer-events: none;
    background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.35); }
.ts-tick.is-past i { background: var(--theme-on-primary, #000); }
.ts-tick.is-on i { opacity: 0; }
.ts-tick span { font-size: 0.7rem; font-weight: 700; color: var(--theme-text-muted, #94a3b8); font-variant-numeric: tabular-nums; }
.ts-tick.is-on span { color: var(--theme-fg-strong, #fff); }
.ts-range { position: relative; z-index: 1; }
/* The site styles every range input with !important; this one draws its own track. */
.ts-page input[type="range"].ts-range { background: none !important; background-image: none !important; height: 1.4rem !important; }
.ts-tick { z-index: 2; pointer-events: none; }
.ts-tick span { pointer-events: auto; }
.ts-btn.is-on { color: var(--theme-on-primary, #000); background: var(--theme-primary, #fff); border-color: var(--theme-primary, #fff); }
.ts-btn.is-sm { padding: 0.3rem 0.8rem; font-size: 0.7rem; }
.ts-acts { display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem; }
.ts-acts .ts-btn { padding: 0.65rem 1rem; }
.ts-list { display: grid; gap: 0.3rem; }
.ts-row { display: flex; align-items: center; gap: 0.7rem; padding: 0.45rem 0.55rem 0.45rem 0.75rem; border-radius: 0.85rem;
    background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.035); }
.ts-row-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.85rem; font-weight: 600;
    color: var(--theme-fg-strong, #fff); }
.ts-row-goal { display: inline-flex; align-items: center; gap: 0.25rem; font-size: 0.75rem; font-weight: 700; color: var(--theme-text, #cbd5e1);
    font-variant-numeric: tabular-nums; }
.ts-row small { font-size: 0.68rem; color: var(--theme-text-muted, #94a3b8); }
.ts-dot { width: 0.5rem; height: 0.5rem; flex-shrink: 0; border-radius: 9999px; background: #22c55e; }
.ts-dot.is-away { background: #f59e0b; }
.ts-empty { padding: 0.3rem 0.2rem; font-size: 0.75rem; font-style: italic; color: var(--theme-text-muted, #94a3b8); }
.ts-score .ts-me { color: var(--theme-primary, #fff); }
.ts-score .ts-vs { margin: 0 0.5rem; font-size: 0.8rem; font-weight: 700; color: var(--theme-text-muted, #94a3b8); vertical-align: middle; }
.ts-score .ts-opp { color: rgb(255, 138, 61); }
.ts-lives[hidden] { display: none; }
.ts-pop .ts-pop-opp { font-size: 0.85rem; color: rgb(255, 138, 61); }
.ts-stats-kicker.is-win { color: var(--theme-primary, #fff); }
.ts-stats-kicker.is-draw { color: var(--theme-text-muted, #94a3b8); }
.ts-vsline { display: flex; justify-content: center; align-items: flex-start; gap: 1.6rem; }
.ts-vsline > div { display: flex; flex-direction: column; align-items: center; gap: 0.35rem; min-width: 6rem; }
.ts-vsline b { font-size: 3.6rem; font-weight: 800; line-height: 1; font-variant-numeric: tabular-nums; color: var(--theme-primary, #fff); }
.ts-vsline .is-opp b { color: rgb(255, 138, 61); }
.ts-vsline span { max-width: 10rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.75rem; font-weight: 700;
    color: var(--theme-text-muted, #94a3b8); }
.ts-vsline i { align-self: center; font-style: normal; font-size: 0.9rem; font-weight: 700; color: var(--theme-text-muted, #94a3b8); }
.ts-btn { display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; padding: 0.5rem 1.1rem;
    border-radius: 9999px; font-size: 0.8rem; font-weight: 700; cursor: pointer; white-space: nowrap;
    color: var(--theme-text, #cbd5e1); background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.04);
    border: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.14);
    transition: background 0.2s ease, border-color 0.2s ease, color 0.2s ease, filter 0.2s ease; }
.ts-btn:hover, .ts-btn:focus-visible { outline: none; color: var(--theme-primary, #fff);
    background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.08); border-color: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.35); }
.ts-btn.is-primary { color: var(--theme-on-primary, #000); background: var(--theme-primary, #fff); border-color: var(--theme-primary, #fff); }
.ts-btn.is-primary:hover, .ts-btn.is-primary:focus-visible { color: var(--theme-on-primary, #000); filter: brightness(1.08); }
.ts-btn:disabled { cursor: default; opacity: 0.45; filter: none; }
.ts-btn kbd { font: inherit; font-size: 0.62rem; opacity: 0.7; }
.ts-stats { align-items: center; justify-content: center; padding: 1rem 0; text-align: center; overflow-y: auto;
    animation: tsStatsIn 0.45s cubic-bezier(0.22, 1, 0.36, 1) both; }
@keyframes tsStatsIn { from { opacity: 0; transform: translate3d(0, 0.6rem, 0); } to { opacity: 1; transform: none; } }
.ts-stats-kicker { font-size: 0.7rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--theme-error, #ff4444); }
.ts-stats-sub { margin: 0.3rem 0 0.9rem; font-size: 1.3rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.ts-stats-score { font-size: 4.2rem; font-weight: 800; line-height: 1; color: var(--theme-primary, #fff); font-variant-numeric: tabular-nums; }
.ts-stats-best { min-height: 1.1rem; margin-top: 0.35rem; font-size: 0.75rem; font-weight: 700; color: var(--theme-text-muted, #94a3b8); }
.ts-stats-best.is-new { color: var(--theme-primary, #fff); }
.ts-stats-kills { display: flex; justify-content: center; gap: 1.6rem; margin: 1.1rem 0 0.9rem; }
.ts-stats-kills span { display: inline-flex; align-items: center; gap: 0.45rem; font-size: 1rem; font-weight: 800;
    color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums; }
.ts-stats-kills img { image-rendering: pixelated; }
.ts-stats-rewards { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 0.5rem 1.4rem; min-height: 1.6rem;
    font-size: 1rem; font-weight: 800; color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums; }
.ts-stats-rewards span { display: inline-flex; align-items: center; gap: 0.35rem; }
.ts-stats-rewards small { font-size: 0.72rem; font-weight: 600; color: var(--theme-text-muted, #94a3b8); }
.ts-stats-row { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); width: min(36rem, 100%); margin: 1.6rem 0 0; padding: 1rem 0;
    border-top: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.1); border-bottom: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.1); }
.ts-stat { display: flex; flex-direction: column; align-items: center; gap: 0.2rem; }
.ts-stat + .ts-stat { border-left: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.08); }
.ts-stat b { font-size: 1.4rem; font-weight: 800; color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums; }
.ts-stat span { font-size: 0.6rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--theme-text-muted, #94a3b8); }
.ts-stats-actions { display: flex; justify-content: center; flex-wrap: wrap; gap: 0.6rem; margin-top: 1.6rem; }
.ts-rematch-note { min-height: 1.1rem; margin-top: 0.75rem; font-size: 0.8rem; font-weight: 700; color: var(--theme-text-muted, #94a3b8); }
.ts-rematch-note.is-ask { color: var(--theme-primary, #fff); }
@media (max-width: 700px) {
    .ts-page { padding: 0.6rem 1rem 1rem; }
    .ts-stats-row { grid-template-columns: repeat(3, minmax(0, 1fr)); row-gap: 1rem; }
    .ts-stat:nth-child(4) { border-left: 0; }
}
@media (prefers-reduced-motion: reduce) {
    .ts-banner.is-on { animation-duration: 0.01s; opacity: 1; }
    .ts-stats { animation: none; }
}
`;
    var MARKUP = `
<canvas id="ts-bg" class="ts-bg" aria-hidden="true" hidden></canvas>
<div class="ts-top">
    <div class="ts-title">
        <a href="/minigames" data-spa-link class="ts-back" id="ts-back"><span class="material-symbols-outlined" aria-hidden="true">arrow_back</span><span id="ts-back-label">Minigames</span></a>
        <h1>Type Shooter</h1>
    </div>
    <div id="ts-hud-mid" class="ts-hud-mid" hidden>
        <div id="ts-score" class="ts-score">0</div>
        <div class="ts-level-row">
            <span id="ts-level" class="ts-level">Level 1</span>
            <span id="ts-lvbar" class="ts-lvbar" role="progressbar" aria-label="Progress to the next level" aria-valuemin="0" aria-valuemax="100"><i></i></span>
        </div>
    </div>
    <div id="ts-hud-right" class="ts-hud-right" hidden>
        <span id="ts-coins" class="ts-coins" title="Coins this run"></span>
        <span id="ts-xp" class="ts-xp" title="XP this run"></span>
        <div id="ts-lives" class="ts-lives" aria-label="Lives"></div>
    </div>
</div>
<div id="ts-intro" class="ts-view ts-intro">
    <h2>Smash them before you roll past</h2>
    <div class="ts-modes">
        <button type="button" class="ts-mode" id="ts-solo" title="Solo (Enter)">
            <span class="ts-mode-btn glass-panel"><span class="material-symbols-outlined" aria-hidden="true">person</span></span>
            <span class="ts-mode-label">Solo</span>
        </button>
        <button type="button" class="ts-mode" id="ts-duo" title="2-player">
            <span class="ts-mode-btn glass-panel"><span class="material-symbols-outlined" aria-hidden="true">group</span></span>
            <span class="ts-mode-label">2-player</span>
        </button>
    </div>
    <div class="ts-preview" id="ts-preview"></div>
    <div id="ts-rules" class="ts-guide"></div>
</div>
<div id="ts-game" class="ts-view" hidden>
    <div id="ts-field" class="ts-field">
        <canvas id="ts-pixels" class="ts-pixels" aria-hidden="true"></canvas>
        <canvas id="ts-words" aria-label="Shapes and their words"></canvas>
        <div id="ts-pops" class="ts-pops" aria-hidden="true"></div>
        <div id="ts-power" class="ts-power" hidden aria-live="polite"></div>
        <div id="ts-banner" class="ts-banner" aria-live="polite"></div>
    </div>
    <p id="ts-hint" class="ts-hint" aria-live="polite"></p>
</div>
<div id="ts-stats" class="ts-view ts-stats" hidden aria-live="polite"></div>
<div id="ts-duo-wrap" class="ts-box-wrap" hidden>
    <div class="ts-box" role="dialog" aria-modal="true" aria-labelledby="ts-duo-title">
        <div class="ts-box-head">
            <h3 id="ts-duo-title">2-player</h3>
            <button type="button" class="ts-x" data-act="close" aria-label="Close"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
        </div>
        <p class="ts-box-sub">You both get the same shapes. Finish a word first to take its coins; every letter you type earns XP.
            Get ahead of your rival on a word and their balls bounce off yours.</p>
        <div class="ts-sec">
            <div class="ts-sec-title">Coin goal <span id="ts-goal-now" class="ts-goal-now"></span></div>
            <div id="ts-goals" class="ts-slider"></div>
        </div>
        <div class="ts-sec ts-acts">
            <button type="button" class="ts-btn is-primary" data-act="random">Find a random player</button>
            <button type="button" class="ts-btn" data-act="bot">Play a bot</button>
        </div>
        <div class="ts-sec">
            <div class="ts-sec-title">Open matches</div>
            <div id="ts-open" class="ts-list"></div>
        </div>
        <div class="ts-sec">
            <div class="ts-sec-title">Friends online</div>
            <div id="ts-friends" class="ts-list"></div>
        </div>
    </div>
</div>
`;

    // ── Words: the English lists, unlocked by level ──
    function loadList(i) {
        var L = LISTS[i];
        if (!L.promise) {
            L.promise = fetch('/lang/' + L.file + '.json')
                .then(function (r) { return r.ok ? r.json() : null; })
                .catch(function () { return null; })
                .then(function (data) {
                    var list = Array.isArray(data) ? data : (data && Array.isArray(data.words) ? data.words : []);
                    var b = { tri: [], dia: [], orb: [] };
                    list.forEach(function (w) {
                        if (typeof w !== 'string' || !/^[a-z]+$/.test(w)) return;
                        for (var k = 0; k < KINDS.length; k++) {
                            var d = KIND[KINDS[k]];
                            if (w.length >= d.min && w.length <= d.max) b[KINDS[k]].push(w);
                        }
                    });
                    if (L.promise) L.buckets = b;
                });
        }
        return L.promise;
    }
    function unlockedLists() {
        var n = 0;
        for (var i = 0; i < LISTS.length; i++) if (level >= LISTS[i].from) n = i + 1;
        return n;
    }
    function ensureLists() {
        var n = Math.min(LISTS.length, unlockedLists() + 1);
        for (var i = 0; i < n; i++) loadList(i);
    }

    // ── Colours from the live theme ──
    function parseColor(value, fallback) {
        var v = String(value || '').trim();
        var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v);
        if (m) {
            var h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
            return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
        }
        m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(v);
        if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
        return fallback ? parseColor(fallback) : [255, 255, 255];
    }
    function css(c, a) {
        return a == null ? 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')' : 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
    }
    function mix(a, b, t) {
        return [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)];
    }
    var WHITE = [255, 255, 255];
    var BLACK = [0, 0, 0];
    var T = {};
    var PAL = {};           // palettes: [base, light, dark, highlight] (+ .css)
    function palette(base) {
        var p = [base, mix(base, WHITE, 0.35), mix(base, BLACK, 0.45), mix(base, WHITE, 0.75)];
        p.css = p.map(function (c) { return css(c); });
        return p;
    }
    function readTheme() {
        var cs = getComputedStyle(document.documentElement);
        T.primary = parseColor(cs.getPropertyValue('--theme-primary'), '#ffffff');
        T.error = parseColor(cs.getPropertyValue('--theme-error'), '#ff4444');
        T.text = parseColor(cs.getPropertyValue('--theme-text'), '#cccccc');
        T.strong = parseColor(cs.getPropertyValue('--theme-fg-strong'), '#ffffff');
        T.bg = parseColor(cs.getPropertyValue('--theme-bg'), '#111111');
        PAL.tri = palette(T.primary);
        PAL.dia = palette([64, 140, 255]);          // always blue
        PAL.orb = palette(T.error);
        PAL.cannon = palette(mix(T.primary, T.text, 0.35));
        PAL.hurt = palette(T.error);
        PAL.opp = palette(OPP_RGB);
        PAL.cube = palette([46, 204, 113]);
        PAL.bomb = palette([235, 45, 40]);
        T.bombCss = css([255, 72, 60]);
        PAL.ice = palette([120, 190, 255]);
        T.cubeCss = css([70, 226, 136]);
        T.oppCss = css(OPP_RGB);
        T.mutedCss = css(mix(T.text, T.bg, 0.5));
        T.primaryCss = css(T.primary);
        T.textCss = css(T.text);
        T.strongCss = css(T.strong);
        T.errorCss = css(T.error);
        T.whiteCss = css(WHITE);
        T.outline = css(T.bg, 0.85);
        T.ground = css(T.text);
        T.gate = css(mix(T.primary, T.text, 0.5));
        if (maps) maps.theme({ bg: T.bg, text: T.text });
        T.tyre = css(mix(T.text, BLACK, 0.7));
        T.tread = css(mix(T.text, BLACK, 0.35));
        spriteCache = {};
        vehCache = {};
    }

    // ── Pixel sprites, rasterised per size ──
    // Each pixel is classed: 0 empty, 1 base, 2 light, 3 edge, 4 highlight.
    var spriteCache = {};
    function rasterise(w, h, inside, shade) {
        var grid = new Uint8Array(w * h);
        var x, y;
        for (y = 0; y < h; y++) for (x = 0; x < w; x++) if (inside(x + 0.5, y + 0.5)) grid[y * w + x] = 1;
        var out = new Uint8Array(w * h);
        for (y = 0; y < h; y++) {
            for (x = 0; x < w; x++) {
                var i = y * w + x;
                if (!grid[i]) continue;
                var edge = x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
                    !grid[i - 1] || !grid[i + 1] || !grid[i - w] || !grid[i + w];
                out[i] = edge ? 3 : shade(x + 0.5, y + 0.5);
            }
        }
        return out;
    }
    // Glass: see-through body, bright edges and glints. Solid: the cannon.
    function paint(cls, w, h, pal, glass) {
        var c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        var g = c.getContext('2d');
        var img = g.createImageData(w, h);
        var edge = glass ? mix(pal[0], WHITE, 0.55) : pal[2];
        var alpha = glass ? [0, 105, 150, 255, 245] : [0, 255, 255, 255, 255];
        for (var i = 0; i < cls.length; i++) {
            var k = cls[i];
            if (!k) continue;
            var col = k === 1 ? pal[0] : k === 2 ? pal[1] : k === 3 ? edge : pal[3];
            img.data[i * 4] = col[0];
            img.data[i * 4 + 1] = col[1];
            img.data[i * 4 + 2] = col[2];
            img.data[i * 4 + 3] = alpha[k];
        }
        g.putImageData(img, 0, 0);
        return c;
    }
    function buildSprite(kind, h) {
        var w, cls;
        if (kind === 'tri') {
            w = Math.max(3, Math.round(h * 0.58));
            cls = rasterise(w, h, function (x, y) {
                return Math.abs(x - w / 2) <= (w / 2) * (1 - y / h) + 0.25;
            }, function (x, y) {
                if (y < Math.max(2, h * 0.12)) return 4;
                if (Math.abs(x - (w * 0.35 + y * 0.12)) < 0.8 && y < h * 0.6) return 4; // glint
                return x < w / 2 ? 2 : 1;
            });
        } else {
            w = h;
            var cx = w / 2, cy = h / 2;
            var core = h * 0.3;
            var tip = h * 0.5;
            var k = 8;
            var half = Math.PI / k * 0.55;
            cls = rasterise(w, h, function (x, y) {
                var dx = x - cx, dy = y - cy;
                var d = Math.sqrt(dx * dx + dy * dy);
                if (d <= core) return true;
                var a = Math.atan2(dy, dx) + Math.PI / 2;
                var step = Math.PI * 2 / k;
                var off = Math.abs(((a % step) + step) % step - step / 2);
                off = step / 2 - off;
                return off < half && d <= core + (tip - core) * (1 - off / half);
            }, function (x, y) {
                var dx = x - cx, dy = y - cy;
                var d = Math.sqrt(dx * dx + dy * dy);
                var hx = x - (cx - core * 0.35), hy = y - (cy - core * 0.35);
                if (hx * hx + hy * hy < core * core * 0.1) return 4;
                if (d < core * 0.75) return 2;
                return 1;
            });
        }
        return paint(cls, w, h, PAL[kind], true);
    }
    // The diamond: a faceted gem (crown on top, long pavilion below) seen
    // turning about its upright axis. Each pixel is mapped to the facet it
    // shows at turn `frame`, shaded by how that facet faces the light, with
    // bright lines where facets meet. Drawn once per size and turn step.
    function buildGem(h, frame) {
        var w = Math.max(3, Math.round(h * 0.62));
        var mid = h * 0.34;
        var step = Math.PI * 2 / GEM_FACETS;
        var theta = frame / GEM_FRAMES * step;
        var pal = PAL.dia;
        var n = w * h;
        var idx = new Int16Array(n).fill(-1);
        var lum = new Float32Array(n);
        var x, y, i;
        for (y = 0; y < h; y++) {
            var py = y + 0.5;
            var hw = py < mid ? (w / 2) * (py / mid) : (w / 2) * (1 - (py - mid) / (h - mid));
            for (x = 0; x < w; x++) {
                var dx = x + 0.5 - w / 2;
                if (Math.abs(dx) > hw + 0.25) continue;
                var u = clamp(dx / Math.max(hw, 0.5), -1, 1);
                var k = Math.floor((Math.asin(u) + theta + 20 * Math.PI) / step);
                var top = py < mid;
                i = y * w + x;
                idx[i] = (k % GEM_FACETS) * 2 + (top ? 1 : 0);
                var facing = Math.cos((k + 0.5) * step - theta - 20 * Math.PI + 0.8); // light from the upper left
                lum[i] = top ? 0.45 + 0.55 * (0.5 + 0.5 * facing) : 0.12 + 0.6 * (0.5 + 0.5 * facing);
            }
        }
        var c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        var g = c.getContext('2d');
        var img = g.createImageData(w, h);
        var rim = mix(pal[0], WHITE, 0.65);
        var seam = mix(pal[0], WHITE, 0.4);
        for (y = 0; y < h; y++) {
            for (x = 0; x < w; x++) {
                i = y * w + x;
                if (idx[i] < 0) continue;
                var outer = x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
                    idx[i - 1] < 0 || idx[i + 1] < 0 || idx[i - w] < 0 || idx[i + w] < 0;
                var joint = !outer && (idx[i + 1] !== idx[i] || idx[i + w] !== idx[i]);
                var col, a;
                if (outer) { col = rim; a = 255; }
                else if (joint) { col = seam; a = 225; }
                else {
                    var b = lum[i];
                    col = b < 0.5 ? mix(pal[2], pal[0], b * 2) : mix(pal[0], pal[3], (b - 0.5) * 2);
                    a = Math.round(140 + 95 * b);
                }
                img.data[i * 4] = col[0];
                img.data[i * 4 + 1] = col[1];
                img.data[i * 4 + 2] = col[2];
                img.data[i * 4 + 3] = a;
            }
        }
        g.putImageData(img, 0, 0);
        return c;
    }
    // The bomb: a black ball with a red rim and glint, a grey cap and a fuse.
    // The spark at the fuse's tip is drawn live (see drawBomb).
    function buildBomb(h) {
        var w = h;
        var c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        var g = c.getContext('2d');
        var r = h * 0.36, cx = w * 0.46, cy = h * 0.6;
        var body = [22, 20, 24], shade = [44, 40, 46], rim = [225, 38, 34], glint = [255, 120, 110];
        var put = function (x, y, col) { g.fillStyle = css(col); g.fillRect(x, y, 1, 1); };
        var x, y;
        for (y = 0; y < h; y++) {
            for (x = 0; x < w; x++) {
                var dx = x + 0.5 - cx, dy = y + 0.5 - cy, d = Math.sqrt(dx * dx + dy * dy);
                if (d > r) continue;
                if (d > r - Math.max(1, h * 0.05)) put(x, y, rim);
                else if (Math.abs(dy - r * 0.05) < Math.max(0.6, h * 0.035)) put(x, y, [150, 22, 22]);   // red band
                else put(x, y, dx + dy < -r * 0.5 ? shade : body);
            }
        }
        // Glint.
        var gx = Math.round(cx - r * 0.45), gy = Math.round(cy - r * 0.5);
        put(gx, gy, glint);
        if (h >= 14) { put(gx + 1, gy, glint); put(gx, gy + 1, glint); }
        // Cap.
        var capW = Math.max(2, Math.round(r * 0.6)), capH = Math.max(2, Math.round(h * 0.09));
        var capX = Math.round(cx + r * 0.42 - capW / 2), capY = Math.round(cy - r * 0.92 - capH / 2);
        g.fillStyle = css([110, 110, 118]);
        g.fillRect(capX, capY, capW, capH);
        g.fillStyle = css([160, 160, 168]);
        g.fillRect(capX, capY, capW, 1);
        // Fuse: a short curl up and to the right.
        var fx0 = capX + capW / 2, fy0 = capY, len = Math.max(3, Math.round(h * 0.2));
        var tipX = fx0, tipY = fy0;
        g.fillStyle = css([200, 170, 120]);
        for (var i = 1; i <= len; i++) {
            var t = i / len;
            tipX = fx0 + t * h * 0.16;
            tipY = fy0 - Math.sin(t * Math.PI * 0.8) * h * 0.14 - t * h * 0.02;
            g.fillRect(Math.round(tipX), Math.round(tipY), 1, 1);
        }
        c.tipX = tipX;
        c.tipY = tipY;
        return c;
    }
    function sprite(kind, h, frame) {
        h = Math.max(3, Math.min(160, Math.round(h)));
        if (kind === 'bomb') return spriteCache['bomb' + h] || (spriteCache['bomb' + h] = buildBomb(h));
        if (kind === 'dia') {
            frame = frame | 0;
            var gk = 'dia' + h + '_' + frame;
            return spriteCache[gk] || (spriteCache[gk] = buildGem(h, frame));
        }
        var key = kind + h;
        return spriteCache[key] || (spriteCache[key] = buildSprite(kind, h));
    }
    function gemFrame(s) {
        var step = Math.PI * 2 / GEM_FACETS;
        var a = clock * s.spin * 1.6 + s.phase;
        var m = ((a % step) + step) % step;
        return Math.floor(m / step * GEM_FRAMES) % GEM_FRAMES;
    }

    var HEART = [
        '.###...###.',
        '#++##.#####',
        '#+#########',
        '###########',
        '###########',
        '.#########.',
        '..#######..',
        '...#####...',
        '....###....',
        '.....#.....',
    ];
    var heartUrl = null;
    function heartIcon() {
        if (heartUrl) return heartUrl;
        var c = document.createElement('canvas');
        c.width = HEART[0].length;
        c.height = HEART.length;
        var g = c.getContext('2d');
        HEART.forEach(function (row, y) {
            for (var x = 0; x < row.length; x++) {
                if (row[x] === '.') continue;
                g.fillStyle = row[x] === '+' ? css(mix(T.error, WHITE, 0.5)) : css(T.error);
                g.fillRect(x, y, 1, 1);
            }
        });
        heartUrl = c.toDataURL();
        return heartUrl;
    }
    function spriteImg(kind, h) {
        var s = sprite(kind, h);
        return '<img alt="" src="' + s.toDataURL() + '" width="' + s.width * 2 + '" height="' + s.height * 2 + '">';
    }
    function coinHtml(size) {
        var ci = window.usertypoCoinIcon;
        return ci && typeof ci.render === 'function' ? ci.render({ size: size }) : '';
    }

    // ── Sound: follows the site's click-sound switch ──
    var audio = null;
    var master = null;
    var noise = null;
    function soundscape() {
        var s = window.usertypo_settings;
        return (s && s.soundscape) || {};
    }
    function ensureAudio() {
        if (!soundscape().clickSounds) return false;
        if (!audio) {
            var AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return false;
            audio = new AC();
            master = audio.createGain();
            // Louder, with a compressor so stacked sounds don't clip.
            var comp = audio.createDynamicsCompressor();
            comp.threshold.value = -14;
            comp.ratio.value = 6;
            master.connect(comp);
            comp.connect(audio.destination);
            noise = audio.createBuffer(1, audio.sampleRate * 0.6, audio.sampleRate);
            var d = noise.getChannelData(0);
            for (var i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        }
        if (audio.state === 'suspended') audio.resume();
        var vol = Number(soundscape().masterVolume);
        master.gain.value = 1.5 * (isFinite(vol) ? Math.max(0, Math.min(100, vol)) : 50) / 100;
        return true;
    }
    function tone(type, f0, f1, dur, gain, delay) {
        if (!ensureAudio()) return;
        var t = audio.currentTime + (delay || 0);
        var o = audio.createOscillator();
        var g = audio.createGain();
        o.type = type;
        o.frequency.setValueAtTime(f0, t);
        o.frequency.exponentialRampToValueAtTime(f1, t + dur);
        g.gain.setValueAtTime(gain, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(g);
        g.connect(master);
        o.start(t);
        o.stop(t + dur + 0.02);
    }
    // A burst of filtered noise: a rifle crack for the jeep, a muffled thud under
    // water, a zap in space (that one is a tone). `quiet` for the rival's gun.
    function soundShot(quiet) {
        if (!ensureAudio()) return;
        var k = 1 - (quiet ? 0.6 : 0), kind = vehKindNow;
        if (kind === 'ship') {
            tone('sawtooth', 1500 + Math.random() * 200, 260, 0.08, 0.035 * k);
            tone('sine', 900, 120, 0.06, 0.03 * k);
            return;
        }
        var t = audio.currentTime;
        var src = audio.createBufferSource();
        src.buffer = noise;
        var bp = audio.createBiquadFilter();
        bp.type = kind === 'sub' ? 'lowpass' : 'bandpass';
        bp.frequency.value = kind === 'sub' ? 700 : 1500 + Math.random() * 600;
        bp.Q.value = 0.8;
        var g = audio.createGain();
        g.gain.setValueAtTime((kind === 'sub' ? 0.22 : 0.16) * k, t);
        g.gain.exponentialRampToValueAtTime(0.0008, t + (kind === 'sub' ? 0.12 : 0.06));
        src.connect(bp); bp.connect(g); g.connect(master);
        src.start(t, Math.random() * 0.4, 0.13);
        tone('sine', kind === 'sub' ? 160 : 150, 45, 0.07, 0.09 * k);
    }

    // The engine: a faint low hum while you play, revving while you roll.
    // Jeep: chugging sawtooth; sub: a slow deep whoosh; ship: a hovering hum.
    var engine = null;
    function engineStop() {
        if (!engine) return;
        var e = engine;
        engine = null;
        try {
            var t = e.ctx.currentTime;
            e.out.gain.setTargetAtTime(0, t, 0.08);
            setTimeout(function () { e.nodes.forEach(function (n) { try { if (n.stop) n.stop(); n.disconnect(); } catch (err) { /* gone */ } }); }, 400);
        } catch (err) { /* gone */ }
    }
    function engineStart(kind) {
        if (!ensureAudio()) return;
        var t = audio.currentTime;
        var out = audio.createGain();
        out.gain.setValueAtTime(0, t);
        out.gain.setTargetAtTime(1, t, 0.3);
        var lp = audio.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = kind === 'ship' ? 900 : kind === 'sub' ? 170 : 260;
        var body = audio.createGain();
        body.gain.value = kind === 'ship' ? 0.018 : 0.045;
        var base = kind === 'ship' ? 140 : kind === 'sub' ? 52 : 44;
        var o1 = audio.createOscillator(), o2 = audio.createOscillator();
        o1.type = kind === 'jeep' ? 'sawtooth' : kind === 'sub' ? 'sine' : 'triangle';
        o2.type = o1.type;
        o1.frequency.value = base;
        o2.frequency.value = base * (kind === 'ship' ? 1.04 : 1.5);
        // A wobble in the volume: the chug of the engine.
        var lfo = audio.createOscillator(), lfoGain = audio.createGain();
        lfo.type = kind === 'jeep' ? 'square' : 'sine';
        lfo.frequency.value = kind === 'jeep' ? 11 : kind === 'sub' ? 1.3 : 5;
        lfoGain.gain.value = body.gain.value * 0.4;
        lfo.connect(lfoGain); lfoGain.connect(body.gain);
        o1.connect(lp); o2.connect(lp); lp.connect(body); body.connect(out); out.connect(master);
        o1.start(t); o2.start(t); lfo.start(t);
        engine = { kind: kind, ctx: audio, out: out, o1: o1, o2: o2, lfo: lfo, base: base, rev: -1, nodes: [o1, o2, lfo, lfoGain, lp, body, out] };
    }
    function engineTick() {
        var on = el && view === 'game' && !document.hidden && state !== 'paused' && state !== 'over' && state !== 'idle';
        if (!on || !soundscape().clickSounds) { engineStop(); return; }
        if (engine && engine.kind !== vehKindNow) engineStop();
        if (!engine) engineStart(vehKindNow);
        if (!engine) return;
        var rev = state === 'run' || state === 'rewind' || state === 'reset' ? 1 : 0;
        if (rev !== engine.rev) {
            engine.rev = rev;
            var t = audio.currentTime, f = engine.base * (rev ? 1.45 : 1);
            engine.o1.frequency.setTargetAtTime(f, t, 0.25);
            engine.o2.frequency.setTargetAtTime(f * (engine.kind === 'ship' ? 1.04 : 1.5), t, 0.25);
            engine.lfo.frequency.setTargetAtTime((engine.kind === 'jeep' ? 11 : engine.kind === 'sub' ? 1.3 : 5) * (rev ? 1.6 : 1), t, 0.25);
        }
    }
    function soundChip() { tone('triangle', 2600 + Math.random() * 600, 1900, 0.05, 0.05, SHOT_MS / 1000); }
    function soundMiss() { tone('square', 140, 55, 0.22, 0.16); }
    function soundBoom() {
        if (!ensureAudio()) return;
        var t = audio.currentTime;
        var src = audio.createBufferSource();
        src.buffer = noise;
        var lp = audio.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(1800, t);
        lp.frequency.exponentialRampToValueAtTime(120, t + 0.6);
        var g = audio.createGain();
        g.gain.setValueAtTime(0.55, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
        src.connect(lp);
        lp.connect(g);
        g.connect(master);
        src.start(t);
        src.stop(t + 0.75);
        tone('sine', 140, 38, 0.55, 0.32);
        tone('square', 90, 40, 0.3, 0.08);
    }
    function soundRollBack() { tone('sawtooth', 220, 70, 0.45, 0.05); }
    function soundShatter() {
        if (!ensureAudio()) return;
        var t = audio.currentTime;
        var src = audio.createBufferSource();
        src.buffer = noise;
        var hp = audio.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 2200;
        var g = audio.createGain();
        g.gain.setValueAtTime(0.3, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
        src.connect(hp);
        hp.connect(g);
        g.connect(master);
        src.start(t);
        src.stop(t + 0.4);
        for (var i = 0; i < 4; i++) {
            var f = 2200 + Math.random() * 2600;
            tone('sine', f, f * 0.98, 0.12 + Math.random() * 0.12, 0.05, i * 0.03 + Math.random() * 0.03);
        }
    }

    // ── Bests ──
    function loadBest() {
        try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch (e) { return {}; }
    }
    function saveBest(k, lv) {
        var b = loadBest();
        var prev = b.kills || 0;
        b.kills = Math.max(prev, k);
        b.level = Math.max(b.level || 0, lv);
        try { localStorage.setItem(STORE_KEY, JSON.stringify(b)); } catch (e) { /* ignore */ }
        return { isNew: k > prev && prev > 0, prev: prev };
    }

    // A rolling estimate of the player's speed, so the bot can be a fair match.
    function loadWpm() {
        var b = loadBest();
        return b.wpm > 5 ? b.wpm : 40;
    }
    function saveWpm(wpm, ms) {
        if (!(wpm > 5) || ms < 20000) return;
        var b = loadBest();
        b.wpm = b.wpm > 5 ? Math.round(b.wpm * 0.6 + wpm * 0.4) : Math.round(wpm);
        try { localStorage.setItem(STORE_KEY, JSON.stringify(b)); } catch (e) { /* ignore */ }
    }

    function esc(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function uuid() {
        if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (ch) {
            var r = Math.random() * 16 | 0;
            return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
        });
    }
    function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
    function easeInOut(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }

    // ── Mounted page ──
    var el = null;
    var abort = null;
    var resizeObs = null;
    var timers = [];
    function later(fn, ms) {
        var id = setTimeout(fn, ms);
        timers.push(id);
        return id;
    }

    // ── Run state ──
    var view = 'intro';     // intro | game | stats
    var preview = null;     // the rules' preview scene
    var state = 'idle';     // run | impact | reset | rewind | wait | paused | over | idle
    var pausedFrom = null;
    var pausedAt = 0;
    var shapes = [];        // { kind, word, typed, wx, row, wz, z, st: live|shot, err, born, phase, spin, cracks }
    var target = null;
    var shots = [];         // { shape, sx, sy, t, final }
    var lives = LIVES;
    var level = 1;
    var kills = 0;
    var killsBy = { tri: 0, dia: 0, orb: 0 };
    var coins = 0;
    var xp = 0;
    var correctKeys = 0;
    var wrongKeys = 0;
    var missed = 0;
    var wordsDone = 0;
    var playMs = 0;
    var cam = 0;
    var speed = 0;
    var camFrom = 0, camTo = 0, animStart = 0;
    var nextSpawnW = 0;
    var overTimer = 0;
    var runId = null;
    var claimed = true;
    var aim = 0;
    var recoil = 0;
    var flashUntil = 0;
    var shakeUntil = 0;
    var clock = 0;          // time of the current frame (ms)
    var mode = 'solo';      // solo | match
    var match = null;       // the 2-player match being played (see enterMatch)
    var waiting = null;     // { kind: random|invite, goal, inviteId, name } while we wait for a rival
    var opp = { x: 0, aim: 0, recoil: 0, flash: 0, aimAt: null, frozen: 0 };   // the rival's cart
    var held = -1;          // my power-up (index into POWERS), -1 none
    var fx = { coins2: 0, xp2: 0, ammo: 0, frozen: 0 };   // my active effects: until (clock ms)
    var nextCubeAt = 0;     // solo: play time (ms) when the next cube may come
    var cubeSeq = 0;
    var autoAt = 0, autoTyping = false;
    var joltAt = -1e9;      // when a crash knocked the cart
    var powerHtml = '';
    var duoGoal = 100;
    var openList = [];

    // Shards: flat typed arrays, no allocation per hit.
    var pX = new Float32Array(PARTICLES), pY = new Float32Array(PARTICLES);
    var pVX = new Float32Array(PARTICLES), pVY = new Float32Array(PARTICLES);
    var pLife = new Float32Array(PARTICLES), pMax = new Float32Array(PARTICLES);
    var pAng = new Float32Array(PARTICLES), pSpin = new Float32Array(PARTICLES);
    var pLen = new Uint8Array(PARTICLES), pCol = new Array(PARTICLES);
    var pNext = 0;
    var rings = [];

    // ── Geometry (low-res pixel space) ──
    var PX = 3, W = 0, H = 0, cssW = 0, cssH = 0, dpr = 1;
    var horizonY = 0, groundY = 0, rowStep = 0, spreadX = 0, nearH = 0;
    var cannonX = 0;
    var pctx = null, wctx = null;
    var maps = null;        // the level maps (maps.js), if it loaded
    var bctx = null, bW = 0, bH = 0;   // the map backdrop canvas (whole window, low-res)
    var fontStack = 'monospace';
    var hurtUntil = 0, redUntil = 0;
    var impactShape = null;
    var cannonW = 0, cannonH = 0;
    var P_FAR = 1 / (1 + DEPTH);
    function persp(z) { return 1 / (1 + DEPTH * Math.max(z, -0.15)); }
    function nearness(z) { return clamp((persp(z) - P_FAR) / (1 - P_FAR), 0, 1.3); }
    function fadeOf(z) { return clamp((FADE_FAR - z) / (FADE_FAR - VIEW_FAR), 0, 1); }
    // Screen y of the floor line of a row (0 ground .. 2 top) at depth z.
    function rowY(z, row) { return horizonY + (groundY - horizonY - row * rowStep) * persp(z); }
    function shapeH(z) { return nearH * persp(z); }
    function shapeX(s) { return W / 2 + s.wx * spreadX * persp(s.z); }
    function bob(s) { return Math.sin(clock * 0.0017 + s.phase) * shapeH(s.z) * 0.07; }
    // Centre of a shape: it hovers a little above its row line and bobs.
    function shapeCY(s) { var h = shapeH(s.z); return rowY(s.z, s.row) - h * 0.6 + bob(s); }
    function shapeAlpha(s) { return fadeOf(s.z) * Math.min(1, (clock - s.born) / FADE_IN_MS); }

    function resize() {
        if (!el) return;
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        cssW = Math.max(1, el.field.clientWidth);
        cssH = Math.max(1, el.field.clientHeight);
        PX = Math.max(2, Math.round(cssW / 460));
        W = Math.ceil(cssW / PX);
        H = Math.ceil(cssH / PX);
        el.pixels.width = W;
        el.pixels.height = H;
        el.pixels.style.width = W * PX + 'px';
        el.pixels.style.height = H * PX + 'px';
        el.words.width = Math.round(cssW * dpr);
        el.words.height = Math.round(cssH * dpr);
        el.words.style.width = cssW + 'px';
        el.words.style.height = cssH + 'px';
        pctx.imageSmoothingEnabled = false;
        wctx.textBaseline = 'top';
        horizonY = Math.round(H * 0.36);
        groundY = Math.round(H * 0.84);
        nearH = Math.max(10, Math.round(H * NEAR_SIZE));
        rowStep = (groundY - H * 0.29) / 2;
        spreadX = W * 0.5;
        cannonW = 56;               // the vehicle's size (for crash effects)
        cannonH = 36;
        cannonX = Math.round(mode === 'match' ? W * 0.3 : W / 2);
        opp.x = Math.round(W * 0.7);
        sizeBackdrop();
    }
    function sizeBackdrop() {
        if (!el || !maps) return;
        bW = Math.ceil(document.documentElement.clientWidth / PX);
        bH = Math.ceil(window.innerHeight / PX);
        if (el.bg.width !== bW) el.bg.width = bW;
        if (el.bg.height !== bH) el.bg.height = bH;
        bctx.imageSmoothingEnabled = false;
    }
    // The map behind the page, lined up with the field (which may have scrolled).
    var themeCheckAt = 0, themeSig = '';
    function drawBackdrop() {
        // Pick up a theme change while playing (checked once a second).
        if (clock >= themeCheckAt) {
            themeCheckAt = clock + 1000;
            var cs = getComputedStyle(document.documentElement);
            var sig = cs.getPropertyValue('--theme-bg') + '|' + cs.getPropertyValue('--theme-text') + '|' + cs.getPropertyValue('--theme-primary');
            if (themeSig && sig !== themeSig) readTheme();
            themeSig = sig;
        }
        var r = el.field.getBoundingClientRect(), ox = r.left / PX, oy = r.top / PX;
        maps.place({ W: bW, H: bH, cx: ox + W / 2, horizonY: oy + horizonY, groundY: oy + groundY,
            spreadX: spreadX, depth: DEPTH, fieldH: H });
        bctx.clearRect(0, 0, bW, bH);
        maps.level(level, clock);
        maps.back(bctx, cam, clock);
        maps.props(bctx, cam, maps.FAR, -1);
        maps.front(bctx, clock);
    }

    // ── Spawning: shapes are placed ahead in the world and stay put ──
    function activeFirstLetters() {
        var used = {};
        for (var i = 0; i < shapes.length; i++) if (shapes[i].st === 'live') used[shapes[i].word[0]] = true;
        return used;
    }
    function pickKind(p) {
        var r = Math.random();
        if (r < p.mix[0]) return 'tri';
        if (r < p.mix[0] + p.mix[1]) return 'dia';
        return 'orb';
    }
    var fallbackBuckets = null;
    function fallback() {
        if (!fallbackBuckets) {
            fallbackBuckets = { tri: [], dia: [], orb: [] };
            FALLBACK_WORDS.forEach(function (w) {
                KINDS.forEach(function (k) { if (w.length >= KIND[k].min && w.length <= KIND[k].max) fallbackBuckets[k].push(w); });
            });
        }
        return fallbackBuckets;
    }
    function pickWord(kind) {
        var pools = [];
        var n = unlockedLists();
        for (var i = 0; i < n; i++) {
            var b = LISTS[i].buckets;
            if (b && b[kind].length) pools.push(b[kind]);
        }
        if (!pools.length) pools.push(fallback()[kind]);
        var used = activeFirstLetters();
        for (var tries = 0; tries < 40; tries++) {
            var list = pools[(Math.random() * pools.length) | 0];
            var w = list[(Math.random() * list.length) | 0];
            if (w && !used[w[0]]) return w;
        }
        return null;
    }
    function bombWord() {
        var w = '';
        for (var t = 0; t < 20 && !w; t++) {
            var k = Math.random() < 0.5 ? 'tri' : 'dia';
            var c = pickWord(k);
            if (c && c.length >= 4) w = c;
        }
        return w;
    }
    function spawnAt(wz) {
        var p = levelParams(level);
        var kind = pickKind(p);
        if (kills >= 2 && Math.random() < BOMB_CHANCE) kind = 'bomb';
        var word = kind === 'bomb' ? bombWord() : pickWord(kind);
        if (!word) return false;
        var row = 0, wx = 0;
        for (var tries = 0; tries < 16; tries++) {
            row = (Math.random() * ROWS) | 0;
            wx = Math.random() * 1.7 - 0.85;
            var ok = true;
            for (var i = 0; i < shapes.length; i++) {
                var s = shapes[i];
                if (s.row === row && Math.abs(s.wz - wz) < 0.4 && Math.abs(s.wx - wx) < 0.5) { ok = false; break; }
            }
            if (ok) break;
        }
        shapes.push({
            kind: kind, word: word, typed: 0, wx: wx, row: row, wz: wz, z: wz - cam, st: 'live', err: 0, born: clock,
            phase: Math.random() * Math.PI * 2,
            spin: (0.0009 + Math.random() * 0.0008) * (Math.random() < 0.5 ? -1 : 1),
            cracks: [],
        });
        return true;
    }
    function liveCount() {
        var n = 0;
        for (var i = 0; i < shapes.length; i++) if (shapes[i].st === 'live' && shapes[i].kind !== 'cube') n++;
        return n;
    }
    function nearestLiveZ() {
        var m = Infinity;
        for (var i = 0; i < shapes.length; i++) {
            var s = shapes[i];
            if (s.st === 'live' && s.kind !== 'cube' && s.z < m) m = s.z;
        }
        return m;
    }
    function syncZ() {
        var ms = mode === 'match' && match ? clock - match.startPerf : 0;
        for (var i = 0; i < shapes.length; i++) {
            var s = shapes[i];
            if (s.kind !== 'cube') s.z = s.wz - cam;
            else if (mode === 'match') s.z = FADE_FAR - (ms - s.t) / 1000 * CUBE_SPEED;   // same on both screens
        }
    }

    // ── Typing: every correct letter fires a ball ──
    function lockOn(k, not) {
        var best = null;
        for (var i = 0; i < shapes.length; i++) {
            var s = shapes[i];
            if (s === not) continue;
            if (s.kind === 'cube' && held >= 0) continue;
            var next = mode === 'match' ? s.word[s.typed] : s.word[0];
            if (s.st === 'live' && s.z < FADE_FAR && next === k && (!best || s.z < best.z)) best = s;
        }
        return best;
    }
    function onLetter(k) {
        if (target && target.st !== 'live') target = null;
        if (!target) {
            target = lockOn(k);
            if (!target) {
                wrongKeys++;
                shakeUntil = clock + 160;
                return;
            }
            target.typed = 0;
        }
        if (target.word[target.typed] !== k) {
            wrongKeys++;
            target.err = clock;
            return;
        }
        target.typed++;
        if (!autoTyping) correctKeys++;
        if (target.kind !== 'bomb') {
            var gx = clock < fx.xp2 ? 2 : 1;
            xp += gx;
            popXp(target, gx);
        }
        renderHud();
        var final = target.typed >= target.word.length;
        fire(target, final);
        if (final) {
            if (target.kind !== 'bomb') wordsDone++;
            target.st = 'shot';
            target = null;
        }
    }
    // '\\': let go of the word you are on, to pick another (a power-up cube, say).
    function dropWord() {
        if (!target) return;
        if (mode !== 'match') target.typed = 0;    // in a match your letters on it stay
        target = null;
        tone('triangle', 520, 330, 0.06, 0.04);
    }
    function backspace() {
        if (!target) return;
        target.typed--;
        if (target.typed <= 0) {
            target.typed = 0;
            target = null;
        }
    }
    function meIdx() { return mode === 'match' && match ? match.me : 0; }
    function myCart() { return { x: cannonX, aim: aim, recoil: recoil, flash: flashUntil, mine: true, frozen: fx.frozen }; }
    function cartOf(p) { return p === meIdx() ? myCart() : opp; }
    function muzzle(c) {
        var reach = VEH[vehKindNow].gun * (1 - c.recoil * 0.25);
        return [pivotX(c) + 1 + Math.sin(c.aim) * reach, pivotY() - Math.cos(c.aim) * reach];
    }
    function kick(p, final, s) {
        if (p === meIdx()) {
            recoil = final ? 1 : 0.6;
            flashUntil = clock + 60;
        } else {
            opp.recoil = final ? 1 : 0.6;
            opp.flash = clock + 60;
            if (s) opp.aimAt = s;
        }
    }
    function fire(s, final, who) {
        if (who == null) who = meIdx();
        var m = muzzle(cartOf(who));
        shots.push({ shape: s, sx: m[0], sy: m[1], t: clock, final: final, who: who });
        kick(who, final, s);
        if (who === meIdx()) {
            soundShot();
            if (!final) soundChip();
        } else {
            soundShot(true);
        }
    }

    function emit(x, y, vx, vy, life, len, col) {
        var j = pNext;
        pNext = (pNext + 1) % PARTICLES;
        pX[j] = x; pY[j] = y; pVX[j] = vx; pVY[j] = vy;
        pMax[j] = pLife[j] = life;
        pLen[j] = len;
        pAng[j] = Math.random() * Math.PI;
        pSpin[j] = (Math.random() - 0.5) * 14;
        pCol[j] = col;
    }
    // A ball hit the glass: a crack and a few chips.
    function chip(s) {
        var h = shapeH(s.z);
        var x = shapeX(s), y = shapeCY(s);
        var last = s.cracks.length ? s.cracks[s.cracks.length - 1] : null;
        var ox = last ? last[2] : (Math.random() - 0.5) * 0.2;
        var oy = last ? last[3] : (Math.random() - 0.5) * 0.2;
        for (var c = 0; c < 2; c++) {
            var a = Math.random() * Math.PI * 2, l = 0.12 + Math.random() * 0.16;
            var ex = clamp(ox + Math.cos(a) * l, -0.32, 0.32), ey = clamp(oy + Math.sin(a) * l, -0.38, 0.38);
            s.cracks.push([ox, oy, ex, ey]);
            if (c === 0) { ox = ex; oy = ey; }
        }
        var pal = PAL[s.kind].css;
        for (var i = 0; i < 5; i++) {
            var an = Math.random() * Math.PI * 2, v = 20 + h * 1.2 * Math.random();
            emit(x, y, Math.cos(an) * v, Math.sin(an) * v - 10, 0.25 + Math.random() * 0.2, 1, i % 2 ? T.whiteCss : pal[3]);
        }
    }
    // The last ball: the shape shatters into spinning shards.
    function shatter(s) {
        var x = shapeX(s), y = shapeCY(s);
        shatterFx(s);
        kills++;
        killsBy[s.kind]++;
        var double = clock < fx.coins2;
        var c = KIND[s.kind].coins * (double ? 2 : 1);
        coins += c;
        popCoins(x, y, c, '', double);
        var newLevel = 1 + Math.floor(kills / KILLS_PER_LEVEL);
        if (newLevel > level) {
            var listsBefore = unlockedLists();
            level = newLevel;
            ensureLists();
            banner('Level ' + level + ' · faster' + (unlockedLists() > listsBefore ? ' · new words' : '') + '!');
            // TEMPORARY (js/minigame-unlocks.js): reaching level 7 means level 6 is done.
            if (level >= 7 && window.usertypoMinigameUnlocks) window.usertypoMinigameUnlocks.record(GAME_ID, 'level-6');
        }
        renderHud();
    }
    function shatterFx(s, quiet) {
        var x = shapeX(s), y = shapeCY(s), h = shapeH(s.z);
        var pal = PAL[s.kind].css;
        var n = s.kind === 'orb' ? 56 : s.kind === 'dia' ? 44 : 34;
        var sp = 30 + h * 2.4;
        var maxLen = clamp(Math.round(h / 6), 2, 6);
        for (var i = 0; i < n; i++) {
            var a = Math.random() * Math.PI * 2;
            var v = sp * (0.3 + Math.random() * 0.8);
            emit(x + (Math.random() - 0.5) * h * 0.5, y + (Math.random() - 0.5) * h * 0.5,
                Math.cos(a) * v, Math.sin(a) * v - sp * 0.25, 0.45 + Math.random() * 0.55,
                1 + ((Math.random() * maxLen) | 0),
                i % 4 === 0 ? T.whiteCss : pal[i % 3 === 0 ? 1 : i % 3 === 1 ? 0 : 3]);
        }
        rings.push({ x: x, y: y, r: h * 0.2, max: h * 1.1, life: 1 });
        if (!quiet) soundShatter();
    }
    // Popups: "+1 XP" for every letter, "+5 (coin)" when a word is done.
    var popCount = 0;
    function popAt(px, py, html, cls, ms) {
        if (!el || !el.pops || popCount > 30) return;
        var d = document.createElement('div');
        d.className = 'ts-pop' + (cls ? ' ' + cls : '');
        d.style.left = Math.round(px * PX) + 'px';
        d.style.top = Math.round(py * PX) + 'px';
        d.innerHTML = html;
        el.pops.appendChild(d);
        popCount++;
        later(function () {
            popCount--;
            if (d.parentNode) d.parentNode.removeChild(d);
        }, ms);
    }
    function popXp(s, n) {
        if (!(n > 0)) return;
        var h = shapeH(s.z);
        popAt(shapeX(s) + (Math.random() - 0.5) * h * 0.5, shapeCY(s) - h * 0.55, '+' + n + ' <b>XP</b>', 'is-xp', 900);
    }
    function popCoins(px, py, c, cls, double) {
        if (!(c > 0)) return;
        popAt(px, py, '+' + c + coinHtml(16) + (double ? '<small>2x</small>' : ''), cls, 1150);
    }
    function landShot(b) {
        if (b.clash) {
            if (b.spark) clashBurst(b.tx, b.ty);
            return;
        }
        if (shapes.indexOf(b.shape) < 0) return;
        if (b.shape.kind === 'bomb') {
            if (!b.final) chip(b.shape);
            else if (mode !== 'match' && b.shape.st === 'shot' && state === 'run') {
                b.shape.bomb = true;
                startImpact(b.shape);
            }
            return;
        }
        if (mode !== 'match' && b.shape.kind === 'cube') {
            if (b.final) grabCubeSolo(b.shape); else chip(b.shape);
            return;
        }
        if (mode === 'match') {
            if (!b.final) chip(b.shape);
            else if (b.shape.by >= 0) blastMatch(b.shape);
            else b.shape.landed = true;   // the referee has not answered yet
            return;
        }
        if (b.final) {
            shatter(b.shape);
            removeShape(b.shape);
        } else {
            chip(b.shape);
        }
    }
    function landFinalShots() {
        for (var i = 0; i < shots.length; i++) if (shots[i].final) landShot(shots[i]);
        shots.length = 0;
    }
    function removeShape(s) {
        var i = shapes.indexOf(s);
        if (i >= 0) shapes.splice(i, 1);
    }

    // ── A shape reached the cart: it flies in and crashes into it ──
    function startImpact(s) {
        s.st = 'hit';
        landFinalShots();
        target = null;
        s.st = 'hit';
        s.hx = shapeX(s);
        s.hy = shapeCY(s);
        s.hh = shapeH(s.z);
        impactShape = s;
        animStart = clock;
        state = 'impact';
        setHint('');
        tone('sawtooth', 300, 900, IMPACT_MS / 1000, 0.04);
    }
    // A crashing shape speeds from where it was into the turret, growing.
    function impactPos(s) {
        var t0 = s.hitAt != null ? s.hitAt : animStart;
        var tx = s.hitX != null ? s.hitX : cannonX;
        var t = clamp((clock - t0) / IMPACT_MS, 0, 1), e = t * t;
        return { x: s.hx + (tx - s.hx) * e, y: s.hy + (pivotY() - 2 - s.hy) * e, h: s.hh * (1 + 0.7 * e) };
    }
    // A big red and orange blast at a cart (a bomb went off).
    function boomAt(x, y) {
        for (var i = 0; i < 90; i++) {
            var a = Math.random() * Math.PI * 2, v = 30 + Math.random() * 140;
            emit(x + (Math.random() - 0.5) * cannonW * 0.6, y + (Math.random() - 0.5) * cannonH * 0.5,
                Math.cos(a) * v, Math.sin(a) * v - 25, 0.45 + Math.random() * 0.7, 1 + ((Math.random() * 4) | 0),
                i % 4 === 0 ? T.whiteCss : i % 4 === 1 ? 'rgb(255,170,40)' : i % 4 === 2 ? PAL.bomb.css[0] : 'rgb(30,28,32)');
        }
        rings.push({ x: x, y: y, r: cannonW * 0.2, max: cannonW * 2.4, life: 1 });
        rings.push({ x: x, y: y, r: cannonW * 0.1, max: cannonW * 1.4, life: 0.8 });
        shakeUntil = Math.max(shakeUntil, clock + 520);
        soundBoom();
    }
    function finishImpact() {
        var s = impactShape;
        impactShape = null;
        var x = cannonX, y = pivotY();
        var pal = s ? PAL[s.kind].css : PAL.hurt.css;
        for (var i = 0; i < 60; i++) {
            var a = -Math.PI * Math.random();             // up and sideways
            var v = 40 + Math.random() * 90;
            emit(x + (Math.random() - 0.5) * cannonW, y + (Math.random() - 0.5) * cannonH,
                Math.cos(a) * v, Math.sin(a) * v, 0.5 + Math.random() * 0.6, 1 + ((Math.random() * 4) | 0),
                i % 3 === 0 ? T.whiteCss : i % 3 === 1 ? PAL.hurt.css[1] : pal[i % 2]);
        }
        rings.push({ x: x, y: y, r: cannonW * 0.3, max: cannonW * 1.6, life: 1 });
        if (s && s.kind === 'bomb') boomAt(x, y);
        if (s) removeShape(s);
        recoil = 1;
        aim = (Math.random() - 0.5) * 0.8;
        hurtUntil = clock + HURT_MS;
        joltAt = clock;
        shakeUntil = clock + 360;
        soundMiss();
        soundShatter();
        lives--;
        missed++;
        renderHud();
        if (lives <= 0) {
            gameOver();
            return;
        }
        target = null;
        dropCubes();
        for (var k = 0; k < shapes.length; k++) shapes[k].typed = 0;
        // The hit knocks the cart back: fast at first, then it slows to a stop.
        var near = nearestLiveZ();
        camFrom = cam;
        camTo = cam - Math.max(0.25, near === Infinity ? 0 : NEUTRAL_Z - near);
        animStart = clock;
        state = 'reset';
        soundRollBack();
    }
    // A bomb nobody set off: a puff of smoke, no harm done.
    function fizzle(s) {
        var x = shapeX(s), y = shapeCY(s);
        for (var i = 0; i < 14; i++) {
            var a = Math.random() * Math.PI * 2, v = 10 + Math.random() * 25;
            emit(x, y, Math.cos(a) * v, Math.sin(a) * v - 12, 0.4 + Math.random() * 0.3, 1, i % 2 ? 'rgb(90,90,96)' : 'rgb(50,48,54)');
        }
        if (target === s) target = null;
        if (match && match.bot && match.bot.target === s) match.bot.target = null;
        s.gone = true;
        removeShape(s);
    }
    function dropCubes() {
        for (var i = shapes.length - 1; i >= 0; i--) if (shapes[i].kind === 'cube') shapes.splice(i, 1);
    }

    // ── Tab: roll all the way back, then a fresh run ──
    function rewind() {
        if (state === 'rewind') return;
        if (impactShape) { removeShape(impactShape); impactShape = null; }
        settleRun();
        clearTimeout(overTimer);
        shots.length = 0;
        dropCubes();
        for (var i = shapes.length - 1; i >= 0; i--) if (shapes[i].st !== 'live') shapes.splice(i, 1);
        target = null;
        for (var k = 0; k < shapes.length; k++) shapes[k].typed = 0;
        var near = nearestLiveZ();
        camFrom = cam;
        camTo = cam - Math.max(REWIND_BACK, near === Infinity ? 0 : FADE_FAR + 0.3 - near);
        animStart = performance.now();
        state = 'rewind';
        soundRollBack();
        setHint('');
    }

    // ── Update ──
    function update(dt) {
        var i;
        if (mode === 'match') {
            updateMatch(dt);
        } else if (state === 'run') {
            playMs += dt * 1000;
            var p = levelParams(level);
            var want = 1 / p.travel;
            speed += (want - speed) * Math.min(1, dt * 1.5);
            cam += speed * dt;
            syncZ();
            if (cam + FADE_FAR >= nextSpawnW) {
                if (liveCount() < p.maxAlive && spawnAt(nextSpawnW)) nextSpawnW += p.gap;
                else nextSpawnW = cam + FADE_FAR + 0.05;
            }
            updateSoloCubes(dt);
            for (i = shapes.length - 1; i >= 0; i--) {
                var s = shapes[i];
                if (s && s.st === 'live' && s.z < IMPACT_Z) {
                    if (s.kind === 'cube') { cubeGone(s); continue; }
                    if (s.kind === 'bomb') { fizzle(s); continue; }
                    startImpact(s);
                    break;
                }
            }
            if (state === 'run') autoFire();
            if (state === 'run') {
                for (i = 0; i < shots.length; i++) {
                    if (clock - shots[i].t >= SHOT_MS) {
                        landShot(shots[i]);
                        shots.splice(i, 1);
                        i--;
                    }
                }
            }
        } else if (state === 'impact') {
            if (clock - animStart >= IMPACT_MS) finishImpact();
        } else if (state === 'reset' || state === 'rewind') {
            var dur = state === 'reset' ? RESET_MS : REWIND_MS;
            var t = Math.min(1, (clock - animStart) / dur);
            var e = state === 'reset' ? 1 - Math.pow(1 - t, 3) : easeInOut(t);
            cam = camFrom + (camTo - camFrom) * e;
            syncZ();
            if (t >= 1) {
                if (state === 'reset' && nearestLiveZ() > VIEW_FAR) {
                    // Nothing in sight to type (a bomb went off far out): roll on.
                    state = 'run';
                    setHint('');
                } else if (state === 'reset') {
                    state = 'wait';
                    setHint('Type to keep rolling', true);
                } else {
                    beginRun();
                }
            }
        }

        // The barrel turns to the target (or the shape it is shooting), else points ahead.
        var aimAt = target;
        for (i = shots.length - 1; !aimAt && i >= 0; i--) if (shots[i].who === meIdx()) aimAt = shots[i].shape;
        var wantAim = 0;
        if (aimAt && (state === 'run' || state === 'over')) {
            wantAim = clamp(Math.atan2(shapeX(aimAt) - pivotX(myCart()), pivotY() - shapeCY(aimAt)), -1.35, 1.35);
        }
        aim += (wantAim - aim) * Math.min(1, dt * 16);
        recoil = Math.max(0, recoil - dt * 7);
        if (mode === 'match') {
            var oa = 0;
            if (opp.aimAt && shapes.indexOf(opp.aimAt) >= 0) {
                oa = clamp(Math.atan2(shapeX(opp.aimAt) - pivotX(opp), pivotY() - shapeCY(opp.aimAt)), -1.35, 1.35);
            }
            opp.aim += (oa - opp.aim) * Math.min(1, dt * 16);
            opp.recoil = Math.max(0, opp.recoil - dt * 7);
        }

        for (i = 0; i < PARTICLES; i++) {
            if (pLife[i] <= 0) continue;
            pLife[i] -= dt;
            pX[i] += pVX[i] * dt;
            pY[i] += pVY[i] * dt;
            pVX[i] *= 1 - dt * 1.6;
            pVY[i] = pVY[i] * (1 - dt * 1.6) + 70 * dt;
            pAng[i] += pSpin[i] * dt;
        }
        for (i = rings.length - 1; i >= 0; i--) {
            rings[i].life -= dt * 3.2;
            rings[i].r += (rings[i].max - rings[i].r) * Math.min(1, dt * 9);
            if (rings[i].life <= 0) rings.splice(i, 1);
        }
    }

    // ── Draw ──
    // A gate the cart rolls through, at depth z.
    function drawGate(z, alpha) {
        var pz = persp(z);
        var gx0 = Math.round(W / 2 - spreadX * 1.06 * pz);
        var gx1 = Math.round(W / 2 + spreadX * 1.06 * pz);
        var gy0 = Math.round(rowY(z, 2.75));
        var gy1 = Math.round(rowY(z, 0));
        var th = Math.max(1, Math.round(2 * pz));
        pctx.globalAlpha = alpha;
        pctx.fillRect(gx0, gy0, gx1 - gx0 + th, th);
        pctx.fillRect(gx0, gy0, th, gy1 - gy0);
        pctx.fillRect(gx1, gy0, th, gy1 - gy0);
    }
    // With maps: gates in the map's colour (the map itself is on the backdrop).
    function drawMapWorld() {
        var first = Math.ceil((cam - 0.12) / GATE_STEP);
        var last = Math.floor((cam + FADE_FAR) / GATE_STEP);
        pctx.fillStyle = maps.gateCss();
        for (var i = last; i >= first; i--) {
            var z = i * GATE_STEP - cam;
            // Gates fade out as they pass overhead, so the top bar doesn't sit across the sky.
            drawGate(z, (0.2 + 0.4 * Math.min(1, nearness(z))) * fadeOf(z) * clamp((z - 0.05) / 0.25, 0, 1));
        }
        pctx.globalAlpha = 1;
    }
    function drawWorld() {
        if (maps) { drawMapWorld(); return; }
        var i, z, pz, y;
        // Floor edges and cross lines that slide toward you as the cart rolls.
        pctx.fillStyle = T.ground;
        var steps = 70;
        for (i = 0; i <= steps; i++) {
            z = FADE_FAR - i * (FADE_FAR + 0.15) / steps;
            pz = persp(z);
            y = Math.round(rowY(z, 0));
            pctx.globalAlpha = 0.12 + 0.18 * nearness(z) * fadeOf(z);
            pctx.fillRect(Math.round(W / 2 - spreadX * pz), y, 1, 1);
            pctx.fillRect(Math.round(W / 2 + spreadX * pz), y, 1, 1);
        }
        var first = Math.ceil((cam - 0.15) / GROUND_STEP);
        var last = Math.floor((cam + FADE_FAR) / GROUND_STEP);
        for (i = first; i <= last; i++) {
            z = i * GROUND_STEP - cam;
            pz = persp(z);
            var half = Math.round(spreadX * pz);
            y = Math.round(rowY(z, 0));
            pctx.globalAlpha = (0.04 + 0.12 * nearness(z)) * fadeOf(z);
            pctx.fillRect(Math.round(W / 2) - half, y, half * 2, 1);
        }
        // Gates the cart rolls through.
        pctx.fillStyle = T.gate;
        first = Math.ceil((cam - 0.12) / GATE_STEP);
        last = Math.floor((cam + FADE_FAR) / GATE_STEP);
        for (i = first; i <= last; i++) {
            z = i * GATE_STEP - cam;
            drawGate(z, (0.06 + 0.3 * Math.min(1, nearness(z))) * fadeOf(z));
        }
        pctx.globalAlpha = 1;
    }
    function drawShape(s) {
        if (s.kind === 'cube') { drawCube(s); return; }
        if (s.kind === 'bomb') { drawBomb(s); return; }
        var hit = s.st === 'hit';
        var a = hit ? 1 : shapeAlpha(s);
        if (a <= 0) return;
        var h, cx, cy;
        if (hit) {
            var ip = impactPos(s);
            h = ip.h; cx = Math.round(ip.x); cy = Math.round(ip.y);
        } else {
            h = shapeH(s.z); cx = Math.round(shapeX(s)); cy = Math.round(shapeCY(s));
        }
        var spr = sprite(s.kind, h, s.kind === 'dia' ? gemFrame(s) : 0);
        if (!hit) {
            // Shadow on the floor.
            pctx.globalAlpha = a * (s.row ? 0.22 : 0.3);
            pctx.fillStyle = T.ground;
            var sw = Math.max(2, Math.round(spr.width * 0.7));
            pctx.fillRect(cx - (sw >> 1), Math.round(rowY(s.z, 0)), sw, 1);
        }

        // Orbs roll; the diamond turns through its pre-drawn 3D steps;
        // triangles turn about their upright axis.
        var sx = 1, rot;
        if (s.kind === 'orb') {
            rot = clock * s.spin;
        } else if (s.kind === 'dia') {
            rot = Math.sin(clock * 0.0011 + s.phase) * 0.1;
        } else {
            var c = Math.cos(clock * s.spin + s.phase);
            sx = (c < 0 ? -1 : 1) * (0.22 + 0.78 * Math.abs(c));
            rot = Math.sin(clock * 0.0011 + s.phase) * 0.12;
        }
        pctx.globalAlpha = a;
        pctx.save();
        pctx.translate(cx, cy);
        pctx.rotate(rot);
        pctx.scale(sx, 1);
        pctx.drawImage(spr, -(spr.width >> 1), -(spr.height >> 1));
        pctx.restore();

        // Cracks, in the same turn as the glass.
        if (s.cracks.length) {
            var cr = Math.cos(rot), sr = Math.sin(rot);
            pctx.fillStyle = T.whiteCss;
            pctx.globalAlpha = a * 0.9;
            for (var k = 0; k < s.cracks.length; k++) {
                var seg = s.cracks[k];
                var n = Math.max(2, Math.round(h * 0.3));
                for (var j = 0; j <= n; j++) {
                    var t = j / n;
                    var lx = (seg[0] + (seg[2] - seg[0]) * t) * h * sx * (s.kind === 'tri' ? 0.6 : s.kind === 'dia' ? 0.62 : 1);
                    var ly = (seg[1] + (seg[3] - seg[1]) * t) * h;
                    pctx.fillRect(Math.round(cx + lx * cr - ly * sr), Math.round(cy + lx * sr + ly * cr), 1, 1);
                }
            }
        }

        if (s === target) {
            var hw = Math.ceil(spr.width / 2) + 2, hh = Math.ceil(spr.height / 2) + 2;
            var len = Math.max(2, Math.round(spr.height * 0.18));
            var x0 = cx - hw, y0 = cy - hh, x1 = cx + hw, y1 = cy + hh;
            pctx.globalAlpha = 1;
            pctx.fillStyle = (clock / 120 | 0) % 2 ? T.primaryCss : T.strongCss;
            pctx.fillRect(x0, y0, len, 1); pctx.fillRect(x0, y0, 1, len);
            pctx.fillRect(x1 - len + 1, y0, len, 1); pctx.fillRect(x1, y0, 1, len);
            pctx.fillRect(x0, y1, len, 1); pctx.fillRect(x0, y1 - len + 1, 1, len);
            pctx.fillRect(x1 - len + 1, y1, len, 1); pctx.fillRect(x1, y1 - len + 1, 1, len);
        }
        pctx.globalAlpha = 1;
    }
    // A tyre seen from behind: a narrow upright band. Its back face moves up
    // as the cart rolls forward, so the tread lines slide upward.
    // ── Vehicles: a jeep (a sub on the reef map, a hover ship in space) with a
    // gunner standing in it, seen from behind. Built once per kind, colour and
    // damage as small pixel canvases: a back layer (roll bar), the gunner, and
    // a front layer (body). The gun, arms, tyres, propeller and thrusters are
    // drawn live each frame. Damage (lives lost) adds dents, cracks, missing
    // bits, smoke and fire.
    var VEH = {
        jeep: { w: 64, h: 48, piv: [37, 15], charX: 21, charY: 9, mount: 24, gun: 19 },
        sub: { w: 40, h: 22, piv: [26, -2], charX: 14, charY: -9, mount: 1, gun: 13 },
        ship: { w: 40, h: 18, piv: [26, -3], charX: 14, charY: -10, mount: 6, gun: 13 },
    };
    var vehCache = {};
    var vehKindNow = 'jeep';
    var puffs = [];           // smoke, bubbles and sparks from a damaged vehicle
    var puffAt = 0, puffClock = 0;
    var OUTLINE = [16, 14, 20], METAL = [120, 124, 136], TYRE = [34, 34, 38], RED = [230, 50, 50];
    // The gunner from behind. H hair, S skin, B shirt, P trousers.
    var GUNNER = [
        '....HHHH....',
        '...HHHHHH...',
        '..HHHHHHHH..',
        '..HHHHHHHH..',
        '..SHHHHHHS..',
        '...HHHHHH...',
        '.....SS.....',
        '..BBBBBBBB..',
        '.BBBBBBBBBB.',
        '.BBBBBBBBBB.',
        '.BBBBBBBBBB.',
        '.BBBBBBBBBB.',
        '..BBBBBBBB..',
        '..PPPPPPPP..',
        '..PPPPPPPP..',
        '..PPP..PPP..',
    ];
    function vehKind() {
        var n = maps ? maps.vehicleMap() : 1;
        return n === 5 ? 'sub' : n === 10 ? 'ship' : 'jeep';
    }
    function damage(c) { return c.mine && mode !== 'match' ? clamp(LIVES - lives, 0, 2) : 0; }
    function pixCanvas(w, h) {
        var cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        var g = cv.getContext('2d');
        return {
            c: cv, g: g,
            r: function (x, y, rw, rh, col, a) { g.globalAlpha = a == null ? 1 : a; g.fillStyle = css(col); g.fillRect(x, y, rw, rh); g.globalAlpha = 1; },
            d: function (cx, cy, rad, col, a) {
                g.globalAlpha = a == null ? 1 : a;
                g.fillStyle = css(col);
                for (var y = Math.floor(cy - rad); y <= cy + rad; y++) for (var x = Math.floor(cx - rad); x <= cx + rad; x++) {
                    if ((x + 0.5 - cx) * (x + 0.5 - cx) + (y + 0.5 - cy) * (y + 0.5 - cy) <= rad * rad) g.fillRect(x, y, 1, 1);
                }
                g.globalAlpha = 1;
            },
            line: function (x0, y0, x1, y1, col) {
                g.fillStyle = css(col);
                var n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) || 1;
                for (var i = 0; i <= n; i++) g.fillRect(Math.round(x0 + (x1 - x0) * i / n), Math.round(y0 + (y1 - y0) * i / n), 1, 1);
            },
            clear: function (x, y, rw, rh) { g.clearRect(x, y, rw, rh); },
            // A dark rim around what is painted.
            outline: function () {
                var img = g.getImageData(0, 0, w, h), d = img.data, src = new Uint8Array(w * h), i, x, y;
                for (i = 0; i < w * h; i++) src[i] = d[i * 4 + 3] > 0 ? 1 : 0;
                for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
                    i = y * w + x;
                    if (src[i]) continue;
                    if ((x > 0 && src[i - 1]) || (x < w - 1 && src[i + 1]) || (y > 0 && src[i - w]) || (y < h - 1 && src[i + w])) {
                        d[i * 4] = OUTLINE[0]; d[i * 4 + 1] = OUTLINE[1]; d[i * 4 + 2] = OUTLINE[2]; d[i * 4 + 3] = 255;
                    }
                }
                g.putImageData(img, 0, 0);
                return cv;
            },
        };
    }
    function vehColours(variant) {
        var base = variant === 'opp' ? mix(OPP_RGB, BLACK, 0.12) : variant === 'hurt' ? T.error
            : variant === 'ice' ? [120, 190, 255] : mix(mix(T.primary, T.text, 0.35), BLACK, 0.18);
        return { B: base, L: mix(base, WHITE, 0.3), D: mix(base, BLACK, 0.35) };
    }
    function buildGunner(kind, variant) {
        var shirt = variant === 'opp' ? OPP_RGB : T.primary;
        var cols = { H: [66, 46, 34], S: [241, 194, 150], B: shirt, P: [52, 62, 88] };
        var p = pixCanvas(12, 16);
        GUNNER.forEach(function (row, y) {
            for (var x = 0; x < row.length; x++) if (cols[row[x]]) p.r(x, y, 1, 1, cols[row[x]]);
        });
        p.r(1, 8, 1, 4, mix(shirt, BLACK, 0.25));
        p.r(10, 8, 1, 4, mix(shirt, BLACK, 0.25));
        if (kind === 'sub') {          // a brass diving helmet
            p.clear(0, 0, 12, 7);
            p.d(6, 3.5, 4.2, [176, 136, 62]);
            p.d(5, 2.6, 2.2, [214, 176, 96]);
            p.r(2, 6, 8, 1, [120, 90, 40]);
            [[2, 3], [9, 3], [6, 0]].forEach(function (q) { p.r(q[0], q[1], 1, 1, [96, 70, 30]); });
        }
        p.outline();
        if (kind === 'ship') {         // a glass space helmet over the head
            p.d(6, 3.5, 4.8, [150, 220, 255], 0.35);
            p.r(3, 1, 2, 1, WHITE, 0.8);
            p.r(2, 2, 1, 2, WHITE, 0.6);
        }
        return p.c;
    }
    function dents(p, c, spots) { spots.forEach(function (q) { p.r(q[0], q[1], q[2] || 1, 1, c.D); }); }
    function buildVehicle(kind, variant, dmg) {
        var c = vehColours(variant), v = VEH[kind];
        var back = pixCanvas(v.w, v.h), f = pixCanvas(v.w, v.h);
        if (kind === 'jeep') {
            return buildJeep(variant, dmg);
        } else if (kind === 'sub') {
            // Conning tower (the gunner stands in its hatch), round hull seen from
            // the stern, side fins, rudder.
            f.r(15, 0, 11, 9, c.B); f.r(15, 0, 11, 1, c.L); f.r(25, 1, 1, 8, c.D);
            f.r(17, 3, 2, 2, [150, 220, 240]);
            f.r(0, 12, 9, 2, c.D); f.r(31, 12, 9, 2, c.D); f.r(0, 12, 9, 1, c.B); f.r(31, 12, 9, 1, c.B);
            f.r(0, 12, 1, 1, RED); f.r(39, 12, 1, 1, [70, 220, 120]);
            for (var y = 5; y < 22; y++) for (var x = 6; x < 34; x++) {
                var dx = (x + 0.5 - 20) / 12.5, dy = (y + 0.5 - 13.5) / 8;
                if (dx * dx + dy * dy > 1) continue;
                var lit = -dx * 0.6 - dy * 0.8;
                f.r(x, y, 1, 1, lit > 0.45 ? c.L : lit < -0.4 ? c.D : c.B);
            }
            f.r(19, 18, 2, 4, c.D);
            f.d(20, 13.5, 2.2, METAL);
            if (dmg >= 1) { dents(f, c, [[13, 11, 2], [27, 16], [15, 17, 2]]); f.line(24, 8, 28, 12, c.D); }
            if (dmg >= 2) {
                f.clear(33, 12, 7, 2);
                f.d(14, 15, 1.6, [20, 20, 26]); f.d(26, 10, 1.2, [20, 20, 26]);
                dents(f, c, [[17, 19, 2], [24, 7], [9, 12]]);
                f.line(15, 3, 18, 7, c.D);
            }
        } else {
            // Hover ship: deck, swept wings, tail fins, two thrusters.
            f.r(3, 1, 2, 6, c.D); f.r(35, 1, 2, 6, c.D);
            f.r(3, 0, 2, 1, RED); f.r(35, 0, 2, 1, RED);
            f.r(5, 6, 30, 6, c.B); f.r(5, 6, 30, 1, c.L);
            for (var k = 0; k < 6; k++) { f.r(5 - k, 6 + k, k, 1, c.B); f.r(35, 6 + k, k, 1, c.B); }
            f.r(0, 11, 40, 2, c.D);
            f.r(13, 6, 14, 1, METAL);
            f.d(12, 9.5, 3, METAL); f.d(28, 9.5, 3, METAL);
            f.d(12, 9.5, 1.7, [26, 26, 36]); f.d(28, 9.5, 1.7, [26, 26, 36]);
            if (dmg >= 1) { dents(f, c, [[7, 8, 2], [20, 10], [33, 9]]); f.line(17, 7, 21, 11, c.D); }
            if (dmg >= 2) {
                f.clear(35, 0, 2, 4); f.clear(0, 11, 4, 2);
                dents(f, c, [[22, 8, 2], [8, 10], [31, 11, 2]]);
                f.r(18, 8, 2, 2, [24, 22, 24]);
            }
        }
        return { back: back.outline(), front: f.outline(), gunner: buildGunner(kind, variant) };
    }
    function vehSprites(kind, variant, dmg) {
        var key = kind + '|' + variant + '|' + dmg;
        if (!vehCache[key]) vehCache[key] = buildVehicle(kind, variant, dmg);
        return vehCache[key];
    }
    // Where the vehicle is drawn: its top-left, with a hover bob for the sub and ship.
    function vehTop(kind) {
        var v = VEH[kind], y = H - 2 - v.h;
        if (kind === 'sub') y += Math.round(Math.sin(clock * 0.0025));
        if (kind === 'ship') y -= 4 + Math.round(Math.sin(clock * 0.004) * 1.2);
        return y;
    }
    function pivotY() { var k = vehKindNow; return H - 2 - VEH[k].h + VEH[k].piv[1] - (k === 'ship' ? 4 : 0); }
    function pivotX(c) { var v = VEH[vehKindNow]; return c.x - Math.round(v.w / 2) + v.piv[0]; }
    function addPuff(x, y, vx, vy, r, life, col) {
        if (puffs.length > 60) puffs.shift();
        puffs.push({ x: x, y: y, vx: vx, vy: vy, r: r, life: life, max: life, col: col });
    }
    function drawPuffs() {
        var dt = Math.min(0.05, Math.max(0, (clock - puffClock) / 1000));
        puffClock = clock;
        for (var i = puffs.length - 1; i >= 0; i--) {
            var q = puffs[i];
            q.life -= dt;
            if (q.life <= 0) { puffs.splice(i, 1); continue; }
            q.x += q.vx * dt; q.y += q.vy * dt;
            var t = 1 - q.life / q.max, r = Math.max(1, Math.round(q.r * (0.6 + t)));
            pctx.globalAlpha = (1 - t) * 0.75;
            pctx.fillStyle = q.col;
            pctx.fillRect(Math.round(q.x - r / 2), Math.round(q.y - r / 2), r, r);
        }
        pctx.globalAlpha = 1;
    }
    // The jeep, seen from behind and a little above, as if you were following
    // it up the road: tailgate with a spare tyre, bumper and big rear tyres in
    // front; the open tub, seats, roll bar and windshield beyond. The gunner
    // stands in the back behind a gun on a post. All colours but the metal and
    // tyres come from the theme.
    var GOLD = [226, 170, 64], GLASS = [160, 210, 235], SEAT = [52, 54, 62];
    var GUNNER_BIG = [
        '.....HHHHHH.....',
        '....HHHHHHHH....',
        '...HHHHHHHHHH...',
        '...HHHHHHHHHH...',
        '...HHHHHHHHHH...',
        '..SHHHHHHHHHHS..',
        '...HHHHHHHHHH...',
        '....HHHHHHHH....',
        '......SSSS......',
        '...BBBBBBBBBB...',
        '.BBBBBBBBBBBBBB.',
        'BBBBBBBBBBBBBBBB',
        'BBBBBBBBBBBBBBBB',
        'BBBBBBBBBBBBBBBB',
        '.BBBBBBBBBBBBBB.',
        '..BBBBBBBBBBBB..',
        '..BBBBBBBBBBBB..',
        '..BBBBBBBBBBBB..',
        '..PPPPPPPPPPPP..',
        '..PPPPPPPPPPPP..',
        '..PPPPP..PPPPP..',
        '..PPPPP..PPPPP..',
    ];
    function buildBigGunner(variant) {
        var shirt = variant === 'opp' ? OPP_RGB : T.primary;
        var cols = { H: [66, 46, 34], S: [241, 194, 150], B: shirt, P: [52, 62, 88] };
        var p = pixCanvas(16, 22);
        GUNNER_BIG.forEach(function (row, y) {
            for (var x = 0; x < row.length; x++) if (cols[row[x]]) p.r(x, y, 1, 1, cols[row[x]]);
        });
        var fold = mix(shirt, BLACK, 0.25);
        p.r(0, 11, 1, 3, fold); p.r(15, 11, 1, 3, fold);
        p.r(7, 12, 2, 5, mix(shirt, BLACK, 0.12));          // the back's crease
        p.r(4, 1, 3, 1, [92, 66, 48]); p.r(3, 2, 2, 1, [92, 66, 48]);   // light on the hair
        return p.outline();
    }
    function buildJeep(variant, dmg) {
        var base = variant === 'opp' ? mix(OPP_RGB, BLACK, 0.15) : variant === 'hurt' ? T.error
            : variant === 'ice' ? [120, 190, 255] : mix(T.primary, BLACK, 0.22);
        var c = { B: base, L: mix(base, WHITE, 0.28), D: mix(base, BLACK, 0.35), F: mix(base, BLACK, 0.62) };
        var v = VEH.jeep, back = pixCanvas(v.w, v.h), f = pixCanvas(v.w, v.h);
        var x, y;
        // Far: the front tyres, the windshield.
        back.r(6, 10, 6, 10, TYRE); back.r(52, 10, 6, 10, TYRE);
        back.r(14, 2, 2, 12, METAL); back.r(48, 2, 2, 12, METAL); back.r(14, 2, 36, 2, METAL);
        back.r(14, 2, 36, 1, mix(METAL, WHITE, 0.3));
        back.r(16, 4, 32, 9, GLASS, 0.6);
        back.line(20, 12, 27, 5, WHITE); back.line(23, 12, 30, 5, WHITE);
        if (dmg >= 1) { back.line(38, 4, 42, 9, WHITE); back.line(42, 9, 46, 7, WHITE); }
        if (dmg >= 2) back.clear(36, 4, 10, 5);
        // The tub: a trapezoid wider toward you, its floor dark inside.
        for (y = 12; y < 30; y++) {
            var t = (y - 12) / 18, l = Math.round(11 - 6 * t), r = Math.round(52 + 6 * t);
            back.r(l, y, r - l + 1, 1, c.B);
            if (y >= 14) { back.r(l + 2, y, 1, 1, c.D); back.r(r - 2, y, 1, 1, c.D); back.r(l + 3, y, r - l - 5, 1, c.F); }
        }
        back.r(11, 12, 42, 1, c.L); back.r(13, 13, 38, 1, c.D);
        // Front seats.
        [17, 38].forEach(function (sx) {
            back.r(sx, 10, 9, 10, SEAT); back.r(sx, 10, 9, 1, mix(SEAT, WHITE, 0.25));
            back.r(sx + 4, 12, 1, 7, mix(SEAT, BLACK, 0.3));
        });
        // Roll bar.
        back.r(9, 8, 2, 17, METAL); back.r(53, 8, 2, 17, METAL);
        if (dmg >= 2) { back.r(9, 8, 22, 2, METAL); back.r(31, 10, 24, 2, METAL); back.r(29, 9, 3, 2, METAL); }
        else { back.r(9, 8, 46, 2, METAL); back.r(9, 8, 46, 1, mix(METAL, WHITE, 0.3)); }
        // Near: fenders over the rear tyres, tailgate, lights, spare tyre, bumper.
        f.r(0, 27, 12, 3, [92, 96, 106]); f.r(52, 27, 12, 3, [92, 96, 106]);
        f.r(0, 27, 12, 1, [130, 134, 144]); f.r(52, 27, 12, 1, [130, 134, 144]);
        f.r(5, 30, 54, 11, c.B); f.r(5, 30, 54, 1, c.L); f.r(5, 40, 54, 1, c.D);
        f.r(5, 31, 1, 9, c.D); f.r(58, 31, 1, 9, c.D);
        f.r(12, 37, 40, 1, c.D);
        f.r(7, 32, 3, 4, RED); f.r(7, 32, 1, 1, [255, 160, 150]);
        f.r(54, 32, 3, 4, dmg >= 1 ? [60, 40, 40] : RED); if (!dmg) f.r(54, 32, 1, 1, [255, 160, 150]);
        f.d(32, 34.5, 6.2, TYRE); f.d(32, 34.5, 3.6, GOLD); f.d(32, 34.5, 1.6, [60, 50, 40]);
        f.r(1, 41, 62, 3, [150, 156, 166]); f.r(1, 41, 62, 1, [196, 200, 208]); f.r(1, 43, 62, 1, [96, 100, 110]);
        f.r(1, 41, 3, 3, [40, 40, 46]); f.r(60, 41, 3, 3, [40, 40, 46]);
        f.r(28, 42, 8, 2, [226, 214, 140]);
        if (dmg >= 1) {
            [[13, 33, 2], [46, 35], [20, 39, 2], [50, 32], [40, 38]].forEach(function (q) { f.r(q[0], q[1], q[2] || 1, 1, c.D); });
            f.line(41, 31, 47, 37, c.D);
        }
        if (dmg >= 2) {
            f.clear(1, 41, 14, 3);                              // the left of the bumper is gone
            f.clear(48, 41, 15, 3); f.r(48, 42, 9, 1, [150, 156, 166]); f.r(55, 43, 8, 2, [150, 156, 166]);
            f.clear(33, 27, 8, 6);                              // the spare tyre half torn off
            f.clear(53, 30, 6, 4);                              // a bite out of the corner
            [[15, 34, 3], [22, 31, 2], [44, 39, 2], [8, 38]].forEach(function (q) { f.r(q[0], q[1], q[2] || 1, 2, [24, 22, 24]); });
        }
        return { back: back.outline(), front: f.outline(), gunner: buildBigGunner(variant) };
    }
    function drawBigTyre(x, y) {
        pctx.fillStyle = css(TYRE);
        pctx.fillRect(x + 1, y, 8, 1);
        pctx.fillRect(x, y + 1, 10, 14);
        pctx.fillRect(x + 1, y + 15, 8, 1);
        pctx.fillStyle = css(mix(TYRE, WHITE, 0.2));
        var off = ((cam * TREAD_SPEED) % 4 + 4) % 4;
        for (var ty = 4 - off; ty < 15; ty += 4) { pctx.fillRect(x + 1, y + Math.round(ty), 3, 1); pctx.fillRect(x + 6, y + Math.round(ty) + 1, 3, 1); }
    }
    // A gun: barrel from (px, py) along the aim, with an outline, cooling
    // holes, a receiver and an ammo box, and the flash when it fires.
    function drawGun(c, px, py, len, w0, w1, col, ammo, flashCol) {
        var ux = Math.sin(c.aim), uy = -Math.cos(c.aim), i, t, w;
        pctx.fillStyle = css(OUTLINE);
        for (i = 0; i <= len; i++) { t = i / len; w = Math.round(w0 + (w1 - w0) * t) + 2; pctx.fillRect(Math.round(px + ux * i - w / 2), Math.round(py + uy * i - w / 2), w, w); }
        pctx.fillStyle = css(col);
        for (i = 0; i <= len; i++) { t = i / len; w = Math.round(w0 + (w1 - w0) * t); pctx.fillRect(Math.round(px + ux * i - w / 2), Math.round(py + uy * i - w / 2), w, w); }
        pctx.fillStyle = css(mix(col, WHITE, 0.4));
        for (i = 3; i < len - 1; i += 2) pctx.fillRect(Math.round(px + ux * i), Math.round(py + uy * i), 1, 1);
        if (w0 >= 5) {
            pctx.fillStyle = css(OUTLINE);
            pctx.fillRect(Math.round(px) - 4, Math.round(py) - 2, 8, 6);
            pctx.fillStyle = css(mix(col, BLACK, 0.15));
            pctx.fillRect(Math.round(px) - 3, Math.round(py) - 1, 6, 4);
            pctx.fillStyle = css(mix(col, WHITE, 0.25));
            pctx.fillRect(Math.round(px) - 3, Math.round(py) - 1, 6, 1);
            pctx.fillStyle = css(ammo);
            pctx.fillRect(Math.round(px) - 7, Math.round(py), 3, 4);
        } else {
            pctx.fillStyle = css(ammo);
            pctx.fillRect(Math.round(px) - 4, Math.round(py), 3, 3);
        }
        var mx = px + ux * len, my = py + uy * len;
        if (clock < c.flash) {
            var big = w0 >= 5 ? 2 : 1;
            pctx.fillStyle = flashCol;
            pctx.fillRect(Math.round(mx) - big, Math.round(my) - big, big * 2 + 1, big * 2 + 1);
            pctx.fillRect(Math.round(mx + ux * (3 + big)), Math.round(my + uy * (3 + big)), big, big);
            pctx.fillRect(Math.round(mx - uy * (2 + big)), Math.round(my + ux * (2 + big)), 1, 1);
            pctx.fillRect(Math.round(mx + uy * (2 + big)), Math.round(my - ux * (2 + big)), 1, 1);
        }
    }
    function drawArms(c, shoulders, hands) {
        var shirt = c.mine ? T.primary : OPP_RGB, sleeve = css(mix(shirt, BLACK, 0.25)), skin = 'rgb(241,194,150)';
        shoulders.forEach(function (s, k) {
            var hx = hands[k][0], hy = hands[k][1], n = Math.max(1, Math.ceil(Math.max(Math.abs(hx - s[0]), Math.abs(hy - s[1]))));
            pctx.fillStyle = sleeve;
            for (var j = 0; j < n; j++) pctx.fillRect(Math.round(s[0] + (hx - s[0]) * j / n), Math.round(s[1] + (hy - s[1]) * j / n), 2, 2);
            pctx.fillStyle = skin;
            pctx.fillRect(Math.round(hx), Math.round(hy), 2, 2);
        });
    }
    function drawCannon(c) {
        var kind = vehKindNow, v = VEH[kind], dmg = damage(c);
        var hurt = c.mine && clock < hurtUntil && ((clock / 90) | 0) % 2 === 0;
        var ice = clock < c.frozen;
        var sp = vehSprites(kind, hurt ? 'hurt' : ice ? 'ice' : c.mine ? 'me' : 'opp', dmg);
        // A crash knocks the vehicle: it dips toward you and settles.
        var jt = c.mine ? (clock - joltAt) / 260 : 1;
        var jolt = jt < 1 ? Math.round(Math.sin(jt * Math.PI) * 3) : 0;
        var x0 = c.x - Math.round(v.w / 2), y0 = vehTop(kind) + jolt;
        var rolling = state === 'run' || state === 'rewind' || state === 'reset';
        if (kind === 'ship') {         // its shadow on the ground
            pctx.globalAlpha = 0.25;
            pctx.fillStyle = css(BLACK);
            pctx.fillRect(x0 + 6, H - 3, v.w - 12, 2);
            pctx.globalAlpha = 1;
        }
        var px, py, ux = Math.sin(c.aim), uy = -Math.cos(c.aim);
        if (kind === 'jeep') {
            // Tyres, the far half, the gun on its post, the gunner behind it
            // holding its two grips, then the tailgate end.
            drawBigTyre(x0 + 1, y0 + 31); drawBigTyre(x0 + 53, y0 + 31);
            pctx.drawImage(sp.back, x0, y0);
            px = x0 + v.piv[0]; py = y0 + v.piv[1];
            pctx.fillStyle = css(OUTLINE);
            pctx.fillRect(px - 2, py, 4, y0 + v.mount - py);
            pctx.fillStyle = css([90, 94, 106]);
            pctx.fillRect(px - 1, py, 2, y0 + v.mount - py);
            drawGun(c, px, py, v.gun * (1 - c.recoil * 0.25), 5, 3, [70, 74, 86], [96, 100, 60], 'rgb(255,236,150)');
            pctx.drawImage(sp.gunner, x0 + v.charX, y0 + v.charY);
            var gx = x0 + v.charX, gy = y0 + v.charY + 11;
            drawArms(c, [[gx + 1, gy], [gx + 13, gy]], [[px - 4 - Math.round(ux), py + 3], [px + 1 - Math.round(ux), py + 3]]);
            pctx.drawImage(sp.front, x0, y0);
        } else {
            pctx.drawImage(sp.back, x0, y0);
            pctx.drawImage(sp.gunner, x0 + v.charX, y0 + v.charY);
            // The gun: a post from the vehicle up to the pivot, then the barrel.
            px = x0 + v.piv[0]; py = y0 + v.piv[1];
            var gunCol = kind === 'ship' ? [210, 230, 245] : kind === 'sub' ? [150, 120, 60] : [70, 74, 86];
            pctx.fillStyle = css(mix(gunCol, BLACK, 0.3));
            pctx.fillRect(px, py, 2, y0 + v.mount - py);
            var len = 13 * (1 - c.recoil * 0.25);
            var i, t, w;
            pctx.fillStyle = css(OUTLINE);
            for (i = 0; i <= len; i++) {
                t = i / len; w = Math.round(4 + (2 - 4) * t) + 2;
                pctx.fillRect(Math.round(px + 1 + ux * i - w / 2), Math.round(py + uy * i - w / 2), w, w);
            }
            pctx.fillStyle = css(gunCol);
            for (i = 0; i <= len; i++) {
                t = i / len; w = Math.round(4 + (2 - 4) * t);
                pctx.fillRect(Math.round(px + 1 + ux * i - w / 2), Math.round(py + uy * i - w / 2), w, w);
            }
            pctx.fillStyle = css(mix(gunCol, WHITE, 0.4));
            for (i = 2; i < len - 1; i += 2) pctx.fillRect(Math.round(px + 1 + ux * i), Math.round(py + uy * i), 1, 1);
            // Ammo box at the breech.
            pctx.fillStyle = css(kind === 'ship' ? [80, 200, 240] : [96, 100, 60]);
            pctx.fillRect(px - 3, py, 3, 3);
            var mx = px + 1 + ux * len, my = py + uy * len;
            if (clock < c.flash) {
                pctx.fillStyle = kind === 'ship' ? 'rgb(140,240,255)' : 'rgb(255,236,150)';
                pctx.fillRect(Math.round(mx) - 1, Math.round(my) - 1, 3, 3);
                pctx.fillRect(Math.round(mx + ux * 3), Math.round(my + uy * 3), 1, 1);
                pctx.fillRect(Math.round(mx - uy * 2), Math.round(my + ux * 2), 1, 1);
                pctx.fillRect(Math.round(mx + uy * 2), Math.round(my - ux * 2), 1, 1);
            }
            // Arms from the shoulders to the grip and the barrel.
            var shirt = c.mine ? T.primary : OPP_RGB, sleeve = css(mix(shirt, BLACK, 0.25)), skin = 'rgb(241,194,150)';
            var sx = x0 + v.charX, sy = y0 + v.charY + 8;
            var hands = [[px, py + 1], [px + 1 + ux * 5, py + uy * 5]];
            [[sx + 10, sy], [sx + 1, sy]].forEach(function (s, k) {
                var hx = hands[k][0], hy = hands[k][1], n = Math.max(1, Math.ceil(Math.max(Math.abs(hx - s[0]), Math.abs(hy - s[1]))));
                pctx.fillStyle = sleeve;
                for (var j = 0; j < n; j++) pctx.fillRect(Math.round(s[0] + (hx - s[0]) * j / n), Math.round(s[1] + (hy - s[1]) * j / n), 2, 2);
                pctx.fillStyle = skin;
                pctx.fillRect(Math.round(hx), Math.round(hy), 2, 2);
            });
            pctx.drawImage(sp.front, x0, y0);
        }
        // Live bits: propeller, thrusters.
        if (kind === 'sub') {
            var a = clock * (rolling ? 0.02 : 0.006);
            pctx.fillStyle = css(METAL);
            for (var b = 0; b < 3; b++) {
                var ba = a + b * Math.PI * 2 / 3;
                for (var r = 2; r <= 5; r++) pctx.fillRect(Math.round(x0 + 20 + Math.cos(ba) * r) - 1, Math.round(y0 + 13 + Math.sin(ba) * r), 2, 1);
            }
        }
        if (kind === 'ship') {
            var fl = 0.6 + 0.4 * Math.sin(clock * 0.05);
            [12, 28].forEach(function (nx) {
                pctx.globalAlpha = 0.5 * fl;
                pctx.fillStyle = 'rgb(90,220,255)';
                pctx.fillRect(x0 + nx - 3, y0 + 7, 6, 6);
                pctx.globalAlpha = 1;
                pctx.fillStyle = 'rgb(220,250,255)';
                pctx.fillRect(x0 + nx - 1, y0 + 9, 2, 2);
            });
        }
        // Damage: smoke (bubbles under water, sparks in space) and fire.
        if (dmg && c.mine && state !== 'paused' && clock >= puffAt) {
            puffAt = clock + (dmg >= 2 ? 110 : 340);
            var ex = x0 + v.w * (0.55 + Math.random() * 0.3), ey = y0 + (kind === 'jeep' ? 12 : 6);
            if (kind === 'sub') addPuff(ex, ey, (Math.random() - 0.5) * 6, -14 - Math.random() * 10, 2, 1.2, 'rgba(200,240,255,0.9)');
            else addPuff(ex, ey, (Math.random() - 0.5) * 8, -10 - Math.random() * 8, dmg >= 2 ? 3 : 2, 1.1, dmg >= 2 ? 'rgb(40,38,40)' : 'rgb(140,140,140)');
            if (kind !== 'jeep' && dmg >= 2 && Math.random() < 0.5) addPuff(ex, ey, (Math.random() - 0.5) * 40, -20 - Math.random() * 20, 1, 0.35, 'rgb(255,220,120)');
        }
        if (dmg >= 2 && c.mine && kind !== 'sub') {
            var fx0 = x0 + (kind === 'jeep' ? 50 : 18), fy0 = y0 + (kind === 'jeep' ? 30 : 8);
            pctx.fillStyle = ((clock / 70) | 0) % 2 ? 'rgb(255,190,60)' : 'rgb(255,120,40)';
            pctx.fillRect(fx0, fy0 - 2, 2, 2);
            pctx.fillRect(fx0 + (((clock / 110) | 0) % 2), fy0 - 3 - (((clock / 90) | 0) % 2), 1, 1);
        }
    }
    // Balls fly in a slight arc and shrink with distance.
    function drawShots() {
        for (var i = 0; i < shots.length; i++) {
            var b = shots[i];
            var tx = b.clash ? b.tx : shapeX(b.shape), ty = b.clash ? b.ty : shapeCY(b.shape);
            var col = b.who === meIdx() ? T.primaryCss : T.oppCss;
            var arc = Math.min(H * 0.08, Math.abs(ty - b.sy) * 0.25);
            for (var tr = 2; tr >= 0; tr--) {
                var t = clamp((clock - b.t) / SHOT_MS - tr * 0.1, 0, 1);
                var x = b.sx + (tx - b.sx) * t;
                var y = b.sy + (ty - b.sy) * t - Math.sin(t * Math.PI) * arc;
                var r = Math.max(1, Math.round((b.final ? 3 : 2) * (1 - t * 0.5)));
                pctx.globalAlpha = 1 - tr * 0.35;
                pctx.fillStyle = tr ? col : T.whiteCss;
                pctx.fillRect(Math.round(x) - (r >> 1), Math.round(y) - r, r, r * 2);
                pctx.fillRect(Math.round(x) - r, Math.round(y) - (r >> 1), r * 2, r);
            }
        }
        pctx.globalAlpha = 1;
    }
    function drawShards() {
        for (var i = 0; i < PARTICLES; i++) {
            if (pLife[i] <= 0) continue;
            pctx.globalAlpha = Math.min(1, pLife[i] / pMax[i] * 1.6);
            pctx.fillStyle = pCol[i];
            var c = Math.cos(pAng[i]), s = Math.sin(pAng[i]);
            for (var k = 0; k < pLen[i]; k++) pctx.fillRect(Math.round(pX[i] + c * k), Math.round(pY[i] + s * k), 1, 1);
        }
        pctx.fillStyle = T.whiteCss;
        for (var r = 0; r < rings.length; r++) {
            var ring = rings[r];
            pctx.globalAlpha = Math.max(0, ring.life);
            for (var k2 = 0; k2 < 18; k2++) {
                var a = k2 / 18 * Math.PI * 2;
                pctx.fillRect(Math.round(ring.x + Math.cos(a) * ring.r), Math.round(ring.y + Math.sin(a) * ring.r), 1, 1);
            }
        }
        pctx.globalAlpha = 1;
    }
    function drawWords() {
        wctx.clearRect(0, 0, el.words.width, el.words.height);
        var scale = PX * dpr;
        for (var i = 0; i < shapes.length; i++) {
            var s = shapes[i];
            if (s.st !== 'live') continue;
            var a = shapeAlpha(s);
            if (a <= 0) continue;
            var n = Math.min(1, nearness(s.z));
            var size = Math.round((11 + 8 * n) * dpr);
            wctx.font = '700 ' + size + 'px ' + fontStack;
            var x = shapeX(s) * scale;
            var y = (rowY(s.z, s.row) + shapeH(s.z) * 0.08) * scale + 3 * dpr;
            var full = wctx.measureText(s.word).width;
            var done = s.word.slice(0, s.typed);
            var rest = s.word.slice(s.typed);
            var doneW = done ? wctx.measureText(done).width : 0;
            var left = Math.round(x - full / 2);
            var blockedMe = mode === 'match' && s.blocked && s.blocked[match.me];
            if (mode === 'match' && s.prog) {
                // The rival's progress: an underline in their colour.
                var op = s.prog[1 - match.me];
                if (op > 0) {
                    wctx.globalAlpha = a;
                    wctx.fillStyle = T.oppCss;
                    var ow = wctx.measureText(s.word.slice(0, op)).width;
                    var thick = (blockedMe ? 3 : 2) * dpr;
                    wctx.fillRect(left, y + size + 2 * dpr, ow, thick);
                }
            }
            wctx.globalAlpha = a * (s === target ? 1 : 0.55 + 0.45 * n);
            wctx.lineWidth = 3 * dpr;
            wctx.strokeStyle = T.outline;
            wctx.strokeText(s.word, left, y);
            if (done) {
                wctx.fillStyle = blockedMe ? T.mutedCss : T.primaryCss;
                wctx.fillText(done, left, y);
            }
            var cubeOff = s.kind === 'cube' && held >= 0;
            wctx.fillStyle = s.err && clock - s.err < 160 ? T.errorCss : blockedMe || cubeOff ? T.mutedCss
                : s.kind === 'cube' ? T.cubeCss : s.kind === 'bomb' ? T.bombCss : s === target ? T.strongCss : T.textCss;
            wctx.fillText(rest, left + doneW, y);
        }
        wctx.globalAlpha = 1;
    }
    function byDepth(a, b) { return b.z - a.z; }
    function draw() {
        pctx.clearRect(0, 0, W, H);
        if (maps) drawBackdrop();
        var kind = vehKind();
        if (kind !== vehKindNow) {
            vehKindNow = kind;
            // A puff as it changes into the next vehicle.
            var cx = cannonX, cy = H - 24;
            rings.push({ x: cx, y: cy, r: 4, max: 34, life: 1 });
            for (var pi = 0; pi < 14; pi++) addPuff(cx + (Math.random() - 0.5) * 30, cy + (Math.random() - 0.5) * 12, (Math.random() - 0.5) * 30, -10 - Math.random() * 20, 4, 0.7, 'rgb(230,230,236)');
        }
        engineTick();
        var shaking = clock < shakeUntil;
        var shake = shaking ? Math.round((Math.random() - 0.5) * 4) : 0;
        var shakeY = shaking ? Math.round((Math.random() - 0.5) * 3) : 0;
        pctx.save();
        pctx.translate(shake, shakeY);
        drawWorld();
        shapes.sort(byDepth);
        for (var i = 0; i < shapes.length; i++) drawShape(shapes[i]);
        drawShots();
        if (mode === 'match') drawCannon(opp);
        drawCannon(myCart());
        drawPuffs();
        drawShards();
        pctx.restore();
        drawWords();
    }

    // ── Loop ──
    var raf = 0;
    var lastFrame = 0;
    function frame(now) {
        if (!el) { raf = 0; return; }
        raf = requestAnimationFrame(frame);
        var dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
        lastFrame = now;
        clock = now;
        if (view === 'intro') { drawIntro(now); return; }
        if (state !== 'paused') update(dt);
        draw();
        renderPower();
    }
    function startLoop() {
        if (raf) return;
        lastFrame = clock = performance.now();
        raf = requestAnimationFrame(frame);
    }
    function stopLoop() {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        engineStop();
    }

    // ── HUD / views ──
    function renderHud() {
        if (!el) return;
        if (mode === 'match' && match) {
            var me = match.me;
            el.score.innerHTML = '<span class="ts-me">' + match.coins[me] + '</span><span class="ts-vs">vs</span>' +
                '<span class="ts-opp">' + match.coins[1 - me] + '</span>';
            var left = match.startPerf ? Math.max(0, MATCH_CAP_MS - Math.max(0, clock - match.startPerf)) : MATCH_CAP_MS;
            var secs = Math.ceil(left / 1000);
            el.level.textContent = 'vs ' + match.oppName + ' · first to ' + match.goal + ' · ' +
                Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
            el.coins.innerHTML = coinHtml(15) + '<span>' + (match.coins[me] + (match.bonus[me] || 0)) + '</span>';
            el.xp.innerHTML = '<span class="ts-xp-tag">XP</span><span>' + match.xp[me] + '</span>';
            el.lives.hidden = true;
            el.lvbar.hidden = true;
            return;
        }
        el.lives.hidden = false;
        el.score.textContent = String(kills);
        el.level.textContent = 'Level ' + level;
        var into = kills - (level - 1) * KILLS_PER_LEVEL;
        var pct = Math.round(clamp(into / KILLS_PER_LEVEL, 0, 1) * 100);
        el.lvbar.hidden = false;
        el.lvbar.firstChild.style.width = pct + '%';
        el.lvbar.setAttribute('aria-valuenow', String(pct));
        el.lvbar.title = (KILLS_PER_LEVEL - into) + ' more to level ' + (level + 1);
        el.coins.innerHTML = coinHtml(15) + '<span>' + coins + '</span>';
        el.xp.innerHTML = '<span class="ts-xp-tag">XP</span><span>' + xp + '</span>';
        var heart = '<img alt="" src="' + heartIcon() + '" width="22" height="20"';
        var html = '';
        for (var i = 0; i < LIVES; i++) html += heart + (i >= lives ? ' class="is-lost"' : '') + '>';
        el.lives.innerHTML = html;
        el.lives.setAttribute('aria-label', lives + ' of ' + LIVES + ' hearts');
    }
    var bannerTimer = 0;
    function banner(text) {
        clearTimeout(bannerTimer);
        el.banner.textContent = text;
        el.banner.className = 'ts-banner';
        void el.banner.offsetWidth;
        el.banner.className = 'ts-banner is-on';
        bannerTimer = later(function () { if (el) el.banner.className = 'ts-banner'; }, 1500);
    }
    function setHint(text, alert) {
        el.hint.textContent = text || '';
        el.hint.classList.toggle('is-alert', !!alert);
    }
    // The mouse pointer hides while you type and comes back when you move it (as on the home page).
    function hideCursor() {
        var c = window.usertypoTypingCursor;
        if (c && c.noteTypingActivity) c.noteTypingActivity();
    }
    function showCursor() {
        var c = window.usertypoTypingCursor;
        if (c && c.show) c.show();
    }
    function show(name) {
        view = name;
        if (name !== 'game') showCursor();
        if (window.usertypoPageScrollbar) setTimeout(function () { if (window.usertypoPageScrollbar) window.usertypoPageScrollbar.refresh(); }, 60);
        el.intro.hidden = name !== 'intro';
        el.game.hidden = name !== 'game';
        el.bg.hidden = name !== 'game' || !maps;
        el.stats.hidden = name !== 'stats';
        el.hudMid.hidden = name !== 'game';
        el.hudRight.hidden = name !== 'game';
        // In a game or its results, the back link goes to the rules; on the rules, to Minigames.
        var toRules = name !== 'intro';
        el.backLabel.textContent = toRules ? 'Rules' : 'Minigames';
        if (toRules) { el.back.setAttribute('href', '#rules'); el.back.removeAttribute('data-spa-link'); }
        else { el.back.setAttribute('href', '/minigames'); el.back.setAttribute('data-spa-link', ''); }
        if (name === 'game' || name === 'intro') startLoop(); else stopLoop();
    }
    // Back to the rules. Leaving an online match forfeits it (the rival wins).
    function backToRules() {
        if (match) leaveMatch();
        else settleRun();
        clearTimeout(overTimer);
        target = null;
        state = 'idle';
        show('intro');
    }
    function renderRules() {
        var li = function (icon, html) { return '<li>' + icon + '<span>' + html + '</span></li>'; };
        var shape = function (k, ph) {
            return '<span class="ts-ico"><canvas width="24" height="24" data-k="' + k + '" data-ph="' + ph + '"></canvas></span>';
        };
        var pu = function (inner) { return '<span class="ts-pu">' + inner + '</span>'; };
        var ms = function (name) { return '<span class="material-symbols-outlined" aria-hidden="true">' + name + '</span>'; };
        var text = function (html) { return '<li><span>' + html + '</span></li>'; };
        var key = function (k, what) { return '<kbd>' + k + '</kbd><span>' + what + '</span>'; };
        el.rules.innerHTML =
            '<section><h4>Shapes</h4><ul class="ts-rules">' +
                li(shape('tri', 0.4), '<b>Triangles</b>: 3-4 letter words · 3 coins') +
                li(shape('dia', 2.1), '<b>Diamonds</b>: 5-6 letter words · 5 coins') +
                li(shape('orb', 4.2), '<b>Spiky orbs</b>: 7+ letter words · 8 coins') +
                li(shape('cube', 1.3), '<b>Green cubes</b>: faster than the rest. Type the word to grab a power-up.') +
                li(shape('bomb', 2.8), '<b style="color:rgb(255,72,60)">Bombs: don\u2019t type them!</b> Finish one and it blows up your cart: ' +
                    'a heart in solo, frozen for 3 seconds in 2-player. Leave it and it rolls past.') +
            '</ul></section>' +
            '<section><h4>Power-ups</h4><ul class="ts-rules">' +
                li(pu('2x'), '<b>2x coins</b> for 15 seconds') +
                li(pu('XP'), '<b>2x XP</b> for 15 seconds') +
                li(pu(ms('block')), '<b>Freeze rival</b>: their keys stop for 3 seconds (2-player)') +
                li(pu(ms('all_inclusive')), '<b>Unlimited ammo</b>: your cannon clears the field by itself for 5 seconds') +
            '</ul></section>' +
            '<section><h4>How it works</h4><ul class="ts-rules is-text">' +
                text('Your cart rolls forward once you start typing. Every letter fires a ball and earns <b>1 XP</b>; the last one shatters the shape and pays its coins.') +
                text('A shape that reaches your cart crashes in and knocks you back. You have <b>3 hearts</b>.') +
                text('Every ' + KILLS_PER_LEVEL + ' shapes is a new level: shapes come <b>faster and closer together</b>, and longer, harder words join in.') +
                text('You hold one power-up at a time, and it is lost when the round ends.') +
                text('<b>2-player</b>: you both get the same shapes. Finish a word first to take its coins; get ahead on a word and your rival\u2019s balls bounce off yours. First to the coin goal wins.') +
            '</ul></section>' +
            '<section><h4>Keys</h4><div class="ts-keys">' +
                key('a-z', 'Type the word on a shape') +
                key('Backspace', 'Take back a letter') +
                key('\\', 'Drop the word you are on and pick another') +
                key('Enter', 'Use your power-up') +
                key('Esc', 'Pause (solo)') +
                key('Tab', 'Restart (solo)') +
            '</div></section>';
    }
    // The rules' shapes float and turn the way they do in the game.
    function drawIntro(now) {
        var list = el.rules.querySelectorAll('canvas[data-k]');
        for (var i = 0; i < list.length; i++) {
            var c = list[i], g = c.getContext('2d');
            var k = c.dataset.k, ph = Number(c.dataset.ph) || 0;
            var h = Math.round(c.height * 0.72);
            g.imageSmoothingEnabled = false;
            g.clearRect(0, 0, c.width, c.height);
            var cx = c.width / 2, cy = c.height / 2 + Math.sin(now * 0.0017 + ph) * h * 0.09;
            if (k === 'cube') {
                cubeAt(g, cx, cy, h * 0.36, ph, 1);
                continue;
            }
            if (k === 'bomb') {
                var bs = sprite('bomb', h), pulse = 0.5 + 0.5 * Math.sin(now * 0.014);
                g.globalAlpha = 0.16 + 0.22 * pulse;
                g.fillStyle = PAL.bomb.css[0];
                g.beginPath();
                g.arc(cx - bs.width * 0.04, cy + bs.height * 0.1, bs.height * (0.46 + 0.08 * pulse), 0, Math.PI * 2);
                g.fill();
                g.globalAlpha = 1;
                g.save();
                g.translate(Math.round(cx + (Math.random() - 0.5)), Math.round(cy));
                g.rotate(Math.sin(now * 0.02) * 0.12);
                g.drawImage(bs, -(bs.width >> 1), -(bs.height >> 1));
                var bx = bs.tipX - (bs.width >> 1), by = bs.tipY - (bs.height >> 1);
                for (var q = 0; q < 3; q++) {
                    g.fillStyle = ['rgb(255,240,150)', 'rgb(255,170,40)', 'rgb(255,80,40)'][(Math.random() * 3) | 0];
                    g.fillRect(Math.round(bx + (Math.random() - 0.5) * 3), Math.round(by - Math.random() * 2), 1, 1);
                }
                g.restore();
                continue;
            }
            var spin = 0.0013 * (ph > 3 ? -1 : 1), sx = 1, rot, spr;
            if (k === 'orb') {
                rot = now * spin;
                spr = sprite('orb', h);
            } else if (k === 'dia') {
                rot = Math.sin(now * 0.0011 + ph) * 0.1;
                spr = sprite('dia', h, gemFrame({ spin: spin, phase: ph }));
            } else {
                var co = Math.cos(now * spin + ph);
                sx = (co < 0 ? -1 : 1) * (0.22 + 0.78 * Math.abs(co));
                rot = Math.sin(now * 0.0011 + ph) * 0.12;
                spr = sprite('tri', h);
            }
            g.save();
            g.translate(Math.round(cx), Math.round(cy));
            g.rotate(rot);
            g.scale(sx, 1);
            g.drawImage(spr, -(spr.width >> 1), -(spr.height >> 1));
            g.restore();
        }
    }

    // ── Start / restart ──
    function beginRun() {
        clock = performance.now();
        shapes = [];
        shots = [];
        target = null;
        rings = [];
        for (var i = 0; i < PARTICLES; i++) pLife[i] = 0;
        lives = LIVES; level = 1; kills = 0; coins = 0; xp = 0;
        resetPowers();
        nextCubeAt = 12000 + Math.random() * 8000;
        killsBy = { tri: 0, dia: 0, orb: 0 };
        correctKeys = 0; wrongKeys = 0; missed = 0; wordsDone = 0; playMs = 0;
        aim = 0; recoil = 0;
        cam = 0;
        var p = levelParams(1);
        speed = 1 / p.travel;
        spawnAt(0.95);
        nextSpawnW = 0.95 + p.gap;
        runId = uuid();
        claimed = false;
        ensureLists();
        renderHud();
        state = 'wait';
        setHint('Start typing to roll · \\ drops a word · Esc to pause · Tab to restart');
    }
    function startRun() {
        settleRun();
        clearTimeout(overTimer);
        readTheme();
        heartUrl = null;
        level = 1;
        loadList(0).then(function () {
            if (!el) return;
            show('game');
            resize();
            beginRun();
            if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        });
    }
    function pause() {
        if (mode === 'match' && (!match || match.online)) return;   // online matches never stop
        if (state !== 'run' && state !== 'impact' && state !== 'reset' && state !== 'rewind') return;
        pausedFrom = state;
        pausedAt = performance.now();
        state = 'paused';
        setHint('Paused · press Esc or type to go on');
    }
    function resume() {
        if (state !== 'paused') return;
        var gap = performance.now() - pausedAt;
        state = pausedFrom;
        animStart += gap;
        for (var i = 0; i < shots.length; i++) shots[i].t += gap;
        if (mode === 'match' && match) {
            match.startPerf += gap;
            if (match.bot) match.bot.nextAt += gap;
        }
        setHint('');
        lastFrame = performance.now();
    }
    function gameOver() {
        state = 'over';
        target = null;
        setHint('');
        overTimer = later(function () { showStats(); }, 1100);
    }

    // ── Rewards ──
    // Coins go to the session wallet (js/api/wallet.js; it resets on reload).
    // XP is shown (header count-up and the results box) but not saved.
    async function claimRewards(run) {
        var c = Math.max(0, Math.floor(Number(run.coins) || 0));
        var x = Math.max(0, Math.floor(Number(run.xp) || 0));
        if (c > 0 && window.usertypoWallet && window.usertypoWallet.add) window.usertypoWallet.add(c);
        if (x > 0 && window.usertypoProgression && window.usertypoProgression.expectAward) {
            window.usertypoProgression.expectAward({ xp: x });
        }
        return { coinsAwarded: c, xpGained: x };
    }
    function settleRun() {
        if (claimed || (coins <= 0 && xp <= 0)) {
            claimed = true;
            return Promise.resolve(null);
        }
        claimed = true;
        return claimRewards({ id: runId, coins: coins, xp: xp, ms: playMs }).catch(function (err) {
            console.warn('[type-shooter] rewards', err);
            return { error: true };
        });
    }

    function showStats() {
        if (!el || view !== 'game') return;
        var mins = Math.max(playMs / 1000, 1) / 60;
        var wpm = Math.round(correctKeys / 5 / mins);
        var attempts = correctKeys + wrongKeys;
        var acc = attempts ? Math.round(correctKeys / attempts * 1000) / 10 : 0;
        var secs = Math.round(playMs / 1000);
        var time = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
        var best = saveBest(kills, level);
        saveWpm(wpm, playMs);
        var bestText = best.isNew ? 'New best! Previous ' + best.prev : best.prev ? 'Best ' + best.prev : '';
        var stat = function (v, label) { return '<div class="ts-stat"><b>' + esc(v) + '</b><span>' + label + '</span></div>'; };
        var killed = function (kind, h) { return '<span title="' + KIND[kind].label + 's">' + spriteImg(kind, h) + killsBy[kind] + '</span>'; };
        var earned = coins, earnedXp = xp;
        el.stats.innerHTML =
            '<div class="ts-stats-kicker">Out of hearts</div>' +
            '<div class="ts-stats-sub">Reached level ' + level + '</div>' +
            '<div class="ts-stats-score">' + kills + '</div>' +
            '<div class="ts-stats-best' + (best.isNew ? ' is-new' : '') + '">' + esc(bestText) + '</div>' +
            '<div class="ts-stats-kills">' + killed('tri', 12) + killed('dia', 12) + killed('orb', 10) + '</div>' +
            '<div class="ts-stats-rewards" id="ts-rewards">' + rewardsHtml(earned, earnedXp, 'Saving…') + '</div>' +
            '<div class="ts-stats-row">' +
                stat(wpm, 'WPM') + stat(acc + '%', 'Accuracy') + stat(time, 'Time') +
                stat(wordsDone, 'Words') + stat(wrongKeys + missed, 'Mistakes') +
            '</div>' +
            '<div class="ts-stats-actions">' +
                '<button type="button" class="ts-btn is-primary" data-act="retry">Play again <kbd>Enter</kbd></button>' +
                '<button type="button" class="ts-btn" data-act="menu">Back</button>' +
            '</div>';
        state = 'idle';
        show('stats');
        settleRun().then(function (res) {
            var box = el && el.stats.querySelector('#ts-rewards');
            if (!box) return;
            if (!res) box.innerHTML = rewardsHtml(earned, earnedXp, '');
            else if (res.guest) box.innerHTML = rewardsHtml(earned, earnedXp, 'Sign in to keep your coins and XP');
            else if (res.error || res.skipped) box.innerHTML = rewardsHtml(earned, earnedXp, 'Could not save rewards');
            else box.innerHTML = rewardsHtml(res.coinsAwarded || 0, res.xpGained || 0, '');
        });
    }
    function rewardsHtml(c, x, note) {
        return '<span>' + coinHtml(18) + '+' + c + '</span>' +
            '<span><span class="ts-xp-tag">XP</span>+' + (x || 0) + '</span>' +
            (note ? '<small>' + esc(note) + '</small>' : '');
    }

    // ── Input ──
    function isTypingTarget(t) {
        return !!(t && t.closest && t.closest('input:not([type="range"]), textarea, select, [contenteditable="true"], [contenteditable=""]'));
    }
    function onKey(e) {
        if (!el || isTypingTarget(e.target)) return;
        if (window.usertypoLevelUp && window.usertypoLevelUp.isOpen && window.usertypoLevelUp.isOpen()) return;
        if (el.duo && !el.duo.hidden) {
            if (e.key === 'Escape') { e.preventDefault(); closeDuo(); }
            return;
        }
        if (e.key === 'Tab' && (view === 'game' || view === 'stats')) {
            e.preventDefault();
            e.stopPropagation();
            if (mode === 'match') return;
            if (view === 'game' && state !== 'idle') rewind();
            else startRun();
            return;
        }
        if (view === 'intro' || view === 'stats') {
            if (e.key === 'Enter') {
                e.preventDefault();
                if (view === 'stats' && mode === 'match') again(); else startRun();
            }
            return;
        }
        if (state === 'rewind') { e.preventDefault(); return; }
        if (e.key === 'Escape') {
            e.preventDefault();
            if (state === 'paused') resume(); else pause();
            return;
        }
        if (e.key === 'Backspace') {
            e.preventDefault();
            hideCursor();
            if (state === 'run') {
                if (mode === 'match') target = null;   // let go of the word; your letters on it stay
                else backspace();
            }
            return;
        }
        if (e.key === 'Enter') {
            e.preventDefault();
            usePower();
            return;
        }
        if (e.key === '\\') {
            e.preventDefault();
            if (state === 'run') dropWord();
            return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
        e.preventDefault();
        var k = e.key.toLowerCase();
        if (k < 'a' || k > 'z') return;
        hideCursor();
        if (state === 'paused') resume();
        if (mode === 'match') {
            if (state !== 'run') return;
            clock = performance.now();
            if (clock < fx.frozen) { shakeUntil = clock + 120; return; }
            onLetterMatch(k);
            return;
        }
        if (state === 'wait') {
            state = 'run';
            setHint('');
        }
        if (state !== 'run') return;
        clock = performance.now();
        onLetter(k);
    }

    // ═════════════════════════ 2-player ═════════════════════════
    function mp() {
        var m = window.usertypoMultiplayer;
        return m && typeof m.shooterRequest === 'function' ? m : null;
    }
    function toast(msg, isError) {
        var n = window.usertypoNotifications;
        if (!n || !n.showToast) return;
        if (isError) n.showToast(msg, 'error');
        else n.showToast(msg, 'group');
    }
    function myUserId() {
        var m = window.usertypoMultiplayer;
        var rs = m && m.getReadyState ? m.getReadyState() : null;
        if (rs && rs.userId) return String(rs.userId);
        var st = window.usertypoAuth && window.usertypoAuth.getState ? window.usertypoAuth.getState() : null;
        return st && st.user ? String(st.user.id) : '';
    }
    function isSignedIn() {
        var st = window.usertypoAuth && window.usertypoAuth.getState ? window.usertypoAuth.getState() : null;
        return !!(st && st.isSignedIn && st.user);
    }

    // The shared field for a bot match (online matches get theirs from the server).
    function buildMatchShapes() {
        var a = LISTS[0].buckets || fallback(), b = LISTS[1].buckets;
        var out = [], end = camAt(MATCH_CAP_MS) + 2, wz = 0.95, id = 0;
        while (wz < end && out.length < 2000) {
            var lv = 1 + Math.floor(Math.max(0, wz - FADE_FAR) / LEVEL_SPAN);
            var kind = pickKind(levelParams(lv));
            var bomb = id >= 4 && Math.random() < BOMB_CHANCE;
            if (bomb) kind = Math.random() < 0.5 ? 'tri' : 'dia';
            var pools = [a[kind].length ? a[kind] : fallback()[kind]];
            if (lv >= 3 && b && b[kind].length) pools.push(b[kind]);
            var recent = {};
            for (var j = Math.max(0, out.length - 14); j < out.length; j++) recent[out[j].word[0]] = true;
            var word = '';
            for (var t = 0; t < 40 && !word; t++) {
                var list = pools[(Math.random() * pools.length) | 0];
                var w = list[(Math.random() * list.length) | 0];
                if (w && !recent[w[0]]) word = w;
            }
            if (!word) word = pools[0][(Math.random() * pools[0].length) | 0] || 'type';
            if (bomb && word.length < 4) word = word + word.slice(-1);
            if (bomb) kind = 'bomb';
            var row = 0, wx = 0;
            for (var r = 0; r < 16; r++) {
                row = (Math.random() * ROWS) | 0;
                wx = Math.random() * 1.7 - 0.85;
                var ok = true;
                for (var k = Math.max(0, out.length - 12); k < out.length; k++) {
                    var o = out[k];
                    if (o.row === row && Math.abs(o.wz - wz) < 0.4 && Math.abs(o.wx - wx) < 0.5) { ok = false; break; }
                }
                if (ok) break;
            }
            out.push({ id: id++, kind: kind, word: word, row: row, wx: wx, wz: wz });
            wz += gapFor(lv);
        }
        return out;
    }

    // ── Starting and leaving a match ──
    function enterMatch(cfg) {
        settleRun();
        clearTimeout(overTimer);
        if (match) leaveMatch(true);
        mode = 'match';
        match = {
            online: !!cfg.online, roomId: cfg.roomId || '', goal: cfg.goal || 100, oppName: cfg.oppName || 'Rival',
            me: 0, list: [], next: 0, st: {}, coins: [0, 0], xp: [0, 0], letters: [0, 0],
            startPerf: 0, bot: null, runId: uuid(), claimed: false, ended: false, done: false, result: null,
            lastCount: 0, lastSecs: -1, bonus: [0, 0], oppHeld: -1,
            nextCubeMs: 9000 + Math.random() * 6000,
            rf: {
                held: [-1, -1], bonus: [0, 0], cubes: {},
                fx: [{ coins2: 0, xp2: 0, frozen: 0 }, { coins2: 0, xp2: 0, frozen: 0 }],
            },
        };
        readTheme();
        heartUrl = null;
        show('game');
        resize();
        clock = performance.now();
        shapes = [];
        shots = [];
        target = null;
        rings = [];
        for (var i = 0; i < PARTICLES; i++) pLife[i] = 0;
        level = 1; kills = 0; coins = 0; xp = 0;
        resetPowers();
        killsBy = { tri: 0, dia: 0, orb: 0 };
        correctKeys = 0; wrongKeys = 0; missed = 0; wordsDone = 0; playMs = 0;
        aim = 0; recoil = 0; cam = 0;
        opp.aim = 0; opp.recoil = 0; opp.flash = 0; opp.aimAt = null;
        claimed = true;
        state = 'count';
        setHint('');
        renderHud();
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    }
    function startBotMatch(goal) {
        closeDuo();
        clearWaiting(true);
        Promise.all([loadList(0), loadList(1)]).then(function () {
            if (!el) return;
            var est = loadWpm();
            var bot = {
                name: BOT_NAMES[(Math.random() * BOT_NAMES.length) | 0],
                // Somewhere around your own speed: some matches it wins, some it loses.
                wpm: clamp(est * (0.72 + Math.random() * 0.52), 18, 160),
                err: 0.04 + Math.random() * 0.06,
                target: null, nextAt: 0, clashes: 0, useAt: 0, ammoUntil: 0,
            };
            enterMatch({ online: false, goal: goal, oppName: bot.name });
            match.bot = bot;
            match.list = buildMatchShapes();
            match.startPerf = performance.now() + 3200;
            renderHud();
        });
    }
    function joinOnline(info) {
        var m = mp();
        if (!m || !info || !info.roomId) return;
        closeDuo();
        clearWaiting(true);
        enterMatch({
            online: true, roomId: info.roomId, goal: info.goal || 100,
            oppName: (info.opponent && info.opponent.name) || 'Rival',
        });
        setHint('Joining the match…');
        var roomId = info.roomId;
        m.shooterRequest('shooter:join', { roomId: roomId }, 15000).then(function (res) {
            if (!el || !match || match.roomId !== roomId) return;
            var room = res.room || {};
            match.me = res.you === 1 ? 1 : 0;
            match.goal = room.goal || match.goal;
            var rival = room.players && room.players[1 - match.me];
            if (rival && rival.name) match.oppName = rival.name;
            if (rival && rival.userId) match.oppUserId = rival.userId;
            match.list = Array.isArray(room.shapes) ? room.shapes : [];
            match.st = room.st || {};
            if (room.bonus) match.bonus = room.bonus.slice();
            if (room.held) { held = room.held[match.me]; match.oppHeld = room.held[1 - match.me]; }
            (room.cubes || []).forEach(spawnCube);
            if (room.coins) match.coins = room.coins.slice();
            if (room.xp) match.xp = room.xp.slice();
            if (room.state === 'running') {
                match.startPerf = performance.now() + (Number(room.startAt) - Number(res.serverNow));
                setHint('');
            } else if (room.state === 'waiting') {
                setHint('Waiting for ' + match.oppName + '…');
            }
            renderHud();
        }).catch(function (err) {
            toast((err && err.message) || 'Could not join the match', true);
            leaveMatch(true);
            state = 'idle';
            if (el) show('intro');
        });
    }
    function onShooterReady(info) {
        if (!info || !info.roomId || info.game === 'tug') return;
        if (match && match.roomId === info.roomId) return;
        if (match && match.rematch) match.rematch.done = true;
        window.__usertypoShooterMatch = null;
        joinOnline(info);
    }
    // Leaving early forfeits an online match. Rewards earned so far are kept.
    function leaveMatch(quiet) {
        if (!match) return;
        var m = mp(), cur = match;
        settleMatch();
        if (cur.online && m && cur.ended && cur.oppUserId && cur.rematch && !cur.rematch.done && !cur.rematch.off) {
            m.shooterRequest('shooter:rematch-cancel', { withUserId: cur.oppUserId }).catch(function () { /* ignore */ });
        }
        if (cur.online && m) {
            if (!cur.ended) {
                m.shooterRequest('shooter:leave', { roomId: cur.roomId }).catch(function () { /* ignore */ })
                    .then(function () { if (m.shooterLeaveSocket) m.shooterLeaveSocket(); });
            } else if (m.shooterLeaveSocket) {
                m.shooterLeaveSocket();
            }
        }
        match = null;
        mode = 'solo';
        target = null;
        if (!quiet && el) resize();
    }
    // Rematch: at once against the bot; online, once both players press it.
    function again() {
        if (!match) { startRun(); return; }
        var goal = match.goal;
        if (match.bot) {
            leaveMatch();
            startBotMatch(goal);
            return;
        }
        var r = match.rematch, m = mp();
        if (!match.online || !r || r.off || r.me || !m) return;
        r.me = true;
        renderRematch();
        var cur = match;
        m.shooterRequest('shooter:rematch', { withUserId: match.oppUserId, goal: goal }).catch(function (err) {
            console.warn('[type-shooter] rematch', err);
            if (match !== cur) return;
            r.me = false;
            r.off = true;
            renderRematch('Could not ask for a rematch');
        });
    }
    function newMatch() {
        leaveMatch();
        state = 'idle';
        show('intro');
        openDuo();
    }
    function renderRematch(note) {
        if (!el || !match || view !== 'stats') return;
        var btn = el.stats.querySelector('#ts-rematch'), box = el.stats.querySelector('#ts-rematch-note');
        var r = match.rematch;
        if (!btn || !box || !r || !match.online) return;
        var name = esc(match.oppName);
        btn.disabled = r.off || r.me;
        btn.innerHTML = r.me && !r.off ? 'Waiting for ' + name + '\u2026' : 'Rematch <kbd>Enter</kbd>';
        box.className = 'ts-rematch-note' + (r.opp && !r.me && !r.off ? ' is-ask' : '');
        box.textContent = note || (r.off ? match.oppName + ' left · no rematch'
            : r.opp && !r.me ? match.oppName + ' wants a rematch'
            : r.me ? 'The rematch starts when ' + match.oppName + ' presses it too' : '');
    }

    // ── The field during a match ──
    function byId(id) {
        for (var i = 0; i < shapes.length; i++) if (shapes[i].id === id) return shapes[i];
        return null;
    }
    function spawnMatch(d) {
        var st = match.st[d.id];
        if (st && st.by >= 0) return;
        if (d.wz - cam < IMPACT_Z + 0.1) return;   // already behind (joined late)
        var me = match.me;
        shapes.push({
            id: d.id, kind: d.kind, word: d.word, typed: st ? st.prog[me] : 0,
            wx: d.wx, row: d.row, wz: d.wz, z: d.wz - cam, st: 'live', err: 0, born: clock,
            phase: Math.random() * Math.PI * 2,
            spin: (0.0009 + Math.random() * 0.0008) * (Math.random() < 0.5 ? -1 : 1),
            cracks: [],
            prog: st ? st.prog.slice() : [0, 0], leader: st ? st.leader : -1,
            blocked: st ? st.blocked.slice() : [false, false], by: -1, byAt: 0, landed: false, gone: false,
        });
    }
    function updateMatch(dt) {
        var i;
        if (state === 'count') {
            if (!match.startPerf) return;
            var left = match.startPerf - clock;
            if (left <= 0) {
                state = 'run';
                banner('Go!');
                tone('square', 520, 1040, 0.18, 0.05);
            } else {
                var n = Math.ceil(left / 1000);
                if (n !== match.lastCount && n <= 3) {
                    match.lastCount = n;
                    banner(String(n));
                    tone('square', 520, 520, 0.1, 0.04);
                }
            }
            return;
        }
        if (state !== 'run') return;
        playMs += dt * 1000;
        var ms = clock - match.startPerf;
        cam = camAt(ms);
        var lv = 1 + Math.floor(cam / LEVEL_SPAN);
        if (lv > level) {
            level = lv;
            banner('Level ' + level + ' · faster');
        }
        var secs = Math.ceil((MATCH_CAP_MS - ms) / 1000);
        if (secs !== match.lastSecs) { match.lastSecs = secs; renderHud(); }
        syncZ();
        while (match.next < match.list.length && match.list[match.next].wz <= cam + FADE_FAR + 0.02) {
            spawnMatch(match.list[match.next++]);
        }
        for (i = shapes.length - 1; i >= 0; i--) {
            var s = shapes[i];
            if (!s) continue;
            if (s.kind === 'bomb' && s.st === 'hit') {
                if (clock - s.hitAt >= IMPACT_MS) {
                    var bx = s.hitX, by = pivotY();
                    s.gone = true;
                    removeShape(s);
                    boomAt(bx, by);
                }
                continue;
            }
            if (s.kind === 'bomb' && s.st === 'live' && s.z < IMPACT_Z) { fizzle(s); continue; }
            if (s.by >= 0) { if (!s.gone && clock - s.byAt > 520) blastMatch(s); }
            else if (s.st !== 'hit' && s.z < IMPACT_Z) bumpShape(s);
        }
        for (i = 0; i < shots.length; i++) {
            if (clock - shots[i].t >= SHOT_MS) {
                landShot(shots[i]);
                shots.splice(i, 1);
                i--;
            }
        }
        if (match && !match.online && state === 'run') localCubes(ms);
        if (match && state === 'run') autoFire();
        if (match && match.bot && state === 'run') botTick();
        if (match && !match.online && !match.done && ms >= MATCH_CAP_MS) {
            var c = match.coins;
            finishLocal(c[0] === c[1] ? -1 : c[0] > c[1] ? 0 : 1, 'time');
        }
    }
    // Nobody finished it: it bumps off the carts. No hearts in a match.
    function bumpShape(s) {
        var x = shapeX(s), y = shapeCY(s), pal = PAL[s.kind].css;
        for (var i = 0; i < 26; i++) {
            var a = -Math.PI * Math.random(), v = 30 + Math.random() * 70;
            emit(x + (Math.random() - 0.5) * 6, y, Math.cos(a) * v, Math.sin(a) * v, 0.4 + Math.random() * 0.4,
                1 + ((Math.random() * 3) | 0), i % 3 ? pal[i % 2] : T.whiteCss);
        }
        tone('square', 180, 70, 0.14, 0.05);
        if (target === s) target = null;
        if (match && match.bot && match.bot.target === s) match.bot.target = null;
        s.gone = true;
        removeShape(s);
    }
    function blastMatch(s) {
        if (s.gone) return;
        s.gone = true;
        var x = shapeX(s), y = shapeCY(s);
        shatterFx(s, s.by !== meIdx());     // the shatter sound is only for your own blasts
        if (s.kind === 'cube') {
            if (s.power >= 0) popAt(x, y, esc(POWERS[s.power].name), s.by === meIdx() ? 'is-power' : 'is-opp', 1150);
        } else if (s.pop) {
            if (s.pop.c) popCoins(x, y, s.pop.c, '', s.pop.double);
            if (s.pop.oc) popCoins(x, y, s.pop.oc, 'is-opp', false);
        }
        removeShape(s);
    }
    // Your next ball meets a ball from the leader's cart halfway: both burst.
    function clashFx(s, p) {
        var ma = muzzle(cartOf(p)), md = muzzle(cartOf(1 - p));
        var tx = shapeX(s), ty = shapeCY(s);
        var mx = ma[0] + (tx - ma[0]) * 0.55, my = ma[1] + (ty - ma[1]) * 0.55;
        shots.push({ clash: true, shape: s, tx: mx, ty: my, sx: ma[0], sy: ma[1], t: clock, final: false, who: p });
        shots.push({ clash: true, spark: true, shape: s, tx: mx, ty: my, sx: md[0], sy: md[1], t: clock, final: false, who: 1 - p });
        kick(p, false, s);
        kick(1 - p, false, s);
        soundShot();
    }
    function clashBurst(x, y) {
        for (var i = 0; i < 14; i++) {
            var a = Math.random() * Math.PI * 2, v = 25 + Math.random() * 55;
            emit(x, y, Math.cos(a) * v, Math.sin(a) * v, 0.25 + Math.random() * 0.25, 1,
                i % 3 === 0 ? T.whiteCss : i % 3 === 1 ? T.primaryCss : T.oppCss);
        }
        rings.push({ x: x, y: y, r: 1, max: 6, life: 0.8 });
        tone('square', 1900, 700, 0.07, 0.05);
    }

    // ── Typing in a match ──
    function onLetterMatch(k) {
        var me = match.me;
        if (target && (target.st !== 'live' || shapes.indexOf(target) < 0)) target = null;
        if (target && target.word[target.typed] !== k) {
            // Shut out of this word: a letter for another one moves you on.
            var other = target.blocked[me] ? lockOn(k, target) : null;
            if (!other) {
                wrongKeys++;
                target.err = clock;
                return;
            }
            target = other;
        }
        if (!target) {
            target = lockOn(k);
            if (!target) {
                wrongKeys++;
                shakeUntil = clock + 160;
                return;
            }
        }
        var s = target;
        if (!autoTyping) correctKeys++;
        if (s.blocked[me]) {
            clashFx(s, me);
            sendKey(s.id, s.typed + 1);
            return;
        }
        s.typed++;
        if (s.kind !== 'bomb') popXp(s, clock < fx.xp2 ? 2 : 1);
        var final = s.typed >= s.word.length;
        fire(s, final);
        if (final) {
            s.st = 'shot';
            target = null;
        }
        sendKey(s.id, s.typed);
    }
    function sendKey(id, count) {
        if (!match) return;
        if (match.online) {
            var m = mp();
            if (m && m.shooterKey) m.shooterKey(match.roomId, id, count);
        } else {
            refKey(match.me, id, count);
        }
    }

    // ── Referee for bot matches (the server does this online; same rules) ──
    function refKey(p, id, count) {
        if (!match || match.done) return;
        var rf = match.rf;
        if (clock < rf.fx[p].frozen) return onReject(p, id, curProg(id, p), false, 'frozen');
        if (id >= CUBE_BASE) return refCube(p, id, count);
        var d = match.list[id];
        if (!d) return;
        var st = match.st[id] || (match.st[id] = { prog: [0, 0], leader: -1, blocked: [false, false], by: -1 });
        if (st.by >= 0) return onReject(p, id, st.prog[p], false, 'gone');
        if (st.blocked[p]) {
            if (p !== match.me) { var sh = byId(id); if (sh) clashFx(sh, p); }
            return onReject(p, id, st.prog[p], true, 'blocked');
        }
        if (count !== st.prog[p] + 1 || count > d.word.length) return onReject(p, id, st.prog[p], false, 'seq');
        st.prog[p] = count;
        match.letters[p]++;
        if (d.kind === 'bomb') {
            // A bomb: no lead, no XP. Whoever finishes it is frozen.
            var boom = count >= d.word.length;
            if (boom) {
                st.by = p;
                rf.fx[p].frozen = clock + BOMB_FREEZE_MS;
            }
            onProg([id, p, count, -1, -1, boom ? 1 : 0, match.coins[0], match.coins[1], match.xp[0], match.xp[1], rf.bonus[0], rf.bonus[1]]);
            return;
        }
        var q = 1 - p, blockedNow = -1;
        if (st.leader < 0) st.leader = p;
        else if (st.leader === q && st.prog[p] > st.prog[q]) {
            st.leader = p;
            st.blocked[q] = true;
            blockedNow = q;
        }
        var blasted = count >= d.word.length;
        var c = match.coins.slice(), x = match.xp.slice();
        x[p] += clock < rf.fx[p].xp2 ? 2 : 1;          // XP for every letter
        if (blasted) {
            st.by = p;
            c[p] += KIND[d.kind].coins;
            if (clock < rf.fx[p].coins2) rf.bonus[p] += KIND[d.kind].coins;   // extra coins, not toward the goal
        }
        onProg([id, p, count, st.leader, blockedNow, blasted ? 1 : 0, c[0], c[1], x[0], x[1], rf.bonus[0], rf.bonus[1]]);
        if (blasted && c[p] >= match.goal) finishLocal(p, 'goal');
    }
    function finishLocal(winner, reason) {
        if (!match || match.done) return;
        match.done = true;
        endMatch({ winner: winner, reason: reason, coins: match.coins.slice(), xp: match.xp.slice(), goal: match.goal });
    }

    // One accepted letter: [shapeId, player, count, leader, blockedPlayer, blasted, coins0, coins1, xp0, xp1]
    function onProg(a) {
        if (!match) return;
        var id = a[0], p = a[1], count = a[2], me = match.me;
        match.coins = [a[6], a[7]];
        match.xp = [a[8], a[9]];
        if (a.length > 10) match.bonus = [a[10] || 0, a[11] || 0];
        var s = byId(id);
        if (s) {
            s.prog[p] = count;
            s.leader = a[3];
            if (p === me && count > s.typed) s.typed = count;
            if (a[4] >= 0) {
                s.blocked[a[4]] = true;
                if (a[4] === me) {
                    s.typed = s.prog[me];
                    setHint(match.oppName + ' got ahead on "' + s.word + '": your balls bounce off theirs', true);
                    tone('sawtooth', 300, 120, 0.2, 0.05);
                } else {
                    setHint('You got ahead on "' + s.word + '": ' + match.oppName + '\u2019s balls bounce off yours');
                    if (match.bot && match.bot.target === s) match.bot.clashes = 1 + ((Math.random() * 2) | 0);
                }
                var hintFor = s;
                later(function () { if (el && hintFor) setHint(''); }, 2600);
            }
            if (p !== me && !a[5]) fire(s, false, p);
            if (a[5]) onBlast(s, p);
        }
        renderHud();
    }
    function onBlast(s, p) {
        if (s.kind === 'bomb') { bombGoesOff(s, p); return; }
        var me = match.me, c = KIND[s.kind].coins;
        s.by = p;
        s.byAt = clock;
        s.st = 'shot';
        if (target === s) target = null;
        if (match.bot && match.bot.target === s) match.bot.target = null;
        var double = p === me && clock < fx.coins2;
        s.pop = { c: p === me ? c * (double ? 2 : 1) : 0, oc: p === me ? 0 : c, double: double };
        if (p === me) {
            kills++;
            killsBy[s.kind]++;
            wordsDone++;
            if (s.landed) blastMatch(s);
        } else {
            fire(s, true, p);   // their last ball; it shatters the shape when it lands
        }
    }
    // 2-player: the bomb flies into the cart of whoever finished it; that cart is frozen.
    function bombGoesOff(s, p) {
        var me = match.me;
        s.by = p;
        s.byAt = clock;
        if (target === s) target = null;
        if (match.bot && match.bot.target === s) match.bot.target = null;
        if (p !== me) fire(s, true, p);
        s.st = 'hit';
        s.hx = shapeX(s);
        s.hy = shapeCY(s);
        s.hh = shapeH(s.z) * 1.2;
        s.hitAt = clock;
        s.hitX = cartOf(p).x;
        s.hitP = p;
        tone('sawtooth', 300, 900, IMPACT_MS / 1000, 0.05);
        if (p === me) {
            fx.frozen = clock + BOMB_FREEZE_MS;
            target = null;
            banner('Bomb! Frozen for 3 seconds');
        } else {
            opp.frozen = clock + BOMB_FREEZE_MS;
            banner(match.oppName + ' hit a bomb!');
        }
    }
    function onReject(p, id, prog, blocked, reason) {
        if (!match || p !== match.me) return;
        var s = byId(id);
        if (!s || reason === 'gone') return;
        if (blocked) s.blocked[p] = true;
        s.typed = prog;
        if (s.st === 'shot' && s.by < 0) s.st = 'live';
    }

    // ── The bot ──
    function botPick() {
        var list = [], cube = null, free = match.rf.held[1] < 0;
        for (var i = 0; i < shapes.length; i++) {
            var s = shapes[i];
            if (s.st !== 'live' || s.by >= 0 || s.blocked[1] || s.z >= VIEW_FAR || s.z <= IMPACT_Z + 0.12) continue;
            if (s.kind === 'cube') { if (free) cube = s; continue; }
            if (s.kind === 'bomb') continue;          // the bot knows better
            list.push(s);
        }
        if (cube && Math.random() < 0.65) return cube;
        if (!list.length) return null;
        // Now and then it goes for the word you are on.
        if (target && list.indexOf(target) >= 0 && Math.random() < 0.3) return target;
        list.sort(function (a, b) { return a.z - b.z; });
        return list[Math.random() < 0.7 ? 0 : Math.min(list.length - 1, 1)];
    }
    function botDelay(b) { return 12000 / b.wpm * (0.55 + Math.random() * 0.9); }
    function botTick() {
        var b = match.bot;
        var rf = match.rf;
        if (clock < rf.fx[1].frozen) return;
        if (rf.held[1] >= 0 && clock >= b.useAt) refUse(1);
        if (clock < b.nextAt) return;
        var s = b.target;
        if (s && (s.st !== 'live' || s.by >= 0 || shapes.indexOf(s) < 0 || s.z < IMPACT_Z + 0.04
            || (s.kind === 'cube' && rf.held[1] >= 0))) s = b.target = null;
        if (!s) {
            s = b.target = botPick();
            b.nextAt = clock + (s ? 180 + Math.random() * 320 : 120);
            if (s) opp.aimAt = s;
            return;
        }
        if (s.blocked[1]) {
            if (b.clashes-- > 0) {
                refKey(1, s.id, s.prog[1] + 1);
                b.nextAt = clock + botDelay(b);
            } else {
                b.target = null;
                b.nextAt = clock + 200;
            }
            return;
        }
        if (clock >= b.ammoUntil && Math.random() < b.err) {
            b.nextAt = clock + 250 + Math.random() * 400;
            return;
        }
        refKey(1, s.id, s.prog[1] + 1);
        b.nextAt = clock + (clock < b.ammoUntil ? AUTO_MS : botDelay(b));
        if (s.by >= 0) {
            b.target = null;
            b.nextAt += 150 + Math.random() * 250;
        }
    }

    // ── The end ──
    function endMatch(res) {
        if (!match || match.ended) return;
        match.ended = true;
        match.result = res;
        if (res.coins) match.coins = res.coins.slice();
        if (res.xp) match.xp = res.xp.slice();
        if (res.bonus) match.bonus = res.bonus.slice();
        held = -1;
        fx = { coins2: 0, xp2: 0, ammo: 0, frozen: 0 };
        match.rematch = { me: false, opp: false, off: !match.online ? false : !match.oppUserId, done: false };
        renderHud();
        var me = match.me;
        state = 'over';
        target = null;
        setHint('');
        banner(res.winner === me ? 'You win!' : res.winner < 0 ? 'Draw' : match.oppName + ' wins');
        clearTimeout(overTimer);
        overTimer = later(showMatchStats, 1700);
    }
    function settleMatch() {
        if (!match || match.claimed) return Promise.resolve(null);
        match.claimed = true;
        var me = match.me;
        var c = (match.coins[me] || 0) + (match.bonus[me] || 0), x = match.xp[me] || 0;
        if (c <= 0 && x <= 0) return Promise.resolve(null);
        return claimRewards({ id: match.runId, coins: c, xp: x, ms: playMs, level: match.bot ? 'bot' : 'duel' }).catch(function (err) {
            console.warn('[type-shooter] match rewards', err);
            return { error: true };
        });
    }
    function showMatchStats() {
        if (!el || !match || view !== 'game') return;
        var me = match.me, r = match.result || {};
        var won = r.winner === me, draw = !(r.winner >= 0);
        var mins = Math.max(playMs / 1000, 1) / 60;
        var wpm = Math.round(correctKeys / 5 / mins);
        saveWpm(wpm, playMs);
        var attempts = correctKeys + wrongKeys;
        var acc = attempts ? Math.round(correctKeys / attempts * 1000) / 10 : 0;
        var secs = Math.round(playMs / 1000);
        var time = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
        var why = r.reason === 'left' ? (won ? match.oppName + ' left the match' : 'You left the match')
            : r.reason === 'time' ? 'Time is up · most coins wins'
            : r.reason === 'no_show' ? 'The match did not start'
            : 'First to ' + match.goal + ' coins';
        var stat = function (v, label) { return '<div class="ts-stat"><b>' + esc(v) + '</b><span>' + label + '</span></div>'; };
        var earned = match.coins[me] + (match.bonus[me] || 0), earnedXp = match.xp[me];
        el.stats.innerHTML =
            '<div class="ts-stats-kicker' + (won ? ' is-win' : draw ? ' is-draw' : '') + '">' +
                (won ? 'You win' : draw ? 'Draw' : 'You lose') + '</div>' +
            '<div class="ts-stats-sub">' + esc(why) + '</div>' +
            '<div class="ts-vsline">' +
                '<div><b>' + match.coins[me] + '</b><span>You</span></div><i>vs</i>' +
                '<div class="is-opp"><b>' + match.coins[1 - me] + '</b><span>' + esc(match.oppName) + '</span></div>' +
            '</div>' +
            '<div class="ts-stats-rewards" id="ts-rewards" style="margin-top:1.1rem">' + rewardsHtml(earned, earnedXp, 'Saving…') + '</div>' +
            '<div class="ts-stats-row">' +
                stat(wpm, 'WPM') + stat(acc + '%', 'Accuracy') + stat(time, 'Time') +
                stat(wordsDone, 'Words won') + stat(match.letters[me] || correctKeys, 'Letters') +
            '</div>' +
            '<div class="ts-stats-actions">' +
                '<button type="button" class="ts-btn is-primary" data-act="again" id="ts-rematch">Rematch <kbd>Enter</kbd></button>' +
                (match.online ? '<button type="button" class="ts-btn" data-act="new">New match</button>' : '') +
                '<button type="button" class="ts-btn" data-act="menu">Back</button>' +
            '</div>' +
            (match.online ? '<div class="ts-rematch-note" id="ts-rematch-note" aria-live="polite"></div>' : '');
        state = 'idle';
        show('stats');
        renderRematch();
        settleMatch().then(function (res) {
            var box = el && el.stats.querySelector('#ts-rewards');
            if (!box) return;
            if (!res) box.innerHTML = rewardsHtml(earned, earnedXp, '');
            else if (res.guest) box.innerHTML = rewardsHtml(earned, earnedXp, 'Sign in to keep your coins and XP');
            else if (res.error || res.skipped) box.innerHTML = rewardsHtml(earned, earnedXp, 'Could not save rewards');
            else box.innerHTML = rewardsHtml(res.coinsAwarded || 0, res.xpGained || 0, '');
        });
    }

    // ── The 2-player box ──
    function openDuo() {
        if (!el) return;
        el.duo.hidden = false;
        renderGoals();
        renderOpen();
        loadOpen();
        loadFriends();
        var first = el.duo.querySelector('[data-act="random"]');
        if (first) first.focus();
    }
    function closeDuo() {
        if (el && el.duo) el.duo.hidden = true;
    }
    // The coin goal: a slider that stops on the fixed goals, with a point for each.
    function renderGoals() {
        var i = Math.max(0, GOALS.indexOf(duoGoal)), last = GOALS.length - 1;
        if (!el.goals.firstChild) {
            el.goals.innerHTML = '<input type="range" class="ts-range" id="ts-goal-range" min="0" max="' + last + '" step="1" aria-label="Coin goal">' +
                GOALS.map(function (g, j) {
                    return '<button type="button" class="ts-tick" data-goal="' + g + '" tabindex="-1" ' +
                        'style="left:calc(0.55rem + (100% - 1.1rem) * ' + (j / last) + ')"><i></i><span>' + g + '</span></button>';
                }).join('');
            el.goals.firstChild.addEventListener('input', function (e) {
                setGoal(GOALS[Number(e.target.value)] || 100);
            });
        }
        var range = el.goals.firstChild;
        range.value = String(i);
        range.style.setProperty('--p', 'calc(0.55rem + (100% - 1.1rem) * ' + (i / last) + ')');
        range.setAttribute('aria-valuetext', duoGoal + ' coins');
        el.goals.querySelectorAll('.ts-tick').forEach(function (t, j) {
            t.classList.toggle('is-on', j === i);
            t.classList.toggle('is-past', j < i);
        });
        el.goalNow.innerHTML = coinHtml(13) + duoGoal;
    }
    function setGoal(g) {
        duoGoal = g;
        var b = loadBest();
        b.goal = duoGoal;
        try { localStorage.setItem(STORE_KEY, JSON.stringify(b)); } catch (err) { /* ignore */ }
        renderGoals();
    }
    function renderOpen(note) {
        if (!el) return;
        var mine = myUserId();
        if (note) { el.open.innerHTML = '<p class="ts-empty">' + esc(note) + '</p>'; return; }
        var rows = openList.map(function (l) {
            var own = mine && l.userId === mine;
            return '<div class="ts-row"><span class="ts-row-name">' + esc(l.name || 'Player') + '</span>' +
                '<span class="ts-row-goal" title="Coin goal">' + coinHtml(13) + l.goal + '</span>' +
                (own ? '<small>Yours</small>'
                    : '<button type="button" class="ts-btn is-sm" data-act="join" data-id="' + esc(l.id) + '">Join</button>') +
                '</div>';
        });
        el.open.innerHTML = rows.length ? rows.join('') : '<p class="ts-empty">No open matches. Find a random player to open one.</p>';
    }
    // The lobby lists Tug of Type matches too; only ours here.
    function ownGame(list) {
        return list.filter(function (l) { return !l.game || l.game === 'shooter'; });
    }
    function loadOpen() {
        var m = mp();
        if (!m) { renderOpen('Multiplayer is not available right now.'); return; }
        if (!openList.length) renderOpen('Loading…');
        m.shooterRequest('shooter:list', {}).then(function (res) {
            openList = ownGame((res && res.listings) || []);
            if (el && !el.duo.hidden) renderOpen();
        }).catch(function (err) {
            if (el && !el.duo.hidden) renderOpen('Could not reach the multiplayer server.');
            console.warn('[type-shooter] matches', err);
        });
    }
    function loadFriends() {
        var box = el.friends;
        if (!isSignedIn() || !window.usertypoFriends) {
            box.innerHTML = '<p class="ts-empty">Sign in to invite friends.</p>';
            return;
        }
        box.innerHTML = '<p class="ts-empty">Loading…</p>';
        window.usertypoFriends.loadDashboard().then(function (data) {
            if (!el || el.duo.hidden) return;
            var chat = window.usertypoChat;
            var rank = { online: 2, away: 1, offline: 0 };
            var list = ((data && data.friends) || []).filter(function (f) {
                if (!f || !f.user_id) return false;
                f._presence = chat && typeof chat.presenceOf === 'function'
                    ? chat.presenceOf(f.user_id, !!f.is_online) : (f.is_online ? 'online' : 'offline');
                return f._presence !== 'offline';
            }).sort(function (a, b) { return rank[b._presence] - rank[a._presence]; });
            if (!list.length) {
                box.innerHTML = '<p class="ts-empty">No friends online right now.</p>';
                return;
            }
            box.innerHTML = list.map(function (f) {
                var name = f.username || 'Friend';
                return '<div class="ts-row"><span class="ts-dot' + (f._presence === 'away' ? ' is-away' : '') + '" title="' +
                    (f._presence === 'away' ? 'Away' : 'Online') + '"></span><span class="ts-row-name">' + esc(name) + '</span>' +
                    '<button type="button" class="ts-btn is-sm" data-act="invite" data-id="' + esc(f.user_id) + '" data-name="' + esc(name) + '">Invite</button></div>';
            }).join('');
        }).catch(function () {
            if (el) box.innerHTML = '<p class="ts-empty">Could not load your friends.</p>';
        });
    }
    function onDuoClick(e) {
        if (e.target === el.duo) { closeDuo(); return; }
        var goalBtn = e.target.closest('[data-goal]');
        if (goalBtn) {
            setGoal(Number(goalBtn.dataset.goal) || 100);
            return;
        }
        var btn = e.target.closest('[data-act]');
        if (!btn) return;
        var act = btn.dataset.act;
        if (act === 'close') closeDuo();
        else if (act === 'bot') startBotMatch(duoGoal);
        else if (act === 'random') findRandom(btn);
        else if (act === 'join') joinListing(btn.dataset.id, btn);
        else if (act === 'invite') inviteFriend(btn.dataset.id, btn.dataset.name, btn);
    }
    function busy(btn, on) {
        if (btn) btn.disabled = !!on;
    }
    function findRandom(btn) {
        var m = mp();
        if (!m) { toast('Multiplayer is not available right now.', true); return; }
        var goal = duoGoal;
        busy(btn, true);
        clearWaiting(true);
        m.shooterRequest('shooter:host', { goal: goal }).then(function (res) {
            busy(btn, false);
            if (res && res.matched) return;   // shooter:ready is on its way
            waitFor({ kind: 'random', goal: goal });
        }).catch(function (err) {
            busy(btn, false);
            toast((err && err.message) || 'Could not look for a match', true);
        });
    }
    function joinListing(id, btn) {
        var m = mp();
        if (!m || !id) return;
        busy(btn, true);
        clearWaiting(true);
        m.shooterRequest('shooter:join-listing', { listingId: id }).catch(function (err) {
            busy(btn, false);
            toast(err && err.code === 'listing_gone' ? 'That match is no longer open' : ((err && err.message) || 'Could not join'), true);
            loadOpen();
        });
    }
    function inviteFriend(id, name, btn) {
        var m = mp();
        if (!m || !id) return;
        var goal = duoGoal;
        busy(btn, true);
        clearWaiting(true);
        m.shooterRequest('shooter:invite', { toUserId: id, goal: goal }).then(function (res) {
            waitFor({ kind: 'invite', inviteId: res.inviteId, name: name || 'your friend', goal: goal });
        }).catch(function (err) {
            busy(btn, false);
            var code = err && err.code;
            toast(code === 'friend_offline' ? (name || 'Your friend') + ' is offline' : ((err && err.message) || 'Could not send the invite'), true);
        });
    }
    // Waiting for a rival: the pending pill in the corner, and solo to pass the time.
    function waitFor(w) {
        waiting = w;
        var n = window.usertypoNotifications;
        if (n && n.showPending) {
            n.showPending({
                id: 'ts-wait',
                title: w.kind === 'invite' ? 'Waiting for ' + w.name + '…' : 'Finding a Type Shooter rival…',
                body: 'First to ' + w.goal + ' coins. Play solo while you wait.',
                cancelLabel: 'Cancel',
                onCancel: function () {
                    var m = window.usertypoMultiplayer;
                    waiting = null;
                    if (!m || !m.shooterRequest) return Promise.resolve();
                    var req = w.kind === 'invite'
                        ? m.shooterRequest('shooter:cancel-invite', { inviteId: w.inviteId })
                        : m.shooterRequest('shooter:cancel', {});
                    return req.catch(function () { /* already gone */ });
                },
            });
        }
        closeDuo();
        if (mode !== 'match' && !(view === 'game' && state !== 'idle' && state !== 'over')) startRun();
    }
    // Stop waiting. `cancel` also withdraws the open match or invite on the server.
    function clearWaiting(cancel) {
        var w = waiting;
        waiting = null;
        var n = window.usertypoNotifications;
        if (n && n.resolvePending) n.resolvePending('ts-wait');
        if (!w || !cancel) return;
        var m = mp();
        if (!m) return;
        if (w.kind === 'invite') m.shooterRequest('shooter:cancel-invite', { inviteId: w.inviteId }).catch(function () { /* ignore */ });
        else m.shooterRequest('shooter:cancel', {}).catch(function () { /* ignore */ });
    }

    // ═════════════════════════ Power-ups ═════════════════════════
    function resetPowers() {
        held = -1;
        fx = { coins2: 0, xp2: 0, ammo: 0, frozen: 0 };
        opp.frozen = 0;
        autoAt = 0;
    }
    function curProg(id, p) {
        var s = byId(id);
        return s && s.prog ? s.prog[p] : 0;
    }
    function usedLetters() {
        var u = {};
        for (var i = 0; i < shapes.length; i++) {
            var s = shapes[i];
            if (s.st !== 'live') continue;
            u[s.word[0]] = true;
            if (s.typed < s.word.length) u[s.word[s.typed]] = true;
        }
        return u;
    }
    function cubeWord() {
        var b = LISTS[0].buckets || fallback();
        var pool = b.tri.concat(b.dia.filter(function (w) { return w.length <= 5; }));
        var avoid = usedLetters();
        for (var t = 0; t < 50; t++) {
            var w = pool[(Math.random() * pool.length) | 0];
            if (w && !avoid[w[0]]) return w;
        }
        return null;
    }
    function spawnCube(d) {
        if (!d || byId(d.id)) return;
        shapes.push({
            id: d.id, kind: 'cube', word: d.word, typed: 0, wx: d.wx, row: d.row, wz: 0, t: d.t || 0,
            z: mode === 'match' && match ? FADE_FAR - (clock - match.startPerf - (d.t || 0)) / 1000 * CUBE_SPEED : FADE_FAR,
            st: 'live', err: 0, born: clock, phase: Math.random() * Math.PI * 2, spin: 0, cracks: [],
            prog: (d.prog || [0, 0]).slice(), leader: -1, blocked: [false, false], by: -1, byAt: 0,
            landed: false, gone: false, power: -1,
        });
    }
    function newCubeDef(t) {
        var word = cubeWord();
        if (!word) return null;
        return { id: CUBE_BASE + (++cubeSeq), word: word, row: (Math.random() * ROWS) | 0, wx: Math.random() * 1.5 - 0.75, t: t };
    }
    // Solo: a cube now and then while you have no power-up.
    function updateSoloCubes(dt) {
        for (var i = 0; i < shapes.length; i++) if (shapes[i].kind === 'cube') shapes[i].z -= CUBE_SPEED * dt;
        if (playMs < nextCubeAt) return;
        var has = false;
        for (var j = 0; j < shapes.length; j++) if (shapes[j].kind === 'cube') has = true;
        if (held >= 0 || has) { nextCubeAt = playMs + 4000; return; }
        var d = newCubeDef(0);
        if (d) spawnCube(d);
        nextCubeAt = playMs + 15000 + Math.random() * 13000;
    }
    // Bot match: same rule as the server. A cube only while someone has a free slot.
    function localCubes(ms) {
        if (ms < match.nextCubeMs) return;
        var rf = match.rf;
        if (rf.held[0] >= 0 && rf.held[1] >= 0) { match.nextCubeMs = ms + 4000; return; }
        var d = newCubeDef(ms);
        if (d) {
            rf.cubes[d.id] = { prog: [0, 0], by: -1 };
            spawnCube(d);
        }
        match.nextCubeMs = ms + 12000 + Math.random() * 10000;
    }
    function cubeGone(s) {
        var x = shapeX(s), y = shapeCY(s);
        for (var i = 0; i < 12; i++) {
            var a = Math.random() * Math.PI * 2, v = 15 + Math.random() * 30;
            emit(x, y, Math.cos(a) * v, Math.sin(a) * v, 0.3 + Math.random() * 0.2, 1, PAL.cube.css[i % 3]);
        }
        if (target === s) target = null;
        s.gone = true;
        removeShape(s);
    }
    function grabCubeSolo(s) {
        shatterFx(s);
        var type = SOLO_POWERS[(Math.random() * SOLO_POWERS.length) | 0];
        held = type;
        popAt(shapeX(s), shapeCY(s), esc(POWERS[type].name), 'is-power', 1150);
        banner(POWERS[type].name + ' · press Enter');
        tone('triangle', 660, 1320, 0.25, 0.07);
        removeShape(s);
    }

    // A green cube that turns in 3D.
    // The bomb shakes, pulses a red glow and its fuse spits sparks.
    function drawBomb(s) {
        var hit = s.st === 'hit';
        var a = hit ? 1 : shapeAlpha(s);
        if (a <= 0) return;
        var h, cx, cy;
        if (hit) {
            var ip = impactPos(s);
            h = ip.h; cx = Math.round(ip.x); cy = Math.round(ip.y);
        } else {
            h = shapeH(s.z) * 1.2; cx = Math.round(shapeX(s)); cy = Math.round(shapeCY(s));
        }
        var spr = sprite('bomb', h);
        var pulse = 0.5 + 0.5 * Math.sin(clock * 0.014 + s.phase);
        if (!hit) {
            pctx.globalAlpha = a * 0.3;
            pctx.fillStyle = T.ground;
            var sw = Math.max(2, Math.round(spr.width * 0.6));
            pctx.fillRect(cx - (sw >> 1), Math.round(rowY(s.z, 0)), sw, 1);
        }
        // Red danger glow.
        pctx.globalAlpha = a * (0.16 + 0.22 * pulse);
        pctx.fillStyle = PAL.bomb.css[0];
        pctx.beginPath();
        pctx.arc(cx - spr.width * 0.04, cy + spr.height * 0.1, spr.height * (0.46 + 0.08 * pulse), 0, Math.PI * 2);
        pctx.fill();
        // Nervous shake.
        var jx = Math.round((Math.random() - 0.5) * Math.max(1, h * 0.05));
        var rot = Math.sin(clock * 0.02 + s.phase) * 0.12;
        pctx.globalAlpha = a;
        pctx.save();
        pctx.translate(cx + jx, cy);
        pctx.rotate(rot);
        pctx.drawImage(spr, -(spr.width >> 1), -(spr.height >> 1));
        // Sparks at the fuse.
        var tx = spr.tipX - (spr.width >> 1), ty = spr.tipY - (spr.height >> 1);
        var cols = ['rgb(255,240,150)', 'rgb(255,170,40)', 'rgb(255,80,40)', '#fff'];
        for (var i = 0; i < 4; i++) {
            pctx.fillStyle = cols[(Math.random() * 4) | 0];
            pctx.fillRect(Math.round(tx + (Math.random() - 0.5) * 4), Math.round(ty - Math.random() * 3), 1, 1);
        }
        pctx.restore();
        if (s.cracks.length) {
            pctx.fillStyle = PAL.bomb.css[3];
            for (var c = 0; c < s.cracks.length; c++) {
                var seg = s.cracks[c];
                pctx.fillRect(Math.round(cx + seg[2] * h * 0.5), Math.round(cy + seg[3] * h * 0.5), 1, 1);
            }
        }
        if (s === target) {
            var hw = Math.ceil(spr.width / 2) + 2, hh = Math.ceil(spr.height / 2) + 2;
            pctx.fillStyle = (clock / 90 | 0) % 2 ? T.bombCss : T.whiteCss;
            pctx.fillRect(cx - hw, cy - hh, 3, 1); pctx.fillRect(cx - hw, cy - hh, 1, 3);
            pctx.fillRect(cx + hw - 2, cy + hh, 3, 1); pctx.fillRect(cx + hw, cy + hh - 2, 1, 3);
        }
        pctx.globalAlpha = 1;
    }
    var CUBE_V = [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]];
    var CUBE_F = [[0, 1, 2, 3], [5, 4, 7, 6], [4, 0, 3, 7], [1, 5, 6, 2], [4, 5, 1, 0], [3, 2, 6, 7]];
    function cubeAt(g, cx, cy, r, phase, a) {
        var ay = clock * 0.0024 + phase, ax = 0.5 + Math.sin(clock * 0.0013 + phase) * 0.15;
        var cyA = Math.cos(ay), syA = Math.sin(ay), cxA = Math.cos(ax), sxA = Math.sin(ax);
        var P = CUBE_V.map(function (v) {
            var x = v[0] * cyA + v[2] * syA, z = -v[0] * syA + v[2] * cyA;
            var y = v[1] * cxA - z * sxA;
            z = v[1] * sxA + z * cxA;
            return [cx + x * r, cy + y * r, z];
        });
        var pal = PAL.cube.css;
        g.globalAlpha = a;
        for (var f = 0; f < CUBE_F.length; f++) {
            var q = CUBE_F[f];
            var p0 = P[q[0]], p1 = P[q[1]], p2 = P[q[2]];
            var cross = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
            if (cross <= 0) continue;                  // facing away
            var nz = (p0[2] + p1[2] + p2[2] + P[q[3]][2]) / 4;
            g.fillStyle = f === 4 ? pal[3] : nz < -0.3 ? pal[1] : pal[0];
            g.beginPath();
            g.moveTo(Math.round(p0[0]), Math.round(p0[1]));
            for (var k = 1; k < 4; k++) g.lineTo(Math.round(P[q[k]][0]), Math.round(P[q[k]][1]));
            g.closePath();
            g.fill();
            g.strokeStyle = pal[2];
            g.lineWidth = 1;
            g.stroke();
        }
        g.globalAlpha = 1;
    }
    function drawCube(s) {
        var a = shapeAlpha(s);
        if (a <= 0) return;
        var h = shapeH(s.z) * 0.78, cx = shapeX(s), cy = shapeCY(s);
        var r = h * 0.5;
        pctx.globalAlpha = a * 0.3;
        pctx.fillStyle = T.ground;
        var sw = Math.max(2, Math.round(h * 0.7));
        pctx.fillRect(Math.round(cx - sw / 2), Math.round(rowY(s.z, 0)), sw, 1);
        cubeAt(pctx, cx, cy, r, s.phase, a);
        if (s.cracks.length) {
            pctx.fillStyle = T.whiteCss;
            for (var c = 0; c < s.cracks.length; c++) {
                var seg = s.cracks[c];
                pctx.fillRect(Math.round(cx + seg[2] * h * 0.6), Math.round(cy + seg[3] * h * 0.6), 1, 1);
            }
        }
        pctx.globalAlpha = a;
        if (s === target) {
            pctx.fillStyle = (clock / 120 | 0) % 2 ? T.cubeCss : T.strongCss;
            var hw = Math.ceil(r * 1.6) + 2;
            pctx.fillRect(Math.round(cx - hw), Math.round(cy - hw), 3, 1);
            pctx.fillRect(Math.round(cx + hw - 2), Math.round(cy + hw), 3, 1);
        }
        pctx.globalAlpha = 1;
    }

    // Enter: use the power-up you hold.
    function usePower() {
        if (held < 0 || view !== 'game') return;
        if (mode === 'match') {
            if (!match || state !== 'run') return;
            if (match.online) {
                var m = mp();
                if (m && m.shooterUse) m.shooterUse(match.roomId);
            } else {
                refUse(match.me);
            }
            return;
        }
        if (state !== 'run' && state !== 'wait') return;
        onUsed([0, held, POWERS[held].ms]);
    }
    // Local referee: player p uses their power-up.
    function refUse(p) {
        var rf = match.rf, type = rf.held[p];
        if (type < 0) return;
        rf.held[p] = -1;
        var ms = POWERS[type].ms;
        if (type === 0) rf.fx[p].coins2 = clock + ms;
        else if (type === 1) rf.fx[p].xp2 = clock + ms;
        else if (type === 2) rf.fx[1 - p].frozen = clock + ms;
        else if (type === 3 && p !== match.me && match.bot) match.bot.ammoUntil = clock + ms;
        onUsed([p, type, ms]);
    }
    // [player, type, ms]: a power-up went off.
    function onUsed(a) {
        var p = a[0], type = a[1], ms = a[2], me = meIdx();
        var name = POWERS[type] ? POWERS[type].name : 'Power-up';
        if (p === me) {
            held = -1;
            if (type === 0) fx.coins2 = clock + ms;
            else if (type === 1) fx.xp2 = clock + ms;
            else if (type === 3) fx.ammo = clock + ms;
            else if (type === 2) opp.frozen = clock + ms;
            banner(type === 2 && match ? match.oppName + ' frozen!' : name + '!');
            tone('triangle', 520, 1560, 0.3, 0.08);
        } else if (match) {
            match.oppHeld = -1;
            if (type === 2) {
                fx.frozen = clock + ms;
                target = null;
                banner('Frozen by ' + match.oppName + '!');
                tone('sawtooth', 900, 200, 0.35, 0.06);
            } else {
                banner(match.oppName + ' used ' + name);
            }
        }
        renderPower();
    }
    // [cubeId, player, count, xp0, xp1]: a letter on a cube.
    function onCprog(a) {
        if (!match) return;
        match.xp = [a[3], a[4]];
        var s = byId(a[0]);
        if (s) {
            s.prog[a[1]] = a[2];
            if (a[1] !== match.me) {
                if (a[2] < s.word.length) fire(s, false, a[1]);
            } else if (a[2] > s.typed) s.typed = a[2];
        }
        renderHud();
    }
    // [player, type, cubeId]: someone grabbed a cube.
    function onPower(a) {
        if (!match) return;
        var p = a[0], type = a[1], me = match.me;
        if (p === me) {
            held = type;
            banner(POWERS[type].name + ' · press Enter');
            tone('triangle', 660, 1320, 0.25, 0.07);
        } else {
            match.oppHeld = type;
            if (match.bot) match.bot.useAt = clock + 1200 + Math.random() * 3500;
        }
        var s = byId(a[2]);
        if (s) {
            s.by = p;
            s.byAt = clock;
            s.st = 'shot';
            s.power = type;
            if (target === s) target = null;
            if (match.bot && match.bot.target === s) match.bot.target = null;
            if (p !== me) fire(s, true, p);
            else if (s.landed) blastMatch(s);
        }
    }
    // Local referee: a letter on a cube. First to finish it gets a random power-up.
    function refCube(p, id, count) {
        var rf = match.rf, s = byId(id);
        var c = rf.cubes[id];
        if (!c || !s) return onReject(p, id, 0, false, 'gone');
        if (c.by >= 0) return onReject(p, id, c.prog[p], false, 'gone');
        if (rf.held[p] >= 0) return onReject(p, id, c.prog[p], false, 'full');
        if (count !== c.prog[p] + 1 || count > s.word.length) return onReject(p, id, c.prog[p], false, 'seq');
        c.prog[p] = count;
        var x = match.xp.slice();
        x[p] += clock < rf.fx[p].xp2 ? 2 : 1;
        onCprog([id, p, count, x[0], x[1]]);
        if (count >= s.word.length) {
            c.by = p;
            var type = (Math.random() * POWERS.length) | 0;
            rf.held[p] = type;
            onPower([p, type, id]);
        }
    }
    // Unlimited ammo: the cannon types for you, nearest shape first.
    function autoFire() {
        if (!(clock < fx.ammo) || clock < autoAt || clock < fx.frozen) return;
        autoAt = clock + AUTO_MS;
        var me = meIdx();
        var s = target;
        if (!s || s.st !== 'live' || s.kind === 'cube' || s.kind === 'bomb' || shapes.indexOf(s) < 0 || (s.blocked && s.blocked[me])) {
            s = null;
            for (var i = 0; i < shapes.length; i++) {
                var c = shapes[i];
                if (c.st !== 'live' || c.kind === 'cube' || c.kind === 'bomb' || c.z >= VIEW_FAR || c.z <= IMPACT_Z) continue;
                if (c.blocked && c.blocked[me]) continue;
                if (!s || c.z < s.z) s = c;
            }
        }
        if (!s) return;
        target = s;
        autoTyping = true;
        if (mode === 'match') onLetterMatch(s.word[s.typed]);
        else onLetter(s.word[s.typed]);
        autoTyping = false;
    }
    // The strip in the field's corner: what you hold, what is running.
    function renderPower() {
        if (!el || !el.power) return;
        var parts = [];
        var left = function (until) { return Math.max(1, Math.ceil((until - clock) / 1000)) + 's'; };
        if (view === 'game' && state !== 'over' && state !== 'idle') {
            if (held >= 0) parts.push('<span class="ts-pw"><i class="ts-cube-ico"></i>' + esc(POWERS[held].name) + ' <kbd>Enter</kbd></span>');
            if (clock < fx.coins2) parts.push('<span class="ts-pw">2x coins · ' + left(fx.coins2) + '</span>');
            if (clock < fx.xp2) parts.push('<span class="ts-pw">2x XP · ' + left(fx.xp2) + '</span>');
            if (clock < fx.ammo) parts.push('<span class="ts-pw">Unlimited ammo · ' + left(fx.ammo) + '</span>');
            if (clock < fx.frozen) parts.push('<span class="ts-pw is-frozen">Frozen · ' + left(fx.frozen) + '</span>');
            if (mode === 'match' && match) {
                var oh = match.online ? match.oppHeld : match.rf.held[1 - match.me];
                if (oh >= 0) parts.push('<span class="ts-pw is-opp">' + esc(match.oppName) + ' holds a power-up</span>');
                if (clock < opp.frozen) parts.push('<span class="ts-pw is-frozen">' + esc(match.oppName) + ' frozen · ' + left(opp.frozen) + '</span>');
            }
        }
        var html = parts.join('');
        if (html === powerHtml) return;
        powerHtml = html;
        el.power.innerHTML = html;
        el.power.hidden = !html;
    }

    // ── Mount / unmount / destroy ──
    var styleEl = null;
    function mount(root) {
        if (el) unmount();
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'ts-style';
            styleEl.textContent = CSS;
            document.head.appendChild(styleEl);
        }
        root.classList.add('ts-page');
        root.innerHTML = MARKUP;
        var q = function (id) { return root.querySelector('#' + id); };
        el = {
            root: root,
            intro: q('ts-intro'), preview: q('ts-preview'), rules: q('ts-rules'), solo: q('ts-solo'), duoBtn: q('ts-duo'),
            duo: q('ts-duo-wrap'), goals: q('ts-goals'), open: q('ts-open'), friends: q('ts-friends'),
            game: q('ts-game'), stats: q('ts-stats'),
            field: q('ts-field'), pixels: q('ts-pixels'), words: q('ts-words'), bg: q('ts-bg'),
            banner: q('ts-banner'), hint: q('ts-hint'),
            hudMid: q('ts-hud-mid'), hudRight: q('ts-hud-right'),
            score: q('ts-score'), level: q('ts-level'), coins: q('ts-coins'), xp: q('ts-xp'), lives: q('ts-lives'),
            pops: q('ts-pops'), power: q('ts-power'),
            back: q('ts-back'), backLabel: q('ts-back-label'), lvbar: q('ts-lvbar'), goalNow: q('ts-goal-now'),
        };
        pctx = el.pixels.getContext('2d');
        wctx = el.words.getContext('2d');
        maps = window.usertypoShooterMaps ? window.usertypoShooterMaps.create() : null;
        bctx = el.bg.getContext('2d');
        fontStack = getComputedStyle(el.score).fontFamily || 'monospace';
        readTheme();
        heartUrl = null;
        abort = new AbortController();
        var signal = abort.signal;

        el.solo.addEventListener('click', startRun, { signal: signal });
        el.duoBtn.addEventListener('click', openDuo, { signal: signal });
        el.duo.addEventListener('click', onDuoClick, { signal: signal });
        el.stats.addEventListener('click', function (e) {
            var btn = e.target.closest('[data-act]');
            if (!btn) return;
            if (btn.dataset.act === 'retry') startRun();
            else if (btn.dataset.act === 'again') again();
            else if (btn.dataset.act === 'new') newMatch();
            else {
                if (mode === 'match') leaveMatch();
                state = 'idle';
                show('intro');
            }
        }, { signal: signal });
        var onMp = function (name, fn) {
            window.addEventListener('usertypo:multiplayer:' + name, function (e) { if (el) fn(e.detail); }, { signal: signal });
        };
        onMp('shooter-ready', onShooterReady);
        onMp('shooter-rematch-ask', function (d) {
            if (!match || !match.ended || !match.rematch || !d || d.fromUserId !== match.oppUserId) return;
            match.rematch.opp = true;
            renderRematch();
        });
        onMp('shooter-rematch-off', function (d) {
            if (!match || !match.ended || !match.rematch || !d || d.fromUserId !== match.oppUserId) return;
            match.rematch.off = true;
            match.rematch.me = false;
            renderRematch();
        });
        el.back.addEventListener('click', function (e) {
            if (view === 'intro') return;
            e.preventDefault();
            e.stopPropagation();
            backToRules();
        }, { signal: signal });
        onMp('shooter-start', function (d) {
            if (!match || !match.online || !d) return;
            match.startPerf = performance.now() + (Number(d.startAt) - Number(d.serverNow));
            setHint('');
        });
        onMp('shooter-prog', function (d) { if (match && match.online && Array.isArray(d)) onProg(d); });
        onMp('shooter-reject', function (d) {
            if (match && match.online && Array.isArray(d)) onReject(match.me, d[0], d[1], !!d[2], d[3]);
        });
        onMp('shooter-clash', function (d) {
            if (!match || !match.online || !Array.isArray(d) || d[1] === match.me) return;
            var sh = byId(d[0]);
            if (sh) clashFx(sh, d[1]);
        });
        onMp('shooter-end', function (d) { if (match && match.online && d && d.roomId === match.roomId) endMatch(d); });
        onMp('shooter-cube', function (d) { if (match && match.online && d) spawnCube(d); });
        onMp('shooter-cprog', function (d) { if (match && match.online && Array.isArray(d)) onCprog(d); });
        onMp('shooter-power', function (d) { if (match && match.online && Array.isArray(d)) onPower(d); });
        onMp('shooter-used', function (d) { if (match && match.online && Array.isArray(d)) onUsed(d); });
        onMp('shooter-declined', function (d) {
            if (!waiting || waiting.kind !== 'invite' || !d || d.inviteId !== waiting.inviteId) return;
            clearWaiting();
            toast((d.name || 'Your friend') + ' declined the match');
        });
        onMp('shooter-expired', function (d) {
            if (!waiting || waiting.kind !== 'invite' || !d || d.inviteId !== waiting.inviteId) return;
            clearWaiting();
            toast('Your Type Shooter invite expired');
        });
        onMp('shooter-listings', function (d) {
            openList = ownGame(Array.isArray(d) ? d : []);
            if (!el.duo.hidden) renderOpen();
        });
        window.addEventListener('keydown', onKey, { signal: signal, capture: true });
        document.addEventListener('visibilitychange', function () { if (document.hidden) { pause(); engineStop(); } }, { signal: signal });
        window.addEventListener('resize', sizeBackdrop, { signal: signal });
        if (window.ResizeObserver) {
            resizeObs = new ResizeObserver(resize);
            resizeObs.observe(el.field);
        } else {
            window.addEventListener('resize', resize, { signal: signal });
        }

        level = 1;
        loadList(0);
        renderRules();
        state = 'idle';
        mode = 'solo';
        show('intro');
        // The rules' preview: the same scene as this game's card in the Minigames hub (minigames/src/previews.js).
        var pv = window.usertypoMinigamePreviews;
        preview = pv && el.preview ? pv.attach(el.preview, GAME_ID) : null;
        // The edge scrollbar, as on the leaderboards page.
        if (window.usertypoPageScrollbar) window.usertypoPageScrollbar.enable();
        try { duoGoal = GOALS.indexOf(loadBest().goal) >= 0 ? loadBest().goal : 100; } catch (e) { duoGoal = 100; }

        // Sent here from elsewhere on the site when a match was found.
        var roomParam = new URLSearchParams(window.location.search).get('match');
        if (roomParam) {
            var info = window.__usertypoShooterMatch && window.__usertypoShooterMatch.roomId === roomParam
                ? window.__usertypoShooterMatch : { roomId: roomParam };
            window.__usertypoShooterMatch = null;
            try { history.replaceState(history.state, '', window.location.pathname); } catch (e) { /* ignore */ }
            joinOnline(info);
        }
    }

    function unmount() {
        if (!el) return;
        if (match) leaveMatch();
        settleRun();
        powerHtml = '';
        stopLoop();
        if (preview) preview.stop();
        preview = null;
        showCursor();
        if (window.usertypoPageScrollbar) window.usertypoPageScrollbar.disable();
        if (abort) abort.abort();
        abort = null;
        if (resizeObs) resizeObs.disconnect();
        resizeObs = null;
        timers.forEach(clearTimeout);
        timers = [];
        state = 'idle';
        shapes = [];
        shots = [];
        target = null;
        engineStop();
        puffs = [];
        el = null;
        pctx = wctx = bctx = null;
        if (maps) maps.destroy();
        maps = null;
    }

    // Leaving the game: drop everything, including this script, so nothing of
    // it stays loaded. The router loads it again on the next visit.
    function destroy() {
        unmount();
        if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
        styleEl = null;
        if (audio && audio.close) audio.close().catch(function () { /* ignore */ });
        audio = master = noise = null;
        spriteCache = {};
        vehCache = {};
        heartUrl = null;
        fallbackBuckets = null;
        LISTS.forEach(function (L) { L.promise = null; L.buckets = null; });
        for (var i = 0; i < PARTICLES; i++) pCol[i] = null;
        document.querySelectorAll('script[data-usertypo-lazy*="' + SCRIPT_MATCH + '"], script[data-usertypo-lazy*="' + MAPS_MATCH + '"]').forEach(function (s) {
            if (s.parentNode) s.parentNode.removeChild(s);
        });
        delete window.usertypoShooterMaps;
        if (window.usertypoTypeShooter === api) delete window.usertypoTypeShooter;
    }

    // Read-only snapshot for debugging from the console.
    function peek() {
        return {
            state: state, mode: mode, level: level, map: maps ? maps.current() : 0, lives: lives, kills: kills, coins: coins, xp: xp, cam: cam,
            match: match ? {
                online: match.online, me: match.me, goal: match.goal, opp: match.oppName, coins: match.coins.slice(),
                xp: match.xp.slice(), next: match.next, total: match.list.length, bot: match.bot ? Math.round(match.bot.wpm) : null,
                result: match.result,
            } : null,
            waiting: waiting, held: held, fx: fx, bonus: match ? match.bonus : null,
            rematch: match ? match.rematch : null, view: view,
            rf: match ? { held: match.rf.held, bonus: match.rf.bonus } : null,
            shapes: shapes.map(function (s) {
                return {
                    id: s.id, word: s.word, kind: s.kind, row: s.row, z: Math.round(s.z * 100) / 100, st: s.st, typed: s.typed,
                    cracks: s.cracks.length, prog: s.prog && s.prog.slice(), blocked: s.blocked && s.blocked.slice(), leader: s.leader,
                };
            }),
        };
    }

    var api = { mount: mount, unmount: unmount, destroy: destroy, peek: peek, isMounted: function () { return !!el; } };
    window.usertypoTypeShooter = api;
})();
