/**
 * Tug of Type: a 2-player tug of war, against a bot or a real player.
 *
 * Two pixel characters stand on a stone platform and hold a rope; you are
 * always on the left. The same word shows under both of them. Whoever types it
 * first pulls the rope one space their way: the whole rope (and both
 * characters) slides one space toward the winner. The ground is marked in 12
 * spaces, 6 per side; the rival is pulled to the middle line after 6 net pulls,
 * falls over and loses. Each next word shows half a second after the last one
 * was won (NEXT_MS; the server refuses letters for it until then). After 3 minutes the side the rope is on wins (the middle is a
 * draw). While a word is being typed the rope already creeps toward whoever
 * is ahead on it, a small step per letter.
 *
 * Typing works like the home page: the word is real DOM with `.char` spans,
 * `#caret` (styled by settings.js from your caret style and smoothness) and the
 * rival's ghost caret `#bot-caret`, as on the duel page. A wrong letter shows
 * red and must be backspaced. Key sounds are the site's own
 * (playKeystrokeSound / playErrorSound). The mouse pointer hides while you
 * type (usertypoTypingCursor) and the page gets the edge scrollbar
 * (usertypoPageScrollbar).
 *
 * Online matches use the multiplayer worker (workers/multiplayer/src/tug.ts):
 * the same lobby as Type Shooter (listings, invites, rematch with game 'tug'),
 * and every letter goes to the match as tug:key [roomId, wordIndex, count].
 * The server referees; tug:pull says who won a word and where the rope is.
 * Against the bot the same rules run here (refKey).
 *
 * Rewards: 1 XP per correct letter, 2 coins per word you win and 20 for
 * winning the match (claim_minigame_rewards, game 'tug-of-type').
 *
 * Loading: the router loads this file only on /minigames/tug-of-type. It
 * brings its own CSS and markup; destroy() removes all of it, the global and
 * the <script> tag, so nothing stays loaded after you leave.
 *
 * Rendering: the scene is drawn on a low-resolution canvas scaled up with
 * crisp pixels; words go on a full-resolution canvas on top. One rAF loop.
 */
(function () {
    'use strict';

    if (window.usertypoTugOfType) return;

    var GAME_ID = 'tug-of-type';
    var SCRIPT_MATCH = 'tug-of-type/game.js';
    var STORE_KEY = 'usertypo_mg_tug_of_type';
    var SPACES = 6;                 // spaces per side
    var NEXT_MS = 500;              // the pause before the next word shows
    var FALL_MS = 650;              // the loser topples over the line
    var TAB_HINT = 'Tab · start the word again';
    var CAP_MS = 3 * 60000;
    var COUNT_MS = 3200;            // the 3-2-1 before the pull starts
    var WORD_COINS = 2;
    var WIN_COINS = 20;
    var SLIDE_MS = 380;             // the rope sliding one space
    var OPP_RGB = [255, 138, 61];
    var FLAG_RGB = [232, 52, 64];
    var BOT_NAMES = ['TypeBot', 'KeyClaw', 'NeonType', 'SwiftKeys', 'PixelPace', 'RopeRex'];
    var FALLBACK_WORDS = ['rope', 'pull', 'grip', 'team', 'hand', 'fast', 'word', 'type', 'strong', 'heave',
        'flag', 'line', 'win', 'side', 'tug', 'steady', 'power', 'step', 'drag', 'heavy'];

    // The character, facing right (toward the middle). 14 x 19 cells.
    // H hair, S skin, E eye, B shirt, D sleeve, P trousers, K shoes.
    var BODY = [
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
        '....PPPPPP....',
    ];
    // Legs, three steps of a pull (the feet dig in and shuffle back).
    var LEGS = [
        ['....PPPPPP....', '...PP....PP...', '...PP.....PP..', '..PP......PP..', '.KKK.....KKK..'],
        ['....PPPPPP....', '...PP...PP....', '..PP.....PP...', '..PP.....PP...', 'KKK.....KKK...'],
        ['....PPPPPP....', '....PP..PP....', '...PP...PP....', '...PP....PP...', '.KKK....KKK...'],
    ];
    var CHAR_W = 14;
    var CHAR_H = BODY.length + LEGS[0].length - 1;   // a leg frame's first row repeats the body's last
    var HAND_ROW = 9;                                // the rope runs through the hands (rows 8-9)
    var HAND_COL = 13;

    var CSS = `
.tt-page {
    position: relative; flex: 1 0 auto; display: flex; flex-direction: column;
    width: 100%; max-width: 96rem; margin: 0 auto; padding: 1rem 3rem 1.5rem; user-select: none;
}
.tt-top { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 1rem; padding: 0.2rem 0 0.8rem; }
.tt-title { display: flex; flex-direction: column; gap: 0.15rem; }
.tt-back { display: inline-flex; align-items: center; gap: 0.25rem; font-size: 0.72rem; font-weight: 600;
    color: var(--theme-text-muted, #94a3b8); transition: color 0.2s ease; }
.tt-back:hover, .tt-back:focus-visible { color: var(--theme-primary, #fff); outline: none; }
.tt-back .material-symbols-outlined { font-size: 0.95rem; }
.tt-title h1 { margin: 0; font-size: 1.3rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.tt-hud-mid { text-align: center; }
.tt-score { font-size: 2.1rem; font-weight: 800; line-height: 1; font-variant-numeric: tabular-nums; }
.tt-score .tt-me { color: var(--theme-primary, #fff); }
.tt-score .tt-vs { margin: 0 0.5rem; font-size: 0.8rem; font-weight: 700; color: var(--theme-text-muted, #94a3b8); vertical-align: middle; }
.tt-score .tt-opp { color: rgb(255, 138, 61); }
.tt-sub { margin-top: 0.3rem; font-size: 0.62rem; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase;
    color: var(--theme-text-muted, #94a3b8); }
.tt-hud-right { display: flex; align-items: center; justify-content: flex-end; gap: 1rem; }
.tt-hud-right[hidden], .tt-hud-mid[hidden] { visibility: hidden; }
.tt-coins, .tt-xp { display: inline-flex; align-items: center; gap: 0.3rem; font-size: 0.85rem; font-weight: 700;
    color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums; }
.tt-xp-tag { font-size: 0.62rem; font-weight: 800; letter-spacing: 0.06em; color: var(--theme-primary, #fff); }
.tt-view { flex: 1 0 auto; display: flex; flex-direction: column; }
.tt-view[hidden] { display: none !important; }
#tt-game { flex: 0 0 auto; height: clamp(22rem, calc(100svh - 14rem), 40rem); }
.tt-field { position: relative; flex: 1; min-height: 14rem; overflow: hidden; }
.tt-field canvas { position: absolute; left: 0; top: 0; }
.tt-pixels { image-rendering: pixelated; image-rendering: crisp-edges; }
.tt-type { position: absolute; left: 0; top: 0; pointer-events: none; white-space: nowrap; will-change: transform; }
.tt-type[hidden] { display: none; }
.tt-tc { position: relative; }
.tt-type .word { display: inline-block; line-height: 1.2; }
.tt-type .char.tt-ok { color: var(--theme-primary, #fff) !important; filter: drop-shadow(0 0 5px rgba(var(--theme-primary-rgb, 0, 208, 255), 0.4)); }
.tt-type .char.tt-bad { color: var(--theme-error, #ff5050) !important; filter: drop-shadow(0 0 7px rgba(255, 80, 80, 0.75)); }
.tt-type .char.tt-opp-on { color: rgb(255, 138, 61) !important; }
.tt-type #caret, .tt-type #bot-caret { position: absolute; left: 0; top: 0; height: 1.2em; pointer-events: none; }
.tt-hint { flex-shrink: 0; height: 1.1rem; line-height: 1.1rem; margin: 0.6rem 0 0; overflow: hidden; white-space: nowrap;
    font-size: 0.75rem; color: var(--theme-text-muted, #94a3b8); text-align: center; }
.tt-hint.is-alert { color: var(--theme-error, #ff4444); font-weight: 700; }
.tt-intro { align-items: center; gap: 1.5rem; padding: 0.4rem 0 1rem; text-align: center; }
.tt-intro h2 { margin: 0; font-size: 1.9rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.tt-preview { width: min(46rem, 100%); height: 11rem; position: relative; }
.tt-preview canvas { position: absolute; left: 0; top: 0; image-rendering: pixelated; image-rendering: crisp-edges; }
.tt-guide { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.4rem 3rem; width: min(62rem, 100%); text-align: left; }
.tt-guide h4 { margin: 0 0 0.7rem; font-size: 0.7rem; font-weight: 800; letter-spacing: 0.12em; text-transform: uppercase;
    color: var(--theme-text-muted, #94a3b8); }
.tt-rules { display: grid; gap: 0.55rem; margin: 0; padding: 0; list-style: none; font-size: 0.98rem; line-height: 1.4;
    color: var(--theme-text, #cbd5e1); }
.tt-rules li { display: flex; align-items: flex-start; gap: 0.9rem; }
.tt-rules li::before { content: ''; flex-shrink: 0; width: 0.35rem; height: 0.35rem; margin: 0.55rem 0.25rem 0;
    border-radius: 9999px; background: var(--theme-primary, #fff); }
.tt-rules b { color: var(--theme-fg-strong, #fff); }
.tt-keys { display: grid; grid-template-columns: auto 1fr; gap: 0.5rem 0.9rem; align-items: center; font-size: 0.95rem;
    color: var(--theme-text, #cbd5e1); }
.tt-keys kbd { justify-self: start; min-width: 1.9rem; padding: 0.15rem 0.55rem; text-align: center; font: inherit; font-size: 0.8rem;
    font-weight: 700; color: var(--theme-fg-strong, #fff); border-radius: 0.45rem;
    background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.05); border: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.22); }
@media (max-width: 860px) { .tt-guide { grid-template-columns: minmax(0, 1fr); } }
.tt-modes { display: flex; justify-content: center; gap: 3.4rem; margin: 0.2rem 0 0.6rem; }
.tt-mode { display: flex; flex-direction: column; align-items: center; gap: 0.65rem; padding: 0; border: 0; background: none;
    font: inherit; color: inherit; cursor: pointer; outline: none; }
.tt-mode-btn { width: 4.75rem; height: 4.75rem; display: inline-flex; align-items: center; justify-content: center;
    border-radius: 9999px !important; color: #7c8591; transform: scale(1); transform-origin: center;
    transition: transform 0.26s ease, color 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease; }
.tt-mode-btn .material-symbols-outlined { font-size: 2.3rem; line-height: 1; }
.tt-page .tt-mode .tt-mode-btn.glass-panel { border-radius: 9999px !important; }
.tt-mode-label { font-size: 0.92rem; font-weight: 600; letter-spacing: 0.05em; color: #7c8591; transform: scale(1);
    font-family: ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace; transition: transform 0.26s ease, color 0.2s ease; }
.tt-mode:hover .tt-mode-btn, .tt-mode:focus-visible .tt-mode-btn { transform: scale(1.12); color: var(--theme-primary, #fff);
    border-color: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.35) !important;
    box-shadow: 0 0 14px rgba(var(--theme-primary-rgb, 255, 255, 255), 0.25) !important; }
.tt-mode:hover .tt-mode-label, .tt-mode:focus-visible .tt-mode-label { color: var(--theme-primary, #fff); transform: scale(1.12); }
.tt-box-wrap { position: absolute; inset: 0; z-index: 30; display: flex; align-items: flex-start; justify-content: center; padding: 4rem 1rem 1rem; }
.tt-box-wrap[hidden] { display: none !important; }
@keyframes ttFade { from { opacity: 0; } to { opacity: 1; } }
.tt-box { width: min(31rem, 100%); padding: 1.3rem 1.4rem 1.4rem; text-align: left;
    border-radius: var(--theme-box-radius, 1.375rem); background: var(--theme-menu-bg, rgba(34, 34, 34, 0.95));
    backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
    border: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.16); box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
    animation: ttFade 0.22s ease both; }
.tt-box-head { display: flex; align-items: center; justify-content: space-between; gap: 1rem; }
.tt-box-head h3 { margin: 0; font-size: 1.15rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.tt-box-sub { margin: 0.35rem 0 0; font-size: 0.78rem; line-height: 1.45; color: var(--theme-text-muted, #94a3b8); }
.tt-x { display: inline-flex; padding: 0.25rem; border: 0; border-radius: 9999px; background: none; cursor: pointer;
    color: var(--theme-text-muted, #94a3b8); }
.tt-x:hover, .tt-x:focus-visible { outline: none; color: var(--theme-primary, #fff); }
.tt-sec { margin-top: 1.15rem; }
.tt-sec-title { margin-bottom: 0.5rem; font-size: 0.62rem; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase;
    color: var(--theme-text-muted, #94a3b8); }
.tt-acts { display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem; }
.tt-acts .tt-btn { padding: 0.65rem 1rem; }
.tt-list { display: grid; gap: 0.3rem; }
.tt-row { display: flex; align-items: center; gap: 0.7rem; padding: 0.45rem 0.55rem 0.45rem 0.75rem; border-radius: 0.85rem;
    background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.035); }
.tt-row-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.85rem; font-weight: 600;
    color: var(--theme-fg-strong, #fff); }
.tt-row small { font-size: 0.68rem; color: var(--theme-text-muted, #94a3b8); }
.tt-dot { width: 0.5rem; height: 0.5rem; flex-shrink: 0; border-radius: 9999px; background: #22c55e; }
.tt-dot.is-away { background: #f59e0b; }
.tt-empty { padding: 0.3rem 0.2rem; font-size: 0.75rem; font-style: italic; color: var(--theme-text-muted, #94a3b8); }
.tt-btn { display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; padding: 0.5rem 1.1rem;
    border-radius: 9999px; font-size: 0.8rem; font-weight: 700; cursor: pointer; white-space: nowrap;
    color: var(--theme-text, #cbd5e1); background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.04);
    border: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.14);
    transition: background 0.2s ease, border-color 0.2s ease, color 0.2s ease, filter 0.2s ease; }
.tt-btn:hover, .tt-btn:focus-visible { outline: none; color: var(--theme-primary, #fff);
    background: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.08); border-color: rgba(var(--theme-primary-rgb, 255, 255, 255), 0.35); }
.tt-btn.is-primary { color: var(--theme-on-primary, #000); background: var(--theme-primary, #fff); border-color: var(--theme-primary, #fff); }
.tt-btn.is-primary:hover, .tt-btn.is-primary:focus-visible { color: var(--theme-on-primary, #000); filter: brightness(1.08); }
.tt-btn.is-sm { padding: 0.3rem 0.8rem; font-size: 0.7rem; }
.tt-btn:disabled { cursor: default; opacity: 0.45; filter: none; }
.tt-btn kbd { font: inherit; font-size: 0.62rem; opacity: 0.7; }
.tt-stats { align-items: center; justify-content: center; padding: 1rem 0; text-align: center;
    animation: ttStatsIn 0.45s cubic-bezier(0.22, 1, 0.36, 1) both; }
@keyframes ttStatsIn { from { opacity: 0; transform: translate3d(0, 0.6rem, 0); } to { opacity: 1; transform: none; } }
.tt-stats-kicker { font-size: 0.7rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--theme-error, #ff4444); }
.tt-stats-kicker.is-win { color: var(--theme-primary, #fff); }
.tt-stats-kicker.is-draw { color: var(--theme-text-muted, #94a3b8); }
.tt-stats-sub { margin: 0.3rem 0 0.9rem; font-size: 1.3rem; font-weight: 700; color: var(--theme-fg-strong, #fff); }
.tt-vsline { display: flex; justify-content: center; align-items: flex-start; gap: 1.6rem; }
.tt-vsline > div { display: flex; flex-direction: column; align-items: center; gap: 0.35rem; min-width: 6rem; }
.tt-vsline b { font-size: 3.6rem; font-weight: 800; line-height: 1; font-variant-numeric: tabular-nums; color: var(--theme-primary, #fff); }
.tt-vsline .is-opp b { color: rgb(255, 138, 61); }
.tt-vsline span { max-width: 10rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.75rem; font-weight: 700;
    color: var(--theme-text-muted, #94a3b8); }
.tt-vsline i { align-self: center; font-style: normal; font-size: 0.9rem; font-weight: 700; color: var(--theme-text-muted, #94a3b8); }
.tt-stats-rewards { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 0.5rem 1.4rem; min-height: 1.6rem;
    margin-top: 1.1rem; font-size: 1rem; font-weight: 800; color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums; }
.tt-stats-rewards span { display: inline-flex; align-items: center; gap: 0.35rem; }
.tt-stats-rewards small { font-size: 0.72rem; font-weight: 600; color: var(--theme-text-muted, #94a3b8); }
.tt-stats-row { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); width: min(36rem, 100%); margin: 1.6rem 0 0; padding: 1rem 0;
    border-top: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.1); border-bottom: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.1); }
.tt-stat { display: flex; flex-direction: column; align-items: center; gap: 0.2rem; }
.tt-stat + .tt-stat { border-left: 1px solid rgba(var(--theme-primary-rgb, 255, 255, 255), 0.08); }
.tt-stat b { font-size: 1.4rem; font-weight: 800; color: var(--theme-fg-strong, #fff); font-variant-numeric: tabular-nums; }
.tt-stat span { font-size: 0.6rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--theme-text-muted, #94a3b8); }
.tt-stats-actions { display: flex; justify-content: center; flex-wrap: wrap; gap: 0.6rem; margin-top: 1.6rem; }
.tt-rematch-note { min-height: 1.1rem; margin-top: 0.75rem; font-size: 0.8rem; font-weight: 700; color: var(--theme-text-muted, #94a3b8); }
.tt-rematch-note.is-ask { color: var(--theme-primary, #fff); }
@media (max-width: 700px) {
    .tt-page { padding: 0.6rem 1rem 1rem; }
    .tt-stats-row { grid-template-columns: repeat(3, minmax(0, 1fr)); row-gap: 1rem; }
    .tt-stat:nth-child(4) { border-left: 0; }
}
@media (prefers-reduced-motion: reduce) { .tt-stats { animation: none; } }
`;

    var MARKUP = `
<div class="tt-top">
    <div class="tt-title">
        <a href="/minigames" data-spa-link class="tt-back" id="tt-back"><span class="material-symbols-outlined" aria-hidden="true">arrow_back</span><span id="tt-back-label">Minigames</span></a>
        <h1>Tug of Type</h1>
    </div>
    <div id="tt-hud-mid" class="tt-hud-mid" hidden>
        <div id="tt-score" class="tt-score"></div>
        <div id="tt-sub" class="tt-sub"></div>
    </div>
    <div id="tt-hud-right" class="tt-hud-right" hidden>
        <span id="tt-coins" class="tt-coins" title="Coins this match"></span>
        <span id="tt-xp" class="tt-xp" title="XP this match"></span>
    </div>
</div>
<div id="tt-intro" class="tt-view tt-intro">
    <h2>Out-type them. Pull them over the line.</h2>
    <div class="tt-modes">
        <button type="button" class="tt-mode" id="tt-bot" title="Play a bot (Enter)">
            <span class="tt-mode-btn glass-panel"><span class="material-symbols-outlined" aria-hidden="true">person</span></span>
            <span class="tt-mode-label">Play a bot</span>
        </button>
        <button type="button" class="tt-mode" id="tt-duo" title="2-player">
            <span class="tt-mode-btn glass-panel"><span class="material-symbols-outlined" aria-hidden="true">group</span></span>
            <span class="tt-mode-label">2-player</span>
        </button>
    </div>
    <div class="tt-preview" id="tt-preview"><canvas id="tt-prev-canvas" aria-hidden="true"></canvas></div>
    <div class="tt-guide">
        <div>
            <h4>How to play</h4>
            <ul class="tt-rules">
                <li><span>The <b>same word</b> shows under both of you. Type it first to <b>pull the rope one space</b> your way.</span></li>
                <li><span>The ground has <b>12 spaces, 6 per side</b>. Pull your rival onto the <b>middle line</b> to win.</span></li>
                <li><span>The rope creeps toward whoever is <b>ahead on the word</b>, a little with every letter.</span></li>
                <li><span>A wrong letter turns red: <b>backspace</b> it and type the right one.</span></li>
                <li><span>After <b>3 minutes</b> the side the rope is on wins. Dead even is a draw.</span></li>
                <li><span><b>1 XP</b> for every letter, <b>${WORD_COINS} coins</b> for every word you win, <b>${WIN_COINS}</b> more for the match.</span></li>
            </ul>
        </div>
        <div>
            <h4>Keys</h4>
            <div class="tt-keys">
                <kbd>a–z</kbd><span>Type the word</span>
                <kbd>Backspace</kbd><span>Fix a wrong letter (Ctrl: the whole word)</span>
                <kbd>Tab</kbd><span>Start the word again</span>
                <kbd>Enter</kbd><span>Play the bot · rematch</span>
                <kbd>Esc</kbd><span>Close the 2-player box</span>
            </div>
        </div>
    </div>
</div>
<div id="tt-game" class="tt-view" hidden>
    <div id="tt-field" class="tt-field">
        <canvas id="tt-pixels" class="tt-pixels" aria-hidden="true"></canvas>
        <canvas id="tt-words" aria-hidden="true"></canvas>
        <div id="tt-mine" class="tt-type font-mono" aria-label="Your word"><div class="tt-tc"><span id="caret" class="text-primary animate-breath"></span><span id="bot-caret"></span><div class="word" id="tt-mine-word"></div></div></div>
        <div id="tt-theirs" class="tt-type font-mono" aria-hidden="true"><div class="tt-tc"><div class="word" id="tt-theirs-word"></div></div></div>
    </div>
    <p id="tt-hint" class="tt-hint" aria-live="polite"></p>
</div>
<div id="tt-stats" class="tt-view tt-stats" hidden aria-live="polite"></div>
<div id="tt-duo-wrap" class="tt-box-wrap" hidden>
    <div class="tt-box" role="dialog" aria-modal="true" aria-labelledby="tt-duo-title">
        <div class="tt-box-head">
            <h3 id="tt-duo-title">2-player</h3>
            <button type="button" class="tt-x" data-act="close" aria-label="Close"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
        </div>
        <p class="tt-box-sub">You both get the same words. Type each one first to pull the rope your way; every letter you type earns XP.</p>
        <div class="tt-sec tt-acts">
            <button type="button" class="tt-btn is-primary" data-act="random">Find a random player</button>
            <button type="button" class="tt-btn" data-act="bot">Play a bot</button>
        </div>
        <div class="tt-sec">
            <div class="tt-sec-title">Open matches</div>
            <div id="tt-open" class="tt-list"></div>
        </div>
        <div class="tt-sec">
            <div class="tt-sec-title">Friends online</div>
            <div id="tt-friends" class="tt-list"></div>
        </div>
    </div>
</div>
`;

    // ── Words: the home page's English list ──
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
    var WHITE = [255, 255, 255], BLACK = [0, 0, 0];
    var T = {};
    function lum(c) { return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255; }
    function readTheme() {
        var cs = getComputedStyle(document.documentElement);
        T.primary = parseColor(cs.getPropertyValue('--theme-primary'), '#ffffff');
        T.error = parseColor(cs.getPropertyValue('--theme-error'), '#ff4444');
        T.text = parseColor(cs.getPropertyValue('--theme-text'), '#cccccc');
        T.strong = parseColor(cs.getPropertyValue('--theme-fg-strong'), '#ffffff');
        T.bg = parseColor(cs.getPropertyValue('--theme-bg'), '#111111');
        var dark = lum(T.bg) < 0.5;
        T.primaryCss = css(T.primary);
        T.oppCss = css(OPP_RGB);
        T.errorCss = css(T.error);
        T.strongCss = css(T.strong);
        T.mutedCss = css(mix(T.text, T.bg, 0.45));
        T.shadow = css(BLACK, dark ? 0.55 : 0.25);
        // Stone platform, a little lighter than the page.
        var stone = dark ? mix(T.bg, WHITE, 0.2) : mix(T.bg, BLACK, 0.22);
        T.stoneTop = css(mix(stone, WHITE, 0.22));
        T.stoneEdge = css(mix(stone, WHITE, 0.4));
        T.stone = css(stone);
        T.stoneDark = css(mix(stone, BLACK, 0.3));
        T.stoneLine = css(mix(stone, BLACK, 0.45));
        T.mark = css(mix(stone, T.text, 0.55));
        T.midLine = css(FLAG_RGB);
        T.rope = [css([196, 150, 92]), css([150, 108, 60]), css([222, 186, 128])];
        T.flag = [css(FLAG_RGB), css(mix(FLAG_RGB, BLACK, 0.3)), css(mix(FLAG_RGB, WHITE, 0.3))];
        T.pole = css([120, 120, 128]);
        T.tape = css([250, 250, 250]);
        T.dust = mix(stone, WHITE, 0.35);
        T.ground = css(mix(T.text, T.bg, 0.55));
        T.groundTick = css(mix(T.text, T.bg, 0.72));
        T.chars = [charPal(T.primary, [66, 46, 34]), charPal(OPP_RGB, [40, 34, 30])];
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
    var state = 'idle';     // count | run | over | idle
    var match = null;
    var waiting = null;     // { kind: random|invite, inviteId, name } while we wait for a rival
    var openList = [];
    var clock = 0;
    var raf = 0, lastFrame = 0;
    var overTimer = 0;
    var correctKeys = 0, wrongKeys = 0, playMs = 0;
    var errUntil = 0;
    var dust = [];          // { x, y, vx, vy, life, max }
    var confetti = [];

    // ── Geometry (low-res pixel space) ──
    var PX = 3, W = 0, H = 0, cssW = 0, cssH = 0, dpr = 1;
    var pctx = null, wctx = null, fontStack = 'monospace';
    var cx = 0, groundY = 0, step = 0, s = 2, ropeY = 0, platL = 0, platR = 0, platB = 0;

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
    // Everything is placed from the width: 2 x SPACES of travel each way plus room for the rope's ends.
    function layout(w, h) {
        cx = Math.round(w / 2);
        step = Math.max(4, Math.floor(w / (SPACES * 4 + 7)));
        s = clamp(Math.round(Math.min(h * 0.32 / CHAR_H, step * 2.4 / CHAR_W)), 1, 7);
        groundY = Math.round(h * 0.58);
        ropeY = groundY - Math.round((CHAR_H - HAND_ROW) * s);
        platL = cx - step * (SPACES * 2 + 2.5);
        platR = cx + step * (SPACES * 2 + 2.5);
        platB = groundY + Math.max(4, s * 2);
    }

    // ── The scene ──
    // `shift` is how far the rope has moved toward me, in spaces (+ = left).
    function px(g, x, y, w, h, c) {
        g.fillStyle = c;
        g.fillRect(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
    }
    // A plain ground line with a tick for each space and a red middle line.
    function drawPlatform(g) {
        var t = Math.max(1, Math.round(s * 0.6));
        px(g, platL, groundY, platR - platL, t, T.ground);
        for (var k = -SPACES; k <= SPACES; k++) {
            var mx = cx + k * step;
            if (k === 0) px(g, mx - Math.max(1, s / 2), groundY - s, Math.max(2, s), s * 3 + t, T.midLine);
            else px(g, mx, groundY + t, 1, Math.max(2, s), T.groundTick);
        }
    }
    function ropeStrip(g, x0, x1, y) {
        var th = Math.max(2, s);
        var a = Math.round(Math.min(x0, x1)), b = Math.round(Math.max(x0, x1));
        for (var x = a; x <= b; x++) {
            var c = ((x + Math.round(y)) >> 1) % 3;
            px(g, x, y - th / 2, 1, th, T.rope[c < 0 ? 0 : c]);
        }
        px(g, a, y - th / 2, b - a + 1, 1, T.rope[2]);
    }
    // The loose end of the rope behind a character, dropping to a coil on the ground.
    function ropeTail(g, hx, dir) {
        var th = Math.max(2, s), run = step * 1.6, x1 = hx - dir * run;
        ropeStrip(g, hx, x1, ropeY);
        var steps = Math.max(4, Math.round((groundY - ropeY) / Math.max(1, th * 0.7)));
        for (var i = 0; i <= steps; i++) {
            var t = i / steps;
            var x = x1 - dir * (Math.sin(t * Math.PI * 0.5) * step * 0.9);
            var y = ropeY + (groundY - ropeY - th) * t * t;
            px(g, x - th / 2, y - th / 2, th, th, T.rope[i % 3]);
        }
        var cxl = x1 - dir * step * 0.9;
        px(g, cxl - step * 0.5, groundY - th, step * 0.9, th, T.rope[1]);
        px(g, cxl - step * 0.35, groundY - th * 2, step * 0.6, th, T.rope[0]);
    }
    function drawFlag(g, fx, t) {
        var th = Math.max(2, s);
        var poleH = Math.round(s * 5.5);
        px(g, fx - Math.max(1, s / 2), ropeY - th / 2, Math.max(1, s), poleH, T.pole);
        var fw = Math.round(s * 4.5), fh = Math.round(s * 3);
        var wave = Math.sin(t * 0.008);
        for (var i = 0; i < fw; i++) {
            var off = Math.round(Math.sin(t * 0.009 + i * 0.5) * s * 0.6 * (i / fw));
            var col = i < fw * 0.3 ? T.flag[1] : (wave > 0 && i % 3 === 0 ? T.flag[2] : T.flag[0]);
            px(g, fx + Math.max(1, s / 2) + i, ropeY + th / 2 + off + 1, 1, fh - Math.round(i * fh / fw / 3), col);
        }
    }
    function drawTape(g, x) {
        var th = Math.max(2, s);
        px(g, x - Math.max(1, s / 2), ropeY - th / 2 - 1, Math.max(2, s), th + 2, T.tape);
    }
    // One character. `x` is the hand (where it holds the rope); `dir` 1 faces right.
    function drawChar(g, x, dir, pal, lean, legFrame, bob) {
        var ox = x - dir * HAND_COL * s - (dir > 0 ? 0 : s);   // left edge of cell 0 (mirrored for dir -1)
        var top = groundY - CHAR_H * s + bob;
        var rows = BODY.concat(LEGS[legFrame].slice(1));
        for (var r = 0; r < rows.length; r++) {
            var line = rows[r];
            // Lean: the upper body tips back (away from the middle); the feet stay put.
            var fromFeet = (rows.length - 1 - r) / (rows.length - 1);
            var sk = -dir * Math.round(lean * fromFeet * 1.0) * s;
            var y = top + r * s + (r >= BODY.length ? -bob : 0);
            for (var c = 0; c < line.length; c++) {
                var ch = line.charAt(c);
                if (ch === '.') continue;
                var col = pal[ch];
                var xx = dir > 0 ? ox + c * s : ox - c * s;
                px(g, xx + sk, y, s, s, col);
            }
        }
    }

    // Shared: where things are for a rope shifted `shift` spaces toward me.
    function handX(side, shift) {
        // side 0: me (left), 1: rival (right).
        var base = side === 0 ? cx - SPACES * step : cx + SPACES * step;
        return base - shift * step;
    }
    function drawScene(g, t, shift, poses) {
        g.clearRect(0, 0, W, H);
        drawPlatform(g);
        var me = handX(0, shift), them = handX(1, shift), mid = cx - shift * step;
        var fall = poses.fall || [0, 0];
        if (!fall[0]) ropeTail(g, me, 1);
        if (!fall[1]) ropeTail(g, them, -1);
        // The taut rope between them shivers a little while they pull.
        var shake = poses.pulling ? Math.round(Math.sin(t * 0.05) * 0.6) : 0;
        var oldY = ropeY;
        ropeY += shake;
        if (fall[0] || fall[1]) {
            // The fallen one let go: their end of the rope drops to the ground.
            var f = fall[0] ? 0 : 1, a = fall[f], hold = f === 0 ? them : me, loose = f === 0 ? me : them;
            var sag = Math.min(1, a / (Math.PI / 2));
            var endX = loose + (f === 0 ? 1 : -1) * step * 0.3 * sag, endY = ropeY + (groundY - ropeY - Math.max(2, s)) * sag;
            ropeLine(g, hold, ropeY, endX, endY);
        } else {
            ropeStrip(g, me, them, ropeY);
        }
        drawTape(g, me + step * 0.55);
        drawTape(g, them - step * 0.55);
        drawFlag(g, mid, t);
        ropeY = oldY;
        drawFigure(g, me, 1, T.chars[0], poses, 0);
        drawFigure(g, them, -1, T.chars[1], poses, 1);
    }
    // A rope between two points (for the dropped end), drawn as pixel blocks.
    function ropeLine(g, x0, y0, x1, y1) {
        var th = Math.max(2, s), n = Math.max(1, Math.ceil(Math.abs(x1 - x0) + Math.abs(y1 - y0)));
        for (var i = 0; i <= n; i++) {
            var t = i / n, x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t + Math.sin(t * Math.PI) * th;
            px(g, x, y - th / 2, 1, th, T.rope[(i >> 1) % 3]);
        }
    }
    // A character, or the loser toppling forward over its front foot.
    function drawFigure(g, x, dir, pal, poses, side) {
        var a = (poses.fall || [0, 0])[side];
        if (!a) { drawChar(g, x, dir, pal, poses.lean[side], poses.legs[side], poses.bob[side]); return; }
        var px0 = x - dir * 3 * s, py0 = groundY;
        g.save();
        g.translate(px0, py0);
        g.rotate(dir * a);
        // Lying down, the body rests on the ground instead of sinking into it.
        g.translate(-px0, -py0 - Math.sin(a) * 3 * s);
        drawChar(g, x, dir, pal, 0, 1, 0);
        g.restore();
    }

    // ── Poses: idle before the start, a steady heave while pulling, a yank on a win ──
    function poseFor(side, t) {
        var m = match;
        if (!m || state === 'count' || state === 'idle') {
            return { lean: 1, legs: 0, bob: 0 };
        }
        var since = t - (m.lastPullAt || -1e9), won = m.lastPullBy === side;
        var phase = t * 0.012 + side * 1.7;
        var lean = 3 + Math.sin(phase) * 0.8;
        var legs = (Math.floor(t / 170 + side * 2) % 3 + 3) % 3;
        var bob = 0;
        if (since < 420) {
            var k = 1 - since / 420;
            lean = won ? lean + 2.5 * k : lean - 3.5 * k;   // the winner yanks back, the other stumbles forward
        }
        if (state === 'over' && m.result) {
            var w = m.result.winner, mine = sideOf(w);
            if (w < 0) lean = 1.5;
            else if (mine === side) { lean = 4 + Math.sin(t * 0.02) * 1; legs = 0; }
            else { lean = -3; legs = 1; }
        }
        return { lean: lean, legs: legs, bob: bob, fall: fallAngle(side, t) };
    }
    // Pulled over the line: a stumble, then a topple forward with a small bounce.
    function fallAngle(side, t) {
        var m = match;
        if (!m || state !== 'over' || !m.result || m.result.reason !== 'pulled') return 0;
        if (sideOf(m.result.winner) !== 1 - side) return 0;
        var since = t - m.overAt - 220;
        if (since <= 0) return 0;
        var k = clamp(since / FALL_MS, 0, 1);
        var a = k * k * (Math.PI / 2) * 1.04;                   // speeds up as it goes over
        if (k >= 1) a = Math.PI / 2 - Math.abs(Math.sin((since - FALL_MS) * 0.02)) * Math.exp(-(since - FALL_MS) / 120) * 0.25;
        if (k >= 1 && !m.fellDust) {
            m.fellDust = true;
            var shift = m.shownShift, hx = handX(side, shift);
            emitDust(hx, 14, side === 0 ? 1 : -1);
            emitDust(hx, 10, side === 0 ? -1 : 1);
            thud(0.6);
        }
        return Math.min(a, Math.PI / 2);
    }
    // Player index (0/1 in the room) → side on screen (0 = left = me).
    function sideOf(p) { return !match || p < 0 ? -1 : p === match.me ? 0 : 1; }

    function emitDust(x, n, dir) {
        for (var i = 0; i < n; i++) {
            dust.push({
                x: x + (Math.random() - 0.5) * step, y: groundY - 1,
                vx: dir * (6 + Math.random() * 18), vy: -(4 + Math.random() * 14),
                life: 0, max: 0.35 + Math.random() * 0.35,
            });
        }
        if (dust.length > 200) dust.splice(0, dust.length - 200);
    }
    function emitConfetti() {
        var cols = [T.primaryCss, T.oppCss, T.flag[0], T.tape, css([90, 200, 120])];
        for (var i = 0; i < 90; i++) {
            confetti.push({
                x: Math.random() * W, y: -Math.random() * H * 0.4,
                vx: (Math.random() - 0.5) * 20, vy: 18 + Math.random() * 30,
                col: cols[i % cols.length], life: 0, max: 2.5 + Math.random() * 1.5,
            });
        }
    }
    function drawBits(g, dt) {
        for (var i = dust.length - 1; i >= 0; i--) {
            var d = dust[i];
            d.life += dt;
            if (d.life >= d.max) { dust.splice(i, 1); continue; }
            d.x += d.vx * dt; d.y += d.vy * dt; d.vy += 40 * dt;
            g.fillStyle = css(T.dust, 1 - d.life / d.max);
            g.fillRect(Math.round(d.x), Math.round(d.y), Math.max(1, s - 1), Math.max(1, s - 1));
        }
        for (var j = confetti.length - 1; j >= 0; j--) {
            var c = confetti[j];
            c.life += dt;
            if (c.life >= c.max || c.y > H) { confetti.splice(j, 1); continue; }
            c.x += c.vx * dt + Math.sin(c.life * 6 + j) * 0.4; c.y += c.vy * dt;
            g.fillStyle = c.col;
            g.fillRect(Math.round(c.x), Math.round(c.y), Math.max(1, s), Math.max(1, s));
        }
    }

    // ── The words, under each character ──
    function drawWords() {
        var g = wctx;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, cssW, cssH);
        if (!match) return;
        var sc = PX;
        var shift = match.shownShift;
        var size = wordSize();
        if (state === 'count' || state === 'run' || state === 'over') {
            // Names over the heads.
            g.font = '700 ' + Math.round(size * 0.5) + 'px ' + fontStack;
            g.textAlign = 'center';
            g.textBaseline = 'bottom';
            var headY = (groundY - CHAR_H * s - Math.max(3, s * 2)) * sc;
            g.fillStyle = T.primaryCss;
            g.fillText('You', (handX(0, shift) - CHAR_W * s * 0.5) * sc, headY);
            g.fillStyle = T.oppCss;
            g.fillText(match.oppName, (handX(1, shift) + CHAR_W * s * 0.5) * sc, headY);
        }
        if (state === 'count') {
            var left = match.startPerf ? match.startPerf - clock : COUNT_MS;
            var n = Math.ceil(left / 1000);
            var label = !match.startPerf ? '' : n > 3 ? '' : n > 0 ? String(n) : 'PULL!';
            if (label) {
                var frac = 1 - ((left % 1000) + 1000) % 1000 / 1000;
                var big = Math.round(clamp(cssH / 5, 40, 110) * (1.15 - 0.15 * easeOut(Math.min(1, frac * 3))));
                g.font = '800 ' + big + 'px ' + fontStack;
                g.textAlign = 'center';
                g.textBaseline = 'middle';
                g.fillStyle = css(BLACK, 0.35);
                g.fillText(label, cssW / 2 + 3, cssH * 0.22 + 3);
                g.fillStyle = n > 0 ? T.strongCss : T.primaryCss;
                g.fillText(label, cssW / 2, cssH * 0.22);
            }
        }
        if (state === 'run' && clock - match.startPerf < 700) {
            var a = 1 - (clock - match.startPerf) / 700;
            g.font = '800 ' + Math.round(clamp(cssH / 5, 40, 110)) + 'px ' + fontStack;
            g.textAlign = 'center';
            g.textBaseline = 'middle';
            g.fillStyle = css(T.primary, a);
            g.fillText('PULL!', cssW / 2, cssH * 0.22 - (1 - a) * 20);
        }
        if (state === 'over' && match.result) {
            var r = match.result, wside = sideOf(r.winner);
            var text = wside === 0 ? 'You win!' : wside === 1 ? match.oppName + ' wins' : 'Draw';
            g.font = '800 ' + Math.round(clamp(cssH / 7, 30, 72)) + 'px ' + fontStack;
            g.textAlign = 'center';
            g.textBaseline = 'middle';
            g.fillStyle = css(BLACK, 0.35);
            g.fillText(text, cssW / 2 + 3, cssH * 0.2 + 3);
            g.fillStyle = wside === 0 ? T.primaryCss : wside === 1 ? T.oppCss : T.strongCss;
            g.fillText(text, cssW / 2, cssH * 0.2);
        }
    }
    function wordSize() { return clamp(Math.round(cssW / 20), 26, 48); }

    // ── The words: DOM like the home page, one under each character ──
    var CH_BASE = 'char text-slate-500 transition-colors duration-75';
    var CH_OK = 'char transition-colors duration-75 tt-ok';
    var CH_BAD = 'char transition-colors duration-75 tt-bad';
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
    // Repaint both words after a key, a pull or a new word.
    function renderTyping() {
        var m = match;
        if (!el || !m) return;
        var show = state === 'count' || state === 'run';
        var h = m.hold;
        var word = h ? h.word : m.words[m.idx] || '';
        el.mine.hidden = el.theirs.hidden = !show || !word;
        if (el.mine.hidden) return;
        var key = (h ? h.idx : m.idx) + ':' + word;
        setChars(el.mineWord, word, key);
        setChars(el.theirsWord, word, key);
        var typed = h ? h.typed : m.typed, kids = el.mineWord.children, i;
        for (i = 0; i < word.length; i++) {
            var cls = i >= typed.length ? CH_BASE : typed.charAt(i) === word.charAt(i) ? CH_OK : CH_BAD;
            if (kids[i].className !== cls) kids[i].className = cls;
        }
        // Letters past the end of the word, in red (as on the home page).
        while (kids.length > Math.max(word.length, typed.length)) el.mineWord.removeChild(kids[kids.length - 1]);
        for (i = word.length; i < typed.length; i++) {
            if (!kids[i]) {
                var ex = document.createElement('span');
                ex.className = CH_BAD + ' extra';
                el.mineWord.appendChild(ex);
            }
            kids[i].textContent = typed.charAt(i);
        }
        var their = h ? h.their : m.prog[1 - m.me], tk = el.theirsWord.children;
        for (i = 0; i < tk.length; i++) tk[i].className = i < their ? CH_BASE + ' tt-opp-on' : CH_BASE;
        caretTo(el.caret, el.mineWord, typed.length);
        caretTo(el.ghost, el.mineWord, Math.min(their, word.length));
    }
    // The word boxes follow their characters.
    function placeWords() {
        if (!el || !match || el.mine.hidden) return;
        var shift = match.shownShift, y = (platB + Math.max(3, s * 2)) * PX;
        var size = wordSize() + 'px', resized = false;
        var put = function (box, x) {
            if (box.style.fontSize !== size) { box.style.fontSize = size; resized = true; }
            var w = box.offsetWidth;
            x = clamp(x - w / 2, 8, cssW - w - 8);
            box.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)';
        };
        put(el.mine, (handX(0, shift) - CHAR_W * s * 0.45) * PX);
        put(el.theirs, (handX(1, shift) + CHAR_W * s * 0.45) * PX);
        if (resized) renderTyping();   // the carets measure the letters again
    }

    // ── Frame loop ──
    function frame(now) {
        if (!el) { raf = 0; return; }
        raf = requestAnimationFrame(frame);
        var dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
        lastFrame = now;
        clock = now;
        if (view === 'intro') { drawPreview(now, dt); return; }
        if (view !== 'game' || !match) return;
        update(dt);
        var poses = { pulling: state === 'run', lean: [], legs: [], bob: [], fall: [] };
        for (var side = 0; side < 2; side++) {
            var p = poseFor(side, now);
            poses.lean[side] = p.lean; poses.legs[side] = p.legs; poses.bob[side] = p.bob; poses.fall[side] = p.fall;
        }
        drawScene(pctx, now, match.shownShift, poses);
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
        // The rope glides toward where it is: the pulls so far plus a small step
        // per letter toward whoever is ahead on this word.
        var target = myShift() + letterLead();
        m.shownShift += (target - m.shownShift) * (1 - Math.exp(-dt * 1000 / (SLIDE_MS / 3)));
        if (Math.abs(target - m.shownShift) < 0.002) m.shownShift = target;
        if (state === 'count') {
            if (m.startPerf) {
                var n = Math.ceil((m.startPerf - clock) / 1000);
                if (n !== m.lastCount && n >= 0 && n <= 3) { m.lastCount = n; soundBeep(n === 0); }
                if (clock >= m.startPerf) {
                    state = 'run';
                    setHint(m.waitHint ? m.waitHint + ' · ' + TAB_HINT : TAB_HINT);
                    renderTyping();
                    if (m.bot) botNext(clock);
                }
            }
            renderHud();
            return;
        }
        if (state === 'run') {
            playMs += dt * 1000;
            if (m.hold && clock >= m.hold.until) { m.hold = null; renderTyping(); }
            if (m.bot) botTick();
            var secs = Math.ceil(timeLeft() / 1000);
            if (secs !== m.lastSecs) { m.lastSecs = secs; renderHud(); }
            if (!m.online && timeLeft() <= 0) finishLocal(m.pos > 0 ? 0 : m.pos < 0 ? 1 : -1, 'time');
        }
    }
    function timeLeft() {
        return match && match.startPerf ? Math.max(0, CAP_MS - Math.max(0, clock - match.startPerf)) : CAP_MS;
    }
    function letterLead() {
        var m = match, len = (m.words[m.idx] || '').length;
        if (!len || m.ended || m.hold || state !== 'run') return 0;
        return (m.prog[m.me] - m.prog[1 - m.me]) / len;
    }
    // The rope's position in spaces toward me (the server's pos is toward player 0).
    function myShift() { return match ? (match.me === 0 ? match.pos : -match.pos) : 0; }

    // ── The intro: a small scene that pulls back and forth by itself ──
    var prev = { g: null, c: null, w: 0, h: 0, shift: 0, at: 0, from: 0, to: 0 };
    function drawPreview(now, dt) {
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
        // The preview borrows the scene's geometry for its own size.
        var saved = [W, H, cx, groundY, step, s, ropeY, platL, platR, platB];
        W = w; H = h;
        layout(w, h * 1.25);
        groundY = Math.round(h * 0.7); ropeY = groundY - Math.round((CHAR_H - HAND_ROW) * s); platB = groundY + Math.max(5, Math.round(h * 0.12));
        if (now - prev.at > 1400) {
            prev.from = prev.shift;
            prev.to = clamp(prev.to + (Math.random() < 0.5 ? -1 : 1), -2, 2);
            prev.at = now;
            prev.by = prev.to > prev.from ? 0 : 1;
        }
        var k = easeOut(clamp((now - prev.at) / SLIDE_MS, 0, 1));
        prev.shift = prev.from + (prev.to - prev.from) * k;
        var yank = now - prev.at < 420 ? 1 - (now - prev.at) / 420 : 0;
        var lean = function (side) {
            var l = 3 + Math.sin(now * 0.012 + side * 1.7) * 0.8;
            return prev.by === side ? l + 2.5 * yank : l - 3.5 * yank;
        };
        var legs = function (side) { return (Math.floor(now / 170 + side * 2) % 3 + 3) % 3; };
        drawScene(prev.g, now, prev.shift, { pulling: true, lean: [lean(0), lean(1)], legs: [legs(0), legs(1)], bob: [0, 0] });
        W = saved[0]; H = saved[1]; cx = saved[2]; groundY = saved[3]; step = saved[4]; s = saved[5];
        ropeY = saved[6]; platL = saved[7]; platR = saved[8]; platB = saved[9];
    }

    // ── HUD / views ──
    function renderHud() {
        if (!el || !match) return;
        var me = match.me;
        el.score.innerHTML = '<span class="tt-me">' + match.wins[me] + '</span><span class="tt-vs">vs</span>' +
            '<span class="tt-opp">' + match.wins[1 - me] + '</span>';
        var secs = Math.ceil(timeLeft() / 1000);
        el.sub.textContent = 'vs ' + match.oppName + ' · ' + Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
        el.coins.innerHTML = coinHtml(15) + '<span>' + match.coins[me] + '</span>';
        el.xp.innerHTML = '<span class="tt-xp-tag">XP</span><span>' + match.xp[me] + '</span>';
    }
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
            console.warn('[tug-of-type] rewards', err);
            return { error: true };
        });
    }
    function rewardsHtml(c, x, note) {
        return '<span>' + coinHtml(18) + '+' + c + '</span>' +
            '<span><span class="tt-xp-tag">XP</span>+' + (x || 0) + '</span>' +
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
    function typeLetter(k) {
        var m = match, me = m.me;
        hideCursor();
        // Between words, and after finishing one (online, the server decides who was first).
        if (m.hold || m.sent >= 0) return;
        var word = m.words[m.idx] || '';
        if (m.typed.length >= word.length + MAX_EXTRA) { soundMiss(k); return; }
        var clean = correctPrefix(m.typed, word) === m.typed.length;
        m.typed += k;
        var ok = clean && word.charAt(m.typed.length - 1) === k;
        if (ok) {
            correctKeys++;
            soundKey(k);
        } else {
            wrongKeys++;
            soundMiss(k);
        }
        // The referee only hears about new correct letters (its count never goes back).
        var cp = correctPrefix(m.typed, word), idx0 = m.idx;
        while (m.prog[me] < cp) {
            var c = m.prog[me] + 1;
            m.prog[me] = c;
            if (m.online) {
                var mm = mp();
                if (mm && mm.tugKey) mm.tugKey(m.roomId, m.idx, c);
            } else {
                refKey(me, m.idx, c);
                if (match !== m || m.ended || m.idx !== idx0) return;   // that letter won the word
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
    // Your speed in this match (letters a second, from the moment each word
    // shows), so the bot can keep pace with you.
    function noteSpeed(now) {
        var m = match, at = m.wordAt || m.startPerf;
        var secs = (now - at) / 1000, n = m.prog[m.me];
        if (n >= 2 && secs > 0.15) m.cps = m.cps * (1 - m.cpsW) + (n / secs) * m.cpsW;
        m.cpsW = Math.max(0.3, m.cpsW * 0.8);   // the first words count for more
        m.wordAt = now;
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
        if (match) leaveMatch(true);
        match = {
            online: !!cfg.online, roomId: cfg.roomId || '', oppName: cfg.oppName || 'Rival', oppUserId: '',
            me: 0, words: cfg.words || [], idx: 0, prog: [0, 0], pos: 0, wins: [0, 0], xp: [0, 0], coins: [0, 0],
            letters: [0, 0], startPerf: 0, bot: null, runId: uuid(), claimed: false, ended: false, result: null,
            lastCount: -1, lastSecs: -1, shownShift: 0, slideFrom: 0, lastPullAt: -1e9, lastPullBy: -1,
            sent: -1, buffer: [], rematch: null, typed: '', hold: null, overAt: 0, fellDust: false, cps: loadWpm() * 5 / 60, cpsW: 0.6, wordAt: 0,
        };
        correctKeys = 0; wrongKeys = 0; playMs = 0; errUntil = 0;
        dust = []; confetti = [];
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
                nextAt: 0, wpm: 0,
            };
            enterMatch({ online: false, oppName: bot.name, words: buildWords(400) });
            match.bot = bot;
            match.startPerf = performance.now() + COUNT_MS;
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
        setHint('Joining the match…');
        var roomId = info.roomId;
        m.shooterRequest('shooter:join', { roomId: roomId }, 15000).then(function (res) {
            if (!el || !match || match.roomId !== roomId) return;
            var room = res.room || {};
            match.me = res.you === 1 ? 1 : 0;
            var rival = room.players && room.players[1 - match.me];
            if (rival && rival.name) match.oppName = rival.name;
            if (rival && rival.userId) match.oppUserId = rival.userId;
            match.words = Array.isArray(room.words) ? room.words : [];
            match.idx = room.idx || 0;
            if (room.prog) match.prog = room.prog.slice();
            match.typed = (match.words[match.idx] || '').slice(0, match.prog[match.me]);
            match.pos = room.pos || 0;
            match.shownShift = match.slideFrom = myShift();
            if (room.wins) match.wins = room.wins.slice();
            if (room.xp) match.xp = room.xp.slice();
            if (room.coins) match.coins = room.coins.slice();
            renderTyping();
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
    function onReady(info) {
        if (!info || !info.roomId || info.game !== 'tug') return;
        if (match && match.roomId === info.roomId) return;
        if (match && match.rematch) match.rematch.done = true;
        window.__usertypoShooterMatch = null;
        joinOnline(info);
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

    // ── The referee for bot matches (the server's applyTugKey) ──
    function refKey(p, idx, count) {
        var m = match;
        if (!m || m.ended || idx !== m.idx) return;
        var word = m.words[m.idx] || '';
        // My letters are already counted (typeLetter); the bot's must come in order.
        if (p !== m.me && count !== m.prog[p] + 1) return;
        if (p === m.me && count !== m.prog[p]) return;
        m.prog[p] = count;
        m.letters[p] += 1;
        m.xp[p] += 1;
        if (count < word.length) { renderHud(); renderTyping(); return; }
        m.wins[p] += 1;
        m.coins[p] += WORD_COINS;
        m.pos += p === 0 ? 1 : -1;
        var finished = Math.abs(m.pos) >= SPACES;
        onPull(m.idx, p, m.pos);
        if (finished) finishLocal(p, 'pulled');
    }
    function finishLocal(winner, reason) {
        var m = match;
        if (!m || m.ended) return;
        if (winner >= 0) m.coins[winner] += WIN_COINS;
        endMatch({ winner: winner, reason: reason, coins: m.coins.slice(), xp: m.xp.slice(), wins: m.wins.slice(), pos: m.pos });
    }

    // Someone typed the word first: the rope comes one space their way and the next word shows.
    function onPull(idx, p, pos) {
        var m = match;
        if (!m || idx < m.idx) return;
        var side = sideOf(p);
        m.slideFrom = m.shownShift;
        clock = performance.now();
        noteSpeed(clock);
        m.pos = pos;
        m.lastPullAt = clock;
        m.lastPullBy = side;
        // The won word stays up (filled in by the winner) for NEXT_MS, then the next one shows.
        var len = (m.words[idx] || '').length;
        var shown = [m.prog[0], m.prog[1]];
        shown[p] = len;
        m.hold = {
            idx: idx, word: m.words[idx] || '', until: clock + NEXT_MS,
            typed: side === 0 ? (m.words[idx] || '') : m.typed, their: shown[1 - m.me],
        };
        m.wordAt = m.hold.until;
        m.idx = idx + 1;
        m.prog = [0, 0];
        m.sent = -1;
        m.typed = '';
        renderTyping();
        soundPull(side === 0);
        // Dust where the feet dig in.
        var shift = myShift();
        emitDust(handX(0, shift) - CHAR_W * s * 0.4, 6, -1);
        emitDust(handX(1, shift) + CHAR_W * s * 0.4, 6, 1);
        renderHud();
        m.buffer = [];
        if (m.bot) botNext(m.hold.until);
    }
    function onProg(a) {
        // [wordIndex, player, count, xp0, xp1]
        var m = match;
        if (!m || a[0] !== m.idx) return;
        var p = a[1];
        if (p !== m.me) m.prog[p] = Math.max(m.prog[p], a[2]);
        m.xp = [a[3], a[4]];
        if (p === m.me) m.letters[p] = Math.max(m.letters[p], a[2]);
        renderHud();
        renderTyping();
    }
    function onPullMsg(a) {
        // [wordIndex, player, pos, wins0, wins1, xp0, xp1, coins0, coins1]
        var m = match;
        if (!m || a[0] < m.idx) return;
        m.wins = [a[3], a[4]];
        m.xp = [a[5], a[6]];
        m.coins = [a[7], a[8]];
        onPull(a[0], a[1], a[2]);
    }
    function onReject(a) {
        // [wordIndex, prog, reason]
        var m = match;
        if (!m || a[0] !== m.idx) return;
        if (a[2] === 'seq' || a[2] === 'early') {
            m.prog[m.me] = a[1];
            m.sent = -1;
            later(resync, a[2] === 'early' ? 120 : 0);
        }
    }
    // Online: send the correct letters the server has not counted yet.
    function resync() {
        var m = match;
        if (!m || !m.online || m.ended || m.hold || state !== 'run') return;
        var word = m.words[m.idx] || '', cp = correctPrefix(m.typed, word), mm = mp();
        while (m.prog[m.me] < cp && mm && mm.tugKey) {
            m.prog[m.me] += 1;
            mm.tugKey(m.roomId, m.idx, m.prog[m.me]);
        }
        if (m.typed === word) m.sent = m.idx;
    }

    // ── The bot: keeps pace with your speed in this match, a little faster or
    // slower (set per match), and leans harder when it is losing, so it wins
    // some and loses some ──
    function botNext(now) {
        var b = match && match.bot;
        if (!b) return;
        b.nextAt = now + botDelay(b);
    }
    function botCps(b) {
        var m = match;
        var you = clamp(m.cps, 1.2, 16);
        // Behind on the rope → speed up; ahead → ease off.
        var k = clamp(b.base * (1 + 0.05 * myShift()), 0.7, 1.45);
        b.wpm = you * k * 12;
        return you * k;
    }
    function botDelay(b) { return 1000 / botCps(b) * (0.7 + Math.random() * 0.6); }
    function botTick() {
        var m = match, b = m.bot;
        if (!b || m.ended || m.hold || clock < b.nextAt) return;
        var p = 1 - m.me;
        var word = m.words[m.idx] || '';
        if (m.prog[p] >= word.length) return;
        if (Math.random() < b.err) {
            b.nextAt = clock + botDelay(b) * 1.6;   // a slip and the fix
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
        m.overAt = performance.now();
        m.hold = null;
        if (res.coins) m.coins = res.coins.slice();
        if (res.xp) m.xp = res.xp.slice();
        if (res.wins) m.wins = res.wins.slice();
        if (typeof res.pos === 'number' && res.pos !== m.pos) {
            m.slideFrom = m.shownShift;
            m.pos = res.pos;
            m.lastPullAt = performance.now();
        }
        m.rematch = { me: false, opp: false, off: !m.online ? false : !m.oppUserId, done: false };
        state = 'over';
        setHint('');
        renderHud();
        renderTyping();
        showCursor();
        var won = sideOf(res.winner) === 0;
        soundWin(won);
        if (won) emitConfetti();
        clearTimeout(overTimer);
        overTimer = later(showMatchStats, res.reason === 'pulled' ? 2600 : 2200);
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
            : r.reason === 'time' ? 'Time is up · the rope decides'
            : r.reason === 'no_show' ? 'The match did not start'
            : won ? 'You pulled ' + m.oppName + ' over the line' : m.oppName + ' pulled you over the line';
        var stat = function (v, label) { return '<div class="tt-stat"><b>' + esc(v) + '</b><span>' + label + '</span></div>'; };
        var earned = m.coins[me], earnedXp = m.xp[me];
        el.stats.innerHTML =
            '<div class="tt-stats-kicker' + (won ? ' is-win' : draw ? ' is-draw' : '') + '">' +
                (won ? 'You win' : draw ? 'Draw' : 'You lose') + '</div>' +
            '<div class="tt-stats-sub">' + esc(why) + '</div>' +
            '<div class="tt-vsline">' +
                '<div><b>' + m.wins[me] + '</b><span>You</span></div><i>vs</i>' +
                '<div class="is-opp"><b>' + m.wins[1 - me] + '</b><span>' + esc(m.oppName) + '</span></div>' +
            '</div>' +
            '<div class="tt-stats-rewards" id="tt-rewards">' + rewardsHtml(earned, earnedXp, 'Saving…') + '</div>' +
            '<div class="tt-stats-row">' +
                stat(wpm, 'WPM') + stat(acc + '%', 'Accuracy') + stat(time, 'Time') +
                stat(m.wins[me], 'Words won') + stat(wrongKeys, 'Mistakes') +
            '</div>' +
            '<div class="tt-stats-actions">' +
                '<button type="button" class="tt-btn is-primary" data-act="again" id="tt-rematch">Rematch <kbd>Enter</kbd></button>' +
                (m.online ? '<button type="button" class="tt-btn" data-act="new">New match</button>' : '') +
                '<button type="button" class="tt-btn" data-act="menu">Back</button>' +
            '</div>' +
            (m.online ? '<div class="tt-rematch-note" id="tt-rematch-note" aria-live="polite"></div>' : '');
        state = 'idle';
        show('stats');
        renderRematch();
        settleMatch().then(function (res) {
            var box = el && el.stats.querySelector('#tt-rewards');
            if (!box) return;
            if (!res) box.innerHTML = rewardsHtml(earned, earnedXp, '');
            else if (res.guest) box.innerHTML = rewardsHtml(earned, earnedXp, 'Sign in to keep your coins and XP');
            else if (res.error || res.skipped) box.innerHTML = rewardsHtml(earned, earnedXp, 'Could not save rewards');
            else box.innerHTML = rewardsHtml(res.coinsAwarded || 0, res.xpGained || 0, '');
        });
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
        m.shooterRequest('shooter:rematch', { withUserId: match.oppUserId, game: 'tug' }).catch(function (err) {
            console.warn('[tug-of-type] rematch', err);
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
        var btn = el.stats.querySelector('#tt-rematch'), box = el.stats.querySelector('#tt-rematch-note');
        var r = match.rematch;
        if (!btn || !box || !r || !match.online) return;
        var name = esc(match.oppName);
        btn.disabled = r.off || r.me;
        btn.innerHTML = r.me && !r.off ? 'Waiting for ' + name + '…' : 'Rematch <kbd>Enter</kbd>';
        box.className = 'tt-rematch-note' + (r.opp && !r.me && !r.off ? ' is-ask' : '');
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
        return list.filter(function (l) { return l.game === 'tug'; });
    }
    function renderOpen(note) {
        if (!el) return;
        var mine = myUserId();
        if (note) { el.open.innerHTML = '<p class="tt-empty">' + esc(note) + '</p>'; return; }
        var rows = openList.map(function (l) {
            var own = mine && l.userId === mine;
            return '<div class="tt-row"><span class="tt-row-name">' + esc(l.name || 'Player') + '</span>' +
                (own ? '<small>Yours</small>'
                    : '<button type="button" class="tt-btn is-sm" data-act="join" data-id="' + esc(l.id) + '">Join</button>') +
                '</div>';
        });
        el.open.innerHTML = rows.length ? rows.join('') : '<p class="tt-empty">No open matches. Find a random player to open one.</p>';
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
            console.warn('[tug-of-type] matches', err);
        });
    }
    function loadFriends() {
        var box = el.friends;
        if (!isSignedIn() || !window.usertypoFriends) {
            box.innerHTML = '<p class="tt-empty">Sign in to invite friends.</p>';
            return;
        }
        box.innerHTML = '<p class="tt-empty">Loading…</p>';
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
                box.innerHTML = '<p class="tt-empty">No friends online right now.</p>';
                return;
            }
            box.innerHTML = list.map(function (f) {
                var name = f.username || 'Friend';
                return '<div class="tt-row"><span class="tt-dot' + (f._presence === 'away' ? ' is-away' : '') + '" title="' +
                    (f._presence === 'away' ? 'Away' : 'Online') + '"></span><span class="tt-row-name">' + esc(name) + '</span>' +
                    '<button type="button" class="tt-btn is-sm" data-act="invite" data-id="' + esc(f.user_id) + '" data-name="' + esc(name) + '">Invite</button></div>';
            }).join('');
        }).catch(function () {
            if (el) box.innerHTML = '<p class="tt-empty">Could not load your friends.</p>';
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
        m.shooterRequest('shooter:host', { game: 'tug' }).then(function (res) {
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
        m.shooterRequest('shooter:invite', { toUserId: id, game: 'tug' }).then(function (res) {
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
                id: 'tt-wait',
                title: w.kind === 'invite' ? 'Waiting for ' + w.name + '…' : 'Finding a Tug of Type rival…',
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
        if (n && n.resolvePending) n.resolvePending('tt-wait');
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
            styleEl.id = 'tt-style';
            styleEl.textContent = CSS;
            document.head.appendChild(styleEl);
        }
        root.classList.add('tt-page');
        root.innerHTML = MARKUP;
        var q = function (id) { return root.querySelector('#' + id); };
        el = {
            root: root,
            intro: q('tt-intro'), botBtn: q('tt-bot'), duoBtn: q('tt-duo'), preview: q('tt-preview'), prevCanvas: q('tt-prev-canvas'),
            duo: q('tt-duo-wrap'), open: q('tt-open'), friends: q('tt-friends'),
            game: q('tt-game'), stats: q('tt-stats'),
            field: q('tt-field'), pixels: q('tt-pixels'), words: q('tt-words'), hint: q('tt-hint'),
            hudMid: q('tt-hud-mid'), hudRight: q('tt-hud-right'),
            score: q('tt-score'), sub: q('tt-sub'), coins: q('tt-coins'), xp: q('tt-xp'),
            back: q('tt-back'), backLabel: q('tt-back-label'),
            mine: q('tt-mine'), mineWord: q('tt-mine-word'), theirs: q('tt-theirs'), theirsWord: q('tt-theirs-word'),
            caret: q('caret'), ghost: q('bot-caret'),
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
        onMp('shooter-start', function (d) {
            if (!match || !match.online || !d) return;
            match.startPerf = performance.now() + (Number(d.startAt) - Number(d.serverNow));
            setHint('');
        });
        onMp('tug-prog', live(onProg));
        onMp('tug-pull', live(onPullMsg));
        onMp('tug-reject', live(onReject));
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
            toast('Your Tug of Type invite expired');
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
                ? window.__usertypoShooterMatch : { roomId: roomParam, game: 'tug' };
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
        prev = { g: null, c: null, w: 0, h: 0, shift: 0, at: 0, from: 0, to: 0 };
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
        if (window.usertypoTugOfType === api) delete window.usertypoTugOfType;
    }

    // Read-only snapshot for debugging from the console.
    function peek() {
        return {
            view: view, state: state, waiting: waiting,
            match: match ? {
                online: match.online, me: match.me, opp: match.oppName, word: match.words[match.idx], idx: match.idx,
                prog: match.prog.slice(), pos: match.pos, wins: match.wins.slice(), xp: match.xp.slice(), coins: match.coins.slice(),
                bot: match.bot ? Math.round(match.bot.wpm) : null, result: match.result, rematch: match.rematch,
                shown: Math.round(match.shownShift * 100) / 100, typed: match.typed,
                cps: Math.round(match.cps * 10) / 10, botBase: match.bot ? Math.round(match.bot.base * 100) / 100 : null,
            } : null,
        };
    }

    var api = { mount: mount, unmount: unmount, destroy: destroy, peek: peek, isMounted: function () { return !!el; } };
    window.usertypoTugOfType = api;
})();
