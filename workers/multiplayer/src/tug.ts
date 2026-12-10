/**
 * Tug of Type 2-player: both players type the same word; the first to finish
 * it pulls the rope one space their way.
 *
 * The rope starts in the middle (`pos` 0). Player 0 pulls it toward +1, player
 * 1 toward -1. When it reaches ±TUG_SPACES the losing player has been pulled
 * to the middle and the match ends. After TUG_CAP_MS the side the rope is on
 * wins (the middle is a draw).
 *
 * Every letter is a `tug:key [roomId, wordIndex, count]`; the server is the
 * referee (count goes up by one, only on the current word). Finishing the
 * current word first pulls the rope, and both players move on to the next.
 *
 * Shares the lobby (listings, invites, rematch with `game: 'tug'`) and the
 * match DO plumbing (join, leave, disconnect, alarms) with Type Shooter.
 * Keep the rules in step with minigames/src/tug-of-type/game.js, which runs
 * them locally for matches against the bot.
 */
import type { ShooterPlayer } from './shooter';

export const TUG_SPACES = 6;
export const TUG_NEXT_MS = 500;      // the next word shows this long after a pull
export const TUG_CAP_MS = 3 * 60_000;
export const TUG_WORD_COINS = 2;      // per word you win
export const TUG_WIN_COINS = 20;      // for winning the match

export interface TugRoom {
  game: 'tug';
  id: string;
  goal: number;            // unused (the shooter's coin goal); 0
  players: [ShooterPlayer, ShooterPlayer];
  joined: [boolean, boolean];
  left: [boolean, boolean];
  state: 'waiting' | 'running' | 'finished' | 'disposed';
  createdAt: number;
  startAt: number;
  words: string[];
  idx: number;             // the word both are typing
  nextAt?: number;         // letters for it count only from here (the pause after a pull)
  prog: [number, number];  // letters typed on it
  pos: number;             // + toward player 0, - toward player 1
  wins: [number, number];
  letters: [number, number];
  xp: [number, number];
  coins: [number, number];
  winner: number;          // -1 draw / none
  reason: string;
}

/** A long shuffled run of the home page's English words (3-9 letters, no quick repeats). */
export function buildTugWords(list: string[], n = 400): string[] {
  const pool = list.filter((w) => typeof w === 'string' && /^[a-z]{3,9}$/.test(w));
  const src = pool.length ? pool : ['type', 'pull', 'rope', 'fast', 'word', 'hand', 'team', 'grip'];
  const out: string[] = [];
  while (out.length < n) {
    const w = src[Math.floor(Math.random() * src.length)];
    if (out.slice(-12).includes(w) && src.length > 12) continue;
    out.push(w);
  }
  return out;
}

export function createTugRoom(id: string, players: [ShooterPlayer, ShooterPlayer], words: string[]): TugRoom {
  return {
    game: 'tug',
    id,
    goal: 0,
    players,
    joined: [false, false],
    left: [false, false],
    state: 'waiting',
    createdAt: Date.now(),
    startAt: 0,
    words,
    idx: 0,
    prog: [0, 0],
    pos: 0,
    wins: [0, 0],
    letters: [0, 0],
    xp: [0, 0],
    coins: [0, 0],
    winner: -1,
    reason: '',
  };
}

export type TugKeyResult =
  | { ok: false; reason: string; prog?: number }
  | { ok: true; count: number; pulled: boolean; finished: boolean };

export function applyTugKey(room: TugRoom, p: number, idx: number, count: number, now: number): TugKeyResult {
  if (room.state !== 'running' || now < room.startAt) return { ok: false, reason: 'not_running' };
  if (idx !== room.idx) return { ok: false, reason: 'stale', prog: 0 };
  if (room.nextAt && now < room.nextAt) return { ok: false, reason: 'early', prog: room.prog[p] };
  const word = room.words[room.idx] || '';
  if (count !== room.prog[p] + 1 || count > word.length) return { ok: false, reason: 'seq', prog: room.prog[p] };
  room.prog[p] = count;
  room.letters[p] += 1;
  room.xp[p] += 1;
  if (count < word.length) return { ok: true, count, pulled: false, finished: false };
  // First to finish the word: the rope comes one space their way.
  room.wins[p] += 1;
  room.coins[p] += TUG_WORD_COINS;
  room.pos += p === 0 ? 1 : -1;
  room.idx += 1;
  room.prog = [0, 0];
  room.nextAt = now + TUG_NEXT_MS;
  let finished = false;
  if (Math.abs(room.pos) >= TUG_SPACES) {
    finishTug(room, p, 'pulled');
    finished = true;
  } else if (room.idx >= room.words.length) {
    finishTugByTime(room);
    finished = true;
  }
  return { ok: true, count, pulled: true, finished };
}

export function finishTug(room: TugRoom, winner: number, reason: string) {
  if (room.state === 'finished' || room.state === 'disposed') return;
  room.state = 'finished';
  room.winner = winner;
  room.reason = reason;
  if (winner >= 0) room.coins[winner] += TUG_WIN_COINS;
}

/** Time's up: the side the rope is on wins; the middle is a draw. */
export function finishTugByTime(room: TugRoom) {
  finishTug(room, room.pos > 0 ? 0 : room.pos < 0 ? 1 : -1, 'time');
}

export function tugEndPayload(room: TugRoom) {
  return {
    roomId: room.id,
    game: 'tug',
    winner: room.winner,
    reason: room.reason,
    coins: room.coins,
    xp: room.xp,
    letters: room.letters,
    wins: room.wins,
    pos: room.pos,
  };
}

export function tugRoomPayload(room: TugRoom) {
  return {
    game: 'tug',
    id: room.id,
    players: room.players,
    state: room.state,
    startAt: room.startAt,
    words: room.words,
    idx: room.idx,
    prog: room.prog,
    pos: room.pos,
    wins: room.wins,
    xp: room.xp,
    coins: room.coins,
  };
}
