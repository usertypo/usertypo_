/**
 * Type Fighter: a typing fight, against a bot or a real player.
 *
 * Two fighters face each other on the Sunset Temple stage; you are always on
 * the left. One word shows under the timer for both players, with your caret
 * and your rival's, as in Tug of Type; the first to finish it moves both on. Every correct letter is
 * a swing, and it lands (takes HP) only while you are typing faster than your
 * rival over the last 5 seconds. Long clean streaks swing bigger moves. 40
 * correct letters fill the EX meter: Enter spends it on an EX special. 100 HP,
 * 60-second rounds, best of 3. These are the original game's rules (Keyclash,
 * games/type-fighter), with the word shared.
 *
 * Picking: Play a bot or 2-player opens the fighter picker (the bot gets a
 * random fighter); 2-player then opens the same 2-player box as Tug of Type.
 *
 * The fighters are drawn by the original Phaser scene, built into
 * minigames/type-fighter-game/arena.js (games/type-fighter/src/usertypo-arena.ts,
 * `npm run build:fighter`) and imported when a match starts. The stage image is
 * not part of that scene: it is this page's background (.tf-bg), fixed behind
 * the whole page (header and footer included), lined up so the fighters stand
 * on its floor.
 *
 * Typing works like Tug of Type: the word is real DOM with `.char` spans,
 * `#caret` and the rival's ghost caret `#bot-caret`. A wrong letter shows red,
 * must be backspaced, and breaks your clean streak.
 *
 * Calm fighting: damage still counts letter by letter (the referee), but the
 * fighters don't move per letter. The damage each player earns during a word
 * is saved up; when the word is done, the player who earned it swings once,
 * a random move of the eight, slowed down (TEMPO), and the HP bar drops when
 * the weapon connects. A knockout shows after the last swing lands.
 *
 * Online matches use the multiplayer worker (workers/multiplayer/src/fighter.ts):
 * the shared lobby (listings, invites, rematch with game 'fighter'). Your
 * fighter goes with shooter:join; letters go as fighter:key [roomId, round,
 * wordIndex, count], wrong letters as fighter:miss, the EX as fighter:ex. The
 * server referees; against the bot the same rules run here (refKey and co).
 *
 * Rewards: 1 XP per correct letter, 5 coins per round you win, 20 for the match.
 *
 * Loading: the router loads this file only on /minigames/type-fighter.
 * destroy() removes its CSS, markup, the global and the <script> tag.
 */
(function () {
    'use strict';

    if (window.usertypoTypeFighter) return;

    var GAME_ID = 'type-fighter';
    var SCRIPT_MATCH = 'type-fighter/game.js';
    var STORE_KEY = 'usertypo_mg_type_fighter';
    var ART = '/minigames/type-fighter-game/';
    var ARENA_SRC = ART + 'arena.js?v=3';
    var STAGE_SRC = ART + 'assets/stages/sunset-temple.webp';
    var STAGE_W = 1672, STAGE_H = 941;
    var SCENE_W = 960, SCENE_H = 480, FLOOR_Y = 410;   // the arena (games/type-fighter/shared/fighter-geometry.ts)
    // The rules: keep in step with workers/multiplayer/src/fighter.ts.
    var HP = 100;
    var ROUND_MS = 60000;
    var COUNT_MS = 3200;
    var BREAK_MS = 3000;
    var NEXT_MS = 250;
    var EX_MAX = 40;
    var EX_DAMAGE = 6;
    var EX_MS = 1300;
    var PACE_MS = 5000;
    var ROUNDS_TO_WIN = 2;
    var MAX_ROUNDS = 5;
    var ROUND_COINS = 5;
    var WIN_COINS = 20;
    var OPP_RGB = [255, 138, 61];
    var TEMPO = 1.6;          // the fighters' moves play this much slower than the original's
    // The camera zooms in on the fighters: they show ZOOM times bigger, the
    // scene centred on (480, FOCUS_Y) so the floor stays in view.
    var ZOOM = 1.3, FOCUS_Y = 256;
    var FLOOR_FRAC = (FLOOR_Y - (FOCUS_Y - SCENE_H / ZOOM / 2)) / (SCENE_H / ZOOM);   // the floor, 0-1 down the canvas
    var SWING_GAP = 650;      // ms between two swings released together
    var SWING_MAX_MS = 2600;  // a swing that never connects (scene missing, EX) shows its damage anyway
    var TAB_HINT = 'Tab · start the word again · Esc · leave the match';
    var BOT_NAMES = ['TypeBot', 'KeyClaw', 'NeonType', 'SwiftKeys', 'PixelPace', 'IronKeys'];
    var FALLBACK_WORDS = ['strike', 'blade', 'guard', 'swift', 'power', 'focus', 'combo', 'storm', 'flash', 'parry',
        'dodge', 'rally', 'spark', 'steel', 'clash', 'quick', 'brave', 'fight', 'round', 'punch'];
    var FIGHTERS = [
        { id: 'kurapika', name: 'Kurapika', tag: 'Chain of focus' },
        { id: 'scythe-warrior', name: 'Scythe Warrior', tag: 'Reap the rhythm' },
        { id: 'gaban', name: 'Gaban', tag: 'Twin axe legend' },
        { id: 'chainsaw-fighter', name: 'Chainsaw Fighter', tag: 'Full throttle' },
        { id: 'spiked-club-fighter', name: 'Spiked Club Fighter', tag: 'Heavy hitter' },
    ];
    function fighterInfo(id) {
        for (var i = 0; i < FIGHTERS.length; i++) if (FIGHTERS[i].id === id) return FIGHTERS[i];
        return FIGHTERS[2];
    }

    var CSS = `
.tf-page {
    position: relative; flex: 1 0 auto; display: flex; flex-direction: column;
    width: 100%; max-width: 96rem; margin: 0 auto; padding: 1rem 3rem 1.5rem; user-select: none;
}
.tf-bg { position: fixed; inset: 0; z-index: 0; pointer-events: none; background-color: var(--theme-bg, #000);
    background-repeat: no-repeat; image-rendering: pixelated; image-rendering: crisp-edges; }
.tf-bg[hidden] { display: none; }
.tf-page > .tf-top, .tf-page > .tf-view { position: relative; z-index: 1; }
.tf-page.is-fighting .tf-top, .tf-page.is-fighting .tf-hint { text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85), 0 0 10px rgba(0, 0, 0, 0.55); }
.tf-page.is-fighting .tf-title h1, .tf-page.is-fighting .tf-back { color: #fff; }
.tf-top { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 1rem; padding: 0.2rem 0 0.8rem; }
.tf-title { display: flex; flex-direction: column; gap: 0.15rem; }
.tf-back { display: inline-flex; align-items: center; gap: 0.25rem; font-size: 0.72rem; font-weight: 600;
    color: var(--theme-text-muted, #94a3b8); transition: color 0.2s ease; }
.tf-back:hover, .tf-back:focus-visible { color: var(--theme-primary, #fff); outline: none; }
.tf-back .material-symbols-outlined { font-size: 0.95rem; }
.tf-title h1 { margin: 0; font-size: 1.3rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.tf-hud-mid { text-align: center; }
.tf-score { font-size: 2.1rem; font-weight: 800; line-height: 1; font-variant-numeric: tabular-nums; }
.tf-score .tf-me { color: var(--theme-primary, #fff); }
.tf-score .tf-vs { margin: 0 0.5rem; font-size: 0.8rem; font-weight: 700; color: #fff; opacity: 0.75; vertical-align: middle; }
.tf-score .tf-opp { color: rgb(255, 138, 61); }
.tf-sub { margin-top: 0.3rem; font-size: 0.62rem; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase; color: #fff; opacity: 0.8; }
.tf-hud-right { display: flex; align-items: center; justify-content: flex-end; gap: 1rem; }
.tf-hud-right[hidden], .tf-hud-mid[hidden] { visibility: hidden; }
.tf-coins, .tf-xp { display: inline-flex; align-items: center; gap: 0.3rem; font-size: 0.85rem; font-weight: 700;
    color: #fff; font-variant-numeric: tabular-nums; }
.tf-xp-tag { font-size: 0.62rem; font-weight: 800; letter-spacing: 0.06em; color: var(--theme-primary, #fff); }
.tf-view { flex: 1 0 auto; display: flex; flex-direction: column; }
.tf-view[hidden] { display: none !important; }
#tf-game { flex: 0 0 auto; }

.tf-bars { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; gap: 1.4rem;
    padding: 0.7rem 1.1rem; border-radius: var(--theme-box-radius, 1.1rem); background: rgba(8, 8, 16, 0.5);
    backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); border: 1px solid rgba(255, 255, 255, 0.08); }
.tf-side { display: flex; flex-direction: column; gap: 0.35rem; min-width: 0; }
.tf-side.is-opp { align-items: flex-end; }
.tf-who { display: flex; align-items: center; gap: 0.55rem; max-width: 100%; font-size: 0.85rem; font-weight: 700; color: #fff; }
.tf-side.is-opp .tf-who { flex-direction: row-reverse; }
.tf-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tf-name small { margin-left: 0.4rem; font-size: 0.68rem; font-weight: 600; opacity: 0.7; }
.tf-side.is-opp .tf-name small { margin: 0 0.4rem 0 0; }
.tf-pips { display: inline-flex; gap: 0.25rem; flex-shrink: 0; }
.tf-pips i { width: 0.55rem; height: 0.55rem; border-radius: 9999px; border: 1px solid rgba(255, 255, 255, 0.55); }
.tf-pips i.is-on { background: var(--theme-primary, #fff); border-color: var(--theme-primary, #fff); }
.tf-side.is-opp .tf-pips i.is-on { background: rgb(255, 138, 61); border-color: rgb(255, 138, 61); }
.tf-hp { width: 100%; height: 0.8rem; border-radius: 9999px; background: rgba(255, 255, 255, 0.12); overflow: hidden; }
.tf-hp i { display: block; height: 100%; width: 100%; background: var(--theme-primary, #fff); transition: width 0.18s ease; }
.tf-side.is-opp .tf-hp i { margin-left: auto; background: rgb(255, 138, 61); }
.tf-hp.is-hit i { filter: brightness(1.6); }
.tf-exrow { display: flex; align-items: center; gap: 0.6rem; width: 100%; }
.tf-side.is-opp .tf-exrow { flex-direction: row-reverse; }
.tf-ex-tag { font-size: 0.6rem; font-weight: 800; letter-spacing: 0.1em; color: #ffd166; }
.tf-ex { flex: 0 1 55%; height: 0.38rem; border-radius: 9999px; background: rgba(255, 255, 255, 0.1); overflow: hidden; }
.tf-ex i { display: block; height: 100%; width: 0; background: #ffd166; transition: width 0.12s ease; }
.tf-side.is-opp .tf-ex i { margin-left: auto; }
@keyframes tfGlow { from { filter: brightness(1); } to { filter: brightness(1.6); box-shadow: 0 0 10px #ffd166; } }
.tf-ex.is-full i { animation: tfGlow 0.6s ease-in-out infinite alternate; }
.tf-wpm { margin-left: auto; font-size: 0.7rem; font-weight: 700; color: rgba(255, 255, 255, 0.75); font-variant-numeric: tabular-nums; white-space: nowrap; }
.tf-side.is-opp .tf-wpm { margin: 0 auto 0 0; }
.tf-wpm.is-lead { color: #fff; }
.tf-clock { display: flex; flex-direction: column; align-items: center; min-width: 4.5rem; }
.tf-clock b { font-size: 2rem; font-weight: 800; line-height: 1; color: #fff; font-variant-numeric: tabular-nums; }
.tf-clock span { margin-top: 0.2rem; font-size: 0.6rem; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase; color: rgba(255, 255, 255, 0.75); }
.tf-clock.is-low b { color: var(--theme-error, #ff5050); }

.tf-field { position: relative; height: clamp(16rem, calc(100svh - 13.5rem), 60rem); margin-top: 0.2rem; }
.tf-page.is-fighting { padding-top: 1rem; }
.tf-page.is-fighting > .tf-top { display: none; }
.tf-arena { position: absolute; inset: 0; }
.tf-arena canvas { display: block; }
.tf-word-row { display: flex; justify-content: center; margin-top: 0.7rem; min-height: 3.4rem; }
.tf-type { position: relative; pointer-events: none; white-space: nowrap; font-size: clamp(1.7rem, 4.2vh, 2.6rem);
    padding: 0.08em 0.55em 0.16em; border-radius: 0.6rem; background: rgba(8, 8, 16, 0.55);
    backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); border: 1px solid rgba(255, 255, 255, 0.08); }
.tf-type.is-off { visibility: hidden; }
.tf-tc { position: relative; }
.tf-type .word { display: inline-block; line-height: 1.2; }
.tf-type .char.text-slate-500 { color: rgba(255, 255, 255, 0.55) !important; }
.tf-type .char.tf-ok { color: var(--theme-primary, #fff) !important; filter: drop-shadow(0 0 5px rgba(var(--theme-primary-rgb, 0, 208, 255), 0.4)); }
.tf-type .char.tf-bad { color: var(--theme-error, #ff5050) !important; filter: drop-shadow(0 0 7px rgba(255, 80, 80, 0.75)); }
.tf-type .char.tf-opp-on { color: rgb(255, 138, 61) !important; }
.tf-type #caret, .tf-type #bot-caret { position: absolute; left: 0; top: 0; height: 1.2em; pointer-events: none; }
.tf-type #bot-caret { background: none !important; border: 0 !important; }
.tf-type #bot-caret::after { content: ''; position: absolute; left: 0; right: 0; bottom: -0.1em; height: 0.12em;
    border-radius: 9999px; background: rgb(255, 138, 61); box-shadow: 0 0 6px rgba(255, 138, 61, 0.6); }
.tf-wpm b { margin-left: 0.35rem; font-size: 0.58rem; font-weight: 800; letter-spacing: 0.1em; color: #ffd166; }
.tf-side.is-opp .tf-wpm b { margin: 0 0.35rem 0 0; }
.tf-banner { position: absolute; left: 50%; top: 4%; z-index: 3; display: flex; flex-direction: column; align-items: center;
    gap: 0.25rem; transform: translateX(-50%); pointer-events: none; text-align: center; white-space: nowrap; }
.tf-banner[hidden] { display: none; }
.tf-banner small { font-size: 0.85rem; font-weight: 800; letter-spacing: 0.16em; text-transform: uppercase; color: #fff;
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85), 0 0 10px rgba(0, 0, 0, 0.55); }
.tf-banner b { font-size: clamp(2.4rem, 9vh, 6rem); font-weight: 800; line-height: 1; color: #fff;
    text-shadow: 0 3px 0 rgba(0, 0, 0, 0.35), 0 0 22px rgba(0, 0, 0, 0.55); }
.tf-banner b.is-me { color: var(--theme-primary, #fff); }
.tf-banner b.is-opp { color: rgb(255, 138, 61); }
.tf-banner b.is-ex { color: #ffd166; font-size: clamp(1.6rem, 6vh, 3.6rem); }
@keyframes tfPop { from { transform: scale(1.35); opacity: 0.3; } to { transform: scale(1); opacity: 1; } }
.tf-banner b.is-pop { animation: tfPop 0.32s cubic-bezier(0.2, 1.2, 0.4, 1) both; }
.tf-loading { position: absolute; left: 0; right: 0; top: 42%; z-index: 3; text-align: center; font-size: 0.8rem; font-weight: 800;
    letter-spacing: 0.12em; text-transform: uppercase; color: #fff; text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85); }
.tf-loading[hidden] { display: none; }
.tf-hint { flex-shrink: 0; height: 1.1rem; line-height: 1.1rem; margin: 0.6rem 0 0; overflow: hidden; white-space: nowrap;
    font-size: 0.75rem; color: #fff; text-align: center; }
.tf-hint.is-alert { color: var(--theme-error, #ff4444); font-weight: 700; }
.tf-hint.is-ex { color: #ffd166; font-weight: 800; }

.tf-intro { align-items: center; gap: 1.5rem; padding: 0.4rem 0 1rem; text-align: center; }
.tf-intro h2 { margin: 0; font-size: 1.9rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.tf-preview { width: min(46rem, 100%); height: 16rem; position: relative; }
.tf-guide { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.4rem 3rem; width: min(62rem, 100%); text-align: left; }
.tf-guide h4 { margin: 0 0 0.7rem; font-size: 0.7rem; font-weight: 800; letter-spacing: 0.12em; text-transform: uppercase;
    color: var(--theme-text-muted, #94a3b8); }
.tf-rules { display: grid; gap: 0.55rem; margin: 0; padding: 0; list-style: none; font-size: 0.98rem; line-height: 1.4;
    color: var(--theme-text, #cbd5e1); }
.tf-rules li { display: flex; align-items: flex-start; gap: 0.9rem; }
.tf-rules li::before { content: ''; flex-shrink: 0; width: 0.35rem; height: 0.35rem; margin: 0.55rem 0.25rem 0;
    border-radius: 9999px; background: var(--theme-primary, #fff); }
.tf-rules b { color: var(--theme-fg-strong, #fff); }
.tf-keys { display: grid; grid-template-columns: auto 1fr; gap: 0.5rem 0.9rem; align-items: center; font-size: 0.95rem;
    color: var(--theme-text, #cbd5e1); }
.tf-keys kbd, .tf-btn kbd { font: inherit; }
.tf-keys kbd { justify-self: start; min-width: 1.9rem; padding: 0.15rem 0.55rem; text-align: center; font-size: 0.8rem;
    font-weight: 700; color: var(--theme-fg-strong, #fff); border-radius: 0.45rem;
    background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.05); border: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.22); }
@media (max-width: 860px) { .tf-guide { grid-template-columns: minmax(0, 1fr); } }
.tf-modes { display: flex; justify-content: center; gap: 3.4rem; margin: 0.2rem 0 0.6rem; }
.tf-mode { display: flex; flex-direction: column; align-items: center; gap: 0.65rem; padding: 0; border: 0; background: none;
    font: inherit; color: inherit; cursor: pointer; outline: none; }
.tf-mode-btn { width: 4.75rem; height: 4.75rem; display: inline-flex; align-items: center; justify-content: center;
    border-radius: 9999px !important; color: #7c8591; transform: scale(1); transform-origin: center;
    transition: transform 0.26s ease, color 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease; }
.tf-mode-btn .material-symbols-outlined { font-size: 2.3rem; line-height: 1; }
.tf-page .tf-mode .tf-mode-btn.glass-panel { border-radius: 9999px !important; }
.tf-mode-label { font-size: 0.92rem; font-weight: 600; letter-spacing: 0.05em; color: #7c8591; transform: scale(1);
    font-family: ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace; transition: transform 0.26s ease, color 0.2s ease; }
.tf-mode:hover .tf-mode-btn, .tf-mode:focus-visible .tf-mode-btn { transform: scale(1.12); color: var(--theme-primary, #fff);
    border-color: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.35) !important;
    box-shadow: 0 0 14px rgba(var(--theme-primary-rgb, 255, 255, 255), 0.25) !important; }
.tf-mode:hover .tf-mode-label, .tf-mode:focus-visible .tf-mode-label { color: var(--theme-primary, #fff); transform: scale(1.12); }

.tf-box-wrap { position: absolute; inset: 0; z-index: 30; display: flex; align-items: flex-start; justify-content: center; padding: 4rem 1rem 1rem; }
.tf-box-wrap[hidden] { display: none !important; }
@keyframes tfFade { from { opacity: 0; } to { opacity: 1; } }
.tf-box { width: min(31rem, 100%); padding: 1.3rem 1.4rem 1.4rem; text-align: left;
    border-radius: var(--theme-box-radius, 1.375rem); background: var(--theme-menu-bg, rgba(34, 34, 34, 0.95));
    backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
    border: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.16); box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
    animation: tfFade 0.22s ease both; }
.tf-box.tf-pick-box { width: min(46rem, 100%); }
.tf-box-head { display: flex; align-items: center; justify-content: space-between; gap: 1rem; }
.tf-box-head h3 { margin: 0; font-size: 1.15rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.tf-box-sub { margin: 0.35rem 0 0; font-size: 0.78rem; line-height: 1.45; color: var(--theme-text-muted, #94a3b8); }
.tf-x { display: inline-flex; padding: 0.25rem; border: 0; border-radius: 9999px; background: none; cursor: pointer;
    color: var(--theme-text-muted, #94a3b8); }
.tf-x:hover, .tf-x:focus-visible { outline: none; color: var(--theme-primary, #fff); }
.tf-roster { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 0.6rem; margin-top: 1.1rem; }
.tf-fighter { display: flex; flex-direction: column; align-items: center; gap: 0.45rem; padding: 0.6rem 0.4rem 0.6rem; min-width: 0;
    border-radius: 0.95rem; border: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.14);
    background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.035); color: inherit; font: inherit; cursor: pointer;
    transition: border-color 0.2s ease, background 0.2s ease, box-shadow 0.2s ease; }
.tf-fighter img { width: 100%; aspect-ratio: 2 / 3; object-fit: contain; image-rendering: pixelated; transition: transform 0.22s ease; }
.tf-fighter span { font-size: 0.74rem; font-weight: 700; line-height: 1.2; text-align: center; color: var(--theme-text, #cbd5e1); }
.tf-fighter:hover, .tf-fighter:focus-visible { outline: none; border-color: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.4); }
.tf-fighter:hover img, .tf-fighter:focus-visible img { transform: scale(1.06); }
.tf-fighter.is-on { border-color: var(--theme-primary, #fff); background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.09);
    box-shadow: 0 0 16px rgba(var(--theme-primary-rgb, 255, 255, 255), 0.28); }
.tf-fighter.is-on span { color: var(--theme-primary, #fff); }
.tf-pick-foot { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-top: 1.15rem; }
.tf-pick-name b { display: block; font-size: 1.05rem; color: var(--theme-fg-strong, #fff); }
.tf-pick-name span { font-size: 0.68rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--theme-text-muted, #94a3b8); }
@media (max-width: 640px) { .tf-roster { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
.tf-sec { margin-top: 1.15rem; }
.tf-sec-title { margin-bottom: 0.5rem; font-size: 0.62rem; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase;
    color: var(--theme-text-muted, #94a3b8); }
.tf-acts { display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem; }
.tf-acts .tf-btn { padding: 0.65rem 1rem; }
.tf-list { display: grid; gap: 0.3rem; }
.tf-row { display: flex; align-items: center; gap: 0.7rem; padding: 0.45rem 0.55rem 0.45rem 0.75rem; border-radius: 0.85rem;
    background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.035); }
.tf-row-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.85rem; font-weight: 600;
    color: var(--theme-fg-strong, #fff); }
.tf-row small { font-size: 0.68rem; color: var(--theme-text-muted, #94a3b8); }
.tf-dot { width: 0.5rem; height: 0.5rem; flex-shrink: 0; border-radius: 9999px; background: #22c55e; }
.tf-dot.is-away { background: #f59e0b; }
.tf-empty { padding: 0.3rem 0.2rem; font-size: 0.75rem; font-style: italic; color: var(--theme-text-muted, #94a3b8); }
.tf-btn { display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; padding: 0.5rem 1.1rem;
    border-radius: 9999px; font-size: 0.8rem; font-weight: 700; cursor: pointer; white-space: nowrap;
    color: var(--theme-text, #cbd5e1); background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.04);
    border: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.14);
    transition: background 0.2s ease, border-color 0.2s ease, color 0.2s ease, filter 0.2s ease; }
.tf-btn:hover, .tf-btn:focus-visible { outline: none; color: var(--theme-primary, #fff);
    background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.08); border-color: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.35); }
.tf-btn.is-primary { color: var(--theme-on-primary, #000); background: var(--theme-primary, #fff); border-color: var(--theme-primary, #fff); }
.tf-btn.is-primary:hover, .tf-btn.is-primary:focus-visible { color: var(--theme-on-primary, #000); filter: brightness(1.08); }
.tf-btn.is-sm { padding: 0.3rem 0.8rem; font-size: 0.7rem; }
.tf-btn:disabled { cursor: default; opacity: 0.45; filter: none; }
.tf-btn kbd { font-size: 0.62rem; opacity: 0.7; }

.tf-stats { align-items: center; justify-content: center; padding: 1rem 0; text-align: center;
    animation: tfStatsIn 0.45s cubic-bezier(0.22, 1, 0.36, 1) both; }
@keyframes tfStatsIn { from { opacity: 0; transform: translate3d(0, 0.6rem, 0); } to { opacity: 1; transform: none; } }
.tf-stats-kicker { font-size: 0.7rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--theme-error, #ff4444); }
.tf-stats-kicker.is-win { color: var(--theme-primary, #fff); }
.tf-stats-kicker.is-draw { color: var(--theme-text-muted, #94a3b8); }
.tf-stats-sub { margin: 0.3rem 0 0.9rem; font-size: 1.3rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.tf-vsline { display: flex; justify-content: center; align-items: flex-start; gap: 1.6rem; }
.tf-vsline > div { display: flex; flex-direction: column; align-items: center; gap: 0.35rem; min-width: 6rem; }
.tf-vsline b { font-size: 3.6rem; font-weight: 800; line-height: 1; font-variant-numeric: tabular-nums; color: var(--theme-primary, #fff); }
.tf-vsline .is-opp b { color: rgb(255, 138, 61); }
.tf-vsline span { max-width: 11rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.75rem; font-weight: 700;
    color: var(--theme-text-muted, #94a3b8); }
.tf-vsline i { align-self: center; font-style: normal; font-size: 0.9rem; font-weight: 700; color: var(--theme-text-muted, #94a3b8); }
.tf-stats-rewards { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 0.5rem 1.4rem; min-height: 1.6rem;
    margin-top: 1.1rem; font-size: 1rem; font-weight: 800; color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums; }
.tf-stats-rewards span { display: inline-flex; align-items: center; gap: 0.35rem; }
.tf-stats-rewards small { font-size: 0.72rem; font-weight: 600; color: var(--theme-text-muted, #94a3b8); }
.tf-stats-row { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); width: min(36rem, 100%); margin: 1.6rem 0 0; padding: 1rem 0;
    border-top: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.1); border-bottom: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.1); }
.tf-stat { display: flex; flex-direction: column; align-items: center; gap: 0.2rem; }
.tf-stat + .tf-stat { border-left: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.08); }
.tf-stat b { font-size: 1.4rem; font-weight: 800; color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums; }
.tf-stat span { font-size: 0.6rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--theme-text-muted, #94a3b8); }
.tf-stats-actions { display: flex; justify-content: center; flex-wrap: wrap; gap: 0.6rem; margin-top: 1.6rem; }
.tf-rematch-note { min-height: 1.1rem; margin-top: 0.75rem; font-size: 0.8rem; font-weight: 700; color: var(--theme-text-muted, #94a3b8); }
.tf-rematch-note.is-ask { color: var(--theme-primary, #fff); }
@media (max-width: 700px) {
    .tf-page { padding: 0.6rem 1rem 1rem; }
    .tf-stats-row { grid-template-columns: repeat(3, minmax(0, 1fr)); row-gap: 1rem; }
    .tf-stat:nth-child(4) { border-left: 0; }
    .tf-bars { gap: 0.7rem; padding: 0.6rem 0.7rem; }
}
@media (prefers-reduced-motion: reduce) { .tf-stats, .tf-banner b.is-pop { animation: none; } }
`;

    function sideMarkup(i) {
        return '<div class="tf-side' + (i ? ' is-opp' : '') + '">' +
            '<div class="tf-who"><span class="tf-name" id="tf-name-' + i + '"></span><span class="tf-pips" id="tf-pips-' + i + '"><i></i><i></i></span></div>' +
            '<div class="tf-hp" id="tf-hpbar-' + i + '"><i id="tf-hp-' + i + '"></i></div>' +
            '<div class="tf-exrow"><span class="tf-ex-tag">EX</span><div class="tf-ex" id="tf-exbar-' + i + '"><i id="tf-ex-' + i + '"></i></div>' +
            '<span class="tf-wpm" id="tf-wpm-' + i + '"></span></div>' +
            '</div>';
    }

    var MARKUP = `
<div id="tf-bg" class="tf-bg" aria-hidden="true" hidden></div>
<div class="tf-top">
    <div class="tf-title">
        <a href="/minigames" data-spa-link class="tf-back" id="tf-back"><span class="material-symbols-outlined" aria-hidden="true">arrow_back</span><span id="tf-back-label">Minigames</span></a>
        <h1>Type Fighter</h1>
    </div>
    <div id="tf-hud-mid" class="tf-hud-mid" hidden>
        <div id="tf-score" class="tf-score"></div>
        <div id="tf-sub" class="tf-sub"></div>
    </div>
    <div id="tf-hud-right" class="tf-hud-right" hidden>
        <span id="tf-coins" class="tf-coins" title="Coins this match"></span>
        <span id="tf-xp" class="tf-xp" title="XP this match"></span>
    </div>
</div>
<div id="tf-intro" class="tf-view tf-intro">
    <h2>Out-type them. Land every hit.</h2>
    <div class="tf-modes">
        <button type="button" class="tf-mode" id="tf-bot" title="Play a bot (Enter)">
            <span class="tf-mode-btn glass-panel"><span class="material-symbols-outlined" aria-hidden="true">person</span></span>
            <span class="tf-mode-label">Play a bot</span>
        </button>
        <button type="button" class="tf-mode" id="tf-duo" title="2-player">
            <span class="tf-mode-btn glass-panel"><span class="material-symbols-outlined" aria-hidden="true">group</span></span>
            <span class="tf-mode-label">2-player</span>
        </button>
    </div>
    <div class="tf-preview" id="tf-preview"></div>
    <div class="tf-guide">
        <div>
            <h4>How to play</h4>
            <ul class="tf-rules">
                <li><span>Pick a fighter. You both type the <b>same word</b>, shown under the timer; the first to finish it moves you both on.</span></li>
                <li><span>Correct letters do damage only while you are <b>typing faster</b> than your rival (the last 5 seconds). The faster one is marked <b>Hitting</b>.</span></li>
                <li><span>At the end of each word, your fighter <b>attacks once</b> with all the damage you did on it. A long <b>clean streak</b> hits harder.</span></li>
                <li><span>A wrong letter turns red and breaks your streak: <b>backspace</b> it.</span></li>
                <li><span><b>${EX_MAX} correct letters</b> fill your EX meter. Press <b>Enter</b> for an EX special: <b>${EX_DAMAGE} damage</b> that nothing can interrupt.</span></li>
                <li><span><b>${HP} HP</b> each, <b>${ROUND_MS / 1000}-second rounds</b>, <b>best of 3</b>. A knockout wins the round; at time, more HP wins.</span></li>
                <li><span><b>1 XP</b> for every letter, <b>${ROUND_COINS} coins</b> for every round you win, <b>${WIN_COINS}</b> more for the match.</span></li>
            </ul>
        </div>
        <div>
            <h4>Keys</h4>
            <div class="tf-keys">
                <kbd>a–z</kbd><span>Type the word</span>
                <kbd>Enter</kbd><span>EX special · play a bot · rematch</span>
                <kbd>Backspace</kbd><span>Fix a wrong letter (Ctrl: the whole word)</span>
                <kbd>Tab</kbd><span>Start the word again</span>
                <kbd>← →</kbd><span>Choose a fighter</span>
                <kbd>Esc</kbd><span>Close a box · leave a match</span>
            </div>
        </div>
    </div>
</div>
<div id="tf-game" class="tf-view" hidden>
    <div class="tf-bars">
        ${sideMarkup(0)}
        <div class="tf-clock" id="tf-clock"><b id="tf-time">60</b><span id="tf-round">Round 1</span></div>
        ${sideMarkup(1)}
    </div>
    <div class="tf-word-row">
        <div id="tf-mine" class="tf-type font-mono is-off" aria-label="The word"><div class="tf-tc"><span id="caret" class="text-primary animate-breath"></span><span id="bot-caret"></span><div class="word" id="tf-mine-word"></div></div></div>
    </div>
    <div id="tf-field" class="tf-field">
        <div id="tf-arena" class="tf-arena" aria-hidden="true"></div>
        <div id="tf-banner" class="tf-banner" hidden aria-live="polite"><small id="tf-banner-kicker"></small><b id="tf-banner-text"></b></div>
        <div id="tf-loading" class="tf-loading" hidden>Loading the fighters…</div>
    </div>
    <p id="tf-hint" class="tf-hint" aria-live="polite"></p>
</div>
<div id="tf-stats" class="tf-view tf-stats" hidden aria-live="polite"></div>
<div id="tf-pick-wrap" class="tf-box-wrap" hidden>
    <div class="tf-box tf-pick-box" role="dialog" aria-modal="true" aria-labelledby="tf-pick-title">
        <div class="tf-box-head">
            <h3 id="tf-pick-title">Pick your fighter</h3>
            <button type="button" class="tf-x" data-act="close" aria-label="Close"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
        </div>
        <p class="tf-box-sub" id="tf-pick-sub"></p>
        <div class="tf-roster" id="tf-roster" role="radiogroup" aria-label="Fighters"></div>
        <div class="tf-pick-foot">
            <div class="tf-pick-name"><b id="tf-pick-name"></b><span id="tf-pick-tag"></span></div>
            <button type="button" class="tf-btn is-primary" data-act="go" id="tf-pick-go">Fight <kbd>Enter</kbd></button>
        </div>
    </div>
</div>
<div id="tf-duo-wrap" class="tf-box-wrap" hidden>
    <div class="tf-box" role="dialog" aria-modal="true" aria-labelledby="tf-duo-title">
        <div class="tf-box-head">
            <h3 id="tf-duo-title">2-player</h3>
            <button type="button" class="tf-x" data-act="close" aria-label="Close"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
        </div>
        <p class="tf-box-sub">You both get the same words. Type faster than your rival to land your hits; every letter you type earns XP.</p>
        <div class="tf-sec tf-acts">
            <button type="button" class="tf-btn is-primary" data-act="random">Find a random player</button>
            <button type="button" class="tf-btn" data-act="bot">Play a bot</button>
        </div>
        <div class="tf-sec">
            <div class="tf-sec-title">Open matches</div>
            <div id="tf-open" class="tf-list"></div>
        </div>
        <div class="tf-sec">
            <div class="tf-sec-title">Friends online</div>
            <div id="tf-friends" class="tf-list"></div>
        </div>
    </div>
</div>
`;

    // ── Words: the home page's English list (the server uses the same) ──
    var words = null, wordsPromise = null;
    function loadWords() {
        if (!wordsPromise) {
            wordsPromise = fetch('/lang/english.json')
                .then(function (r) { return r.ok ? r.json() : null; })
                .catch(function () { return null; })
                .then(function (data) {
                    var list = Array.isArray(data) ? data : (data && Array.isArray(data.words) ? data.words : []);
                    var ok = list.filter(function (w) { return typeof w === 'string' && /^[a-z]{3,9}$/.test(w); });
                    words = ok.length ? ok : FALLBACK_WORDS.slice();
                    return words;
                });
        }
        return wordsPromise;
    }
    // Same as the server's buildTugWords: a long shuffled run, no quick repeats.
    function buildWords(n) {
        var src = words && words.length ? words : FALLBACK_WORDS, out = [];
        while (out.length < n) {
            var w = src[(Math.random() * src.length) | 0];
            if (src.length > 12 && out.slice(-12).indexOf(w) >= 0) continue;
            out.push(w);
        }
        return out;
    }

    // ── The fight scene (imported on first use) ──
    var arenaModule = null;
    function loadArena() {
        if (!arenaModule) {
            arenaModule = import(ARENA_SRC).catch(function (err) {
                arenaModule = null;
                throw err;
            });
        }
        return arenaModule;
    }
    var stageImg = null;
    function loadStage() {
        if (!stageImg) {
            stageImg = new Image();
            stageImg.decoding = 'async';
            stageImg.src = STAGE_SRC;
        }
    }

    function coinHtml(size) {
        var ci = window.usertypoCoinIcon;
        return ci && typeof ci.render === 'function' ? ci.render({ size: size }) : '';
    }

    // ── Sound: follows the site's click-sound switch ──
    var audio = null, master = null, noise = null;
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
            var comp = audio.createDynamicsCompressor();
            comp.threshold.value = -14;
            comp.ratio.value = 6;
            master.connect(comp);
            comp.connect(audio.destination);
            noise = audio.createBuffer(1, audio.sampleRate * 0.4, audio.sampleRate);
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
        var o = audio.createOscillator(), g = audio.createGain();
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
    function thud(gain) {
        if (!ensureAudio()) return;
        var t = audio.currentTime;
        var src = audio.createBufferSource(), f = audio.createBiquadFilter(), g = audio.createGain();
        src.buffer = noise;
        f.type = 'lowpass';
        f.frequency.setValueAtTime(900, t);
        f.frequency.exponentialRampToValueAtTime(120, t + 0.25);
        g.gain.setValueAtTime(gain, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
        src.connect(f); f.connect(g); g.connect(master);
        src.start(t);
        src.stop(t + 0.3);
    }
    function soundKey(k) { if (typeof window.playKeystrokeSound === 'function') window.playKeystrokeSound(k); }
    function soundMiss(k) { if (typeof window.playErrorSound === 'function') window.playErrorSound(k); }
    function soundBeep(hi) { tone('square', hi ? 880 : 440, hi ? 880 : 440, hi ? 0.32 : 0.14, 0.07); }
    // The original game's hit sounds (games/type-fighter/src/audio.ts), one voice per move.
    var HIT_VOICE = {
        jab: [180, 55, 0.09], thrust: [360, 70, 0.15], sweep: [250, 45, 0.22],
        overhead: [110, 28, 0.25], launcher: [160, 740, 0.28], finisher: [480, 38, 0.42],
    };
    function soundHit(move) {
        var v = HIT_VOICE[move] || HIT_VOICE.jab;
        var layers = move === 'finisher' ? 3 : move === 'launcher' ? 2 : 1;
        var type = move === 'sweep' || move === 'finisher' ? 'sawtooth' : move === 'launcher' ? 'triangle' : 'square';
        for (var i = 0; i < layers; i++) tone(type, v[0] * (1 + i * 0.35), v[1], v[2], 0.07 / layers, i * 0.045);
        if (move !== 'jab') thud(move === 'finisher' ? 0.5 : 0.25);
    }
    function soundKo() { thud(0.6); tone('sawtooth', 220, 55, 0.5, 0.06); }
    function soundWin(won) {
        var notes = won ? [523, 659, 784, 1046] : [392, 330, 262];
        notes.forEach(function (f, i) { tone('square', f, f, 0.16, 0.06, i * 0.12); });
    }

    function loadStore() {
        try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch (e) { return {}; }
    }
    function saveStore(patch) {
        var b = loadStore();
        for (var k in patch) b[k] = patch[k];
        try { localStorage.setItem(STORE_KEY, JSON.stringify(b)); } catch (e) { /* ignore */ }
    }
    // A rolling estimate of your speed, so the bot can be a fair match.
    function loadWpm() {
        var b = loadStore();
        if (b.wpm > 5) return b.wpm;
        try {
            var s = JSON.parse(localStorage.getItem('usertypo_mg_tug_of_type') || '{}') || {};
            if (s.wpm > 5) return s.wpm;
        } catch (e) { /* ignore */ }
        return 40;
    }
    function saveWpm(wpm, ms) {
        if (!(wpm > 5) || ms < 15000) return;
        var b = loadStore();
        saveStore({ wpm: b.wpm > 5 ? Math.round(b.wpm * 0.6 + wpm * 0.4) : Math.round(wpm) });
    }
    function savedFighter() {
        var f = loadStore().fighter;
        return fighterInfo(f).id;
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

    // ── Mounted page ──
    var el = null, abort = null, resizeObs = null, styleEl = null;
    var timers = [];
    function later(fn, ms) {
        var id = setTimeout(fn, ms);
        timers.push(id);
        return id;
    }

    // ── State ──
    var view = 'intro';     // intro | game | stats
    var preview = null;     // the rules' preview scene
    var state = 'idle';     // count | run | break | over | idle
    var match = null;
    var waiting = null;     // { kind: random|invite, inviteId, name } while we wait for a rival
    var openList = [];
    var clock = 0;
    var raf = 0, lastFrame = 0;
    var overTimer = 0;
    var correctKeys = 0, wrongKeys = 0, playMs = 0;
    var picked = 'gaban';   // your fighter
    var pickFor = 'bot';    // what the picker leads to: bot | duo
    var pickIdx = 0;
    var arena = null, arenaReady = false, anchors = [310 / SCENE_W, 650 / SCENE_W];
    var fontStack = 'monospace';
    var fieldW = 0, fieldH = 0;
    var bgSig = '';
    var banner = { key: '' };

    // ── Geometry: the scene is 960 x 480 fitted (centred) into the field ──
    function sceneBox() {
        var w = Math.min(fieldW, fieldH * 2), h = w / 2;
        return { x: (fieldW - w) / 2, y: (fieldH - h) / 2, w: w, h: h };
    }
    function measure() {
        if (!el) return;
        fieldW = Math.max(1, el.field.clientWidth);
        fieldH = Math.max(1, el.field.clientHeight);
    }
    // The stage image covers the window, its floor where the fighters stand.
    function placeBackdrop() {
        if (!el || view !== 'game') return;
        var r = el.field.getBoundingClientRect(), b = sceneBox();
        var W = document.documentElement.clientWidth, H = window.innerHeight;
        var g = r.top + b.y + b.h * FLOOR_FRAC;                    // the floor on screen
        var cx = r.left + b.x + b.w / 2;
        // Where the floor falls in the image (its stone court is the lower third).
        var f = clamp(g / H, 0.66, 0.93);
        var hd = Math.max(H, g / f, (H - g) / (1 - f), 2 * Math.max(cx, W - cx) * STAGE_H / STAGE_W);
        var wd = hd * STAGE_W / STAGE_H;
        var top = clamp(g - f * hd, H - hd, 0), left = cx - wd / 2;
        var sig = Math.round(wd) + ':' + Math.round(hd) + ':' + Math.round(left) + ':' + Math.round(top);
        if (sig === bgSig) return;
        bgSig = sig;
        el.bg.style.backgroundSize = Math.round(wd) + 'px ' + Math.round(hd) + 'px';
        el.bg.style.backgroundPosition = Math.round(left) + 'px ' + Math.round(top) + 'px';
    }

    // ── The words: DOM like the home page, one under each fighter ──
    var CH_BASE = 'char text-slate-500 transition-colors duration-75';
    var CH_OK = 'char transition-colors duration-75 tf-ok';
    var CH_BAD = 'char transition-colors duration-75 tf-bad';
    var MAX_EXTRA = 8;
    function correctPrefix(typed, word) {
        var n = 0;
        while (n < typed.length && n < word.length && typed.charAt(n) === word.charAt(n)) n++;
        return n;
    }
    function setChars(box, word, key) {
        if (box.dataset.key === key) return;
        box.dataset.key = key;
        box.innerHTML = '';
        for (var i = 0; i < word.length; i++) {
            var sp = document.createElement('span');
            sp.className = CH_BASE;
            sp.textContent = word.charAt(i);
            box.appendChild(sp);
        }
    }
    function caretTo(caret, box, i) {
        var kids = box.children;
        if (!kids.length) { caret.style.display = 'none'; return; }
        var after = i >= kids.length, c = kids[Math.min(i, kids.length - 1)];
        caret.style.display = 'block';
        caret.style.transform = 'translate3d(' + (c.offsetLeft + (after ? c.offsetWidth : 0)) + 'px,' + c.offsetTop + 'px,0)';
        caret.style.width = c.offsetWidth + 'px';
    }
    function renderTyping() {
        var m = match;
        if (!el || !m) return;
        var show = state === 'count' || state === 'run';
        var h = m.hold;
        var word = h ? h.word : m.words[m.idx] || '';
        el.mine.classList.toggle('is-off', !show || !word);
        if (!show || !word) return;
        var key = m.round + ':' + (h ? h.idx : m.idx) + ':' + word;
        setChars(el.mineWord, word, key);
        var typed = h ? h.typed : m.typed, kids = el.mineWord.children, i;
        for (i = 0; i < word.length; i++) {
            var cls = i >= typed.length ? CH_BASE : typed.charAt(i) === word.charAt(i) ? CH_OK : CH_BAD;
            if (kids[i].className !== cls) kids[i].className = cls;
        }
        while (kids.length > Math.max(word.length, typed.length)) el.mineWord.removeChild(kids[kids.length - 1]);
        for (i = word.length; i < typed.length; i++) {
            if (!kids[i]) {
                var ex = document.createElement('span');
                ex.className = CH_BAD + ' extra';
                el.mineWord.appendChild(ex);
            }
            kids[i].textContent = typed.charAt(i);
        }
        var their = h ? h.their : m.prog[1 - m.me];
        caretTo(el.caret, el.mineWord, typed.length);
        caretTo(el.ghost, el.mineWord, Math.min(their, word.length));
    }
    // ── HUD ──
    function sideOf(p) { return !match || p < 0 ? -1 : p === match.me ? 0 : 1; }
    function timeLeft() {
        var m = match;
        if (!m || !m.startPerf) return ROUND_MS;
        if (state === 'count') return ROUND_MS;
        return Math.max(0, m.roundEnd - clock);
    }
    function paceOf(p, now) {
        var m = match, r = m.recent[p];
        while (r.length && r[0] <= now - PACE_MS) r.shift();
        var span = Math.min(PACE_MS, Math.max(1000, now - m.startPerf));
        return Math.round(r.length / 5 / span * 60000);
    }
    // Damage that counts already but whose swing hasn't connected yet: the HP bar
    // shows it when the weapon lands.
    function unseen(p) {
        var m = match, d = m.pend[p];
        for (var i = 0; i < m.flying.length; i++) if (m.flying[i].p === p) d += m.flying[i].dmg;
        return d;
    }
    function shownHp(p) { return Math.min(HP, match.hp[p] + unseen(1 - p)); }
    function renderHud() {
        if (!el || !match) return;
        var m = match, me = m.me;
        el.score.innerHTML = '<span class="tf-me">' + m.rounds[me] + '</span><span class="tf-vs">vs</span>' +
            '<span class="tf-opp">' + m.rounds[1 - me] + '</span>';
        el.sub.textContent = 'Best of 3 · vs ' + m.oppName;
        el.coins.innerHTML = coinHtml(15) + '<span>' + m.coins[me] + '</span>';
        el.xp.innerHTML = '<span class="tf-xp-tag">XP</span><span>' + m.xp[me] + '</span>';
        for (var s = 0; s < 2; s++) {
            var p = s === 0 ? me : 1 - me;
            var info = fighterInfo(m.fighters[p]);
            var who = s === 0 ? 'You' : m.oppName;
            var nameHtml = esc(who) + '<small>' + esc(info.name) + '</small>';
            if (el.names[s].innerHTML !== nameHtml) el.names[s].innerHTML = nameHtml;
            el.hp[s].style.width = (shownHp(p) / HP * 100) + '%';
            el.ex[s].style.width = (m.meter[p] / EX_MAX * 100) + '%';
            el.exBars[s].classList.toggle('is-full', m.meter[p] >= EX_MAX);
            var pips = el.pips[s].children;
            for (var k = 0; k < pips.length; k++) pips[k].classList.toggle('is-on', k < m.rounds[p]);
        }
        el.round.textContent = 'Round ' + Math.max(1, m.round);
        renderClock();
    }
    var lastPaceAt = 0;
    function renderClock() {
        if (!el || !match) return;
        var secs = Math.ceil(timeLeft() / 1000);
        var t = String(secs);
        if (el.time.textContent !== t) el.time.textContent = t;
        el.clock.classList.toggle('is-low', state === 'run' && secs <= 10);
    }
    function renderPace() {
        var m = match;
        if (!m || !el) return;
        var running = state === 'run';
        var a = running ? paceOf(m.me, clock) : 0, b = running ? paceOf(1 - m.me, clock) : 0;
        var tag = '<b>HITTING</b>';
        el.wpm[0].innerHTML = a + ' WPM' + (a > b ? tag : '');
        el.wpm[1].innerHTML = (b > a ? tag : '') + b + ' WPM';
        el.wpm[0].classList.toggle('is-lead', a > b);
        el.wpm[1].classList.toggle('is-lead', b > a);
    }
    function flashHp(side) {
        var bar = el && el.hpBars[side];
        if (!bar) return;
        bar.classList.add('is-hit');
        later(function () { bar.classList.remove('is-hit'); }, 140);
    }
    // The big text in the middle: the countdown, FIGHT!, a knockout.
    function setBanner(kicker, text, cls, pop) {
        if (!el) return;
        var key = kicker + '|' + text + '|' + cls;
        if (banner.key === key) return;
        banner.key = key;
        el.banner.hidden = !text && !kicker;
        el.bannerKicker.textContent = kicker || '';
        el.bannerText.textContent = text || '';
        el.bannerText.className = (cls || '') + (pop ? ' is-pop' : '');
    }
    function setHint(text, kind) {
        if (!el) return;
        if (el.hint.textContent !== (text || '')) el.hint.textContent = text || '';
        el.hint.classList.toggle('is-alert', kind === 'alert');
        el.hint.classList.toggle('is-ex', kind === 'ex');
    }
    function runHint() {
        var m = match;
        if (!m || state !== 'run') return;
        if (clock < m.exUntil) setHint(m.exBy === m.me ? 'EX special!' : m.oppName + ' used an EX special', 'ex');
        else if (m.meter[m.me] >= EX_MAX) setHint('EX ready · press Enter', 'ex');
        else setHint(m.waitHint ? m.waitHint + ' · ' + TAB_HINT : TAB_HINT);
    }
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
        el.stats.hidden = name !== 'stats';
        el.hudMid.hidden = name !== 'game';
        el.hudRight.hidden = name !== 'game';
        el.bg.hidden = name !== 'game';
        el.root.classList.toggle('is-fighting', name === 'game');
        setHeader(name !== 'game');
        if (name === 'game') { loadStage(); el.bg.style.backgroundImage = 'url("' + STAGE_SRC + '")'; bgSig = ''; }
        var toRules = name !== 'intro';
        el.backLabel.textContent = toRules ? 'Rules' : 'Minigames';
        if (toRules) { el.back.setAttribute('href', '#rules'); el.back.removeAttribute('data-spa-link'); }
        else { el.back.setAttribute('href', '/minigames'); el.back.setAttribute('data-spa-link', ''); }
        if (name === 'game') { measure(); startLoop(); } else stopLoop();
        if (name !== 'game') dropArena();
    }
    // The site's header is hidden while fighting (the router shows it again on the next page).
    function setHeader(on) {
        var header = document.querySelector('body > header');
        if (header) header.classList.toggle('hidden', !on);
    }
    function backToRules() {
        if (match) leaveMatch();
        clearTimeout(overTimer);
        state = 'idle';
        show('intro');
    }

    // ── The fight scene ──
    function mountArena() {
        dropArena();
        var m = match;
        if (!m || !el) return;
        arenaReady = false;
        anchors = [310 / SCENE_W, 650 / SCENE_W];
        el.loading.textContent = 'Loading the fighters…';
        el.loading.hidden = false;
        var mine = m.fighters[m.me], theirs = m.fighters[1 - m.me];
        loadArena().then(function (mod) {
            if (!el || match !== m || view !== 'game') return;
            arena = mod.mountArena(el.arena, {
                left: mine, right: theirs, base: ART, font: fontStack,
                onReady: function () {
                    arenaReady = true;
                    if (el) el.loading.hidden = true;
                    if (match === m) onArenaReady();
                },
                onAnchors: function (x) { anchors = x; },
                tempo: TEMPO, zoom: ZOOM, focusY: FOCUS_Y,
                onImpact: function (move, main, side) { if (main) { soundHit(move); landed(side); } },
            });
        }).catch(function (err) {
            console.warn('[type-fighter] scene', err);
            if (el) el.loading.textContent = 'Could not load the fighters';
            // The match still works without the picture.
            arenaReady = true;
            if (match === m) onArenaReady();
        });
    }
    function dropArena() {
        if (arena) { try { arena.destroy(); } catch (e) { /* ignore */ } }
        arena = null;
        arenaReady = false;
        if (el) el.arena.innerHTML = '';
    }
    function arenaFighters() {
        var m = match;
        if (arena && m) arena.setFighters(m.fighters[m.me], m.fighters[1 - m.me]);
    }

    // ── Frame loop ──
    function frame(now) {
        if (!el) { raf = 0; return; }
        raf = requestAnimationFrame(frame);
        var dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
        lastFrame = now;
        clock = now;
        if (view !== 'game' || !match) return;
        update(dt);
        placeBackdrop();
    }
    function startLoop() {
        if (raf) return;
        lastFrame = clock = performance.now();
        raf = requestAnimationFrame(frame);
    }
    function stopLoop() {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
    }

    function update(dt) {
        var m = match;
        for (var i = m.flying.length - 1; i >= 0; i--) if (clock - m.flying[i].at > SWING_MAX_MS) landShot(m.flying[i]);
        if (state === 'count') {
            if (!m.startPerf) { setBanner('Get ready', '', ''); return; }
            var n = Math.ceil((m.startPerf - clock) / 1000);
            if (n !== m.lastCount && n >= 0 && n <= 3) { m.lastCount = n; if (n > 0) soundBeep(false); }
            if (n > 3) setBanner(m.round > 1 ? 'Round ' + m.round : 'Get ready', '', '');
            else if (n > 0) setBanner(m.round > 1 ? 'Round ' + m.round : 'Round 1', String(n), '', true);
            if (clock >= m.startPerf) {
                state = 'run';
                soundBeep(true);
                setBanner('', 'FIGHT!', 'is-me', true);
                renderTyping();
                renderHud();
                if (m.bot) botNext(clock);
            }
            renderClock();
            return;
        }
        if (state === 'run') {
            playMs += dt * 1000;
            if (clock - m.startPerf > 700 && clock >= m.exUntil) setBanner('', '', '');
            if (m.hold && clock >= m.hold.until) { m.hold = null; renderTyping(); }
            if (m.bot) botTick();
            renderClock();
            if (clock - lastPaceAt > 250) { lastPaceAt = clock; renderPace(); runHint(); }
            if (!m.online && clock >= m.roundEnd) {
                var a = m.hp[0], b = m.hp[1];
                endRoundLocal(a > b ? 0 : b > a ? 1 : -1, 'time');
            }
            return;
        }
        if (m.ko && !m.ko.shown && (!m.flying.length || clock - m.ko.at > 2400)) showKo();
        if (state === 'break' && m.nextStart && clock >= m.nextStart - COUNT_MS) beginRound(m.round + 1, m.nextStart, m.nextIdx);
    }

    // ═════════════════════════ Matches ═════════════════════════
    function mp() {
        var m = window.usertypoMultiplayer;
        return m && typeof m.shooterRequest === 'function' ? m : null;
    }
    function toast(msg, isError) {
        var n = window.usertypoNotifications;
        if (!n || !n.showToast) return;
        n.showToast(msg, isError ? 'error' : 'group');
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

    function enterMatch(cfg) {
        clearTimeout(overTimer);
        if (match) leaveMatch();
        match = {
            online: !!cfg.online, roomId: cfg.roomId || '', oppName: cfg.oppName || 'Rival', oppUserId: '',
            me: 0, fighters: cfg.fighters || [picked, 'scythe-warrior'], words: cfg.words || [], idx: 0, prog: [0, 0],
            round: 1, startPerf: 0, roundEnd: 0, nextStart: 0, nextIdx: 0,
            hp: [HP, HP], meter: [0, 0], clean: [0, 0], recent: [[], []], exUntil: 0, exBy: -1,
            rounds: [0, 0], letters: [0, 0], damage: [0, 0], xp: [0, 0], coins: [0, 0],
            bot: null, runId: uuid(), claimed: false, ended: false, result: null, rematch: null,
            lastCount: -1, typed: '', sent: -1, hold: null, myClean: 0,
            pend: [0, 0], flying: [], ko: null,
            cps: loadWpm() * 5 / 60, cpsW: 0.6, wordAt: 0,
        };
        correctKeys = 0; wrongKeys = 0; playMs = 0;
        state = 'count';
        banner.key = '';
        show('game');
        setHint('');
        setBanner('Get ready', '', '');
        renderHud();
        renderTyping();
        renderPace();
        mountArena();
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    }
    function onArenaReady() {
        var m = match;
        if (!m) return;
        // A bot match counts down once the fighters are on screen.
        if (m.bot && !m.startPerf) beginRound(1, performance.now() + COUNT_MS, 0);
    }
    // A round starts: full health, empty meters, a fresh word; the fight starts at `startAt` (performance time).
    function beginRound(round, startAt, idx) {
        var m = match;
        if (!m) return;
        m.round = round;
        m.startPerf = startAt;
        m.roundEnd = startAt + ROUND_MS;
        m.nextStart = 0;
        m.between = false;
        m.hp = [HP, HP];
        m.meter = [0, 0];
        m.clean = [0, 0];
        m.myClean = 0;
        m.recent = [[], []];
        m.exUntil = 0;
        m.exBy = -1;
        m.idx = idx;
        m.prog = [0, 0];
        m.typed = '';
        m.sent = -1;
        m.hold = null;
        m.lastCount = -1;
        m.pend = [0, 0];
        m.flying = [];
        m.ko = null;
        state = 'count';
        banner.key = '';
        if (arena) arena.reset();
        setHint('');
        renderHud();
        renderTyping();
        renderPace();
    }

    // A bot match. It doesn't stop a search for a real rival: when one is found,
    // the bot match ends (its rewards are kept) and the real one starts.
    function startBotMatch() {
        closeDuo();
        closePick();
        loadWords().then(function () {
            if (!el) return;
            var others = FIGHTERS.filter(function (f) { return f.id !== picked; });
            var bot = {
                name: BOT_NAMES[(Math.random() * BOT_NAMES.length) | 0],
                base: 0.86 + Math.random() * 0.26,  // this match: a bit slower or faster than you
                err: 0.03 + Math.random() * 0.03,
                nextAt: 0, exAt: 0,
            };
            enterMatch({ online: false, oppName: bot.name, words: buildWords(600),
                fighters: [picked, others[(Math.random() * others.length) | 0].id] });
            match.bot = bot;
            if (waiting) {
                match.waitHint = waiting.kind === 'invite' ? 'Waiting for ' + waiting.name + '…' : 'Still looking for a rival…';
                setHint(match.waitHint + ' your real match starts as soon as it is ready');
            }
        });
    }
    function joinOnline(info) {
        var m = mp();
        if (!m || !info || !info.roomId) return;
        closeDuo();
        closePick();
        clearWaiting(true);
        enterMatch({ online: true, roomId: info.roomId, oppName: (info.opponent && info.opponent.name) || 'Rival',
            fighters: [picked, 'scythe-warrior'] });
        setHint('Joining the match…');
        var roomId = info.roomId;
        m.shooterRequest('shooter:join', { roomId: roomId, fighter: picked }, 15000).then(function (res) {
            if (!el || !match || match.roomId !== roomId) return;
            var room = res.room || {};
            var cur = match;
            cur.me = res.you === 1 ? 1 : 0;
            var rival = room.players && room.players[1 - cur.me];
            if (rival && rival.name) cur.oppName = rival.name;
            if (rival && rival.userId) cur.oppUserId = rival.userId;
            cur.words = Array.isArray(room.words) ? room.words : [];
            cur.fighters = Array.isArray(room.fighters) ? room.fighters.slice() : cur.fighters;
            cur.fighters[cur.me] = picked;
            arenaFighters();
            if (room.state === 'running') {
                var startPerf = performance.now() + (Number(room.startAt) - Number(res.serverNow));
                beginRound(room.round || 1, startPerf, room.idx || 0);
                if (room.hp) cur.hp = room.hp.slice();
                if (room.meter) cur.meter = room.meter.slice();
                if (room.prog) cur.prog = room.prog.slice();
                if (room.rounds) cur.rounds = room.rounds.slice();
                if (room.xp) cur.xp = room.xp.slice();
                if (room.coins) cur.coins = room.coins.slice();
                cur.typed = (cur.words[cur.idx] || '').slice(0, cur.prog[cur.me]);
                setHint('');
            } else if (room.state === 'waiting') {
                setHint('Waiting for ' + cur.oppName + '…');
            }
            renderHud();
            renderTyping();
        }).catch(function (err) {
            toast((err && err.message) || 'Could not join the match', true);
            leaveMatch();
            state = 'idle';
            if (el) show('intro');
        });
    }
    function onReady(info) {
        if (!info || !info.roomId || info.game !== 'fighter') return;
        if (match && match.roomId === info.roomId) return;
        if (match && match.rematch) match.rematch.done = true;
        window.__usertypoShooterMatch = null;
        joinOnline(info);
    }
    function onStart(d) {
        var m = match;
        if (!m || !m.online || !d) return;
        if (Array.isArray(d.fighters)) {
            m.fighters = d.fighters.slice();
            arenaFighters();
        }
        beginRound(d.round || 1, performance.now() + (Number(d.startAt) - Number(d.serverNow)), m.idx);
        renderHud();
    }
    // Leaving early forfeits an online match. Rewards earned so far are kept.
    function leaveMatch() {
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
        dropArena();
    }

    // ── Input ──
    function isTypingTarget(t) {
        return !!(t && t.closest && t.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
    }
    function onKey(e) {
        if (!el || isTypingTarget(e.target)) return;
        if (window.usertypoLevelUp && window.usertypoLevelUp.isOpen && window.usertypoLevelUp.isOpen()) return;
        if (!el.pick.hidden) { onPickKey(e); return; }
        if (el.duo && !el.duo.hidden) {
            if (e.key === 'Escape') { e.preventDefault(); closeDuo(); }
            return;
        }
        if (view === 'intro' || view === 'stats') {
            if (e.key === 'Enter') {
                e.preventDefault();
                if (view === 'stats' && match) again(); else openPick('bot');
            }
            return;
        }
        if (e.key === 'Escape') {
            e.preventDefault();
            backToRules();
            return;
        }
        if (e.key === 'Enter') {
            e.preventDefault();
            if (!e.repeat && state === 'run' && match) useEx();
            return;
        }
        if (e.key === 'Backspace') {
            e.preventDefault();
            if (state === 'run' && match) backspace(e.ctrlKey || e.altKey || e.metaKey);
            return;
        }
        if (e.key === 'Tab') {
            e.preventDefault();
            e.stopPropagation();
            if (state === 'run' && match) backspace(true);
            return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
        e.preventDefault();
        var k = e.key.toLowerCase();
        if (k < 'a' || k > 'z') return;
        if (state !== 'run' || !match) return;
        clock = performance.now();
        typeLetter(k);
    }
    function typeLetter(k) {
        var m = match, me = m.me;
        hideCursor();
        if (m.hold || m.sent >= 0 || clock >= m.roundEnd) return;
        var word = m.words[m.idx] || '';
        if (m.typed.length >= word.length + MAX_EXTRA) { soundMiss(k); return; }
        var clean = correctPrefix(m.typed, word) === m.typed.length;
        m.typed += k;
        var ok = clean && word.charAt(m.typed.length - 1) === k;
        if (ok) {
            correctKeys++;
            soundKey(k);
            m.myClean++;
        } else {
            wrongKeys++;
            soundMiss(k);
            m.myClean = 0;
            if (m.online) { var mm0 = mp(); if (mm0 && mm0.fighterMiss) mm0.fighterMiss(m.roomId, m.round); }
            else m.clean[me] = 0;
        }
        // The referee only hears about new correct letters (its count never goes back).
        var cp = correctPrefix(m.typed, word), idx0 = m.idx, round0 = m.round;
        while (m.prog[me] < cp) {
            var c = m.prog[me] + 1;
            m.prog[me] = c;
            if (m.online) {
                var mm = mp();
                if (mm && mm.fighterKey) mm.fighterKey(m.roomId, m.round, m.idx, c);
                m.recent[me].push(clock);
            } else {
                refKey(me, m.idx, c);
                if (match !== m || m.ended || m.idx !== idx0 || m.round !== round0) return;
            }
        }
        if (m.typed === word) m.sent = m.idx;
        renderTyping();
    }
    function backspace(whole) {
        var m = match;
        if (!m || m.hold || m.sent >= 0 || !m.typed) return;
        hideCursor();
        m.typed = whole ? '' : m.typed.slice(0, -1);
        soundKey('Backspace');
        renderTyping();
    }
    function useEx() {
        var m = match;
        if (!m || m.meter[m.me] < EX_MAX || clock < m.exUntil) return;
        if (m.online) {
            var mm = mp();
            if (mm && mm.fighterEx) mm.fighterEx(m.roomId, m.round);
        } else refEx(m.me);
    }
    // Your speed in this match (letters a second), so the bot can keep pace with you.
    function noteSpeed(now) {
        var m = match, at = m.wordAt || m.startPerf;
        var secs = (now - at) / 1000, n = m.prog[m.me];
        if (n >= 2 && secs > 0.15) m.cps = m.cps * (1 - m.cpsW) + (n / secs) * m.cpsW;
        m.cpsW = Math.max(0.3, m.cpsW * 0.8);
        m.wordAt = now;
    }

    // ── The referee for bot matches (the server's applyFighterKey and co) ──
    function moveOf(clean) {
        if (clean > 0 && clean % 24 === 0) return 'launcher';
        if (clean > 0 && clean % 16 === 0) return 'overhead';
        if (clean > 0 && clean % 12 === 0) return 'sweep';
        return clean > 0 && clean % 6 === 0 ? 'thrust' : 'jab';
    }
    function damageOf(move) { return move === 'launcher' ? 3 : move === 'jab' ? 1 : 2; }
    function refKey(p, idx, count) {
        var m = match;
        if (!m || m.ended || m.between || state !== 'run' || idx !== m.idx || m.hold) return;
        var word = m.words[m.idx] || '';
        if (p !== m.me && count !== m.prog[p] + 1) return;
        if (p === m.me && count !== m.prog[p]) return;
        var o = 1 - p;
        m.prog[p] = count;
        m.letters[p] += 1;
        m.xp[p] += 1;
        m.meter[p] = Math.min(EX_MAX, m.meter[p] + 1);
        m.clean[p] += 1;
        m.recent[p].push(clock);
        var move = moveOf(m.clean[p]), dmg = 0;
        if (clock >= m.exUntil && paceOf(p, clock) > paceOf(o, clock)) {
            dmg = Math.min(m.hp[o], damageOf(move));
            m.hp[o] -= dmg;
            m.damage[p] += dmg;
        }
        var done = count >= word.length;
        onLetter(p, idx, count, done, move, dmg, m.clean[p]);
        if (m.hp[o] <= 0) endRoundLocal(p, 'ko');
    }
    function refEx(p) {
        var m = match;
        if (!m || m.ended || m.between || state !== 'run') return;
        if (m.meter[p] < EX_MAX || clock < m.exUntil) return;
        var o = 1 - p;
        m.meter[p] = 0;
        var dmg = Math.min(m.hp[o], EX_DAMAGE);
        m.hp[o] -= dmg;
        m.damage[p] += dmg;
        onEx(p, dmg);
        if (m.hp[o] <= 0) endRoundLocal(p, 'ko');
    }
    // The round is over (the server's endFighterRound).
    function endRoundLocal(winner, reason) {
        var m = match;
        if (!m || m.between || m.ended) return;
        if (winner >= 0) {
            m.rounds[winner] += 1;
            m.coins[winner] += ROUND_COINS;
        }
        var over = m.rounds[0] >= ROUNDS_TO_WIN || m.rounds[1] >= ROUNDS_TO_WIN || m.round >= MAX_ROUNDS;
        var next = over ? -1 : BREAK_MS + COUNT_MS;
        onKo(m.round, winner, reason, next, m.idx);
        if (over) {
            var mw = m.rounds[0] > m.rounds[1] ? 0 : m.rounds[1] > m.rounds[0] ? 1 : -1;
            if (mw >= 0) m.coins[mw] += WIN_COINS;
            endMatch({ winner: mw, reason: m.round >= MAX_ROUNDS && m.rounds[0] < ROUNDS_TO_WIN && m.rounds[1] < ROUNDS_TO_WIN ? 'rounds' : reason,
                coins: m.coins.slice(), xp: m.xp.slice(), rounds: m.rounds.slice() });
        }
    }

    // ── What happened (from the local referee or the server) ──
    function onLetter(p, idx, count, done, move, dmg, combo) {
        var m = match, side = sideOf(p);
        if (side === 1) m.prog[p] = Math.max(m.prog[p], count);
        if (dmg > 0) m.pend[p] += dmg;
        if (done) onWordDone(idx, p);
        renderHud();
        renderTyping();
    }
    // Someone finished the word: it stays up (filled in by them) for NEXT_MS, then the next one shows.
    function onWordDone(idx, p) {
        var m = match;
        if (!m || idx < m.idx) return;
        var side = sideOf(p), len = (m.words[idx] || '').length;
        clock = performance.now();
        noteSpeed(clock);
        var shown = [m.prog[0], m.prog[1]];
        shown[p] = len;
        m.hold = {
            idx: idx, word: m.words[idx] || '', until: clock + NEXT_MS,
            typed: side === 0 ? (m.words[idx] || '') : m.typed, their: shown[1 - m.me],
        };
        m.wordAt = m.hold.until;
        releaseSwings();
        m.idx = idx + 1;
        m.prog = [0, 0];
        m.sent = -1;
        m.typed = '';
        if (m.bot) botNext(m.hold.until);
    }
    // The damage saved up on a word goes out as one swing per player (the bigger first).
    function releaseSwings() {
        var m = match;
        if (!m) return;
        var now = performance.now();
        var order = m.pend[0] >= m.pend[1] ? [0, 1] : [1, 0], k = 0;
        order.forEach(function (p) {
            var dmg = m.pend[p];
            if (dmg <= 0) return;
            m.pend[p] = 0;
            var shot = { p: p, dmg: dmg, at: now + k * SWING_GAP };
            m.flying.push(shot);
            var go = function () {
                if (match !== m || m.flying.indexOf(shot) < 0) return;
                shot.at = performance.now();
                if (arena && arenaReady) arena.swing(sideOf(p), dmg);
                else landShot(shot);
            };
            if (k) later(go, k * SWING_GAP); else go();
            k++;
        });
    }
    function landShot(shot) {
        var m = match, i = m ? m.flying.indexOf(shot) : -1;
        if (i < 0) return;
        m.flying.splice(i, 1);
        flashHp(1 - sideOf(shot.p));
        renderHud();
    }
    // A weapon connected (side 0 = you): its damage shows on the bar now.
    function landed(side) {
        var m = match;
        if (!m) return;
        var p = side === 0 ? m.me : 1 - m.me;
        for (var i = 0; i < m.flying.length; i++) if (m.flying[i].p === p) { landShot(m.flying[i]); return; }
    }
    function onEx(p, dmg) {
        var m = match, side = sideOf(p);
        clock = performance.now();
        m.exUntil = clock + EX_MS;
        m.exBy = p;
        var shot = { p: p, dmg: dmg, at: clock };
        m.flying.push(shot);
        if (arena && arenaReady) arena.hit(side, { move: 'finisher', special: true, damage: dmg, durationMs: EX_MS });
        else landShot(shot);
        setBanner('', 'EX SPECIAL', 'is-ex', true);
        runHint();
        renderHud();
    }
    function onKo(round, winner, reason, nextIn, idx) {
        var m = match;
        if (!m || m.between) return;
        m.between = true;
        m.hold = null;
        state = 'break';
        clock = performance.now();
        if (nextIn >= 0) {
            m.nextStart = clock + nextIn;
            m.nextIdx = idx + 1;
        }
        // The last hits play out first; the knockout shows when they land.
        releaseSwings();
        m.ko = { round: round, winner: winner, reason: reason, last: nextIn < 0, at: clock };
        setBanner('', '', '');
        setHint('');
        renderHud();
        renderTyping();
        renderPace();
        if (!m.flying.length) showKo();
    }
    function showKo() {
        var m = match, k = m && m.ko;
        if (!k || k.shown) return;
        k.shown = true;
        m.flying = [];
        var round = k.round, winner = k.winner, reason = k.reason;
        var ws = sideOf(winner);
        if (arena) arena.phase(k.last ? 'matchEnd' : 'roundEnd', ws < 0 ? null : ws);
        if (reason === 'ko') soundKo();
        var kicker = reason === 'ko' ? 'K.O.' : reason === 'time' ? 'Time' : '';
        var text = ws === 0 ? 'You win round ' + round : ws === 1 ? m.oppName + ' wins round ' + round : 'Round ' + round + ' is a draw';
        setBanner(kicker, text, ws === 0 ? 'is-me' : ws === 1 ? 'is-opp' : '', true);
        renderHud();
    }

    // ── Online messages ──
    function live(fn) {
        return function (d) { if (match && match.online && Array.isArray(d)) fn(d); };
    }
    function onProgMsg(a) {
        // [round, wordIndex, player, count, done, move, damage, hp0, hp1, meter0, meter1, combo, pace0, pace1, xp0, xp1]
        var m = match;
        if (a[0] !== m.round || m.between) return;
        var p = a[2];
        m.hp = [a[7], a[8]];
        m.meter = [a[9], a[10]];
        m.xp = [a[14], a[15]];
        if (p === m.me) m.letters[p] = Math.max(m.letters[p], a[3]);
        else { m.letters[p] += 1; m.recent[p].push(performance.now()); }
        if (a[6] > 0) m.damage[p] += a[6];
        if (a[1] !== m.idx) {
            // A letter on a word we already left (we saw it finished): only the hit counts.
            if (a[6] > 0) onLetter(p, a[1], 0, false, a[5], a[6], a[11]);
            else renderHud();
            return;
        }
        if (p === m.me) m.prog[p] = Math.max(m.prog[p], a[3]);
        onLetter(p, a[1], a[3], !!a[4], a[5], a[6], a[11]);
    }
    function onExMsg(a) {
        // [round, player, damage, hp0, hp1, meter0, meter1]
        var m = match;
        if (a[0] !== m.round) return;
        m.hp = [a[3], a[4]];
        m.meter = [a[5], a[6]];
        m.damage[a[1]] += a[2];
        onEx(a[1], a[2]);
    }
    function onKoMsg(a) {
        // [round, winner, reason, rounds0, rounds1, hp0, hp1, coins0, coins1, nextStartIn, wordIndex]
        var m = match;
        if (a[0] !== m.round) return;
        m.rounds = [a[3], a[4]];
        m.hp = [a[5], a[6]];
        m.coins = [a[7], a[8]];
        onKo(a[0], a[1], a[2], a[9], a[10]);
    }
    function onRejectMsg(a) {
        // [round, wordIndex, prog, reason]
        var m = match;
        if (a[0] !== m.round || a[1] !== m.idx) return;
        if (a[3] === 'seq' || a[3] === 'early') {
            m.prog[m.me] = a[2];
            m.sent = -1;
            later(resync, a[3] === 'early' ? 120 : 0);
        }
    }
    // Online: send the correct letters the server has not counted yet.
    function resync() {
        var m = match;
        if (!m || !m.online || m.ended || m.hold || state !== 'run') return;
        var word = m.words[m.idx] || '', cp = correctPrefix(m.typed, word), mm = mp();
        while (m.prog[m.me] < cp && mm && mm.fighterKey) {
            m.prog[m.me] += 1;
            mm.fighterKey(m.roomId, m.round, m.idx, m.prog[m.me]);
        }
        if (m.typed === word) m.sent = m.idx;
    }

    // ── The bot: keeps pace with your speed in this match, a little faster or
    // slower (set per match), leans harder when it is losing, and spends its EX ──
    function botNext(now) {
        var b = match && match.bot;
        if (!b) return;
        b.nextAt = now + botDelay(b);
    }
    function botCps(b) {
        var m = match;
        var you = clamp(m.cps, 1.2, 16);
        var behind = (m.hp[1 - m.me] - m.hp[m.me]) / HP;       // > 0: the bot is losing
        var k = clamp(b.base * (1 + 0.25 * behind), 0.72, 1.4);
        return you * k;
    }
    function botDelay(b) { return 1000 / botCps(b) * (0.7 + Math.random() * 0.6); }
    function botTick() {
        var m = match, b = m.bot, p = 1 - m.me;
        if (!b || m.ended || m.between) return;
        if (m.meter[p] >= EX_MAX && clock >= m.exUntil) {
            if (!b.exAt) b.exAt = clock + 400 + Math.random() * 1400;
            else if (clock >= b.exAt) { b.exAt = 0; refEx(p); return; }
        }
        if (m.hold || clock < b.nextAt) return;
        var word = m.words[m.idx] || '';
        if (m.prog[p] >= word.length) return;
        if (Math.random() < b.err) {
            m.clean[p] = 0;                          // a slip breaks its streak, then the fix
            b.nextAt = clock + botDelay(b) * 1.8;
            return;
        }
        b.nextAt = clock + botDelay(b);
        refKey(p, m.idx, m.prog[p] + 1);
    }

    function endMatch(res) {
        var m = match;
        if (!m || m.ended) return;
        m.ended = true;
        m.result = res;
        m.hold = null;
        if (res.coins) m.coins = res.coins.slice();
        if (res.xp) m.xp = res.xp.slice();
        if (res.rounds) m.rounds = res.rounds.slice();
        m.rematch = { me: false, opp: false, off: !m.online ? false : !m.oppUserId, done: false };
        if (!m.between) {
            // Ended without a knockout (someone left): the scene still shows who won.
            m.between = true;
            var ws = sideOf(res.winner);
            if (arena) arena.phase('matchEnd', ws < 0 ? null : ws);
            setBanner(res.reason === 'left' ? 'Match over' : '', ws === 0 ? 'You win' : ws === 1 ? m.oppName + ' wins' : 'Draw',
                ws === 0 ? 'is-me' : ws === 1 ? 'is-opp' : '', true);
        }
        state = 'over';
        setHint('');
        renderHud();
        renderTyping();
        showCursor();
        soundWin(sideOf(res.winner) === 0);
        clearTimeout(overTimer);
        overTimer = later(showMatchStats, m.ko && !m.ko.shown ? 4200 : 2800);
    }

    // ── Rewards ──
    // Coins go to the session wallet (js/api/wallet.js); XP is shown (header count-up and the results box).
    function claimRewards(run) {
        var c = Math.max(0, Math.floor(Number(run.coins) || 0));
        var x = Math.max(0, Math.floor(Number(run.xp) || 0));
        if (c > 0 && window.usertypoWallet && window.usertypoWallet.add) window.usertypoWallet.add(c);
        if (x > 0 && window.usertypoProgression && window.usertypoProgression.expectAward) {
            window.usertypoProgression.expectAward({ xp: x });
        }
        return Promise.resolve({ coinsAwarded: c, xpGained: x });
    }
    function settleMatch() {
        if (!match || match.claimed) return Promise.resolve(null);
        match.claimed = true;
        var me = match.me, c = match.coins[me] || 0, x = match.xp[me] || 0;
        if (c <= 0 && x <= 0) return Promise.resolve(null);
        return claimRewards({ coins: c, xp: x }).catch(function (err) {
            console.warn('[type-fighter] rewards', err);
            return { error: true };
        });
    }
    function rewardsHtml(c, x, note) {
        return '<span>' + coinHtml(18) + '+' + c + '</span>' +
            '<span><span class="tf-xp-tag">XP</span>+' + (x || 0) + '</span>' +
            (note ? '<small>' + esc(note) + '</small>' : '');
    }
    function showMatchStats() {
        if (!el || !match || view !== 'game') return;
        var m = match, me = m.me, r = m.result || {};
        var won = r.winner === me, draw = !(r.winner >= 0);
        var mins = Math.max(playMs / 1000, 1) / 60;
        var wpm = Math.round(correctKeys / 5 / mins);
        saveWpm(wpm, playMs);
        var attempts = correctKeys + wrongKeys;
        var acc = attempts ? Math.round(correctKeys / attempts * 1000) / 10 : 0;
        var secs = Math.round(playMs / 1000);
        var time = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
        var why = r.reason === 'left' ? (won ? m.oppName + ' left the match' : 'You left the match')
            : r.reason === 'no_show' ? 'The match did not start'
            : r.reason === 'rounds' ? 'Five rounds fought · the rounds won decide'
            : r.reason === 'time' ? (won ? 'You had more HP when time ran out' : draw ? 'Dead even' : m.oppName + ' had more HP when time ran out')
            : won ? 'You knocked out ' + m.oppName : m.oppName + ' knocked you out';
        var stat = function (v, label) { return '<div class="tf-stat"><b>' + esc(v) + '</b><span>' + label + '</span></div>'; };
        var earned = m.coins[me], earnedXp = m.xp[me];
        el.stats.innerHTML =
            '<div class="tf-stats-kicker' + (won ? ' is-win' : draw ? ' is-draw' : '') + '">' +
                (won ? 'You win' : draw ? 'Draw' : 'You lose') + '</div>' +
            '<div class="tf-stats-sub">' + esc(why) + '</div>' +
            '<div class="tf-vsline">' +
                '<div><b>' + m.rounds[me] + '</b><span>You · ' + esc(fighterInfo(m.fighters[me]).name) + '</span></div><i>vs</i>' +
                '<div class="is-opp"><b>' + m.rounds[1 - me] + '</b><span>' + esc(m.oppName) + ' · ' + esc(fighterInfo(m.fighters[1 - me]).name) + '</span></div>' +
            '</div>' +
            '<div class="tf-stats-rewards" id="tf-rewards">' + rewardsHtml(earned, earnedXp, 'Saving…') + '</div>' +
            '<div class="tf-stats-row">' +
                stat(wpm, 'WPM') + stat(acc + '%', 'Accuracy') + stat(time, 'Time') +
                stat(m.damage[me], 'Damage') + stat(wrongKeys, 'Mistakes') +
            '</div>' +
            '<div class="tf-stats-actions">' +
                '<button type="button" class="tf-btn is-primary" data-act="again" id="tf-rematch">Rematch <kbd>Enter</kbd></button>' +
                (m.online ? '<button type="button" class="tf-btn" data-act="new">New match</button>' : '') +
                '<button type="button" class="tf-btn" data-act="pick">Change fighter</button>' +
                '<button type="button" class="tf-btn" data-act="menu">Back</button>' +
            '</div>' +
            (m.online ? '<div class="tf-rematch-note" id="tf-rematch-note" aria-live="polite"></div>' : '');
        state = 'idle';
        show('stats');
        renderRematch();
        settleMatch().then(function (res) {
            var box = el && el.stats.querySelector('#tf-rewards');
            if (!box) return;
            if (!res) box.innerHTML = rewardsHtml(earned, earnedXp, '');
            else if (res.error) box.innerHTML = rewardsHtml(earned, earnedXp, 'Could not save rewards');
            else box.innerHTML = rewardsHtml(res.coinsAwarded || 0, res.xpGained || 0, '');
        });
    }
    // Rematch: at once against the bot (same fighter, a new bot fighter); online, once both press it.
    function again() {
        if (!match) { startBotMatch(); return; }
        if (match.bot) {
            leaveMatch();
            startBotMatch();
            return;
        }
        var r = match.rematch, m = mp();
        if (!match.online || !r || r.off || r.me || !m) return;
        r.me = true;
        renderRematch();
        var cur = match;
        m.shooterRequest('shooter:rematch', { withUserId: match.oppUserId, game: 'fighter' }).catch(function (err) {
            console.warn('[type-fighter] rematch', err);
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
        var btn = el.stats.querySelector('#tf-rematch'), box = el.stats.querySelector('#tf-rematch-note');
        var r = match.rematch;
        if (!btn || !box || !r || !match.online) return;
        var name = esc(match.oppName);
        btn.disabled = r.off || r.me;
        btn.innerHTML = r.me && !r.off ? 'Waiting for ' + name + '…' : 'Rematch <kbd>Enter</kbd>';
        box.className = 'tf-rematch-note' + (r.opp && !r.me && !r.off ? ' is-ask' : '');
        box.textContent = note || (r.off ? match.oppName + ' left · no rematch'
            : r.opp && !r.me ? match.oppName + ' wants a rematch'
            : r.me ? 'The rematch starts when ' + match.oppName + ' presses it too' : '');
    }

    // ── The fighter picker ──
    function renderRoster() {
        el.roster.innerHTML = FIGHTERS.map(function (f, i) {
            return '<button type="button" class="tf-fighter" role="radio" data-i="' + i + '" aria-checked="false" aria-label="' + esc(f.name) + '">' +
                '<img src="' + ART + 'assets/fighters/' + f.id + '-card.webp?v=1" alt="" draggable="false" loading="lazy">' +
                '<span>' + esc(f.name) + '</span></button>';
        }).join('');
    }
    function selectFighter(i, focus) {
        pickIdx = (i + FIGHTERS.length) % FIGHTERS.length;
        var kids = el.roster.children;
        for (var k = 0; k < kids.length; k++) {
            var on = k === pickIdx;
            kids[k].classList.toggle('is-on', on);
            kids[k].setAttribute('aria-checked', on ? 'true' : 'false');
            kids[k].tabIndex = on ? 0 : -1;
        }
        var f = FIGHTERS[pickIdx];
        el.pickName.textContent = f.name;
        el.pickTag.textContent = f.tag;
        if (focus && kids[pickIdx]) kids[pickIdx].focus();
    }
    function openPick(kind) {
        if (!el) return;
        pickFor = kind === 'duo' ? 'duo' : 'bot';
        closeDuo();
        el.pickSub.textContent = pickFor === 'duo'
            ? '2-player · your rival picks their own fighter.'
            : 'Against the bot · it gets a fighter at random.';
        el.pickGo.innerHTML = pickFor === 'duo' ? 'Next <kbd>Enter</kbd>' : 'Fight <kbd>Enter</kbd>';
        el.pick.hidden = false;
        var i = 0;
        FIGHTERS.forEach(function (f, k) { if (f.id === picked) i = k; });
        selectFighter(i, true);
        loadArena().catch(function () { /* tried again when the match starts */ });
    }
    function closePick() {
        if (el && el.pick) el.pick.hidden = true;
    }
    function confirmPick() {
        picked = FIGHTERS[pickIdx].id;
        saveStore({ fighter: picked });
        closePick();
        if (pickFor === 'duo') openDuo();
        else startBotMatch();
    }
    function onPickKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); closePick(); return; }
        if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) confirmPick(); return; }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); selectFighter(pickIdx - 1, true); return; }
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); selectFighter(pickIdx + 1, true); }
    }
    function onPickClick(e) {
        if (e.target === el.pick) { closePick(); return; }
        var card = e.target.closest('.tf-fighter');
        if (card) {
            var i = Number(card.dataset.i);
            // A second click on the chosen fighter goes ahead.
            if (i === pickIdx && e.detail > 1) confirmPick();
            else selectFighter(i, false);
            return;
        }
        var btn = e.target.closest('[data-act]');
        if (!btn) return;
        if (btn.dataset.act === 'close') closePick();
        else if (btn.dataset.act === 'go') confirmPick();
    }

    // ── The 2-player box ──
    function openDuo() {
        if (!el) return;
        el.duo.hidden = false;
        renderOpen();
        loadOpen();
        loadFriends();
        var first = el.duo.querySelector('[data-act="random"]');
        if (first) first.focus();
    }
    function closeDuo() {
        if (el && el.duo) el.duo.hidden = true;
    }
    function ownGame(list) {
        return list.filter(function (l) { return l.game === 'fighter'; });
    }
    function renderOpen(note) {
        if (!el) return;
        var mine = myUserId();
        if (note) { el.open.innerHTML = '<p class="tf-empty">' + esc(note) + '</p>'; return; }
        var rows = openList.map(function (l) {
            var own = mine && l.userId === mine;
            return '<div class="tf-row"><span class="tf-row-name">' + esc(l.name || 'Player') + '</span>' +
                (own ? '<small>Yours</small>'
                    : '<button type="button" class="tf-btn is-sm" data-act="join" data-id="' + esc(l.id) + '">Join</button>') +
                '</div>';
        });
        el.open.innerHTML = rows.length ? rows.join('') : '<p class="tf-empty">No open matches. Find a random player to open one.</p>';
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
            console.warn('[type-fighter] matches', err);
        });
    }
    function loadFriends() {
        var box = el.friends;
        if (!isSignedIn() || !window.usertypoFriends) {
            box.innerHTML = '<p class="tf-empty">Sign in to invite friends.</p>';
            return;
        }
        box.innerHTML = '<p class="tf-empty">Loading…</p>';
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
                box.innerHTML = '<p class="tf-empty">No friends online right now.</p>';
                return;
            }
            box.innerHTML = list.map(function (f) {
                var name = f.username || 'Friend';
                return '<div class="tf-row"><span class="tf-dot' + (f._presence === 'away' ? ' is-away' : '') + '" title="' +
                    (f._presence === 'away' ? 'Away' : 'Online') + '"></span><span class="tf-row-name">' + esc(name) + '</span>' +
                    '<button type="button" class="tf-btn is-sm" data-act="invite" data-id="' + esc(f.user_id) + '" data-name="' + esc(name) + '">Invite</button></div>';
            }).join('');
        }).catch(function () {
            if (el) box.innerHTML = '<p class="tf-empty">Could not load your friends.</p>';
        });
    }
    function onDuoClick(e) {
        if (e.target === el.duo) { closeDuo(); return; }
        var btn = e.target.closest('[data-act]');
        if (!btn) return;
        var act = btn.dataset.act;
        if (act === 'close') closeDuo();
        else if (act === 'bot') startBotMatch();
        else if (act === 'random') findRandom(btn);
        else if (act === 'join') joinListing(btn.dataset.id, btn);
        else if (act === 'invite') inviteFriend(btn.dataset.id, btn.dataset.name, btn);
    }
    function busy(btn, on) { if (btn) btn.disabled = !!on; }
    function findRandom(btn) {
        var m = mp();
        if (!m) { toast('Multiplayer is not available right now.', true); return; }
        busy(btn, true);
        clearWaiting(true);
        m.shooterRequest('shooter:host', { game: 'fighter' }).then(function (res) {
            busy(btn, false);
            if (res && res.matched) return;   // shooter:ready is on its way
            waitFor({ kind: 'random' });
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
        busy(btn, true);
        clearWaiting(true);
        m.shooterRequest('shooter:invite', { toUserId: id, game: 'fighter' }).then(function (res) {
            waitFor({ kind: 'invite', inviteId: res.inviteId, name: name || 'your friend' });
        }).catch(function (err) {
            busy(btn, false);
            var code = err && err.code;
            toast(code === 'friend_offline' ? (name || 'Your friend') + ' is offline' : ((err && err.message) || 'Could not send the invite'), true);
        });
    }
    // Waiting for a rival: the pending pill in the corner; a bot match passes the time.
    function waitFor(w) {
        waiting = w;
        var n = window.usertypoNotifications;
        if (n && n.showPending) {
            n.showPending({
                id: 'tf-wait',
                title: w.kind === 'invite' ? 'Waiting for ' + w.name + '…' : 'Finding a Type Fighter rival…',
                body: 'You fight the bot while you wait.',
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
        if (!match || match.ended) startBotMatch();
    }
    function clearWaiting(cancel) {
        var w = waiting;
        waiting = null;
        var n = window.usertypoNotifications;
        if (n && n.resolvePending) n.resolvePending('tf-wait');
        if (!w || !cancel) return;
        var m = mp();
        if (!m) return;
        if (w.kind === 'invite') m.shooterRequest('shooter:cancel-invite', { inviteId: w.inviteId }).catch(function () { /* ignore */ });
        else m.shooterRequest('shooter:cancel', {}).catch(function () { /* ignore */ });
    }

    // ═════════════════════════ Mount ═════════════════════════
    function mount(root) {
        if (el) unmount();
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'tf-style';
            styleEl.textContent = CSS;
            document.head.appendChild(styleEl);
        }
        root.classList.add('tf-page');
        root.innerHTML = MARKUP;
        var q = function (id) { return root.querySelector('#' + id); };
        el = {
            root: root, bg: q('tf-bg'),
            intro: q('tf-intro'), botBtn: q('tf-bot'), duoBtn: q('tf-duo'), preview: q('tf-preview'),
            duo: q('tf-duo-wrap'), open: q('tf-open'), friends: q('tf-friends'),
            pick: q('tf-pick-wrap'), roster: q('tf-roster'), pickSub: q('tf-pick-sub'), pickName: q('tf-pick-name'),
            pickTag: q('tf-pick-tag'), pickGo: q('tf-pick-go'),
            game: q('tf-game'), stats: q('tf-stats'),
            field: q('tf-field'), arena: q('tf-arena'), hint: q('tf-hint'), loading: q('tf-loading'),
            banner: q('tf-banner'), bannerKicker: q('tf-banner-kicker'), bannerText: q('tf-banner-text'),
            hudMid: q('tf-hud-mid'), hudRight: q('tf-hud-right'),
            score: q('tf-score'), sub: q('tf-sub'), coins: q('tf-coins'), xp: q('tf-xp'),
            clock: q('tf-clock'), time: q('tf-time'), round: q('tf-round'),
            names: [q('tf-name-0'), q('tf-name-1')], pips: [q('tf-pips-0'), q('tf-pips-1')],
            hp: [q('tf-hp-0'), q('tf-hp-1')], hpBars: [q('tf-hpbar-0'), q('tf-hpbar-1')],
            ex: [q('tf-ex-0'), q('tf-ex-1')], exBars: [q('tf-exbar-0'), q('tf-exbar-1')], wpm: [q('tf-wpm-0'), q('tf-wpm-1')],
            back: q('tf-back'), backLabel: q('tf-back-label'),
            mine: q('tf-mine'), mineWord: q('tf-mine-word'),
            caret: q('caret'), ghost: q('bot-caret'),
        };
        fontStack = getComputedStyle(root).fontFamily || 'monospace';
        picked = savedFighter();
        renderRoster();
        abort = new AbortController();
        var signal = abort.signal;

        el.botBtn.addEventListener('click', function () { openPick('bot'); }, { signal: signal });
        el.duoBtn.addEventListener('click', function () { openPick('duo'); }, { signal: signal });
        el.pick.addEventListener('click', onPickClick, { signal: signal });
        el.duo.addEventListener('click', onDuoClick, { signal: signal });
        el.stats.addEventListener('click', function (e) {
            var btn = e.target.closest('[data-act]');
            if (!btn) return;
            var act = btn.dataset.act;
            if (act === 'again') again();
            else if (act === 'new') newMatch();
            else if (act === 'pick') { var online = match && match.online; backToRules(); openPick(online ? 'duo' : 'bot'); }
            else backToRules();
        }, { signal: signal });
        el.back.addEventListener('click', function (e) {
            if (view === 'intro') return;
            e.preventDefault();
            e.stopPropagation();
            backToRules();
        }, { signal: signal });
        var onMp = function (name, fn) {
            window.addEventListener('usertypo:multiplayer:' + name, function (e) { if (el) fn(e.detail); }, { signal: signal });
        };
        onMp('shooter-ready', onReady);
        onMp('shooter-start', onStart);
        onMp('fighter-prog', live(onProgMsg));
        onMp('fighter-ex', live(onExMsg));
        onMp('fighter-ko', live(onKoMsg));
        onMp('fighter-reject', live(onRejectMsg));
        onMp('shooter-end', function (d) {
            if (match && match.online && d && d.roomId === match.roomId) endMatch(d);
        });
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
        onMp('shooter-declined', function (d) {
            if (!waiting || waiting.kind !== 'invite' || !d || d.inviteId !== waiting.inviteId) return;
            clearWaiting();
            toast((d.name || 'Your friend') + ' declined the match');
        });
        onMp('shooter-expired', function (d) {
            if (!waiting || waiting.kind !== 'invite' || !d || d.inviteId !== waiting.inviteId) return;
            clearWaiting();
            toast('Your Type Fighter invite expired');
        });
        onMp('shooter-listings', function (d) {
            openList = ownGame(Array.isArray(d) ? d : []);
            if (!el.duo.hidden) renderOpen();
        });
        window.addEventListener('keydown', onKey, { signal: signal, capture: true });
        if (window.ResizeObserver) {
            resizeObs = new ResizeObserver(function () { measure(); bgSig = ''; });
            resizeObs.observe(el.field);
        }
        window.addEventListener('resize', function () { bgSig = ''; }, { signal: signal });

        loadWords();
        state = 'idle';
        show('intro');
        // The rules' preview: the same scene as this game's card in the Minigames hub (minigames/src/previews.js).
        var pv = window.usertypoMinigamePreviews;
        preview = pv && el.preview ? pv.attach(el.preview, GAME_ID) : null;
        if (window.usertypoPageScrollbar) window.usertypoPageScrollbar.enable();

        // Sent here from elsewhere on the site when a match was found.
        var roomParam = new URLSearchParams(window.location.search).get('match');
        if (roomParam) {
            var info = window.__usertypoShooterMatch && window.__usertypoShooterMatch.roomId === roomParam
                ? window.__usertypoShooterMatch : { roomId: roomParam, game: 'fighter' };
            window.__usertypoShooterMatch = null;
            try { history.replaceState(history.state, '', window.location.pathname); } catch (e) { /* ignore */ }
            joinOnline(info);
        }
    }

    function unmount() {
        if (!el) return;
        if (match) leaveMatch();
        stopLoop();
        dropArena();
        setHeader(true);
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
        el = null;
    }

    function destroy() {
        unmount();
        if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
        styleEl = null;
        if (audio && audio.close) audio.close().catch(function () { /* ignore */ });
        audio = master = noise = null;
        words = null;
        wordsPromise = null;
        document.querySelectorAll('script[data-usertypo-lazy*="' + SCRIPT_MATCH + '"]').forEach(function (sc) {
            if (sc.parentNode) sc.parentNode.removeChild(sc);
        });
        if (window.usertypoTypeFighter === api) delete window.usertypoTypeFighter;
    }

    // Read-only snapshot for debugging from the console.
    function peek() {
        return {
            view: view, state: state, waiting: waiting, picked: picked, arenaReady: arenaReady,
            match: match ? {
                online: match.online, me: match.me, opp: match.oppName, fighters: match.fighters.slice(),
                round: match.round, word: match.words[match.idx], idx: match.idx, prog: match.prog.slice(),
                hp: match.hp.slice(), meter: match.meter.slice(), rounds: match.rounds.slice(),
                xp: match.xp.slice(), coins: match.coins.slice(), damage: match.damage.slice(),
                typed: match.typed, result: match.result, cps: Math.round(match.cps * 10) / 10,
            } : null,
        };
    }

    var api = { mount: mount, unmount: unmount, destroy: destroy, peek: peek, isMounted: function () { return !!el; } };
    window.usertypoTypeFighter = api;
})();
