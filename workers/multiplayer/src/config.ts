import { normalizeStake } from './coins';

export const LIMITS = Object.freeze({
  maxPlayersPerRoom: 8,
  maxActiveRooms: 250,
  maxPublicListings: 250,
  maxInvites: 500,
  maxPayloadBytes: 1024,
  maxEventsPerWindow: 80,
  rateWindowMs: 10_000,
  inviteTtlMs: 30_000,
  listingTtlMs: 30_000,
  joinTtlMs: 60_000,
  /** A race player whose sockets all close is removed after this long unless they reconnect. */
  reconnectGraceMs: 10_000,
  finishedRoomTtlMs: 5 * 60_000,
  /** Custom rooms close after this long with no player action. */
  roomInactivityMs: 15 * 60_000,
  minReadyToStart: 3,
  minReturnToLobby: 2,
  countdownSeconds: 5,
  maxRetainedSnapshots: 32,
  maxConnectionsPerIp: 20,
  maxConnectAttemptsPerIpWindow: 40,
  connectAttemptWindowMs: 60_000,
  maxSocketsPerUser: 8,
  maxBurstWpm: 280,
  maxSustainedWpm: 220,
});

/** Multiplayer races are always timed. */
export type Mode = 'time';

export interface RaceConfig {
  mode: Mode;
  amount: number;
  lang: string;
  punct: boolean;
  nums: boolean;
  /** Coins each player puts in (0 = free). Duels: coins.ts STAKE_OPTIONS; rooms: 0 to 1000. */
  stake: number;
}

export function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

export function normalizeConfig(input: unknown): RaceConfig {
  const raw = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const allowedAmounts = [15, 30, 60, 120];
  const parsed = Number.parseInt(String(raw.amount), 10);
  let amount = 30;
  if (Number.isFinite(parsed)) {
    amount = allowedAmounts.reduce((best, value) => (
      Math.abs(value - parsed) < Math.abs(best - parsed) ? value : best
    ), allowedAmounts[0]);
  }
  // Multiplayer races are English-only regardless of the host's solo language setting.
  return Object.freeze({
    mode: 'time',
    amount,
    lang: 'english',
    punct: raw.punct === true || raw.punct === 1 || raw.punct === '1',
    nums: raw.nums === true || raw.nums === 1 || raw.nums === '1',
    stake: normalizeStake(raw.stake),
  });
}

export function configKey(config: RaceConfig): string {
  return [
    config.mode,
    config.amount,
    config.lang,
    config.punct ? 1 : 0,
    config.nums ? 1 : 0,
    Number(config.stake) || 0,
  ].join(':');
}

/** Wire format expected by the SPA. */
export function serializeConfig(config: RaceConfig): [string, number, string, number, number, number] {
  return [
    config.mode,
    config.amount,
    config.lang,
    config.punct ? 1 : 0,
    config.nums ? 1 : 0,
    Number(config.stake) || 0,
  ];
}
