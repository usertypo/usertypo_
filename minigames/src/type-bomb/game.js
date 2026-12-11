/**
 * Type Bomb: hot potato with a word, against a bot or a real player.
 *
 * Two pixel characters (the Tug of Type ones) sit facing each other on stools;
 * you are always on the left. The bomb (the Type Shooter one) waits in the
 * middle. After 3-2-1 it is thrown to one of you (random in round 1, then the
 * other player starts each round). Only the holder sees the word, under their
 * character. Typing it throws the bomb across, and the other player gets the
 * same word. Once both have typed it the next word comes, and words get
 * longer the longer the round lasts (3-4 letters, up to 7-9 after 32 s).
 *
 * The fuse runs out at a random time 5-45 s after the first throw; nobody is
 * told when. The bomb blinks for the last second. If it is in the air when the
 * fuse runs out, it lands first and then goes off. The holder bursts with it
 * and loses the round. Best of 3.
 *
 * Typing works like the home page (`.char` spans, `#caret` styled by
 * settings.js from your caret settings, red wrong letters that must be
 * backspaced, Tab restarts the word, the site's key sounds). The pointer hides
 * while you type and the page gets the edge scrollbar.
 *
 * Online matches use the multiplayer worker (workers/multiplayer/src/bomb.ts):
 * the same lobby as Type Shooter and Tug of Type (game 'bomb'). The server
 * keeps the fuse secret and sends the word only to the holder (bomb:word).
 * Against the bot the same rules run here (the local referee).
 *
 * Rewards: 1 XP per correct letter, 2 coins per word you pass and 20 for
 * winning the match (claim_minigame_rewards, game 'type-bomb').
 *
 * Loading: the router loads this file only on /minigames/type-bomb. destroy()
 * removes its CSS, markup, global and <script> tag.
 */
(function () {
    'use strict';

    if (window.usertypoTypeBomb) return;

    var GAME_ID = 'type-bomb';
    var SCRIPT_MATCH = 'type-bomb/game.js';
    var STORE_KEY = 'usertypo_mg_type_bomb';
    var ROUNDS_TO_WIN = 2;          // best of 3
    var FUSE_MIN = 5000, FUSE_MAX = 45000;
    var BLINK_MS = 1000;            // the bomb blinks for the last second
    var FLIGHT_MS = 550;            // a throw
    var COUNT_MS = 3200;            // the 3-2-1 before a round
    var AFTER_BOOM_MS = 2600;       // the blast plays before the next countdown
    var WORD_COINS = 2;
    var WIN_COINS = 20;
    var TAB_HINT = 'Tab · start the word again';
    var OPP_RGB = [255, 138, 61];
    var BOT_NAMES = ['TypeBot', 'KeyClaw', 'NeonType', 'SwiftKeys', 'PixelPace', 'FuseFox'];
    var FALLBACK_WORDS = ['bomb', 'fuse', 'pass', 'throw', 'catch', 'spark', 'boom', 'quick', 'hot', 'potato',
        'tick', 'blast', 'flame', 'hands', 'swift', 'shout', 'light', 'smoke', 'burst', 'chase', 'circle', 'gather'];

    // The Tug of Type character, sitting, facing right (toward the middle). 14 x 17 cells.
    // H hair, S skin, E eye, B shirt, D sleeve, P trousers, K shoes. The hands (rows 8-9) hold the bomb.
    var ROWS = [
        '.....HHHH.....',
        '....HHHHHH....',
        '....HHSSSS....',
        '....HSSSES....',
        '.....SSSSS....',
        '......SS......',
        '....BBBBBB....',
        '...BBBBBBBB...',
        '...BBBBBBDDSSS',
        '...BBBBBDDDSSS',
        '...BBBBBBB....',
        '....BBBBBB....',
        '....PPPPPPPPP.',   // seat: thighs forward
        '....PPPPPPPPP.',
        '..........PP..',   // shins down
        '..........PP..',
        '.........KKKK.',
    ];
    var UPPER = 12;                 // rows above this sway; the seat stays put
    var CHAR_W = 14;
    var CHAR_H = ROWS.length;
    var HAND_COL = 13;


    var CSS = `
.tb-page {
    position: relative; flex: 1 0 auto; display: flex; flex-direction: column;
    width: 100%; max-width: 96rem; margin: 0 auto; padding: 1rem 3rem 1.5rem; user-select: none;
}
.tb-top { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 1rem; padding: 0.2rem 0 0.8rem; }
.tb-title { display: flex; flex-direction: column; gap: 0.15rem; }
.tb-back { display: inline-flex; align-items: center; gap: 0.25rem; font-size: 0.72rem; font-weight: 600;
    color: var(--theme-text-muted, #94a3b8); transition: color 0.2s ease; }
.tb-back:hover, .tb-back:focus-visible { color: var(--theme-primary, #fff); outline: none; }
.tb-back .material-symbols-outlined { font-size: 0.95rem; }
.tb-title h1 { margin: 0; font-size: 1.3rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.tb-hud-mid { text-align: center; }
.tb-score { font-size: 2.1rem; font-weight: 800; line-height: 1; font-variant-numeric: tabular-nums; }
.tb-score .tb-me { color: var(--theme-primary, #fff); }
.tb-score .tb-vs { margin: 0 0.5rem; font-size: 0.8rem; font-weight: 700; color: var(--theme-text-muted, #94a3b8); vertical-align: middle; }
.tb-score .tb-opp { color: rgb(255, 138, 61); }
.tb-sub { margin-top: 0.3rem; font-size: 0.62rem; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase;
    color: var(--theme-text-muted, #94a3b8); }
.tb-hud-right { display: flex; align-items: center; justify-content: flex-end; gap: 1rem; }
.tb-hud-right[hidden], .tb-hud-mid[hidden] { visibility: hidden; }
.tb-coins, .tb-xp { display: inline-flex; align-items: center; gap: 0.3rem; font-size: 0.85rem; font-weight: 700;
    color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums; }
.tb-xp-tag { font-size: 0.62rem; font-weight: 800; letter-spacing: 0.06em; color: var(--theme-primary, #fff); }
.tb-view { flex: 1 0 auto; display: flex; flex-direction: column; }
.tb-view[hidden] { display: none !important; }
#tb-game { flex: 0 0 auto; height: clamp(22rem, calc(100svh - 14rem), 40rem); }
.tb-field { position: relative; flex: 1; min-height: 14rem; overflow: hidden; }
.tb-field canvas { position: absolute; left: 0; top: 0; }
.tb-pixels { image-rendering: pixelated; image-rendering: crisp-edges; }
.tb-type { position: absolute; left: 0; top: 0; pointer-events: none; white-space: nowrap; will-change: transform; }
.tb-type[hidden] { display: none; }
.tb-tc { position: relative; }
.tb-type .word { display: inline-block; line-height: 1.2; }
.tb-type .char.tb-ok { color: var(--theme-primary, #fff) !important; filter: drop-shadow(0 0 5px rgba(var(--theme-primary-rgb, 0, 208, 255), 0.4)); }
.tb-type .char.tb-bad { color: var(--theme-error, #ff5050) !important; filter: drop-shadow(0 0 7px rgba(255, 80, 80, 0.75)); }
.tb-type .char.tb-opp-on { color: rgb(255, 138, 61) !important; }
.tb-type #caret, .tb-type #bot-caret { position: absolute; left: 0; top: 0; height: 1.2em; pointer-events: none; }
.tb-hint { flex-shrink: 0; height: 1.1rem; line-height: 1.1rem; margin: 0.6rem 0 0; overflow: hidden; white-space: nowrap;
    font-size: 0.75rem; color: var(--theme-text-muted, #94a3b8); text-align: center; }
.tb-hint.is-alert { color: var(--theme-error, #ff4444); font-weight: 700; }
.tb-intro { align-items: center; gap: 1.5rem; padding: 0.4rem 0 1rem; text-align: center; }
.tb-intro h2 { margin: 0; font-size: 1.9rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.tb-preview { width: min(46rem, 100%); height: 11rem; position: relative; }
.tb-preview canvas { position: absolute; left: 0; top: 0; image-rendering: pixelated; image-rendering: crisp-edges; }
.tb-guide { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.4rem 3rem; width: min(62rem, 100%); text-align: left; }
.tb-guide h4 { margin: 0 0 0.7rem; font-size: 0.7rem; font-weight: 800; letter-spacing: 0.12em; text-transform: uppercase;
    color: var(--theme-text-muted, #94a3b8); }
.tb-rules { display: grid; gap: 0.55rem; margin: 0; padding: 0; list-style: none; font-size: 0.98rem; line-height: 1.4;
    color: var(--theme-text, #cbd5e1); }
.tb-rules li { display: flex; align-items: flex-start; gap: 0.9rem; }
.tb-rules li::before { content: ''; flex-shrink: 0; width: 0.35rem; height: 0.35rem; margin: 0.55rem 0.25rem 0;
    border-radius: 9999px; background: var(--theme-primary, #fff); }
.tb-rules b { color: var(--theme-fg-strong, #fff); }
.tb-keys { display: grid; grid-template-columns: auto 1fr; gap: 0.5rem 0.9rem; align-items: center; font-size: 0.95rem;
    color: var(--theme-text, #cbd5e1); }
.tb-keys kbd { justify-self: start; min-width: 1.9rem; padding: 0.15rem 0.55rem; text-align: center; font: inherit; font-size: 0.8rem;
    font-weight: 700; color: var(--theme-fg-strong, #fff); border-radius: 0.45rem;
    background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.05); border: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.22); }
@media (max-width: 860px) { .tb-guide { grid-template-columns: minmax(0, 1fr); } }
.tb-modes { display: flex; justify-content: center; gap: 3.4rem; margin: 0.2rem 0 0.6rem; }
.tb-mode { display: flex; flex-direction: column; align-items: center; gap: 0.65rem; padding: 0; border: 0; background: none;
    font: inherit; color: inherit; cursor: pointer; outline: none; }
.tb-mode-btn { width: 4.75rem; height: 4.75rem; display: inline-flex; align-items: center; justify-content: center;
    border-radius: 9999px !important; color: #7c8591; transform: scale(1); transform-origin: center;
    transition: transform 0.26s ease, color 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease; }
.tb-mode-btn .material-symbols-outlined { font-size: 2.3rem; line-height: 1; }
.tb-page .tb-mode .tb-mode-btn.glass-panel { border-radius: 9999px !important; }
.tb-mode-label { font-size: 0.92rem; font-weight: 600; letter-spacing: 0.05em; color: #7c8591; transform: scale(1);
    font-family: ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace; transition: transform 0.26s ease, color 0.2s ease; }
.tb-mode:hover .tb-mode-btn, .tb-mode:focus-visible .tb-mode-btn { transform: scale(1.12); color: var(--theme-primary, #fff);
    border-color: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.35) !important;
    box-shadow: 0 0 14px rgba(var(--theme-primary-rgb, 255, 255, 255), 0.25) !important; }
.tb-mode:hover .tb-mode-label, .tb-mode:focus-visible .tb-mode-label { color: var(--theme-primary, #fff); transform: scale(1.12); }
.tb-box-wrap { position: absolute; inset: 0; z-index: 30; display: flex; align-items: flex-start; justify-content: center; padding: 4rem 1rem 1rem; }
.tb-box-wrap[hidden] { display: none !important; }
@keyframes tbFade { from { opacity: 0; } to { opacity: 1; } }
.tb-box { width: min(31rem, 100%); padding: 1.3rem 1.4rem 1.4rem; text-align: left;
    border-radius: var(--theme-box-radius, 1.375rem); background: var(--theme-menu-bg, rgba(34, 34, 34, 0.95));
    backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
    border: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.16); box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
    animation: tbFade 0.22s ease both; }
.tb-box-head { display: flex; align-items: center; justify-content: space-between; gap: 1rem; }
.tb-box-head h3 { margin: 0; font-size: 1.15rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.tb-box-sub { margin: 0.35rem 0 0; font-size: 0.78rem; line-height: 1.45; color: var(--theme-text-muted, #94a3b8); }
.tb-x { display: inline-flex; padding: 0.25rem; border: 0; border-radius: 9999px; background: none; cursor: pointer;
    color: var(--theme-text-muted, #94a3b8); }
.tb-x:hover, .tb-x:focus-visible { outline: none; color: var(--theme-primary, #fff); }
.tb-sec { margin-top: 1.15rem; }
.tb-sec-title { margin-bottom: 0.5rem; font-size: 0.62rem; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase;
    color: var(--theme-text-muted, #94a3b8); }
.tb-acts { display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem; }
.tb-acts .tb-btn { padding: 0.65rem 1rem; }
.tb-list { display: grid; gap: 0.3rem; }
.tb-row { display: flex; align-items: center; gap: 0.7rem; padding: 0.45rem 0.55rem 0.45rem 0.75rem; border-radius: 0.85rem;
    background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.035); }
.tb-row-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.85rem; font-weight: 600;
    color: var(--theme-fg-strong, #fff); }
.tb-row small { font-size: 0.68rem; color: var(--theme-text-muted, #94a3b8); }
.tb-dot { width: 0.5rem; height: 0.5rem; flex-shrink: 0; border-radius: 9999px; background: #22c55e; }
.tb-dot.is-away { background: #f59e0b; }
.tb-empty { padding: 0.3rem 0.2rem; font-size: 0.75rem; font-style: italic; color: var(--theme-text-muted, #94a3b8); }
.tb-btn { display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; padding: 0.5rem 1.1rem;
    border-radius: 9999px; font-size: 0.8rem; font-weight: 700; cursor: pointer; white-space: nowrap;
    color: var(--theme-text, #cbd5e1); background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.04);
    border: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.14);
    transition: background 0.2s ease, border-color 0.2s ease, color 0.2s ease, filter 0.2s ease; }
.tb-btn:hover, .tb-btn:focus-visible { outline: none; color: var(--theme-primary, #fff);
    background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.08); border-color: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.35); }
.tb-btn.is-primary { color: var(--theme-on-primary, #000); background: var(--theme-primary, #fff); border-color: var(--theme-primary, #fff); }
.tb-btn.is-primary:hover, .tb-btn.is-primary:focus-visible { color: var(--theme-on-primary, #000); filter: brightness(1.08); }
.tb-btn.is-sm { padding: 0.3rem 0.8rem; font-size: 0.7rem; }
.tb-btn:disabled { cursor: default; opacity: 0.45; filter: none; }
.tb-btn kbd { font: inherit; font-size: 0.62rem; opacity: 0.7; }
.tb-stats { align-items: center; justify-content: center; padding: 1rem 0; text-align: center;
    animation: tbStatsIn 0.45s cubic-bezier(0.22, 1, 0.36, 1) both; }
@keyframes tbStatsIn { from { opacity: 0; transform: translate3d(0, 0.6rem, 0); } to { opacity: 1; transform: none; } }
.tb-stats-kicker { font-size: 0.7rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--theme-error, #ff4444); }
.tb-stats-kicker.is-win { color: var(--theme-primary, #fff); }
.tb-stats-kicker.is-draw { color: var(--theme-text-muted, #94a3b8); }
.tb-stats-sub { margin: 0.3rem 0 0.9rem; font-size: 1.3rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.tb-vsline { display: flex; justify-content: center; align-items: flex-start; gap: 1.6rem; }
.tb-vsline > div { display: flex; flex-direction: column; align-items: center; gap: 0.35rem; min-width: 6rem; }
.tb-vsline b { font-size: 3.6rem; font-weight: 800; line-height: 1; font-variant-numeric: tabular-nums; color: var(--theme-primary, #fff); }
.tb-vsline .is-opp b { color: rgb(255, 138, 61); }
.tb-vsline span { max-width: 10rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.75rem; font-weight: 700;
    color: var(--theme-text-muted, #94a3b8); }
.tb-vsline i { align-self: center; font-style: normal; font-size: 0.9rem; font-weight: 700; color: var(--theme-text-muted, #94a3b8); }
.tb-stats-rewards { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 0.5rem 1.4rem; min-height: 1.6rem;
    margin-top: 1.1rem; font-size: 1rem; font-weight: 800; color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums; }
.tb-stats-rewards span { display: inline-flex; align-items: center; gap: 0.35rem; }
.tb-stats-rewards small { font-size: 0.72rem; font-weight: 600; color: var(--theme-text-muted, #94a3b8); }
.tb-stats-row { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); width: min(36rem, 100%); margin: 1.6rem 0 0; padding: 1rem 0;
    border-top: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.1); border-bottom: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.1); }
.tb-stat { display: flex; flex-direction: column; align-items: center; gap: 0.2rem; }
.tb-stat + .tb-stat { border-left: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.08); }
.tb-stat b { font-size: 1.4rem; font-weight: 800; color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums; }
.tb-stat span { font-size: 0.6rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--theme-text-muted, #94a3b8); }
.tb-stats-actions { display: flex; justify-content: center; flex-wrap: wrap; gap: 0.6rem; margin-top: 1.6rem; }
.tb-rematch-note { min-height: 1.1rem; margin-top: 0.75rem; font-size: 0.8rem; font-weight: 700; color: var(--theme-text-muted, #94a3b8); }
.tb-rematch-note.is-ask { color: var(--theme-primary, #fff); }
@media (max-width: 700px) {
    .tb-page { padding: 0.6rem 1rem 1rem; }
    .tb-stats-row { grid-template-columns: repeat(3, minmax(0, 1fr)); row-gap: 1rem; }
    .tb-stat:nth-child(4) { border-left: 0; }
}
@media (prefers-reduced-motion: reduce) { .tb-stats { animation: none; } }
`;

    var MARKUP = `
<div class="tb-top">
    <div class="tb-title">
        <a href="/minigames" data-spa-link class="tb-back" id="tb-back"><span class="material-symbols-outlined" aria-hidden="true">arrow_back</span><span id="tb-back-label">Minigames</span></a>
        <h1>Type Bomb</h1>
    </div>
    <div id="tb-hud-mid" class="tb-hud-mid" hidden>
        <div id="tb-score" class="tb-score"></div>
        <div id="tb-sub" class="tb-sub"></div>
    </div>
    <div id="tb-hud-right" class="tb-hud-right" hidden>
        <span id="tb-coins" class="tb-coins" title="Coins this match"></span>
        <span id="tb-xp" class="tb-xp" title="XP this match"></span>
    </div>
</div>
<div id="tb-intro" class="tb-view tb-intro">
    <h2>Pass the bomb. Don’t be holding it when it blows.</h2>
    <div class="tb-modes">
        <button type="button" class="tb-mode" id="tb-bot" title="Play a bot (Enter)">
            <span class="tb-mode-btn glass-panel"><span class="material-symbols-outlined" aria-hidden="true">person</span></span>
            <span class="tb-mode-label">Play a bot</span>
        </button>
        <button type="button" class="tb-mode" id="tb-duo" title="2-player">
            <span class="tb-mode-btn glass-panel"><span class="material-symbols-outlined" aria-hidden="true">group</span></span>
            <span class="tb-mode-label">2-player</span>
        </button>
    </div>
    <div class="tb-preview" id="tb-preview"><canvas id="tb-prev-canvas" aria-hidden="true"></canvas></div>
    <div class="tb-guide">
        <div>
            <h4>How to play</h4>
            <ul class="tb-rules">
                <li><span>After <b>3-2-1</b> the bomb is thrown to one of you. Only the player <b>holding it</b> sees the word.</span></li>
                <li><span>Type the word to <b>throw the bomb</b> across. Your rival then gets the <b>same word</b>.</span></li>
                <li><span>Once you have both typed it, a new word comes. Words get <b>longer</b> the longer the round lasts.</span></li>
                <li><span>The fuse runs out at a <b>random time, 5 to 45 seconds</b> in. It blinks just before. Whoever holds it <b>loses the round</b>.</span></li>
                <li><span><b>Best of 3</b> rounds. The first holder switches every round. A wrong letter turns red: <b>backspace</b> it.</span></li>
                <li><span><b>1 XP</b> for every letter, <b>${WORD_COINS} coins</b> for every word you pass, <b>${WIN_COINS}</b> more for the match.</span></li>
            </ul>
        </div>
        <div>
            <h4>Keys</h4>
            <div class="tb-keys">
                <kbd>a–z</kbd><span>Type the word</span>
                <kbd>Backspace</kbd><span>Fix a wrong letter (Ctrl: the whole word)</span>
                <kbd>Tab</kbd><span>Start the word again</span>
                <kbd>Enter</kbd><span>Play the bot · rematch</span>
                <kbd>Esc</kbd><span>Close the 2-player box</span>
            </div>
        </div>
    </div>
</div>
<div id="tb-game" class="tb-view" hidden>
    <div id="tb-field" class="tb-field">
        <canvas id="tb-pixels" class="tb-pixels" aria-hidden="true"></canvas>
        <canvas id="tb-words" aria-hidden="true"></canvas>
        <div id="tb-mine" class="tb-type font-mono" aria-label="Your word" hidden><div class="tb-tc"><span id="caret" class="text-primary animate-breath"></span><div class="word" id="tb-mine-word"></div></div></div>
    </div>
    <p id="tb-hint" class="tb-hint" aria-live="polite"></p>
</div>
<div id="tb-stats" class="tb-view tb-stats" hidden aria-live="polite"></div>
<div id="tb-duo-wrap" class="tb-box-wrap" hidden>
    <div class="tb-box" role="dialog" aria-modal="true" aria-labelledby="tb-duo-title">
        <div class="tb-box-head">
            <h3 id="tb-duo-title">2-player</h3>
            <button type="button" class="tb-x" data-act="close" aria-label="Close"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
        </div>
        <p class="tb-box-sub">Type the word to throw the bomb to the other player. Whoever holds it when it blows loses the round. Best of 3.</p>
        <div class="tb-sec tb-acts">
            <button type="button" class="tb-btn is-primary" data-act="random">Find a random player</button>
            <button type="button" class="tb-btn" data-act="bot">Play a bot</button>
        </div>
        <div class="tb-sec">
            <div class="tb-sec-title">Open matches</div>
            <div id="tb-open" class="tb-list"></div>
        </div>
        <div class="tb-sec">
            <div class="tb-sec-title">Friends online</div>
            <div id="tb-friends" class="tb-list"></div>
        </div>
    </div>
</div>
`;

    // ── Words: the home page's English list, picked by length ──
    var words = null, wordsPromise = null;
    function loadWords() {
        if (!wordsPromise) {
            wordsPromise = fetch('/lang/english.json')
                .then(function (r) { return r.ok ? r.json() : null; })
                .catch(function () { return null; })
                .then(function (data) {
                    var list = Array.isArray(data) ? data : (data && Array.isArray(data.words) ? data.words : []);
                    var ok = list.filter(function (w) { return typeof w === 'string' && /^[a-z]{3,9}$/.test(w); });
                    words = ok.length >= 20 ? ok : FALLBACK_WORDS.slice();
                    return words;
                });
        }
        return wordsPromise;
    }
    // Same as the server's bombLengths / pickBombWord: longer the longer the round lasts.
    function wordLengths(ms) {
        return ms < 8000 ? [3, 4] : ms < 16000 ? [4, 5] : ms < 24000 ? [5, 6] : ms < 32000 ? [6, 7] : [7, 9];
    }
    function pickWord(ms, avoid) {
        var src = words && words.length ? words : FALLBACK_WORDS, r = wordLengths(ms);
        var fit = src.filter(function (w) { return w.length >= r[0] && w.length <= r[1] && w !== avoid; });
        var from = fit.length ? fit : src;
        return from[(Math.random() * from.length) | 0];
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
    function charPal(shirt, hair) {
        return {
            H: css(hair), S: css([241, 194, 150]), E: css([30, 24, 24]),
            B: css(shirt), D: css(mix(shirt, BLACK, 0.28)),
            P: css([52, 62, 88]), K: css([28, 28, 32]),
        };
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
    // Letters use the site's own key sounds (the sound pack the home page uses).
    function soundKey(k) { if (typeof window.playKeystrokeSound === 'function') window.playKeystrokeSound(k); }
    function soundMiss(k) { if (typeof window.playErrorSound === 'function') window.playErrorSound(k); }
    function soundBeep(hi) { tone('square', hi ? 880 : 440, hi ? 880 : 440, hi ? 0.32 : 0.14, 0.07); }
    function soundPull(mine) {
        thud(0.45);
        if (mine) { tone('square', 330, 660, 0.12, 0.05); tone('square', 495, 990, 0.12, 0.04, 0.08); }
        else tone('sawtooth', 300, 140, 0.18, 0.05);
    }
    function soundWin(won) {
        var notes = won ? [523, 659, 784, 1046] : [392, 330, 262];
        notes.forEach(function (f, i) { tone('square', f, f, 0.16, 0.06, i * 0.12); });
    }

    function loadStore() {
        try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch (e) { return {}; }
    }
    // A rolling estimate of your speed, so the bot can be a fair match. Falls
    // back to the Type Shooter estimate, then 40.
    function loadWpm() {
        var b = loadStore();
        if (b.wpm > 5) return b.wpm;
        try {
            var s = JSON.parse(localStorage.getItem('usertypo_mg_type_shooter') || '{}') || {};
            if (s.wpm > 5) return s.wpm;
        } catch (e) { /* ignore */ }
        return 40;
    }
    function saveWpm(wpm, ms) {
        if (!(wpm > 5) || ms < 15000) return;
        var b = loadStore();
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
    function easeOut(t) { return 1 - Math.pow(1 - t, 3); }

    var WHITE = [255, 255, 255], BLACK = [0, 0, 0];
    var T = {};
    function readTheme() {
        var cs = getComputedStyle(document.documentElement);
        T.primary = parseColor(cs.getPropertyValue('--theme-primary'), '#ffffff');
        T.error = parseColor(cs.getPropertyValue('--theme-error'), '#ff4444');
        T.text = parseColor(cs.getPropertyValue('--theme-text'), '#cccccc');
        T.strong = parseColor(cs.getPropertyValue('--theme-fg-strong'), '#ffffff');
        T.bg = parseColor(cs.getPropertyValue('--theme-bg'), '#111111');
        T.primaryCss = css(T.primary);
        T.oppCss = css(OPP_RGB);
        T.strongCss = css(T.strong);
        T.mutedCss = css(mix(T.text, T.bg, 0.45));
        T.ground = css(mix(T.text, T.bg, 0.55));
        T.shadow = css(mix(T.text, T.bg, 0.78));
        T.wood = [css([150, 108, 60]), css([196, 150, 92]), css([110, 78, 42])];
        T.dust = mix(mix(T.text, T.bg, 0.6), WHITE, 0.2);
        T.chars = [charPal(T.primary, [66, 46, 34]), charPal(OPP_RGB, [40, 34, 30])];
        bombCache = {};
    }

    // ── The bomb (the Type Shooter one): a black ball with a red rim and glint, a cap and a fuse ──
    var bombCache = {};
    function buildBomb(h) {
        var w = h;
        var c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        var g = c.getContext('2d');
        var r = h * 0.36, bx = w * 0.46, by = h * 0.6;
        var body = [22, 20, 24], shade = [44, 40, 46], rim = [225, 38, 34], glint = [255, 120, 110];
        var put = function (x, y, col) { g.fillStyle = css(col); g.fillRect(x, y, 1, 1); };
        var x, y;
        for (y = 0; y < h; y++) {
            for (x = 0; x < w; x++) {
                var dx = x + 0.5 - bx, dy = y + 0.5 - by, d = Math.sqrt(dx * dx + dy * dy);
                if (d > r) continue;
                if (d > r - Math.max(1, h * 0.05)) put(x, y, rim);
                else if (Math.abs(dy - r * 0.05) < Math.max(0.6, h * 0.035)) put(x, y, [150, 22, 22]);
                else put(x, y, dx + dy < -r * 0.5 ? shade : body);
            }
        }
        var gx = Math.round(bx - r * 0.45), gy = Math.round(by - r * 0.5);
        put(gx, gy, glint);
        if (h >= 14) { put(gx + 1, gy, glint); put(gx, gy + 1, glint); }
        var capW = Math.max(2, Math.round(r * 0.6)), capH = Math.max(2, Math.round(h * 0.09));
        var capX = Math.round(bx + r * 0.42 - capW / 2), capY = Math.round(by - r * 0.92 - capH / 2);
        g.fillStyle = css([110, 110, 118]);
        g.fillRect(capX, capY, capW, capH);
        g.fillStyle = css([160, 160, 168]);
        g.fillRect(capX, capY, capW, 1);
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
    function bombSprite(h) {
        h = clamp(Math.round(h), 6, 120);
        return bombCache[h] || (bombCache[h] = buildBomb(h));
    }

    // ── Mounted page ──
    var el = null, abort = null, resizeObs = null, styleEl = null;
    var timers = [];
    function later(fn, ms) {
        var id = setTimeout(fn, ms);
        timers.push(id);
        return id;
    }

    // ── Match state ──
    var view = 'intro';     // intro | game | stats
    var state = 'idle';     // count | run | boom | over | idle
    var match = null;
    var waiting = null;     // { kind: random|invite, inviteId, name } while we wait for a rival
    var openList = [];
    var clock = 0;
    var raf = 0, lastFrame = 0;
    var overTimer = 0;
    var correctKeys = 0, wrongKeys = 0, playMs = 0;
    var sparks = [], rings = [], confetti = [];
    var shakeUntil = 0;

    // ── Geometry (low-res pixel space) ──
    var PX = 3, W = 0, H = 0, cssW = 0, cssH = 0, dpr = 1;
    var pctx = null, wctx = null, fontStack = 'monospace';
    var cx = 0, groundY = 0, s = 2, gapX = 0, bombH = 12;

    function resize() {
        if (!el) return;
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        cssW = Math.max(1, el.field.clientWidth);
        cssH = Math.max(1, el.field.clientHeight);
        PX = Math.max(2, Math.round(cssW / 380));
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
        layout(W, H);
    }
    function layout(w, h) {
        cx = Math.round(w / 2);
        s = clamp(Math.round(Math.min(h * 0.34 / CHAR_H, w * 0.11 / CHAR_W)), 1, 8);
        groundY = Math.round(h * 0.6);
        gapX = Math.max(s * 9, Math.round(w * 0.13));
        bombH = Math.max(8, s * 9);
    }

    function px(g, x, y, w, h, c) {
        g.fillStyle = c;
        g.fillRect(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
    }
    function dirOf(side) { return side === 0 ? 1 : -1; }
    function handX(side) { return side === 0 ? cx - gapX : cx + gapX; }
    function centerX(side) { return handX(side) - dirOf(side) * 6 * s; }
    // The left edge of a character cell (mirrored for the right-hand player).
    function cellX(side, c) {
        var hx = handX(side);
        return side === 0 ? hx - 14 * s + c * s : hx + 13 * s - c * s;
    }
    function drawGround(g) {
        var t = Math.max(1, Math.round(s * 0.6));
        var half = gapX + 22 * s;
        px(g, cx - half, groundY, half * 2, t, T.ground);
    }
    function drawStool(g, side) {
        var top = groundY - CHAR_H * s + 14 * s;
        var a = cellX(side, side === 0 ? 2 : 9), b = cellX(side, side === 0 ? 9 : 2);
        px(g, a, top, b - a + s, s, T.wood[1]);
        px(g, a, top + s, b - a + s, Math.max(1, Math.round(s / 2)), T.wood[2]);
        px(g, cellX(side, 3), top + s, s, groundY - top - s, T.wood[0]);
        px(g, cellX(side, 8), top + s, s, groundY - top - s, T.wood[0]);
    }
    // One character. pose: lean (+ = back, away from the middle), bob (upper body down), hop (whole body up, -).
    function eachCell(side, pose, fn) {
        var dir = dirOf(side), top = groundY - CHAR_H * s + (pose.hop || 0);
        for (var r = 0; r < ROWS.length; r++) {
            var line = ROWS[r], upper = r < UPPER;
            var sk = upper ? -dir * Math.round((pose.lean || 0) * (UPPER - 1 - r) / (UPPER - 1)) * s : 0;
            var y = top + r * s + (upper ? (pose.bob || 0) : 0);
            for (var c = 0; c < line.length; c++) {
                var ch = line.charAt(c);
                if (ch !== '.') fn(cellX(side, c) + sk, y, ch);
            }
        }
    }
    function drawChar(g, side, pal, pose) {
        eachCell(side, pose, function (x, y, ch) { px(g, x, y, s, s, pal[ch]); });
    }
    // Where a held bomb sits: in the hands, over the lap.
    function heldAt(side, pose) {
        var dir = dirOf(side);
        var lean = -dir * Math.round((pose.lean || 0) * (UPPER - 9.5) / (UPPER - 1)) * s;
        var handY = groundY - CHAR_H * s + 9 * s + (pose.bob || 0) + (pose.hop || 0);
        return { x: handX(side) - dir * bombH * 0.1 + lean, y: handY - bombH * 0.28 };
    }
    function middleAt() { return { x: cx, y: groundY - bombH * 0.46 }; }
    function arcAt(a, b, p) {
        var hgt = Math.max(bombH * 1.6, gapX * 0.55);
        return { x: a.x + (b.x - a.x) * p, y: a.y + (b.y - a.y) * p - Math.sin(Math.PI * p) * hgt };
    }

    // The bomb: a red glow that pulses, a little shake in someone's hands, sparks at the fuse.
    // Blinking: it flashes white-hot for the last second.
    function drawBomb(g, x, y, rot, opts) {
        var spr = bombSprite(bombH);
        var blinkOn = opts.blink && Math.floor(clock / 90) % 2 === 0;
        var pulse = 0.5 + 0.5 * Math.sin(clock * 0.014);
        if (opts.ground) px(g, x - spr.width * 0.3, groundY - 1, spr.width * 0.6, 1, T.shadow);
        g.globalAlpha = blinkOn ? 0.55 : 0.16 + 0.22 * pulse;
        g.fillStyle = blinkOn ? 'rgb(255,90,60)' : 'rgb(235,45,40)';
        g.beginPath();
        g.arc(x - spr.width * 0.04, y + spr.height * 0.1, spr.height * (blinkOn ? 0.66 : 0.46 + 0.08 * pulse), 0, Math.PI * 2);
        g.fill();
        g.globalAlpha = 1;
        var jx = opts.held ? Math.round((Math.random() - 0.5) * Math.max(1, bombH * 0.05)) : 0;
        g.save();
        g.translate(Math.round(x + jx), Math.round(y));
        g.rotate(rot + (opts.held ? Math.sin(clock * 0.02) * 0.12 : 0));
        g.drawImage(spr, -(spr.width >> 1), -(spr.height >> 1));
        if (blinkOn) {
            g.globalAlpha = 0.85;
            g.fillStyle = '#fff';
            g.beginPath();
            g.arc(spr.width * -0.04, spr.height * 0.1, spr.height * 0.36, 0, Math.PI * 2);
            g.fill();
            g.globalAlpha = 1;
        }
        var tx = spr.tipX - (spr.width >> 1), ty = spr.tipY - (spr.height >> 1);
        var cols = ['rgb(255,240,150)', 'rgb(255,170,40)', 'rgb(255,80,40)', '#fff'];
        for (var i = 0; i < 4; i++) {
            g.fillStyle = cols[(Math.random() * 4) | 0];
            g.fillRect(Math.round(tx + (Math.random() - 0.5) * 4), Math.round(ty - Math.random() * 3), 1, 1);
        }
        g.restore();
    }

    // sc: { poses: [p0, p1], hidden: [bool, bool], bomb: { x, y, rot, held, ground, blink } | null, shake }
    function drawScene(g, sc) {
        g.clearRect(0, 0, W, H);
        g.save();
        if (sc.shake) g.translate(sc.shake[0], sc.shake[1]);
        drawGround(g);
        for (var side = 0; side < 2; side++) {
            drawStool(g, side);
            if (!sc.hidden[side]) drawChar(g, side, T.chars[side], sc.poses[side]);
        }
        if (sc.bomb) drawBomb(g, sc.bomb.x, sc.bomb.y, sc.bomb.rot, sc.bomb);
        g.restore();
    }

    // ── Effects: the blast, the character bursting apart, confetti ──
    function spark(x, y, vx, vy, life, size, col, grav, bounce) {
        sparks.push({ x: x, y: y, vx: vx, vy: vy, life: 0, max: life, size: size, col: col, grav: grav, bounce: bounce });
    }
    function blastAt(x, y) {
        var cols = ['#fff', 'rgb(255,200,60)', 'rgb(255,140,30)', 'rgb(235,45,40)', 'rgb(30,28,32)'];
        for (var i = 0; i < 120; i++) {
            var a = Math.random() * Math.PI * 2, v = 30 + Math.random() * 150;
            spark(x + (Math.random() - 0.5) * bombH * 0.5, y + (Math.random() - 0.5) * bombH * 0.5,
                Math.cos(a) * v, Math.sin(a) * v - 30, 0.4 + Math.random() * 0.8, 1 + ((Math.random() * 3) | 0), cols[i % 5], 50, false);
        }
        // Smoke drifting up.
        for (var j = 0; j < 26; j++) {
            spark(x + (Math.random() - 0.5) * bombH, y + (Math.random() - 0.5) * bombH * 0.5,
                (Math.random() - 0.5) * 22, -(8 + Math.random() * 22), 1.1 + Math.random() * 0.9, 2 + ((Math.random() * 3) | 0),
                j % 2 ? 'rgb(90,90,96)' : 'rgb(60,58,64)', -6, false);
        }
        rings.push({ x: x, y: y, r: bombH * 0.3, max: bombH * 4.5, life: 1, col: 'rgb(255,200,80)' });
        rings.push({ x: x, y: y, r: bombH * 0.2, max: bombH * 2.6, life: 0.8, col: 'rgb(255,90,40)' });
        shakeUntil = clock + 650;
    }
    // The holder bursts: every pixel of them flies off and bounces on the ground.
    function burstChar(side, pose, bx, by) {
        var pal = T.chars[side];
        eachCell(side, pose, function (x, y, ch) {
            spark(x, y, (x - bx) * 1.8 + (Math.random() - 0.5) * 50, -(40 + Math.random() * 80) + (y - by) * 0.8,
                1.8 + Math.random() * 0.6, s, pal[ch], 150, true);
        });
    }
    function emitConfetti() {
        var cols = [T.primaryCss, T.oppCss, 'rgb(232,52,64)', '#fafafa', css([90, 200, 120])];
        for (var i = 0; i < 90; i++) {
            confetti.push({
                x: Math.random() * W, y: -Math.random() * H * 0.4,
                vx: (Math.random() - 0.5) * 20, vy: 18 + Math.random() * 30,
                col: cols[i % cols.length], life: 0, max: 2.5 + Math.random() * 1.5,
            });
        }
    }
    function drawBits(g, dt) {
        for (var i = sparks.length - 1; i >= 0; i--) {
            var p = sparks[i];
            p.life += dt;
            if (p.life >= p.max) { sparks.splice(i, 1); continue; }
            p.x += p.vx * dt; p.y += p.vy * dt; p.vy += p.grav * dt;
            if (p.bounce && p.y > groundY - p.size) {
                p.y = groundY - p.size;
                p.vy *= -0.35;
                p.vx *= 0.6;
            }
            var left = p.max - p.life;
            g.globalAlpha = left < 0.5 ? left / 0.5 : 1;
            g.fillStyle = p.col;
            g.fillRect(Math.round(p.x), Math.round(p.y), p.size, p.size);
        }
        g.globalAlpha = 1;
        for (var k = rings.length - 1; k >= 0; k--) {
            var r = rings[k];
            r.life -= dt * 2.2;
            if (r.life <= 0) { rings.splice(k, 1); continue; }
            r.r += (r.max - r.r) * Math.min(1, dt * 9);
            g.globalAlpha = r.life * 0.8;
            g.strokeStyle = r.col;
            g.lineWidth = Math.max(1, s * 0.7);
            g.beginPath();
            g.arc(r.x, r.y, r.r, 0, Math.PI * 2);
            g.stroke();
        }
        g.globalAlpha = 1;
        for (var j = confetti.length - 1; j >= 0; j--) {
            var c = confetti[j];
            c.life += dt;
            if (c.life >= c.max || c.y > H) { confetti.splice(j, 1); continue; }
            c.x += c.vx * dt + Math.sin(c.life * 6 + j) * 0.4; c.y += c.vy * dt;
            g.fillStyle = c.col;
            g.fillRect(Math.round(c.x), Math.round(c.y), Math.max(1, s), Math.max(1, s));
        }
    }
    function soundBoom() {
        thud(1.4);
        tone('sawtooth', 170, 32, 0.75, 0.14);
        tone('square', 90, 30, 0.5, 0.08, 0.04);
    }
    function soundThrow() { tone('triangle', 420, 880, 0.14, 0.05); }
    function soundCatch() { thud(0.3); }

    function setHint(text, alert) {
        if (!el) return;
        el.hint.textContent = text || '';
        el.hint.classList.toggle('is-alert', !!alert);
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
        var toRules = name !== 'intro';
        el.backLabel.textContent = toRules ? 'Rules' : 'Minigames';
        if (toRules) { el.back.setAttribute('href', '#rules'); el.back.removeAttribute('data-spa-link'); }
        else { el.back.setAttribute('href', '/minigames'); el.back.setAttribute('data-spa-link', ''); }
        if (name === 'game' || name === 'intro') startLoop(); else stopLoop();
        if (name === 'game') resize();
    }
    function backToRules() {
        if (match) leaveMatch();
        clearTimeout(overTimer);
        state = 'idle';
        show('intro');
    }

    // ── Rewards ──
    async function claimRewards(run) {
        var auth = window.usertypoAuth;
        if (!auth || !window.usertypoDb) return { guest: true };
        try { await auth.ready(); } catch (e) { return { guest: true }; }
        var st = auth.getState();
        if (!st || !st.isSignedIn || !st.user) return { guest: true };
        var client = await window.usertypoDb.getClient();
        var res = await client.rpc('claim_minigame_rewards', {
            p_run_id: run.id,
            p_game: GAME_ID,
            p_level_id: run.level,
            p_coin_tiles: run.coins,
            p_xp_tiles: run.xp,
            p_duration_seconds: Math.round(run.ms / 100) / 10,
        });
        if (res.error) throw res.error;
        var data = res.data || {};
        if (data.coinsAwarded > 0 && window.usertypoWallet && window.usertypoWallet.refreshAnimated) {
            window.usertypoWallet.refreshAnimated();
        }
        var prog = window.usertypoProgression;
        if ((data.xpGained > 0 || data.leveledUp) && prog && prog.getMine) {
            prog.getMine({ force: true }).then(function (p) {
                if (!data.leveledUp || !window.usertypoLevelUp) return;
                window.usertypoLevelUp.show({
                    levelBefore: data.levelBefore, newLevel: data.newLevel, title: p && p.title, coins: data.levelRewardCoins || 0,
                });
            }).catch(function () { /* ignore */ });
        }
        return data;
    }
    function settleMatch() {
        if (!match || match.claimed) return Promise.resolve(null);
        match.claimed = true;
        var me = match.me, c = match.coins[me] || 0, x = match.xp[me] || 0;
        if (c <= 0 && x <= 0) return Promise.resolve(null);
        return claimRewards({ id: match.runId, coins: c, xp: x, ms: playMs, level: match.bot ? 'bot' : 'duel' }).catch(function (err) {
            console.warn('[type-bomb] rewards', err);
            return { error: true };
        });
    }
    function rewardsHtml(c, x, note) {
        return '<span>' + coinHtml(18) + '+' + c + '</span>' +
            '<span><span class="tb-xp-tag">XP</span>+' + (x || 0) + '</span>' +
            (note ? '<small>' + esc(note) + '</small>' : '');
    }

    // ── Input ──
    function isTypingTarget(t) {
        return !!(t && t.closest && t.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
    }
    function onKey(e) {
        if (!el || isTypingTarget(e.target)) return;
        if (window.usertypoLevelUp && window.usertypoLevelUp.isOpen && window.usertypoLevelUp.isOpen()) return;
        if (el.duo && !el.duo.hidden) {
            if (e.key === 'Escape') { e.preventDefault(); closeDuo(); }
            return;
        }
        if (view === 'intro' || view === 'stats') {
            if (e.key === 'Enter') {
                e.preventDefault();
                if (view === 'stats' && match) again(); else startBotMatch();
            }
            return;
        }
        if (e.key === 'Backspace') {
            e.preventDefault();
            if (state === 'run' && match) backspace(e.ctrlKey || e.altKey || e.metaKey);
            return;
        }
        // Tab starts the word again from the first letter.
        if (e.key === 'Tab') {
            e.preventDefault();
            e.stopPropagation();
            if (state === 'run' && match) backspace(true);
            return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) {
            if (e.key === 'Tab') e.preventDefault();
            return;
        }
        e.preventDefault();
        var k = e.key.toLowerCase();
        if (k < 'a' || k > 'z') return;
        if (state !== 'run' || !match) return;
        clock = performance.now();
        typeLetter(k);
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

    // ── Poses and the scene for this frame ──
    function playerOf(side) { return side === 0 ? match.me : 1 - match.me; }
    // Player index (0/1 in the room) → side on screen (0 = left = me).
    function sideOf(p) { return !match || p < 0 ? -1 : p === match.me ? 0 : 1; }
    function landed(b) { return !b || clock >= b.t0 + b.dur; }
    function poseFor(side) {
        var m = match, p = playerOf(side), b = m.bomb;
        var pose = { lean: Math.sin(clock * 0.004 + side * 1.3) * 0.4, bob: 0, hop: 0 };
        if (state === 'run' && b && b.to === p && landed(b)) {
            pose.lean += Math.sin(clock * 0.03 + side) * 0.5;       // fidgeting with the bomb
            var since = clock - (b.t0 + b.dur);
            if (since < 180) pose.bob = Math.round(s * (1 - since / 180));   // the catch
        }
        if (b && b.from === p && clock - b.t0 < 320) pose.lean -= 1.8 * (1 - (clock - b.t0) / 320);   // the throw
        if (m.boomAt) {
            var t = clock - m.boomAt;
            if (t < 320) pose.lean += 2.5 * (1 - t / 320);           // flinch
            else if (side !== m.boomSide && t < 2400) pose.hop = -Math.round(Math.abs(Math.sin((t - 320) * 0.011)) * s * 3);
        }
        return pose;
    }
    function sceneNow() {
        var m = match, sc = { poses: [poseFor(0), poseFor(1)], hidden: [false, false], bomb: null, shake: null };
        var back = m.throwPerf && clock >= m.throwPerf - COUNT_MS;     // the next round's countdown has begun
        for (var side = 0; side < 2; side++) {
            if (m.burst[side] && back && state === 'count') m.burst[side] = false;
            sc.hidden[side] = m.burst[side];
        }
        var b = m.bomb;
        if (b) {
            var to = heldAt(sideOf(b.to), sc.poses[sideOf(b.to)]);
            if (landed(b)) {
                sc.bomb = { x: to.x, y: to.y, rot: 0, held: true };
            } else {
                var from = b.from < 0 ? middleAt() : heldAt(sideOf(b.from), sc.poses[sideOf(b.from)]);
                var p = clamp((clock - b.t0) / b.dur, 0, 1);
                var at = arcAt(from, to, p);
                sc.bomb = { x: at.x, y: at.y, rot: p * Math.PI * 2 * (sideOf(b.to) === 1 ? 1 : -1), held: false };
            }
            sc.bomb.blink = !!m.blinkAt && clock >= m.blinkAt;
        } else if (state === 'count' && back) {
            var mid = middleAt();
            sc.bomb = { x: mid.x, y: mid.y, rot: 0, ground: true };
        }
        if (clock < shakeUntil) sc.shake = [Math.round((Math.random() - 0.5) * s * 2), Math.round((Math.random() - 0.5) * s * 2)];
        return sc;
    }

    // ── Text on top: names, the countdown, BOOM ──
    function bigText(g, text, y, size, col) {
        g.font = '800 ' + size + 'px ' + fontStack;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillStyle = css(BLACK, 0.35);
        g.fillText(text, cssW / 2 + 3, y + 3);
        g.fillStyle = col;
        g.fillText(text, cssW / 2, y);
    }
    function drawWords() {
        var g = wctx;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, cssW, cssH);
        if (!match) return;
        var m = match, big = Math.round(clamp(cssH / 5, 40, 110));
        g.font = '700 ' + Math.round(wordSize() * 0.5) + 'px ' + fontStack;
        g.textAlign = 'center';
        g.textBaseline = 'bottom';
        var headY = (groundY - CHAR_H * s - Math.max(3, s * 2)) * PX;
        g.fillStyle = T.primaryCss;
        g.fillText('You', centerX(0) * PX, headY);
        g.fillStyle = T.oppCss;
        g.fillText(m.oppName, centerX(1) * PX, headY);
        if (state === 'count' && m.throwPerf) {
            var left = m.throwPerf - clock, n = Math.ceil(left / 1000);
            if (n >= 1 && n <= 3) {
                var frac = 1 - ((left % 1000) + 1000) % 1000 / 1000;
                g.font = '700 ' + Math.round(big * 0.28) + 'px ' + fontStack;
                g.textAlign = 'center';
                g.textBaseline = 'middle';
                g.fillStyle = T.mutedCss;
                g.fillText('Round ' + (m.round + 1) + ' of 3', cssW / 2, cssH * 0.1);
                bigText(g, String(n), cssH * 0.24, Math.round(big * (1.15 - 0.15 * easeOut(Math.min(1, frac * 3)))), T.strongCss);
            }
        }
        if (m.boomAt && clock - m.boomAt < AFTER_BOOM_MS - 200) {
            var t = clock - m.boomAt;
            if (t < 900) {
                var wob = 1 + 0.12 * Math.sin(t * 0.04) * (1 - t / 900);
                bigText(g, 'BOOM!', cssH * 0.22, Math.round(big * wob), 'rgb(255,120,40)');
            } else if (!m.ended) {
                var mine = m.boomSide === 1;
                bigText(g, mine ? 'You take round ' + (m.boomRound + 1) : m.oppName + ' takes round ' + (m.boomRound + 1),
                    cssH * 0.22, Math.round(big * 0.45), mine ? T.primaryCss : T.oppCss);
            }
        }
        if (state === 'over' && m.result && (!m.boomAt || clock - m.boomAt >= 900)) {
            var w = sideOf(m.result.winner);
            bigText(g, w === 0 ? 'You win!' : w === 1 ? m.oppName + ' wins' : 'Draw', cssH * 0.22,
                Math.round(clamp(cssH / 7, 30, 72)), w === 0 ? T.primaryCss : w === 1 ? T.oppCss : T.strongCss);
        }
    }
    function wordSize() { return clamp(Math.round(cssW / 20), 26, 48); }

    // ── Your word: DOM like the home page, under your character, only while you hold the bomb ──
    var CH_BASE = 'char text-slate-500 transition-colors duration-75';
    var CH_OK = 'char transition-colors duration-75 tb-ok';
    var CH_BAD = 'char transition-colors duration-75 tb-bad';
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
    // You can type when you hold the bomb, it has landed and the fuse has not gone off.
    function canType() {
        var m = match;
        return !!m && state === 'run' && !m.ended && !m.pendingBoom && m.holder === m.me && !!m.word && m.sent < 0 &&
            clock >= m.landPerf && landed(m.bomb);
    }
    function renderTyping() {
        var m = match;
        if (!el || !m) return;
        var vis = canType();
        m.wordVis = vis;
        el.mine.hidden = !vis;
        if (!vis) return;
        var word = m.word;
        setChars(el.mineWord, word, m.round + ':' + m.wordIdx + ':' + word);
        var typed = m.typed, kids = el.mineWord.children, i;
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
        caretTo(el.caret, el.mineWord, typed.length);
    }
    function placeWords() {
        if (!el || !match || el.mine.hidden) return;
        var size = wordSize() + 'px', box = el.mine;
        if (box.style.fontSize !== size) { box.style.fontSize = size; renderTyping(); }
        var w = box.offsetWidth, y = (groundY + Math.max(3, s * 2)) * PX;
        var x = clamp(centerX(0) * PX - w / 2, 8, cssW - w - 8);
        box.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)';
    }

    // ── Frame loop ──
    function frame(now) {
        if (!el) { raf = 0; return; }
        raf = requestAnimationFrame(frame);
        var dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
        lastFrame = now;
        clock = now;
        if (view === 'intro') { drawPreview(now); return; }
        if (view !== 'game' || !match) return;
        update(dt);
        if (!match) return;
        drawScene(pctx, sceneNow());
        drawBits(pctx, dt);
        drawWords();
        placeWords();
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
        if (m.local) localTick();
        if (state === 'count' && m.throwPerf) {
            var n = Math.ceil((m.throwPerf - clock) / 1000);
            if (n !== m.lastCount && n >= 0 && n <= 3) { m.lastCount = n; if (n > 0) soundBeep(false); }
            if (clock >= m.throwPerf) {
                // The bomb leaves the middle for the round's first holder.
                state = 'run';
                m.holder = m.first;
                m.bomb = { from: -1, to: m.first, t0: m.throwPerf, dur: FLIGHT_MS };
                if (!m.landPerf || m.landPerf < m.throwPerf) m.landPerf = m.throwPerf + FLIGHT_MS;
                soundThrow();
                setHint(m.waitHint ? m.waitHint + ' · ' + TAB_HINT : TAB_HINT);
                renderHud();
            }
        }
        if (state === 'run') playMs += dt * 1000;
        var b = m.bomb;
        if (b && !b.caught && landed(b)) { b.caught = true; soundCatch(); }
        if (m.pendingBoom && landed(m.bomb)) doBoom();
        if (m.bot) botTick();
        if (canType() !== m.wordVis) renderTyping();
    }

    // ── The intro: the two of them pass the bomb back and forth ──
    var prev = { g: null, w: 0, h: 0, at: 0, from: 0, to: 1 };
    function drawPreview(now) {
        var c = el.prevCanvas;
        if (!c) return;
        var box = el.preview;
        var pw = Math.max(1, box.clientWidth), ph = Math.max(1, box.clientHeight);
        var ps = Math.max(2, Math.round(pw / 300));
        var w = Math.ceil(pw / ps), h = Math.ceil(ph / ps);
        if (w !== prev.w || h !== prev.h) {
            c.width = w; c.height = h;
            c.style.width = w * ps + 'px'; c.style.height = h * ps + 'px';
            prev.g = c.getContext('2d');
            prev.g.imageSmoothingEnabled = false;
            prev.w = w; prev.h = h;
        }
        var saved = [W, H, cx, groundY, s, gapX, bombH];
        W = w; H = h;
        layout(w, h * 1.5);
        groundY = Math.round(h * 0.86);
        if (now - prev.at > 1500) { prev.from = prev.to; prev.to = 1 - prev.to; prev.at = now; }
        var p = clamp((now - prev.at) / FLIGHT_MS, 0, 1);
        var pose = function (side) {
            var po = { lean: Math.sin(now * 0.004 + side * 1.3) * 0.4, bob: 0, hop: 0 };
            if (side === prev.from && now - prev.at < 320) po.lean -= 1.8 * (1 - (now - prev.at) / 320);
            return po;
        };
        var poses = [pose(0), pose(1)];
        var a = heldAt(prev.from, poses[prev.from]), bb = heldAt(prev.to, poses[prev.to]);
        var at = p < 1 ? arcAt(a, bb, p) : bb;
        drawScene(prev.g, {
            poses: poses, hidden: [false, false],
            bomb: { x: at.x, y: at.y, rot: p < 1 ? p * Math.PI * 2 * (prev.to === 1 ? 1 : -1) : 0, held: p >= 1 },
        });
        W = saved[0]; H = saved[1]; cx = saved[2]; groundY = saved[3]; s = saved[4]; gapX = saved[5]; bombH = saved[6];
    }

    // ── HUD ──
    function renderHud() {
        if (!el || !match) return;
        var m = match, me = m.me;
        el.score.innerHTML = '<span class="tb-me">' + m.wins[me] + '</span><span class="tb-vs">vs</span>' +
            '<span class="tb-opp">' + m.wins[1 - me] + '</span>';
        el.sub.textContent = 'Round ' + Math.min(m.round + 1, 3) + ' of 3 · vs ' + m.oppName;
        el.coins.innerHTML = coinHtml(15) + '<span>' + m.coins[me] + '</span>';
        el.xp.innerHTML = '<span class="tb-xp-tag">XP</span><span>' + m.xp[me] + '</span>';
    }

    // ── Typing ──
    function typeLetter(k) {
        var m = match;
        hideCursor();
        if (!canType()) return;
        var word = m.word;
        if (m.typed.length >= word.length + MAX_EXTRA) { soundMiss(k); return; }
        var clean = correctPrefix(m.typed, word) === m.typed.length;
        m.typed += k;
        if (clean && word.charAt(m.typed.length - 1) === k) { correctKeys++; soundKey(k); }
        else { wrongKeys++; soundMiss(k); }
        sendLetters();
        if (match === m) renderTyping();
    }
    // The referee only hears about new correct letters (its count never goes back).
    function sendLetters() {
        var m = match, me = m.me, word = m.word, cp = correctPrefix(m.typed, word);
        var r0 = m.round, w0 = m.wordIdx;
        while (m.prog < cp) {
            m.prog += 1;
            if (m.online) {
                var mm = mp();
                if (mm && mm.bombKey) mm.bombKey(m.roomId, m.round, m.wordIdx, m.prog);
            } else {
                refKey(me, m.prog);
                if (match !== m || m.round !== r0 || m.wordIdx !== w0 || m.holder !== me) return;
            }
        }
        if (m.online && m.typed === word && m.prog === word.length) {
            // Thrown at once on this screen; the server's bomb:pass confirms it.
            m.sent = m.wordIdx;
            noteSpeed();
            m.lastWord = word;
            m.holder = 1 - me;
            m.landPerf = clock + FLIGHT_MS;
            m.bomb = { from: me, to: 1 - me, t0: clock, dur: FLIGHT_MS, mine: true };
            m.word = '';
            m.typed = '';
            soundThrow();
        }
    }
    function backspace(whole) {
        var m = match;
        if (!canType() || !m.typed) return;
        hideCursor();
        m.typed = whole ? '' : m.typed.slice(0, -1);
        soundKey('Backspace');
        renderTyping();
    }
    // Your speed (letters a second from when the bomb landed in your hands), so the bot keeps pace.
    function noteSpeed() {
        var m = match, n = (m.word || '').length, secs = (clock - m.landPerf) / 1000;
        if (n >= 2 && secs > 0.15) m.cps = m.cps * (1 - m.cpsW) + (n / secs) * m.cpsW;
        m.cpsW = Math.max(0.3, m.cpsW * 0.8);
        if (secs > 0 && secs < 120) m.typeMs += secs * 1000;
    }

    // ═════════════════════════ Events (online from the server, offline from the local referee) ═════════════════════════
    function onRound(round, first, startIn, wins) {
        var m = match;
        if (!m || m.ended) return;
        if (m.pendingBoom) doBoom();
        m.round = round;
        m.first = first;
        m.throwPerf = clock + startIn;
        m.holder = -1;
        m.bomb = null;
        m.blinkAt = 0;
        m.word = ''; m.typed = ''; m.prog = 0; m.sent = -1; m.landPerf = 0;
        m.wins = wins.slice();
        m.lastCount = -1;
        state = 'count';
        renderHud();
        renderTyping();
    }
    function onWord(round, wordIdx, word, landIn) {
        var m = match;
        if (!m || round !== m.round || m.ended) return;
        m.word = word;
        m.wordIdx = wordIdx;
        m.typed = '';
        m.prog = 0;
        m.sent = -1;
        m.landPerf = Math.max(m.landPerf, clock + Math.max(0, landIn));
        renderTyping();
    }
    function onPass(round, from, landIn, coins, xp) {
        var m = match;
        if (!m || round !== m.round || m.ended) return;
        m.coins = coins.slice();
        m.xp = xp.slice();
        m.holder = 1 - from;
        var mine = m.bomb && m.bomb.mine && m.bomb.from === from && !m.bomb.ok;
        if (mine) {
            m.bomb.ok = true;
        } else {
            if (from === m.me) noteSpeed();
            m.bomb = { from: from, to: 1 - from, t0: clock, dur: Math.max(120, landIn) };
            m.landPerf = clock + Math.max(0, landIn);
            soundThrow();
        }
        if (from === m.me) {
            m.passed += 1;
            m.word = ''; m.typed = ''; m.prog = 0; m.sent = -1;
        }
        renderHud();
        renderTyping();
    }
    function onBlink(round) {
        var m = match;
        if (m && round === m.round && !m.blinkAt) m.blinkAt = clock;
    }
    function onBoom(round, loser, wins, coins, xp) {
        var m = match;
        if (!m || round !== m.round) return;
        m.wins = wins.slice();
        m.coins = coins.slice();
        m.xp = xp.slice();
        m.pendingBoom = { loser: loser, round: round };
        if (landed(m.bomb)) doBoom();
    }
    // The bomb goes off in the holder's hands; they burst with it.
    function doBoom() {
        var m = match, pb = m.pendingBoom;
        if (!pb) return;
        m.pendingBoom = null;
        var side = sideOf(pb.loser), pose = poseFor(side), at = heldAt(side, pose);
        blastAt(at.x, at.y);
        burstChar(side, pose, at.x, at.y);
        soundBoom();
        m.boomAt = clock;
        m.boomSide = side;
        m.boomRound = pb.round;
        m.burst[side] = true;
        m.bomb = null;
        m.holder = -1;
        m.word = ''; m.typed = ''; m.sent = -1;
        if (state !== 'over') state = 'boom';
        renderTyping();
        renderHud();
    }
    function onReject(a) {
        // [round, wordIdx, prog, reason]
        var m = match;
        if (!m || a[0] !== m.round || a[1] !== m.wordIdx) return;
        if (a[3] !== 'seq' && a[3] !== 'early') return;
        if (m.bomb && m.bomb.mine && !m.bomb.ok) {
            // The throw didn't count: the bomb is still yours.
            m.holder = m.me;
            m.bomb = { from: -1, to: m.me, t0: clock - 1, dur: 1, caught: true };
            m.word = m.lastWord || m.word;
            m.typed = m.word;
        }
        m.prog = a[2];
        m.sent = -1;
        later(function () { if (match === m && m.holder === m.me) { sendLetters(); renderTyping(); } }, a[3] === 'early' ? 120 : 0);
    }

    // ═════════════════════════ Matches ═════════════════════════
    function enterMatch(cfg) {
        clearTimeout(overTimer);
        if (match) leaveMatch(true);
        match = {
            online: !!cfg.online, roomId: cfg.roomId || '', oppName: cfg.oppName || 'Rival', oppUserId: '', me: 0,
            round: 0, first: -1, holder: -1, throwPerf: 0, landPerf: 0, word: '', wordIdx: -1, typed: '', prog: 0, sent: -1,
            lastWord: '', wins: [0, 0], xp: [0, 0], coins: [0, 0], passed: 0, bomb: null, blinkAt: 0, pendingBoom: null,
            boomAt: 0, boomSide: -1, boomRound: 0, burst: [false, false], bot: null, local: null,
            runId: uuid(), claimed: false, ended: false, result: null, lastCount: -1, rematch: null, wordVis: false,
            cps: loadWpm() * 5 / 60, cpsW: 0.6, typeMs: 0,
        };
        correctKeys = 0; wrongKeys = 0; playMs = 0;
        sparks = []; rings = []; confetti = [];
        readTheme();
        state = 'count';
        show('game');
        setHint('');
        renderHud();
        renderTyping();
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    }
    // A bot match. It doesn't stop a search for a real rival: when one is found,
    // the bot match ends (its rewards are kept) and the real one starts.
    function startBotMatch() {
        closeDuo();
        loadWords().then(function () {
            if (!el) return;
            var bot = {
                name: BOT_NAMES[(Math.random() * BOT_NAMES.length) | 0],
                base: 0.88 + Math.random() * 0.26,  // this match: a bit slower or faster than you
                err: 0.02 + Math.random() * 0.03,
                nextAt: 0,
            };
            enterMatch({ online: false, oppName: bot.name });
            match.bot = bot;
            match.local = { round: 0, first: -1, holder: -1, wins: [0, 0], word: '', wordIdx: -1, typedBy: [false, false], prog: 0 };
            localRound(0, performance.now() + COUNT_MS);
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
        clearWaiting(true);
        enterMatch({ online: true, roomId: info.roomId, oppName: (info.opponent && info.opponent.name) || 'Rival' });
        state = 'idle';
        setHint('Joining the match…');
        var roomId = info.roomId;
        m.shooterRequest('shooter:join', { roomId: roomId }, 15000).then(function (res) {
            if (!el || !match || match.roomId !== roomId) return;
            var room = res.room || {}, cur = match;
            cur.me = res.you === 1 ? 1 : 0;
            var rival = room.players && room.players[1 - cur.me];
            if (rival && rival.name) cur.oppName = rival.name;
            if (rival && rival.userId) cur.oppUserId = rival.userId;
            if (room.xp) cur.xp = room.xp.slice();
            if (room.coins) cur.coins = room.coins.slice();
            if (room.wins) cur.wins = room.wins.slice();
            if (room.state === 'running' && !room.boomed && !(cur.throwPerf && cur.round === room.round)) {
                onRound(room.round, room.first, room.startIn, room.wins || [0, 0]);
                if (room.startIn <= 0) {
                    // Joined mid-round: the bomb is already with someone.
                    state = 'run';
                    cur.holder = room.holder;
                    cur.bomb = { from: -1, to: room.holder, t0: clock - 1, dur: 1, caught: true };
                    cur.landPerf = clock + Math.max(0, room.landIn);
                    if (room.word) {
                        onWord(room.round, room.wordIdx, room.word, room.landIn);
                        cur.prog = room.prog || 0;
                        cur.typed = room.word.slice(0, cur.prog);
                    }
                    setHint(TAB_HINT);
                }
            } else if (room.state === 'waiting') {
                setHint('Waiting for ' + cur.oppName + '…');
            }
            if (state === 'count') setHint('');
            renderHud();
            renderTyping();
        }).catch(function (err) {
            toast((err && err.message) || 'Could not join the match', true);
            leaveMatch(true);
            state = 'idle';
            if (el) show('intro');
        });
    }
    function onReady(info) {
        if (!info || !info.roomId || info.game !== 'bomb') return;
        if (match && match.roomId === info.roomId) return;
        if (match && match.rematch) match.rematch.done = true;
        window.__usertypoShooterMatch = null;
        joinOnline(info);
    }

    // ── The referee for bot matches (the server's bomb.ts) ──
    function localRound(round, throwPerf) {
        var m = match, L = m.local;
        L.round = round;
        L.first = round === 0 ? (Math.random() < 0.5 ? 0 : 1) : 1 - L.first;
        L.holder = L.first;
        L.throwAt = throwPerf;
        L.landAt = throwPerf + FLIGHT_MS;
        L.fuseAt = throwPerf + FUSE_MIN + Math.random() * (FUSE_MAX - FUSE_MIN);
        L.word = pickWord(0, L.word);
        L.wordIdx += 1;
        L.typedBy = [false, false];
        L.prog = 0;
        L.dealt = false;
        L.blinked = false;
        L.boomed = false;
        onRound(round, L.first, throwPerf - performance.now(), L.wins);
    }
    function localTick() {
        var m = match, L = m.local;
        if (!L || m.ended || L.boomed) return;
        if (!L.dealt && clock >= L.throwAt) { L.dealt = true; localDeal(); }
        if (!L.blinked && clock >= L.fuseAt - BLINK_MS) { L.blinked = true; onBlink(L.round); }
        if (clock >= L.fuseAt && clock >= L.landAt) localBoom();
    }
    // The word goes to whoever the bomb is flying to.
    function localDeal() {
        var m = match, L = m.local;
        if (L.holder === m.me) onWord(L.round, L.wordIdx, L.word, L.landAt - clock);
        else if (m.bot) m.bot.nextAt = L.landAt + botDelay(m.bot);
    }
    function refKey(p, count) {
        var m = match, L = m && m.local;
        if (!L || m.ended || L.boomed || p !== L.holder || clock < L.landAt) return;
        if (count !== L.prog + 1 || count > L.word.length) return;
        L.prog = count;
        m.xp[p] += 1;
        if (count < L.word.length) { renderHud(); return; }
        m.coins[p] += WORD_COINS;
        L.typedBy[p] = true;
        L.holder = 1 - p;
        L.prog = 0;
        L.landAt = clock + FLIGHT_MS;
        if (L.typedBy[0] && L.typedBy[1]) {
            L.word = pickWord(clock - L.throwAt, L.word);
            L.wordIdx += 1;
            L.typedBy = [false, false];
        }
        onPass(L.round, p, FLIGHT_MS, m.coins, m.xp);
        localDeal();
    }
    function localBoom() {
        var m = match, L = m.local;
        L.boomed = true;
        var loser = L.holder;
        L.wins[1 - loser] += 1;
        onBoom(L.round, loser, L.wins, m.coins, m.xp);
        if (L.wins[1 - loser] >= ROUNDS_TO_WIN) { finishLocal(1 - loser, 'boom'); return; }
        localRound(L.round + 1, clock + AFTER_BOOM_MS + COUNT_MS);
    }
    function finishLocal(winner, reason) {
        var m = match;
        if (!m || m.ended) return;
        if (winner >= 0) m.coins[winner] += WIN_COINS;
        endMatch({ winner: winner, reason: reason, coins: m.coins.slice(), xp: m.xp.slice(), wins: m.local.wins.slice() });
    }

    // ── The bot: keeps pace with your speed in this match, a little faster or
    // slower (set per match), and tries harder when it is behind on rounds ──
    function botDelay(b) {
        var m = match, you = clamp(m.cps, 1.2, 16);
        var k = clamp(b.base * (1 + 0.06 * (m.wins[m.me] - m.wins[1 - m.me])), 0.7, 1.45);
        return 1000 / (you * k) * (0.7 + Math.random() * 0.6);
    }
    function botTick() {
        var m = match, b = m.bot, L = m.local;
        if (!b || !L || m.ended || L.boomed) return;
        var p = 1 - m.me;
        if (L.holder !== p || clock < L.landAt || clock < b.nextAt) return;
        if (Math.random() < b.err) { b.nextAt = clock + botDelay(b) * 1.6; return; }   // a slip and the fix
        b.nextAt = clock + botDelay(b);
        refKey(p, L.prog + 1);
    }

    function endMatch(res) {
        var m = match;
        if (!m || m.ended) return;
        m.ended = true;
        m.result = res;
        if (res.coins) m.coins = res.coins.slice();
        if (res.xp) m.xp = res.xp.slice();
        if (res.wins) m.wins = res.wins.slice();
        m.rematch = { me: false, opp: false, off: !m.online ? false : !m.oppUserId, done: false };
        if (state !== 'boom' || !m.pendingBoom) state = 'over';
        setHint('');
        renderHud();
        renderTyping();
        showCursor();
        clearTimeout(overTimer);
        var settle = function () {
            if (match !== m) return;
            if (m.pendingBoom) { overTimer = later(settle, 150); return; }
            state = 'over';
            var won = sideOf(res.winner) === 0;
            var since = m.boomAt ? performance.now() - m.boomAt : 1e9;
            later(function () { if (match === m) { soundWin(won); if (won) emitConfetti(); } }, Math.max(0, 900 - since));
            overTimer = later(showMatchStats, Math.max(1600, 3000 - since));
        };
        settle();
    }
    function showMatchStats() {
        if (!el || !match || view !== 'game') return;
        var m = match, me = m.me, r = m.result || {};
        var won = r.winner === me, draw = !(r.winner >= 0);
        // WPM counts only the time you held the bomb (from when it landed to when you threw it).
        var mins = Math.max(m.typeMs / 1000, 1) / 60;
        var wpm = Math.round(correctKeys / 5 / mins);
        saveWpm(wpm, m.typeMs * 3);
        var attempts = correctKeys + wrongKeys;
        var acc = attempts ? Math.round(correctKeys / attempts * 1000) / 10 : 0;
        var secs = Math.round(playMs / 1000);
        var time = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
        var why = r.reason === 'left' ? (won ? m.oppName + ' left the match' : 'You left the match')
            : r.reason === 'no_show' ? 'The match did not start'
            : won ? 'It blew up in ' + m.oppName + '’s hands' : 'It blew up in your hands';
        var stat = function (v, label) { return '<div class="tb-stat"><b>' + esc(v) + '</b><span>' + label + '</span></div>'; };
        var earned = m.coins[me], earnedXp = m.xp[me];
        el.stats.innerHTML =
            '<div class="tb-stats-kicker' + (won ? ' is-win' : draw ? ' is-draw' : '') + '">' +
                (won ? 'You win' : draw ? 'Draw' : 'You lose') + '</div>' +
            '<div class="tb-stats-sub">' + esc(why) + '</div>' +
            '<div class="tb-vsline">' +
                '<div><b>' + m.wins[me] + '</b><span>You</span></div><i>vs</i>' +
                '<div class="is-opp"><b>' + m.wins[1 - me] + '</b><span>' + esc(m.oppName) + '</span></div>' +
            '</div>' +
            '<div class="tb-stats-rewards" id="tb-rewards">' + rewardsHtml(earned, earnedXp, 'Saving…') + '</div>' +
            '<div class="tb-stats-row">' +
                stat(wpm, 'WPM') + stat(acc + '%', 'Accuracy') + stat(time, 'Time') +
                stat(m.passed, 'Words passed') + stat(wrongKeys, 'Mistakes') +
            '</div>' +
            '<div class="tb-stats-actions">' +
                '<button type="button" class="tb-btn is-primary" data-act="again" id="tb-rematch">Rematch <kbd>Enter</kbd></button>' +
                (m.online ? '<button type="button" class="tb-btn" data-act="new">New match</button>' : '') +
                '<button type="button" class="tb-btn" data-act="menu">Back</button>' +
            '</div>' +
            (m.online ? '<div class="tb-rematch-note" id="tb-rematch-note" aria-live="polite"></div>' : '');
        state = 'idle';
        show('stats');
        renderRematch();
        settleMatch().then(function (res) {
            var box = el && el.stats.querySelector('#tb-rewards');
            if (!box) return;
            if (!res) box.innerHTML = rewardsHtml(earned, earnedXp, '');
            else if (res.guest) box.innerHTML = rewardsHtml(earned, earnedXp, 'Sign in to keep your coins and XP');
            else if (res.error || res.skipped) box.innerHTML = rewardsHtml(earned, earnedXp, 'Could not save rewards');
            else box.innerHTML = rewardsHtml(res.coinsAwarded || 0, res.xpGained || 0, '');
        });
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
    }

    // Rematch: at once against the bot; online, once both players press it.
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
        m.shooterRequest('shooter:rematch', { withUserId: match.oppUserId, game: 'bomb' }).catch(function (err) {
            console.warn('[type-bomb] rematch', err);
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
        var btn = el.stats.querySelector('#tb-rematch'), box = el.stats.querySelector('#tb-rematch-note');
        var r = match.rematch;
        if (!btn || !box || !r || !match.online) return;
        var name = esc(match.oppName);
        btn.disabled = r.off || r.me;
        btn.innerHTML = r.me && !r.off ? 'Waiting for ' + name + '…' : 'Rematch <kbd>Enter</kbd>';
        box.className = 'tb-rematch-note' + (r.opp && !r.me && !r.off ? ' is-ask' : '');
        box.textContent = note || (r.off ? match.oppName + ' left · no rematch'
            : r.opp && !r.me ? match.oppName + ' wants a rematch'
            : r.me ? 'The rematch starts when ' + match.oppName + ' presses it too' : '');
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
        return list.filter(function (l) { return l.game === 'bomb'; });
    }
    function renderOpen(note) {
        if (!el) return;
        var mine = myUserId();
        if (note) { el.open.innerHTML = '<p class="tb-empty">' + esc(note) + '</p>'; return; }
        var rows = openList.map(function (l) {
            var own = mine && l.userId === mine;
            return '<div class="tb-row"><span class="tb-row-name">' + esc(l.name || 'Player') + '</span>' +
                (own ? '<small>Yours</small>'
                    : '<button type="button" class="tb-btn is-sm" data-act="join" data-id="' + esc(l.id) + '">Join</button>') +
                '</div>';
        });
        el.open.innerHTML = rows.length ? rows.join('') : '<p class="tb-empty">No open matches. Find a random player to open one.</p>';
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
            console.warn('[type-bomb] matches', err);
        });
    }
    function loadFriends() {
        var box = el.friends;
        if (!isSignedIn() || !window.usertypoFriends) {
            box.innerHTML = '<p class="tb-empty">Sign in to invite friends.</p>';
            return;
        }
        box.innerHTML = '<p class="tb-empty">Loading…</p>';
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
                box.innerHTML = '<p class="tb-empty">No friends online right now.</p>';
                return;
            }
            box.innerHTML = list.map(function (f) {
                var name = f.username || 'Friend';
                return '<div class="tb-row"><span class="tb-dot' + (f._presence === 'away' ? ' is-away' : '') + '" title="' +
                    (f._presence === 'away' ? 'Away' : 'Online') + '"></span><span class="tb-row-name">' + esc(name) + '</span>' +
                    '<button type="button" class="tb-btn is-sm" data-act="invite" data-id="' + esc(f.user_id) + '" data-name="' + esc(name) + '">Invite</button></div>';
            }).join('');
        }).catch(function () {
            if (el) box.innerHTML = '<p class="tb-empty">Could not load your friends.</p>';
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
        m.shooterRequest('shooter:host', { game: 'bomb' }).then(function (res) {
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
        m.shooterRequest('shooter:invite', { toUserId: id, game: 'bomb' }).then(function (res) {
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
                id: 'tb-wait',
                title: w.kind === 'invite' ? 'Waiting for ' + w.name + '…' : 'Finding a Type Bomb rival…',
                body: 'You play the bot while you wait.',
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
        if (n && n.resolvePending) n.resolvePending('tb-wait');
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
            styleEl.id = 'tb-style';
            styleEl.textContent = CSS;
            document.head.appendChild(styleEl);
        }
        root.classList.add('tb-page');
        root.innerHTML = MARKUP;
        var q = function (id) { return root.querySelector('#' + id); };
        el = {
            root: root,
            intro: q('tb-intro'), botBtn: q('tb-bot'), duoBtn: q('tb-duo'), preview: q('tb-preview'), prevCanvas: q('tb-prev-canvas'),
            duo: q('tb-duo-wrap'), open: q('tb-open'), friends: q('tb-friends'),
            game: q('tb-game'), stats: q('tb-stats'),
            field: q('tb-field'), pixels: q('tb-pixels'), words: q('tb-words'), hint: q('tb-hint'),
            hudMid: q('tb-hud-mid'), hudRight: q('tb-hud-right'),
            score: q('tb-score'), sub: q('tb-sub'), coins: q('tb-coins'), xp: q('tb-xp'),
            back: q('tb-back'), backLabel: q('tb-back-label'),
            mine: q('tb-mine'), mineWord: q('tb-mine-word'), caret: q('caret'),
        };
        pctx = el.pixels.getContext('2d');
        wctx = el.words.getContext('2d');
        fontStack = getComputedStyle(el.score).fontFamily || 'monospace';
        readTheme();
        abort = new AbortController();
        var signal = abort.signal;

        el.botBtn.addEventListener('click', startBotMatch, { signal: signal });
        el.duoBtn.addEventListener('click', openDuo, { signal: signal });
        el.duo.addEventListener('click', onDuoClick, { signal: signal });
        el.stats.addEventListener('click', function (e) {
            var btn = e.target.closest('[data-act]');
            if (!btn) return;
            if (btn.dataset.act === 'again') again();
            else if (btn.dataset.act === 'new') newMatch();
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
        var live = function (fn) {
            return function (d) { if (match && match.online && Array.isArray(d)) fn(d); };
        };
        onMp('shooter-ready', onReady);
        onMp('bomb-round', live(function (a) { onRound(a[0], a[1], Number(a[2]) || 0, [a[3], a[4]]); setHint(''); }));
        onMp('bomb-word', live(function (a) { onWord(a[0], a[1], String(a[2] || ''), Number(a[3]) || 0); }));
        onMp('bomb-prog', live(function (a) { if (match.round === a[0]) { match.xp[match.me] = a[3]; renderHud(); } }));
        onMp('bomb-pass', live(function (a) { onPass(a[0], a[2], Number(a[3]) || 0, [a[4], a[5]], [a[6], a[7]]); }));
        onMp('bomb-blink', live(function (a) { onBlink(a[0]); }));
        onMp('bomb-boom', live(function (a) { onBoom(a[0], a[1], [a[2], a[3]], [a[4], a[5]], [a[6], a[7]]); }));
        onMp('bomb-reject', live(onReject));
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
            toast('Your Type Bomb invite expired');
        });
        onMp('shooter-listings', function (d) {
            openList = ownGame(Array.isArray(d) ? d : []);
            if (!el.duo.hidden) renderOpen();
        });
        window.addEventListener('keydown', onKey, { signal: signal, capture: true });
        if (window.ResizeObserver) {
            resizeObs = new ResizeObserver(function () { if (view === 'game') resize(); });
            resizeObs.observe(el.field);
        } else {
            window.addEventListener('resize', function () { if (view === 'game') resize(); }, { signal: signal });
        }

        loadWords();
        state = 'idle';
        show('intro');
        if (window.usertypoPageScrollbar) window.usertypoPageScrollbar.enable();

        // Sent here from elsewhere on the site when a match was found.
        var roomParam = new URLSearchParams(window.location.search).get('match');
        if (roomParam) {
            var info = window.__usertypoShooterMatch && window.__usertypoShooterMatch.roomId === roomParam
                ? window.__usertypoShooterMatch : { roomId: roomParam, game: 'bomb' };
            window.__usertypoShooterMatch = null;
            try { history.replaceState(history.state, '', window.location.pathname); } catch (e) { /* ignore */ }
            joinOnline(info);
        }
    }

    function unmount() {
        if (!el) return;
        if (match) leaveMatch();
        stopLoop();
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
        pctx = wctx = null;
        prev = { g: null, w: 0, h: 0, at: 0, from: 0, to: 1 };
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
        if (window.usertypoTypeBomb === api) delete window.usertypoTypeBomb;
    }

    // Read-only snapshot for debugging from the console.
    function peek() {
        var m = match;
        return {
            view: view, state: state, waiting: waiting,
            match: m ? {
                online: m.online, me: m.me, opp: m.oppName, round: m.round, first: m.first, holder: m.holder,
                word: canType() ? m.word : '', typed: m.typed, wins: m.wins.slice(), xp: m.xp.slice(), coins: m.coins.slice(),
                passed: m.passed, blink: !!m.blinkAt, result: m.result, rematch: m.rematch,
                fuseIn: m.local && !m.local.boomed ? Math.round(m.local.fuseAt - performance.now()) : null,
                localWord: m.local ? m.local.word : null, botBase: m.bot ? Math.round(m.bot.base * 100) / 100 : null,
                cps: Math.round(m.cps * 10) / 10,
            } : null,
        };
    }

    var api = { mount: mount, unmount: unmount, destroy: destroy, peek: peek, isMounted: function () { return !!el; } };
    window.usertypoTypeBomb = api;
})();
