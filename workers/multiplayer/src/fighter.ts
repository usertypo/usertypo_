/**
 * Type Fighter 2-player: both players type the same word, as in Tug of Type.
 * The first to finish it moves both of them on to the next word.
 *
 * The fight keeps the original game's rules (Keyclash, games/type-fighter):
 * - 100 HP each, rounds of FIGHT_ROUND_MS, best of 3 (first to 2 rounds).
 * - Every correct letter is a swing. It lands (takes HP) only while you are
 *   typing faster than your rival: pace = letters in the last 5 seconds.
 *   Damage by the clean streak: launcher (every 24th) 3, jab 1, the rest 2.
 * - A wrong letter breaks the clean streak (`fighter:miss`).
 * - 40 correct letters fill the EX meter; `fighter:ex` spends it for
 *   EX_DAMAGE. No other hit lands while an EX plays (FIGHT_EX_MS).
 * - A round ends at 0 HP (KO) or when time is up (more HP wins; even is a
 *   draw and nobody gets the round). The next round starts after a break.
 *
 * Every letter is a `fighter:key [roomId, round, wordIndex, count]`; the
 * server is the referee (count goes up by one, only on the current word).
 * Shares the lobby and the match DO plumbing with Type Shooter, Tug of Type
 * and Type Bomb. Keep the rules in step with minigames/src/type-fighter/game.js,
 * which runs them locally for matches against the bot.
 */
import type { ShooterPlayer } from './shooter';

export const FIGHT_HP = 100;
export const FIGHT_ROUND_MS = 60_000;
export const FIGHT_COUNT_MS = 3_200;    // the 3-2-1 before each round
export const FIGHT_BREAK_MS = 3_000;    // the round's result shows this long
export const FIGHT_NEXT_MS = 250;       // the next word shows this long after one is typed
export const FIGHT_EX_MAX = 40;
export const FIGHT_EX_DAMAGE = 6;
export const FIGHT_EX_MS = 1_300;
export const FIGHT_PACE_MS = 5_000;
export const FIGHT_ROUNDS_TO_WIN = 2;
export const FIGHT_MAX_ROUNDS = 5;      // after this many (draws), the rounds won decide
export const FIGHT_ROUND_COINS = 5;     // per round you win
export const FIGHT_WIN_COINS = 20;      // for winning the match
export const FIGHTERS = ['kurapika', 'scythe-warrior', 'gaban', 'chainsaw-fighter', 'spiked-club-fighter'] as const;

export interface FighterRoom {
  game: 'fighter';
  id: string;
  goal: number;            // unused (the shooter's coin goal); 0
  players: [ShooterPlayer, ShooterPlayer];
  joined: [boolean, boolean];
  left: [boolean, boolean];
  state: 'waiting' | 'running' | 'finished' | 'disposed';
  createdAt: number;
  startAt: number;         // this round's fight starts (after its countdown)
  fighters: [string, string];
  words: string[];
  idx: number;             // the word both are typing
  nextAt: number;          // letters for it count only from here
  prog: [number, number];
  round: number;
  roundEnd: number;
  between: boolean;        // the round is over; the next one is on its way
  roundWinner: number;     // the last round's winner (-1 draw)
  hp: [number, number];
  meter: [number, number];
  clean: [number, number];
  recent: [number[], number[]];
  exUntil: number;
  exBy: number;
  rounds: [number, number];
  letters: [number, number];
  damage: [number, number];
  xp: [number, number];
  coins: [number, number];
  winner: number;          // -1 draw / none
  reason: string;
}

export function normalizeFighter(raw: unknown): string {
  return (FIGHTERS as readonly string[]).includes(String(raw)) ? String(raw) : 'gaban';
}

export function createFighterRoom(id: string, players: [ShooterPlayer, ShooterPlayer], words: string[]): FighterRoom {
  return {
    game: 'fighter',
    id,
    goal: 0,
    players,
    joined: [false, false],
    left: [false, false],
    state: 'waiting',
    createdAt: Date.now(),
    startAt: 0,
    fighters: ['gaban', 'scythe-warrior'],
    words,
    idx: 0,
    nextAt: 0,
    prog: [0, 0],
    round: 0,
    roundEnd: 0,
    between: false,
    roundWinner: -1,
    hp: [FIGHT_HP, FIGHT_HP],
    meter: [0, 0],
    clean: [0, 0],
    recent: [[], []],
    exUntil: 0,
    exBy: -1,
    rounds: [0, 0],
    letters: [0, 0],
    damage: [0, 0],
    xp: [0, 0],
    coins: [0, 0],
    winner: -1,
    reason: '',
  };
}

/** The move a clean streak makes (the original getAttackMove) and the damage it does. */
export function fighterMove(clean: number): string {
  if (clean > 0 && clean % 24 === 0) return 'launcher';
  if (clean > 0 && clean % 16 === 0) return 'overhead';
  if (clean > 0 && clean % 12 === 0) return 'sweep';
  return clean > 0 && clean % 6 === 0 ? 'thrust' : 'jab';
}
export function fighterDamage(move: string): number {
  return move === 'launcher' ? 3 : move === 'jab' ? 1 : 2;
}

/** Words a minute over the last 5 seconds of this round. */
export function fighterPace(room: FighterRoom, p: number, now: number): number {
  const recent = room.recent[p];
  while (recent.length && recent[0] <= now - FIGHT_PACE_MS) recent.shift();
  const elapsed = Math.min(FIGHT_PACE_MS, Math.max(1000, now - room.startAt));
  return Math.round((recent.length / 5 / elapsed) * 60000);
}

/** A round: fresh HP and meters, a fresh word; the fight starts at `startAt`. */
export function startFighterRound(room: FighterRoom, round: number, startAt: number) {
  room.round = round;
  room.startAt = startAt;
  room.roundEnd = startAt + FIGHT_ROUND_MS;
  room.between = false;
  room.hp = [FIGHT_HP, FIGHT_HP];
  room.meter = [0, 0];
  room.clean = [0, 0];
  room.recent = [[], []];
  room.exUntil = 0;
  room.exBy = -1;
  if (round > 1) room.idx += 1;
  room.prog = [0, 0];
  room.nextAt = startAt;
}

export type FighterKeyResult =
  | { ok: false; reason: string; prog?: number }
  | { ok: true; count: number; done: boolean; move: string; damage: number; roundOver: boolean };

export function applyFighterKey(room: FighterRoom, p: number, round: number, idx: number, count: number, now: number): FighterKeyResult {
  if (room.state !== 'running' || room.between || round !== room.round || now < room.startAt) return { ok: false, reason: 'not_running' };
  if (now >= room.roundEnd) return { ok: false, reason: 'time' };
  if (idx !== room.idx) return { ok: false, reason: 'stale', prog: 0 };
  if (now < room.nextAt) return { ok: false, reason: 'early', prog: room.prog[p] };
  const word = room.words[room.idx] || '';
  if (count !== room.prog[p] + 1 || count > word.length) return { ok: false, reason: 'seq', prog: room.prog[p] };
  const o = 1 - p;
  room.prog[p] = count;
  room.letters[p] += 1;
  room.xp[p] += 1;
  room.meter[p] = Math.min(FIGHT_EX_MAX, room.meter[p] + 1);
  room.clean[p] += 1;
  room.recent[p].push(now);
  const move = fighterMove(room.clean[p]);
  let damage = 0;
  // A swing lands only while you are the faster typist, and never during an EX.
  if (now >= room.exUntil && fighterPace(room, p, now) > fighterPace(room, o, now)) {
    damage = Math.min(room.hp[o], fighterDamage(move));
    room.hp[o] -= damage;
    room.damage[p] += damage;
  }
  const done = count >= word.length;
  if (done) {
    room.idx += 1;
    room.prog = [0, 0];
    room.nextAt = now + FIGHT_NEXT_MS;
  }
  let roundOver = false;
  if (room.hp[o] <= 0) {
    endFighterRound(room, p, 'ko', now);
    roundOver = true;
  }
  return { ok: true, count, done, move, damage, roundOver };
}

/** A wrong letter: the clean streak starts again. */
export function applyFighterMiss(room: FighterRoom, p: number, round: number) {
  if (room.state !== 'running' || room.between || round !== room.round) return false;
  room.clean[p] = 0;
  return true;
}

export type FighterExResult = { ok: false } | { ok: true; damage: number; roundOver: boolean };

/** The EX special: a full meter for EX_DAMAGE, and no other hit lands while it plays. */
export function applyFighterEx(room: FighterRoom, p: number, round: number, now: number): FighterExResult {
  if (room.state !== 'running' || room.between || round !== room.round || now < room.startAt || now >= room.roundEnd) return { ok: false };
  if (room.meter[p] < FIGHT_EX_MAX || now < room.exUntil) return { ok: false };
  const o = 1 - p;
  room.meter[p] = 0;
  room.exUntil = now + FIGHT_EX_MS;
  room.exBy = p;
  const damage = Math.min(room.hp[o], FIGHT_EX_DAMAGE);
  room.hp[o] -= damage;
  room.damage[p] += damage;
  let roundOver = false;
  if (room.hp[o] <= 0) {
    endFighterRound(room, p, 'ko', now);
    roundOver = true;
  }
  return { ok: true, damage, roundOver };
}

/**
 * The round is over (`winner` -1 for a draw). Either the match is decided or
 * the next round is set to start after the break and its countdown.
 */
export function endFighterRound(room: FighterRoom, winner: number, reason: string, now: number) {
  if (room.between || room.state !== 'running') return;
  room.between = true;
  room.reason = reason;
  room.roundWinner = winner;
  if (winner >= 0) {
    room.rounds[winner] += 1;
    room.coins[winner] += FIGHT_ROUND_COINS;
  }
  if (room.rounds[0] >= FIGHT_ROUNDS_TO_WIN || room.rounds[1] >= FIGHT_ROUNDS_TO_WIN) {
    finishFighter(room, room.rounds[0] > room.rounds[1] ? 0 : 1, reason);
    return;
  }
  if (room.round >= FIGHT_MAX_ROUNDS) {
    const [a, b] = room.rounds;
    finishFighter(room, a > b ? 0 : b > a ? 1 : -1, 'rounds');
    return;
  }
  room.startAt = now + FIGHT_BREAK_MS + FIGHT_COUNT_MS;
}

/** After a round that did not decide the match: set up the next one (it starts at room.startAt). */
export function nextFighterRound(room: FighterRoom) {
  if (room.state === 'running' && room.between) startFighterRound(room, room.round + 1, room.startAt);
}

/**
 * The round's result, for `fighter:ko`:
 * [round, winner, reason, rounds0, rounds1, hp0, hp1, coins0, coins1, nextStartIn (-1: the match is over), wordIndex]
 * The next round starts on wordIndex + 1.
 */
export function fighterKoPayload(room: FighterRoom, now: number) {
  const winner = room.roundWinner;
  const next = room.state === 'running' ? room.startAt - now : -1;
  return [room.round, winner, room.reason, room.rounds[0], room.rounds[1], room.hp[0], room.hp[1], room.coins[0], room.coins[1], next, room.idx];
}

/** Time's up: more HP wins the round; even is a draw. */
export function endFighterRoundByTime(room: FighterRoom, now: number) {
  const [a, b] = room.hp;
  endFighterRound(room, a > b ? 0 : b > a ? 1 : -1, 'time', now);
}

export function finishFighter(room: FighterRoom, winner: number, reason: string) {
  if (room.state === 'finished' || room.state === 'disposed') return;
  room.state = 'finished';
  room.between = true;
  room.winner = winner;
  room.reason = reason;
  if (winner >= 0) room.coins[winner] += FIGHT_WIN_COINS;
}

export function fighterEndPayload(room: FighterRoom) {
  return {
    roomId: room.id,
    game: 'fighter',
    winner: room.winner,
    reason: room.reason,
    coins: room.coins,
    xp: room.xp,
    letters: room.letters,
    rounds: room.rounds,
    damage: room.damage,
    hp: room.hp,
  };
}

export function fighterRoomPayload(room: FighterRoom) {
  return {
    game: 'fighter',
    id: room.id,
    players: room.players,
    state: room.state,
    startAt: room.startAt,
    fighters: room.fighters,
    words: room.words,
    idx: room.idx,
    prog: room.prog,
    round: room.round,
    roundEnd: room.roundEnd,
    between: room.between,
    hp: room.hp,
    meter: room.meter,
    rounds: room.rounds,
    xp: room.xp,
    coins: room.coins,
  };
}
