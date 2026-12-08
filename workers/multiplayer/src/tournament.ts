/**
 * Tournaments: knockout brackets of 1v1 series (best of 1, 3 or 5).
 *
 * One tournament lives on its own race DO (room type 'tournament'). Each series is a
 * duel on its own race DO (room type 'tmatch'). The tournament DO builds the bracket,
 * starts each series when both players are known, and pays out at the end.
 */

export const TOURNAMENT_SIZES = [4, 8, 16] as const;
export const TOURNAMENT_BEST_OF = [1, 3, 5] as const;
/** Tournament entry: slider to 1000, custom box up to 10000 (steps of 10). */
export const MAX_TOURNAMENT_STAKE = 10_000;
/** Global countdown when the bracket is set. */
export const TOURNAMENT_START_SECONDS = 5;
/** Stats screen between games of a series before the next game starts. */
export const SERIES_NEXT_GAME_MS = 10_000;
/** After this many ties in a row, a random player goes through. */
export const SERIES_MAX_TIES = 3;
/** A player who doesn't open their series match within this long forfeits it. */
export const SERIES_JOIN_MS = 30_000;
/** Finished tournaments stay readable (final bracket) for this long. */
export const TOURNAMENT_KEEP_MS = 30 * 60_000;

export type TournamentPhase = 'waiting' | 'countdown' | 'running' | 'finished';

export interface TMatch {
  id: string;
  round: number;
  slot: number;
  a: string | null;
  b: string | null;
  winner: string | null;
  score: [number, number];
  /** Race DO room id of the series (null until both players are known). */
  roomId: string | null;
  status: 'pending' | 'live' | 'done';
  /** How it was decided: won | forfeit | inactive | random | bye */
  note?: string;
}

export interface TournamentData {
  size: number;
  bestOf: number;
  phase: TournamentPhase;
  rounds: TMatch[][];
  countdownEndsAt: number | null;
  /** Players who left after the bracket was set (their next series is a walkover). */
  forfeited: string[];
  /** Knocked out, in order. */
  eliminated: string[];
  /** userId -> coins paid at the end. */
  payouts: Record<string, number> | null;
  /** userId -> final place (1, 2, 3 = semi-final loser, ...). */
  places: Record<string, number>;
  finishedAt: number | null;
  /** Players whose entry is locked in their wallet (waiting room). */
  locked: string[];
}

/** Per-series state on a tmatch race DO. */
export interface SeriesData {
  tournamentId: string;
  matchId: string;
  round: number;
  rounds: number;
  bestOf: number;
  wins: Record<string, number>;
  ties: number;
  game: number;
  done: boolean;
  winnerId: string | null;
  reason: string;
  nextGameAt: number | null;
}

export function normalizeTournamentSize(value: unknown): number {
  const n = Math.floor(Number(value) || 0);
  return (TOURNAMENT_SIZES as readonly number[]).includes(n) ? n : 8;
}

export function normalizeBestOf(value: unknown): number {
  const n = Math.floor(Number(value) || 0);
  return (TOURNAMENT_BEST_OF as readonly number[]).includes(n) ? n : 3;
}

export function normalizeTournamentStake(value: unknown): number {
  const n = Math.round((Number(value) || 0) / 10) * 10;
  return Math.max(0, Math.min(MAX_TOURNAMENT_STAKE, n));
}

export function winsNeeded(bestOf: number): number {
  return Math.floor(bestOf / 2) + 1;
}

function shuffle<T>(list: T[]): T[] {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    const j = buf[0] % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function randomPick<T>(list: T[]): T {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return list[buf[0] % list.length];
}

/** Fully random first round; later rounds are filled in as series finish. */
export function buildBracket(playerIds: string[], makeId: () => string): TMatch[][] {
  const order = shuffle(playerIds);
  const rounds: TMatch[][] = [];
  let count = order.length / 2;
  let round = 0;
  while (count >= 1) {
    const matches: TMatch[] = [];
    for (let slot = 0; slot < count; slot += 1) {
      matches.push({
        id: makeId(),
        round,
        slot,
        a: round === 0 ? order[slot * 2] : null,
        b: round === 0 ? order[slot * 2 + 1] : null,
        winner: null,
        score: [0, 0],
        roomId: null,
        status: 'pending',
      });
    }
    rounds.push(matches);
    count /= 2;
    round += 1;
  }
  return rounds;
}

/**
 * Prize split. 4 players: 1st 65%, 2nd 25%. 8 or 16: 1st 50%, 2nd 25%, each semi-final
 * loser 7.5%. The rest (10%) is the house fee.
 */
export function tournamentPayouts(
  pot: number,
  size: number,
  places: Record<string, number>,
  paying: Set<string>,
): Record<string, number> {
  const out: Record<string, number> = {};
  if (pot <= 0) return out;
  const shares: Record<number, number> = size <= 4
    ? { 1: 0.65, 2: 0.25 }
    : { 1: 0.50, 2: 0.25, 3: 0.075 };
  for (const [uid, place] of Object.entries(places)) {
    const share = shares[place];
    if (!share || !paying.has(uid)) continue;
    out[uid] = Math.floor(pot * share);
  }
  return out;
}
