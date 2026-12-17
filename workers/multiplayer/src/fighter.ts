/**
 * Type Fighter 2-player: both players type the same word, as in Tug of Type.
 * The first to finish it moves both of them on to the next word.
 *
 * Rules (keep in step with minigames/src/type-fighter/game.js, which runs
 * them locally for matches against the bot):
 * - 100 HP each, rounds of FIGHT_ROUND_MS, best of 3 (first to 2 rounds).
 * - Whoever is ahead in the word attacks. Every correct letter typed while
 *   ahead charges an attack; it goes off every 2nd or 3rd such letter
 *   (2, 3, 2, 3, ...). Finishing the word first always attacks. Losing the
 *   lead or a wrong letter (`fighter:miss`) empties the charge.
 * - The attack's size is the lead at that moment: 1 letter ahead tier 1,
 *   2 ahead tier 2, 3 or more tier 3 (FIGHT_TIER_DAMAGE / _XP / _COINS).
 * - 20 correct letters fill the EX meter; `fighter:ex` spends it: EX_DAMAGE,
 *   the most XP and coins, and both move on to the next word after
 *   FIGHT_EX_MS (the screen blacks out and the rival is knocked down).
 * - 1 XP per correct letter as well; coins for each round and the match won.
 * - A round ends at 0 HP (KO) or when time is up (more HP wins; even is a
 *   draw and nobody gets the round). The next round starts after a break.
 *
 * Every letter is a `fighter:key [roomId, round, wordIndex, count]`; the
 * server is the referee (count goes up by one, only on the current word).
 * Shares the lobby and the match DO plumbing with Type Shooter, Tug of Type
 * and Type Bomb.
 */
import type { ShooterPlayer } from './shooter';

export const FIGHT_HP = 100;
export const FIGHT_ROUND_MS = 60_000;
export const FIGHT_COUNT_MS = 3_200;    // the 3-2-1 before each round
export const FIGHT_BREAK_MS = 3_000;    // the round's result shows this long
export const FIGHT_NEXT_MS = 250;       // the next word shows this long after one is typed
export const FIGHT_EX_MAX = 20;
export const FIGHT_EX_DAMAGE = 15;
export const FIGHT_EX_MS = 1_900;       // the EX plays this long; then the next word
export const FIGHT_EX_XP = 12;
export const FIGHT_EX_COINS = 5;
export const FIGHT_TIER_DAMAGE = [0, 2, 3, 5];
export const FIGHT_TIER_XP = [0, 2, 4, 6];
export const FIGHT_TIER_COINS = [0, 1, 2, 3];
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
  charge: [number, number];   // letters typed while ahead since the last attack
  strikes: [number, number];  // attacks made this round (2 / 3 letters alternate)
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
    charge: [0, 0],
    strikes: [0, 0],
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

/** Letters typed while ahead before the next attack: 2, 3, 2, 3, ... */
export function fighterNeed(strikes: number): number {
  return 2 + (strikes % 2);
}

/** A round: fresh HP and meters, a fresh word; the fight starts at `startAt`. */
export function startFighterRound(room: FighterRoom, round: number, startAt: number) {
  room.round = round;
  room.startAt = startAt;
  room.roundEnd = startAt + FIGHT_ROUND_MS;
  room.between = false;
  room.hp = [FIGHT_HP, FIGHT_HP];
  room.meter = [0, 0];
  room.charge = [0, 0];
  room.strikes = [0, 0];
  room.exUntil = 0;
  room.exBy = -1;
  if (round > 1) room.idx += 1;
  room.prog = [0, 0];
  room.nextAt = startAt;
}

export type FighterKeyResult =
  | { ok: false; reason: string; prog?: number }
  | { ok: true; count: number; done: boolean; tier: number; damage: number; roundOver: boolean };

function strike(room: FighterRoom, p: number, tier: number) {
  const o = 1 - p;
  const damage = Math.min(room.hp[o], FIGHT_TIER_DAMAGE[tier]);
  room.hp[o] -= damage;
  room.damage[p] += damage;
  room.xp[p] += FIGHT_TIER_XP[tier];
  room.coins[p] += FIGHT_TIER_COINS[tier];
  room.strikes[p] += 1;
  room.charge[p] = 0;
  return damage;
}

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
  const lead = room.prog[p] - room.prog[o];
  const done = count >= word.length;
  if (lead <= 0) room.charge[p] = 0;
  if (lead >= 0) room.charge[o] = 0;
  let tier = 0;
  let damage = 0;
  if (lead >= 1) {
    room.charge[p] += 1;
    if (done || room.charge[p] >= fighterNeed(room.strikes[p])) {
      tier = Math.min(3, lead);
      damage = strike(room, p, tier);
    }
  }
  if (done) {
    room.idx += 1;
    room.prog = [0, 0];
    room.charge = [0, 0];
    room.nextAt = now + FIGHT_NEXT_MS;
  }
  let roundOver = false;
  if (room.hp[o] <= 0) {
    endFighterRound(room, p, 'ko', now);
    roundOver = true;
  }
  return { ok: true, count, done, tier, damage, roundOver };
}

/** A wrong letter: the attack charge empties. */
export function applyFighterMiss(room: FighterRoom, p: number, round: number) {
  if (room.state !== 'running' || room.between || round !== room.round) return false;
  room.charge[p] = 0;
  return true;
}

export type FighterExResult = { ok: false } | { ok: true; damage: number; roundOver: boolean };

/** The EX special: a full meter for EX_DAMAGE; both move on to the next word after FIGHT_EX_MS. */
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
  room.xp[p] += FIGHT_EX_XP;
  room.coins[p] += FIGHT_EX_COINS;
  room.idx += 1;
  room.prog = [0, 0];
  room.charge = [0, 0];
  room.nextAt = room.exUntil;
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
