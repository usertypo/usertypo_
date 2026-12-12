/**
 * Type Bomb 2-player: a hot potato with a word.
 *
 * Best of 3 rounds. Each round the bomb is thrown from the middle to the
 * round's first holder (random in round 1, then the other player each round).
 * Only the holder gets the word (`bomb:word`, sent to them alone, never to the
 * other player). Typing it throws the bomb to the other player, who then gets
 * the same word. Once both have typed it, the next word is dealt. Words get
 * longer the longer the round lasts.
 *
 * The fuse (5-45 s from the round's first throw) is picked here and never sent.
 * `bomb:blink` goes out 1 s before it ends. If the bomb is in the air when the
 * fuse ends, it lands first and then goes off. Whoever holds it loses the round.
 *
 * Nobody may hold the bomb longer than 3 s (BOMB_HOLD_MS, counted from when it
 * lands in their hands): then it goes off in their hands too. Clients blink it
 * for the last second themselves (they know when it landed). Keys get a short
 * grace (BOMB_HOLD_GRACE_MS) for the trip to the server.
 *
 * Every letter is a `bomb:key [roomId, round, wordIdx, count]` from the holder;
 * the server is the referee (count goes up by one, only for the holder, only
 * after the bomb has landed).
 *
 * Shares the lobby and the match DO plumbing with Type Shooter and Tug of Type
 * (game 'bomb'). Keep the rules in step with minigames/src/type-bomb/game.js,
 * which runs them locally for matches against the bot.
 */
import type { ShooterPlayer } from './shooter';

export const BOMB_ROUNDS_TO_WIN = 2;    // best of 3
export const BOMB_FUSE_MIN_MS = 5_000;
export const BOMB_FUSE_MAX_MS = 45_000;
export const BOMB_BLINK_MS = 1_000;     // the bomb blinks this long before it goes off
export const BOMB_FLIGHT_MS = 550;      // a throw, from leaving one pair of hands to landing
export const BOMB_COUNT_MS = 3_200;     // the 3-2-1 before a round
export const BOMB_AFTER_BOOM_MS = 2_600; // the blast plays before the next round's countdown
export const BOMB_HOLD_MS = 3_000;      // the longest anyone may hold the bomb
export const BOMB_HOLD_GRACE_MS = 250;  // keys sent in time still count after their trip here
export const BOMB_WORD_COINS = 2;       // per word you type
export const BOMB_WIN_COINS = 20;       // for winning the match

export interface BombRoom {
  game: 'bomb';
  id: string;
  goal: number;            // unused; 0
  players: [ShooterPlayer, ShooterPlayer];
  joined: [boolean, boolean];
  left: [boolean, boolean];
  state: 'waiting' | 'running' | 'finished' | 'disposed';
  createdAt: number;
  startAt: number;         // the first round's throw
  pool: string[];          // words to deal from
  round: number;           // 0-based
  first: number;           // who got the bomb first this round
  throwAt: number;         // this round's first throw (word lengths and the fuse count from here)
  fuseAt: number;          // secret: when the bomb goes off
  holder: number;
  landAt: number;          // the bomb is in the air until here; keys count from here
  pass: number;            // counts throws this round (stale hold alarms are ignored)
  word: string;
  wordIdx: number;         // counts every word dealt in the match
  typedBy: [boolean, boolean];
  prog: number;            // the holder's letters on the word
  roundsWon: [number, number];
  letters: [number, number];
  xp: [number, number];
  coins: [number, number];
  boomed: boolean;         // this round's bomb went off
  cause: string;           // why it went off: 'fuse' or 'hold'
  winner: number;
  reason: string;
}

/** The home page's English words, 3-9 letters. */
export function buildBombPool(list: string[]): string[] {
  const pool = list.filter((w) => typeof w === 'string' && /^[a-z]{3,9}$/.test(w));
  return pool.length >= 20 ? pool : ['bomb', 'fuse', 'pass', 'throw', 'catch', 'spark', 'boom', 'quick', 'hot', 'potato',
    'tick', 'blast', 'flame', 'hands', 'swift', 'shout', 'light', 'smoke', 'burst', 'chase', 'circle', 'gather'];
}

/** Longer words the longer the round has lasted. */
export function bombLengths(ms: number): [number, number] {
  if (ms < 8_000) return [3, 4];
  if (ms < 16_000) return [4, 5];
  if (ms < 24_000) return [5, 6];
  if (ms < 32_000) return [6, 7];
  return [7, 9];
}

export function pickBombWord(pool: string[], ms: number, avoid: string): string {
  const [lo, hi] = bombLengths(ms);
  const fit = pool.filter((w) => w.length >= lo && w.length <= hi && w !== avoid);
  const src = fit.length ? fit : pool;
  return src[Math.floor(Math.random() * src.length)] || 'bomb';
}

export function createBombRoom(id: string, players: [ShooterPlayer, ShooterPlayer], pool: string[]): BombRoom {
  return {
    game: 'bomb', id, goal: 0, players,
    joined: [false, false], left: [false, false],
    state: 'waiting', createdAt: Date.now(), startAt: 0,
    pool, round: 0, first: -1, throwAt: 0, fuseAt: 0, holder: -1, landAt: 0, pass: 0, cause: '',
    word: '', wordIdx: -1, typedBy: [false, false], prog: 0,
    roundsWon: [0, 0], letters: [0, 0], xp: [0, 0], coins: [0, 0],
    boomed: false, winner: -1, reason: '',
  };
}

/** Set up a round whose first throw leaves the middle at `throwAt`. */
export function startBombRound(room: BombRoom, round: number, throwAt: number) {
  room.round = round;
  room.first = round === 0 ? (Math.random() < 0.5 ? 0 : 1) : 1 - room.first;
  room.holder = room.first;
  room.throwAt = throwAt;
  room.landAt = throwAt + BOMB_FLIGHT_MS;
  room.pass = 0;
  room.cause = '';
  room.fuseAt = throwAt + BOMB_FUSE_MIN_MS + Math.floor(Math.random() * (BOMB_FUSE_MAX_MS - BOMB_FUSE_MIN_MS + 1));
  room.word = pickBombWord(room.pool, 0, room.word);
  room.wordIdx += 1;
  room.typedBy = [false, false];
  room.prog = 0;
  room.boomed = false;
}

export type BombKeyResult =
  | { ok: false; reason: string; prog?: number }
  | { ok: true; count: number; passed: boolean; newWord: boolean };

export function applyBombKey(room: BombRoom, p: number, round: number, wordIdx: number, count: number, now: number): BombKeyResult {
  if (room.state !== 'running' || room.boomed) return { ok: false, reason: 'not_running' };
  if (round !== room.round || wordIdx !== room.wordIdx || p !== room.holder) return { ok: false, reason: 'stale', prog: 0 };
  if (now < room.landAt) return { ok: false, reason: 'early', prog: room.prog };
  if (now > room.landAt + BOMB_HOLD_MS + BOMB_HOLD_GRACE_MS) return { ok: false, reason: 'held', prog: room.prog };
  if (count !== room.prog + 1 || count > room.word.length) return { ok: false, reason: 'seq', prog: room.prog };
  room.prog = count;
  room.letters[p] += 1;
  room.xp[p] += 1;
  if (count < room.word.length) return { ok: true, count, passed: false, newWord: false };
  // Typed it: the bomb goes to the other player. Once both have typed this word, deal the next.
  room.coins[p] += BOMB_WORD_COINS;
  room.typedBy[p] = true;
  room.holder = 1 - p;
  room.prog = 0;
  room.landAt = now + BOMB_FLIGHT_MS;
  room.pass += 1;
  let newWord = false;
  if (room.typedBy[0] && room.typedBy[1]) {
    room.word = pickBombWord(room.pool, now - room.throwAt, room.word);
    room.wordIdx += 1;
    room.typedBy = [false, false];
    newWord = true;
  }
  return { ok: true, count, passed: true, newWord };
}

/** The fuse ran out. Returns false if the bomb is still in the air (go off when it lands). */
export function bombGoesOff(room: BombRoom, now: number): boolean {
  if (now < room.landAt) return false;
  boom(room, 'fuse');
  return true;
}

/** When the current holder's time is up (with the grace for their last key). */
export function bombHoldEnds(room: BombRoom): number {
  return room.landAt + BOMB_HOLD_MS + BOMB_HOLD_GRACE_MS;
}

/** The hold alarm for throw `pass`. Returns true if the bomb went off in the holder's hands. */
export function bombHeldTooLong(room: BombRoom, round: number, pass: number, now: number): boolean {
  if (room.state !== 'running' || room.boomed || round !== room.round || pass !== room.pass) return false;
  if (now < bombHoldEnds(room)) return false;
  boom(room, 'hold');
  return true;
}

function boom(room: BombRoom, cause: string) {
  room.boomed = true;
  room.cause = cause;
  const loser = room.holder;
  room.roundsWon[1 - loser] += 1;
  if (room.roundsWon[1 - loser] >= BOMB_ROUNDS_TO_WIN) finishBomb(room, 1 - loser, 'boom');
}

export function finishBomb(room: BombRoom, winner: number, reason: string) {
  if (room.state === 'finished' || room.state === 'disposed') return;
  room.state = 'finished';
  room.winner = winner;
  room.reason = reason;
  if (winner >= 0) room.coins[winner] += BOMB_WIN_COINS;
}

export function bombEndPayload(room: BombRoom) {
  return {
    roomId: room.id, game: 'bomb', winner: room.winner, reason: room.reason,
    coins: room.coins, xp: room.xp, letters: room.letters, wins: room.roundsWon,
    round: room.round, loser: room.holder,
  };
}

/** What a player sees when they (re)join. The word only goes to its holder, once it has been thrown to them. */
export function bombRoomPayload(room: BombRoom, p: number, now: number) {
  const mine = room.state === 'running' && !room.boomed && room.holder === p && now >= room.landAt - BOMB_FLIGHT_MS;
  return {
    game: 'bomb', id: room.id, players: room.players, state: room.state,
    round: room.round, first: room.first, holder: room.holder,
    startIn: room.throwAt - now, landIn: room.landAt - now,
    wordIdx: room.wordIdx, word: mine ? room.word : '', prog: mine ? room.prog : 0,
    wins: room.roundsWon, xp: room.xp, coins: room.coins, boomed: room.boomed,
  };
}
