import type { Env, Profile } from './auth';
import {
  areBlocked,
  areFriends,
  authenticateHandshake,
  getProfile,
  hasBlocked,
} from './auth';
import { computeConsistencyFromSnapshots } from './consistency';
// Shared with the chat worker so every chat on the site filters the same words.
import { maskProfanity } from '../../chat/src/profanity.mjs';
import {
  LIMITS,
  normalizeConfig,
  configKey,
  serializeConfig,
  clampInteger,
  type RaceConfig,
} from './config';
import { createPrompt, loadWordList, type Prompt } from './prompt';
import {
  SHOOTER_CAP_MS,
  SHOOTER_COUNTDOWN_MS,
  SHOOTER_INVITE_TTL_MS,
  SHOOTER_JOIN_TTL_MS,
  SHOOTER_LISTING_TTL_MS,
  applyKey,
  buildShapes,
  createShooterRoom,
  endPayload,
  finishByTime,
  finishShooter,
  liveCubes,
  normalizeGoal,
  spawnCube,
  usePower,
  type ShooterPlayer,
  type ShooterRoom,
} from './shooter';
import {
  TUG_CAP_MS,
  applyTugKey,
  buildTugWords,
  createTugRoom,
  finishTug,
  finishTugByTime,
  tugEndPayload,
  tugRoomPayload,
  type TugRoom,
} from './tug';
import {
  FIGHT_COUNT_MS,
  applyFighterEx,
  applyFighterKey,
  applyFighterMiss,
  createFighterRoom,
  endFighterRoundByTime,
  fighterEndPayload,
  fighterKoPayload,
  fighterRoomPayload,
  finishFighter,
  nextFighterRound,
  normalizeFighter,
  startFighterRound,
  type FighterRoom,
} from './fighter';
import {
  BOMB_AFTER_BOOM_MS,
  BOMB_BLINK_MS,
  BOMB_COUNT_MS,
  applyBombKey,
  bombEndPayload,
  bombGoesOff,
  bombHeldTooLong,
  bombHoldEnds,
  bombRoomPayload,
  buildBombPool,
  createBombRoom,
  finishBomb,
  startBombRound,
  type BombRoom,
} from './bomb';

/** A match on a match DO: Type Shooter, Tug of Type, Type Bomb or Type Fighter (they share the lobby and plumbing). */
type MatchRoom = ShooterRoom | TugRoom | BombRoom | FighterRoom;
type MiniGame = 'shooter' | 'tug' | 'bomb' | 'fighter';
function miniGame(raw: unknown): MiniGame {
  return raw === 'tug' ? 'tug' : raw === 'bomb' ? 'bomb' : raw === 'fighter' ? 'fighter' : 'shooter';
}
import {
  MIN_ACTIVE_WORDS,
  SUSPECT_WPM,
  duelPayout,
  holdStake,
  normalizeRoomStake,
  paidStatus,
  refundAll,
  refundStake,
  roomPayouts,
  settleStakes,
  lockEntry,
  releaseEntry,
  releaseAllEntries,
  touchEntries,
  entryToStake,
} from './coins';
import {
  SERIES_JOIN_MS,
  SERIES_MAX_TIES,
  SERIES_NEXT_GAME_MS,
  TOURNAMENT_KEEP_MS,
  TOURNAMENT_START_SECONDS,
  buildBracket,
  normalizeBestOf,
  normalizeTournamentSize,
  normalizeTournamentStake,
  randomPick,
  tournamentPayouts,
  winsNeeded,
  type SeriesData,
  type TMatch,
  type TournamentData,
} from './tournament';

type RoomState = 'waiting' | 'countdown' | 'racing' | 'finished' | 'disposed';

interface Player {
  userId: string;
  index: number;
  name: string;
  avatarUrl: string;
  level: number;
  percentToNext: number;
  /** Player is on a phone/tablet (shown as a small icon next to their name). */
  mobile?: boolean;
  joined: boolean;
  ready: boolean;
  status: string;
  sequence: number;
  completedWords: number;
  totalKeystrokes: number;
  correctChars: number;
  wpm: number;
  accuracy: number;
  finalStats: {
    validChars?: number;
    rawChars?: number;
    errorsMade?: number;
    extraChars?: number;
    displaySeconds?: number;
    consistency?: number;
  } | null;
  finishedAt: number | null;
  /** Custom rooms: when this player started typing (late joiners join mid-race). Null = room.startsAt. */
  raceStartedAt?: number | null;
  leftMidGame: boolean;
  /** Paid matches: progress faster than SUSPECT_WPM (the round is refunded). */
  suspect?: boolean;
  snapshots: Array<[number, number, number, number]>;
  lastSnapshotAt: number;
  lastCursorAt?: number;
  lastPersistAt?: number;
}

interface BotPlayer {
  index: number;
  name: string;
  status: string;
  completedWords: number;
  correctChars: number;
  totalKeystrokes: number;
  wpm: number;
  accuracy: number;
  targetWpm: number;
  finishedAt: number | null;
  snapshots: Array<[number, number, number, number]>;
}

interface Room {
  id: string;
  type: string;
  config: RaceConfig;
  prompt: Prompt;
  players: Record<string, Player>;
  allowedUserIds: string[];
  hostUserId: string;
  maxPlayers: number;
  roomName: string;
  roomCode: string;
  /** Custom rooms only: listed in the lobby's public room browser. Missing = private (rooms created before the flag). */
  isPublic?: boolean;
  /** Custom rooms: last player action (closes after LIMITS.roomInactivityMs without one). */
  lastActivityAt?: number;
  /** Custom rooms: finished rounds, oldest first. Lives only as long as the room. */
  roundHistory?: RoundRecord[];
  bot: BotPlayer | null;
  state: RoomState;
  createdAt: number;
  startsAt: number | null;
  countdownEndsAt: number | null;
  lastResults: unknown[] | null;
  finishReason: string;
  opponentLeft: boolean;
  rematchVotes: string[];
  returnLobbyVotes: string[];
  /** Paid matches: one number per round, part of the stake key. */
  stakeRound?: number;
  /** Paid matches: players whose stake is held for this round. */
  stakeHeld?: string[];
  /** Paid matches: this round was already paid out or refunded. */
  stakeSettled?: boolean;
  /** Paid matches: last round's payout (for players who reconnect on the results screen). */
  lastPayout?: StakePayout | null;
  /** type 'tournament': bracket and phase. */
  tournament?: TournamentData;
  /** type 'tmatch' (one tournament series): score and links back to the tournament. */
  series?: SeriesData;
}

/** What happened to a paid round's coins. paid = userId -> coins won. */
interface StakePayout {
  roomId: string;
  stake: number;
  pot: number;
  paid: Record<string, number>;
  refunded: string[];
  /** paid | tie | inactive | unverified | not_enough_players | cancelled | error */
  reason: string;
}

interface Listing {
  id: string;
  ownerUserId: string;
  ownerName: string;
  config: RaceConfig;
  key: string;
  status: string;
  createdAt: number;
  expiresAt: number;
  awaitingChoice: boolean;
}

interface AlarmEntry {
  at: number;
  payload: AlarmPayload;
}

interface Invite {
  id: string;
  fromUserId: string;
  toUserId: string;
  config: RaceConfig;
  createdAt: number;
  expiresAt: number;
}

/** Lobby: someone waiting for a Type Shooter opponent at a coin goal. */
interface ShooterListing {
  id: string;
  userId: string;
  name: string;
  avatarUrl: string;
  goal: number;
  game?: MiniGame;
  createdAt: number;
}

/** Lobby: a friend invite to a Type Shooter match. */
interface ShooterInvite {
  id: string;
  fromUserId: string;
  toUserId: string;
  goal: number;
  game?: MiniGame;
  createdAt: number;
}

interface HubSnapshot {
  shooterListings?: ShooterListing[];
  shooterInvites?: ShooterInvite[];
  shooterRooms?: MatchRoom[];
  profiles: Record<string, Profile>;
  listings: Listing[];
  invites: Invite[];
  rooms: Room[];
  userToRoom: Record<string, string>;
  roomCodes?: Record<string, string>;
  publicRooms?: PublicRoomListing[];
}

/**
 * One finished custom-room round. `rows` is the finishing order (players who left
 * mid-race are dropped): [userId, name, wpm, isBot(1|0), avatarUrl]. Top three = podium.
 */
interface RoundRecord {
  round: number;
  finishedAt: number;
  rows: Array<[string, string, number, number, string]>;
}

/** Keep the payload small in long sessions; standings only need recent-ish rounds. */
const MAX_ROUND_HISTORY = 100;

/** Lobby-side summary of a public custom room (race DO pushes updates). */
interface PublicRoomListing {
  roomId: string;
  roomCode: string;
  roomName: string;
  hostName: string;
  config: RaceConfig;
  maxPlayers: number;
  occupiedSlots: number;
  state: RoomState;
  memberIds: string[];
  createdAt: number;
  updatedAt: number;
  /** 'room' (default) or 'tournament'. */
  kind?: string;
  size?: number;
  bestOf?: number;
  closesAt?: number;
}

/** Public room entries with no online member are dropped after this long. */
const PUBLIC_ROOM_STALE_MS = 10 * 60 * 1000;

interface AlarmPayload {
  kind: string;
  roomId?: string;
  listingId?: string;
  inviteId?: string;
  userId?: string;
  toUserId?: string;
  at?: number;
  round?: number;
  pass?: number;
}

const ROOM_BOT_NAMES = [
  'TypeBot', 'KeyClaw', 'NeonType', 'SwiftKeys', 'PixelPace',
];

/** Tournaments have no 15-second games: anything under 30 becomes 30. */
function tournamentConfig(raw: unknown): RaceConfig {
  const config = normalizeConfig(raw);
  return config.amount < 30 ? { ...config, amount: 30 } : config;
}

const LOBBY_RELAY_EVENTS = new Set([
  'room:match-starting', 'room:closed', 'room:kicked', 'wallet:changed',
  'tournament:state', 'tournament:countdown', 'tournament:match-ready', 'tournament:finished', 'tournament:removed',
]);

function shortId(bytes = 9): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return btoa(String.fromCharCode(...arr)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Room chat message. Lives only as long as the room (stored under `chat:<roomId>`, deleted with it). */
interface RoomChatMessage {
  id: number;
  userId: string;
  name: string;
  avatarUrl: string;
  level: number;
  percentToNext: number;
  body: string;
  at: number;
}

const ROOM_CHAT_MAX_CHARS = 500;
const ROOM_CHAT_KEEP = 100;
const ROOM_CHAT_RATE_COUNT = 5;
const ROOM_CHAT_RATE_WINDOW_MS = 10_000;

/** Same rules as the site chat: no control/bidi characters, at most 2 blank lines, 1–500 chars, word filter. */
function cleanRoomChatBody(input: unknown): string {
  const text = String(input == null ? '' : input)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) throw new Error('chat_empty');
  if (Array.from(text).length > ROOM_CHAT_MAX_CHARS) throw new Error('chat_too_long');
  // Bad words (English, Hindi, Telugu) become asterisks — same filter as the site chat.
  return maskProfanity(text);
}

function safeAck(ws: WebSocket, id: string | undefined, value: Record<string, unknown>) {
  if (!id) return;
  ws.send(JSON.stringify({ t: 'ack', id, ...value }));
}

export class MultiplayerHub implements DurableObject {
  private env: Env;
  private profiles = new Map<string, Profile>();
  private listings = new Map<string, Listing>();
  private invites = new Map<string, Invite>();
  private rooms = new Map<string, Room>();
  /** Type Shooter: open matches and friend invites (lobby), match state (race DO). */
  private shooterListings = new Map<string, ShooterListing>();
  private shooterInvites = new Map<string, ShooterInvite>();
  private shooterRooms = new Map<string, MatchRoom>();
  /** Lobby: rematch asks after a match, keyed "from>to". Short-lived, not persisted. */
  private shooterRematch = new Map<string, { goal: number; game: MiniGame; at: number }>();
  private userToRoom = new Map<string, string>();
  /** Lobby only: join code → roomId for custom rooms. */
  private roomCodes = new Map<string, string>();
  /** Lobby only: public custom rooms shown in the Join Room browser. */
  private publicRooms = new Map<string, PublicRoomListing>();
  /** Race only: last public listing pushed to the lobby (dedupes updates). */
  private lastPublicListingKey = '';
  private wsToUser = new Map<WebSocket, string>();
  private userSockets = new Map<string, Set<WebSocket>>();
  private loaded = false;
  private alarmWriteChain: Promise<void> = Promise.resolve();
  /** lobby = matchmaking; race = one duel DO (idFromName room:{id}) */
  private role: 'lobby' | 'race' | 'unknown' = 'unknown';
  private boundRoomId = '';
  /** Room chat, loaded lazily from storage (`chat:<roomId>`). */
  private roomChats = new Map<string, RoomChatMessage[]>();
  private roomChatHits = new Map<string, number[]>();
  private roomTypingAt = new Map<string, number>();
  /** Rooms whose duel stakes are being taken right now (not persisted). */
  private holdingRooms = new Set<string>();

  constructor(private ctx: DurableObjectState, env: Env) {
    this.env = env;
    // Keep hibernating sockets alive without waking the DO on every ping.
    try {
      this.ctx.setWebSocketAutoResponse(
        new WebSocketRequestResponsePair('ping', 'pong'),
      );
    } catch { /* older runtimes */ }
  }

  private lobbyStub() {
    return this.env.MULTIPLAYER_HUB.get(this.env.MULTIPLAYER_HUB.idFromName('lobby'));
  }

  private raceStub(roomId: string) {
    return this.env.MULTIPLAYER_HUB.get(
      this.env.MULTIPLAYER_HUB.idFromName(`room:${String(roomId || '').trim()}`),
    );
  }

  private async fetchRaceMeta(roomId: string): Promise<{
    roomId: string;
    state: string;
    type?: string;
    allowedUserIds: string[];
    maxPlayers?: number;
    occupiedSlots?: number;
    roomCode?: string;
    roomName?: string;
    hostUserId?: string;
    config?: RaceConfig;
    playerStatuses?: Record<string, string>;
  } | null> {
    try {
      const res = await this.raceStub(roomId).fetch('https://race-do/internal/meta');
      if (!res.ok) return null;
      return await res.json() as {
        roomId: string;
        state: string;
        type?: string;
        allowedUserIds: string[];
        maxPlayers?: number;
        occupiedSlots?: number;
        roomCode?: string;
        roomName?: string;
        hostUserId?: string;
        config?: RaceConfig;
        playerStatuses?: Record<string, string>;
      };
    } catch {
      return null;
    }
  }

  private async notifyLobbyRoomDisposed(room: Room) {
    try {
      await this.lobbyStub().fetch('https://lobby-do/internal/room-disposed', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          roomId: room.id,
          userIds: room.allowedUserIds,
          roomCode: room.roomCode || undefined,
        }),
      });
    } catch {
      /* best-effort */
    }
  }

  /** Deliver an event over players' lobby sockets, which reconnect on their own when idle tabs drop the race socket. */
  private async relayViaLobby(event: string, userIds: string[], payload: unknown) {
    if (this.role !== 'race' || !userIds.length) return;
    try {
      await this.lobbyStub().fetch('https://lobby-do/internal/notify-users', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ event, userIds, payload }),
      });
    } catch {
      /* best-effort */
    }
  }

  private async notifyLobbyMembershipClear(roomId: string, userIds: string[]) {
    try {
      await this.lobbyStub().fetch('https://lobby-do/internal/room-disposed', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ roomId, userIds }),
      });
    } catch {
      /* best-effort */
    }
  }

  private async ensureLoaded() {
    if (this.loaded) return;
    const snap = await this.ctx.storage.get<HubSnapshot>('snapshot');
    if (snap) {
      for (const [k, v] of Object.entries(snap.profiles || {})) this.profiles.set(k, v);
      for (const listing of snap.listings || []) this.listings.set(listing.id, listing);
      for (const invite of snap.invites || []) this.invites.set(invite.id, invite);
      for (const room of snap.rooms || []) {
        if (!room.rematchVotes) room.rematchVotes = [];
        if (!room.returnLobbyVotes) room.returnLobbyVotes = [];
        for (const player of Object.values(room.players || {})) {
          if (player.correctChars == null) player.correctChars = 0;
          if (!player.snapshots) player.snapshots = [];
          if (player.lastSnapshotAt == null) player.lastSnapshotAt = 0;
          if (player.lastCursorAt == null) player.lastCursorAt = 0;
        }
        if (room.bot && !room.bot.snapshots) room.bot.snapshots = [];
        this.rooms.set(room.id, room);
      }
      for (const [k, v] of Object.entries(snap.userToRoom || {})) this.userToRoom.set(k, v);
      for (const [k, v] of Object.entries(snap.roomCodes || {})) this.roomCodes.set(k, v);
      for (const entry of snap.publicRooms || []) this.publicRooms.set(entry.roomId, entry);
      for (const l of snap.shooterListings || []) this.shooterListings.set(l.id, l);
      for (const i of snap.shooterInvites || []) this.shooterInvites.set(i.id, i);
      for (const r of snap.shooterRooms || []) this.shooterRooms.set(r.id, r);
    }
    if (this.shooterRooms.size === 1 && this.rooms.size === 0) {
      this.role = 'race';
      this.boundRoomId = [...this.shooterRooms.keys()][0];
    } else if (this.rooms.size === 1 && this.listings.size === 0) {
      const only = [...this.rooms.values()][0];
      if (only) {
        this.role = 'race';
        this.boundRoomId = only.id;
      }
    } else if (this.listings.size > 0 || this.invites.size > 0 || this.rooms.size === 0) {
      if (this.role === 'unknown') this.role = 'lobby';
    }
    this.rebuildSocketRegistry();
    this.loaded = true;
  }

  private rebuildSocketRegistry() {
    this.wsToUser.clear();
    this.userSockets.clear();
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as { userId?: string } | null;
      if (attachment?.userId) {
        this.attachSocket(ws, attachment.userId);
      }
    }
  }

  private mobileUserIds(): Set<string> {
    const ids = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as { userId?: string; mobile?: boolean } | null;
      if (attachment?.userId && attachment.mobile) ids.add(attachment.userId);
    }
    return ids;
  }

  private async loadRoomChat(roomId: string): Promise<RoomChatMessage[]> {
    let list = this.roomChats.get(roomId);
    if (!list) {
      list = (await this.ctx.storage.get<RoomChatMessage[]>(`chat:${roomId}`)) || [];
      this.roomChats.set(roomId, list);
    }
    return list;
  }

  /** Chat dies with the room: remove stored chat for any room this object no longer holds. */
  private async dropClosedRoomChats() {
    const keys = await this.ctx.storage.list({ prefix: 'chat:' });
    const stale: string[] = [];
    for (const key of keys.keys()) {
      const roomId = key.slice('chat:'.length);
      const room = this.rooms.get(roomId);
      if (!room || room.state === 'disposed') stale.push(key);
    }
    for (const roomId of [...this.roomChats.keys()]) {
      const room = this.rooms.get(roomId);
      if (!room || room.state === 'disposed') this.roomChats.delete(roomId);
    }
    if (stale.length) await this.ctx.storage.delete(stale);
  }

  private roomChatAllowed(userId: string): boolean {
    const now = Date.now();
    const hits = (this.roomChatHits.get(userId) || []).filter((t) => now - t < ROOM_CHAT_RATE_WINDOW_MS);
    if (hits.length >= ROOM_CHAT_RATE_COUNT) {
      this.roomChatHits.set(userId, hits);
      return false;
    }
    hits.push(now);
    this.roomChatHits.set(userId, hits);
    return true;
  }

  private attachSocket(ws: WebSocket, userId: string) {
    this.wsToUser.set(ws, userId);
    if (!this.userSockets.has(userId)) this.userSockets.set(userId, new Set());
    this.userSockets.get(userId)!.add(ws);
  }

  private async persist() {
    const snapshot: HubSnapshot = {
      profiles: Object.fromEntries(this.profiles),
      listings: [...this.listings.values()],
      invites: [...this.invites.values()],
      rooms: [...this.rooms.values()],
      userToRoom: Object.fromEntries(this.userToRoom),
      roomCodes: Object.fromEntries(this.roomCodes),
      publicRooms: [...this.publicRooms.values()],
      shooterListings: [...this.shooterListings.values()],
      shooterInvites: [...this.shooterInvites.values()],
      shooterRooms: [...this.shooterRooms.values()],
    };
    await this.ctx.storage.put('snapshot', snapshot);
    if (this.role === 'race') {
      this.syncPublicRoomListing();
      await this.dropClosedRoomChats();
    }
  }

  /** Race DO: note a player action in this custom room (drives the inactivity close). */
  private markRoomActivity() {
    if (this.role !== 'race') return;
    const room = this.boundRoomId ? this.rooms.get(this.boundRoomId) : undefined;
    if (!room || (room.type !== 'custom' && room.type !== 'tournament') || room.state === 'disposed') return;
    const now = Date.now();
    const previous = room.lastActivityAt || 0;
    room.lastActivityAt = now;
    // Cursor/progress traffic is frequent and not always persisted; keep the stored
    // value fresh enough (30s) that a hibernated DO never closes an active room.
    if (now - previous > 30_000) void this.persist();
  }

  private scheduleInactivityCheck(room: Room, delayMs = LIMITS.roomInactivityMs) {
    if (room.type !== 'custom' && room.type !== 'tournament') return;
    void this.scheduleAlarm(Math.max(1000, delayMs), { kind: 'room-inactivity', roomId: room.id });
  }

  private async handleInactivityCheck(roomId: string) {
    const room = this.rooms.get(roomId);
    if (!room || room.state === 'disposed') return;
    if (room.type !== 'custom' && room.type !== 'tournament') return;
    // Tournaments only close for inactivity while they wait for players.
    if (room.type === 'tournament' && room.tournament?.phase !== 'waiting') return;
    const last = room.lastActivityAt || room.createdAt || Date.now();
    const idleFor = Date.now() - last;
    if (idleFor < LIMITS.roomInactivityMs) {
      if (room.type === 'tournament' && this.roomStake(room)) {
        this.ctx.waitUntil(touchEntries(this.env, this.tournamentLockKey(room)).catch(() => undefined));
      }
      this.scheduleInactivityCheck(room, LIMITS.roomInactivityMs - idleFor);
      return;
    }
    if (room.type === 'tournament') {
      await this.closeTournament(room, 'inactivity');
      await this.persist();
      return;
    }
    const userIds = this.remainingCustomPlayers(room).map((p) => p.userId);
    const payload = [room.id, 'inactivity', room.roomCode || ''];
    this.closeCustomRoom(room, 'inactivity');
    // Idle tabs often lost their race socket; the lobby socket still reaches them.
    await this.relayViaLobby('room:closed', userIds, payload);
    await this.persist();
  }

  /** Race DO: push this room's public summary to the lobby whenever it changes. */
  private syncPublicRoomListing() {
    const room = this.boundRoomId ? this.rooms.get(this.boundRoomId) : undefined;
    if (!room || (room.type !== 'custom' && room.type !== 'tournament') || !room.isPublic || room.state === 'disposed') return;
    const host = room.players[room.hostUserId];
    const memberIds = Object.values(room.players)
      .filter((p) => p.status !== 'left')
      .map((p) => p.userId);
    const entry: PublicRoomListing = {
      roomId: room.id,
      roomCode: room.roomCode,
      roomName: room.roomName,
      hostName: host?.name || 'Player',
      config: room.config,
      maxPlayers: room.maxPlayers,
      occupiedSlots: this.occupiedSlots(room),
      state: room.state,
      memberIds,
      createdAt: room.createdAt,
      updatedAt: Date.now(),
    };
    if (room.type === 'tournament' && room.tournament) {
      entry.kind = 'tournament';
      entry.size = room.tournament.size;
      entry.bestOf = room.tournament.bestOf;
      entry.closesAt = (room.lastActivityAt || room.createdAt) + LIMITS.roomInactivityMs;
      // Only waiting tournaments are listed; anything else hides it in the lobby.
      if (room.tournament.phase !== 'waiting') entry.state = 'racing';
    }
    const key = JSON.stringify({ ...entry, updatedAt: 0, closesAt: 0 });
    if (key === this.lastPublicListingKey) return;
    this.lastPublicListingKey = key;
    this.ctx.waitUntil(this.lobbyStub().fetch('https://lobby-do/internal/public-room-upsert', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(entry),
    }).then(() => undefined).catch(() => {
      this.lastPublicListingKey = '';
    }));
  }

  /** Lobby: public rooms visible to clients (drops long-abandoned entries). */
  private serializePublicRooms(kind = 'room') {
    const now = Date.now();
    const rows: Array<{
      roomId: string;
      roomCode: string;
      roomName: string;
      hostName: string;
      config: ReturnType<typeof serializeConfig>;
      maxPlayers: number;
      players: number;
      state: RoomState;
      createdAt: number;
      size?: number;
      bestOf?: number;
      closesAt?: number;
    }> = [];
    for (const entry of [...this.publicRooms.values()]) {
      const anyOnline = entry.memberIds.some((uid) => this.isOnline(uid));
      if (!anyOnline) {
        if (now - entry.updatedAt > PUBLIC_ROOM_STALE_MS) this.publicRooms.delete(entry.roomId);
        continue;
      }
      if ((entry.kind || 'room') !== kind) continue;
      if (kind === 'tournament') {
        if (entry.state !== 'waiting') continue;
        rows.push({
          roomId: entry.roomId,
          roomCode: entry.roomCode,
          roomName: entry.roomName,
          hostName: entry.hostName,
          config: serializeConfig(entry.config),
          maxPlayers: entry.maxPlayers,
          players: entry.occupiedSlots,
          state: entry.state,
          createdAt: entry.createdAt,
          size: entry.size || entry.maxPlayers,
          bestOf: entry.bestOf || 1,
          closesAt: entry.closesAt || 0,
        });
        continue;
      }
      rows.push({
        roomId: entry.roomId,
        roomCode: entry.roomCode,
        roomName: entry.roomName,
        hostName: entry.hostName,
        config: serializeConfig(entry.config),
        maxPlayers: entry.maxPlayers,
        players: entry.occupiedSlots,
        state: entry.state,
        createdAt: entry.createdAt,
      });
    }
    return rows.sort((a, b) => a.createdAt - b.createdAt);
  }

  private isPublicRoomMember(userId: string): boolean {
    for (const entry of this.publicRooms.values()) {
      if (entry.memberIds.includes(userId)) return true;
    }
    return false;
  }

  private broadcastPublicRooms() {
    this.broadcastAll('room:listings', this.serializePublicRooms());
    this.broadcastAll('tournament:listings', this.serializePublicRooms('tournament'));
  }

  private upsertPublicRoom(entry: PublicRoomListing) {
    if (!entry || !entry.roomId) return;
    this.publicRooms.set(entry.roomId, entry);
    this.broadcastPublicRooms();
  }

  private async scheduleAlarm(whenMs: number, payload: AlarmPayload) {
    const run = async () => {
      const at = Date.now() + whenMs;
      const pending = await this.ctx.storage.get<AlarmEntry[]>('pendingAlarms') || [];
      pending.push({ at, payload });
      pending.sort((a, b) => a.at - b.at);
      await this.ctx.storage.put('pendingAlarms', pending);
      await this.ctx.storage.setAlarm(pending[0].at);
    };
    // Serialize alarm writes — concurrent scheduleAlarm calls can clobber each other.
    this.alarmWriteChain = this.alarmWriteChain.then(run, run);
    await this.alarmWriteChain;
  }

  async alarm() {
    await this.ensureLoaded();
    const pending = await this.ctx.storage.get<AlarmEntry[]>('pendingAlarms') || [];
    if (!pending.length) return;
    const now = Date.now();
    const due = pending.filter((entry) => entry.at <= now);
    const remaining = pending.filter((entry) => entry.at > now);
    await this.ctx.storage.put('pendingAlarms', remaining);
    for (const entry of due) {
      await this.handleAlarmPayload(entry.payload);
    }
    // Handlers may have scheduled more alarms (e.g. next bot-tick). Always
    // re-read storage — using the pre-handler `remaining` list overwrites the
    // DO alarm clock and drops those follow-up ticks.
    const after = await this.ctx.storage.get<AlarmEntry[]>('pendingAlarms') || [];
    if (after.length) {
      after.sort((a, b) => a.at - b.at);
      await this.ctx.storage.put('pendingAlarms', after);
      await this.ctx.storage.setAlarm(after[0].at);
    }
  }

  private async handleAlarmPayload(payload: AlarmPayload) {
    if (payload.kind === 'invite-expire' && payload.inviteId) {
      const invite = this.invites.get(payload.inviteId);
      if (invite) {
        this.invites.delete(payload.inviteId);
        this.emitToUser(invite.fromUserId, 'duel:expired', [invite.id, invite.toUserId]);
        this.emitToUser(invite.toUserId, 'duel:expired', [invite.id, invite.fromUserId]);
        await this.persist();
      }
    } else if (payload.kind === 'listing-search-timeout' && payload.listingId) {
      this.promptListingChoice(payload.listingId);
    } else if (payload.kind === 'listing-expire' && payload.listingId) {
      this.removeListing(payload.listingId);
    } else if (payload.kind === 'room-join-expire' && payload.roomId) {
      const room = this.rooms.get(payload.roomId);
      if (room && room.type === 'tmatch') await this.seriesJoinExpired(room);
      else if (room && room.state === 'waiting') this.disposeRoom(payload.roomId);
    } else if (payload.kind === 'tournament-fill' && payload.roomId) {
      const room = this.rooms.get(payload.roomId);
      if (room) await this.maybeStartTournament(room);
    } else if (payload.kind === 'tournament-start' && payload.roomId) {
      await this.handleTournamentStart(payload.roomId);
    } else if (payload.kind === 'tmatch-next' && payload.roomId) {
      await this.seriesNextGame(payload.roomId);
    } else if (payload.kind === 'room-dispose' && payload.roomId) {
      this.disposeRoom(payload.roomId);
    } else if (payload.kind === 'countdown-tick' && payload.roomId) {
      await this.handleCountdownTick(payload.roomId);
    } else if (payload.kind === 'race-end' && payload.roomId) {
      // Short grace so final progress packets can land, then show stats (~1s total).
      await this.scheduleAlarm(800, { kind: 'race-end-finish', roomId: payload.roomId });
    } else if (payload.kind === 'race-end-finish' && payload.roomId) {
      await this.finishRoomById(payload.roomId, 'time');
    } else if (payload.kind === 'bot-tick' && payload.roomId) {
      await this.handleBotTick(payload.roomId);
    } else if (payload.kind === 'room-inactivity' && payload.roomId) {
      await this.handleInactivityCheck(payload.roomId);
    } else if (payload.kind === 'player-disconnect' && payload.roomId && payload.userId) {
      await this.handlePlayerDisconnect(payload.roomId, payload.userId);
    } else if (payload.kind.startsWith('shooter-')) {
      await this.handleShooterAlarm(payload);
    }
  }

  /** Race DO: the player's last socket closed (tab closed, crash, lost network). */
  private schedulePlayerDisconnect(userId: string) {
    if (this.role !== 'race') return;
    const shooter = this.shooterRooms.get(this.boundRoomId);
    if (shooter) {
      if (shooter.state === 'running' || shooter.state === 'waiting') {
        void this.scheduleAlarm(LIMITS.reconnectGraceMs, { kind: 'shooter-disconnect', roomId: shooter.id, userId });
      }
      return;
    }
    const room = this.rooms.get(this.boundRoomId);
    if (!room || room.state === 'disposed') return;
    const player = room.players[userId];
    if (!player || player.status === 'left') return;
    void this.scheduleAlarm(LIMITS.reconnectGraceMs, { kind: 'player-disconnect', roomId: room.id, userId });
  }

  /** Still gone after the grace period (a reload reconnects well inside it): leave for them. */
  private async handlePlayerDisconnect(roomId: string, userId: string) {
    if (this.isOnline(userId)) return;
    const room = this.rooms.get(roomId);
    if (!room || room.state === 'disposed') return;
    const player = room.players[userId];
    if (!player || player.status === 'left') return;
    if (room.type === 'tournament') {
      // Only the waiting room needs a live connection; later the players are in their series.
      if (room.tournament?.phase === 'waiting') {
        await this.tournamentLeave(room, userId, 'offline');
      }
    } else if (room.type === 'custom') {
      await this.handleCustomRaceLeave(userId, room, true);
    } else {
      await this.handleDualRaceLeave(room, userId);
      await this.notifyLobbyMembershipClear(roomId, [userId]);
    }
    await this.persist();
  }

  private promptListingChoice(listingId: string) {
    const listing = this.listings.get(listingId);
    if (!listing || listing.status !== 'waiting') return;
    listing.awaitingChoice = true;
    this.emitToUser(listing.ownerUserId, 'duel:search-timeout', {
      listingId: listing.id,
      config: listing.config,
    });
    void this.persist();
  }

  async fetch(request: Request): Promise<Response> {
    await this.ensureLoaded();
    const url = new URL(request.url);
    const roomParam = String(url.searchParams.get('room') || '').trim();
    if (roomParam) {
      this.role = 'race';
      this.boundRoomId = roomParam;
    }

    if (url.pathname === '/health') {
      return Response.json({
        ok: true,
        service: 'usertypo-multiplayer',
        role: this.role === 'unknown' ? (roomParam ? 'race' : 'lobby') : this.role,
        roomId: this.boundRoomId || null,
      });
    }

    if (url.pathname === '/internal/init-shooter' && request.method === 'POST') {
      const room = await request.json() as MatchRoom;
      if (!room || !room.id) return Response.json({ ok: false, error: 'invalid_room' }, { status: 400 });
      this.role = 'race';
      this.boundRoomId = room.id;
      this.shooterRooms.clear();
      this.shooterRooms.set(room.id, room);
      this.scheduleAlarm(SHOOTER_JOIN_TTL_MS, { kind: 'shooter-join-expire', roomId: room.id });
      await this.persist();
      return Response.json({ ok: true, roomId: room.id });
    }

    if (url.pathname === '/internal/init-room' && request.method === 'POST') {
      const room = await request.json() as Room;
      if (!room || !room.id) return Response.json({ ok: false, error: 'invalid_room' }, { status: 400 });
      if (!room.rematchVotes) room.rematchVotes = [];
      if (!room.returnLobbyVotes) room.returnLobbyVotes = [];
      this.role = 'race';
      this.boundRoomId = room.id;
      this.rooms.clear();
      this.userToRoom.clear();
      this.rooms.set(room.id, room);
      for (const uid of room.allowedUserIds) this.userToRoom.set(uid, room.id);
      for (const player of Object.values(room.players || {})) {
        if (player.correctChars == null) player.correctChars = 0;
        if (!player.snapshots) player.snapshots = [];
        if (player.lastSnapshotAt == null) player.lastSnapshotAt = 0;
        if (player.lastCursorAt == null) player.lastCursorAt = 0;
      }
      if (room.type === 'tmatch') {
        this.scheduleAlarm(SERIES_JOIN_MS, { kind: 'room-join-expire', roomId: room.id });
      } else if (room.type !== 'custom' && room.type !== 'tournament') {
        this.scheduleAlarm(LIMITS.joinTtlMs, { kind: 'room-join-expire', roomId: room.id });
      } else {
        room.lastActivityAt = Date.now();
        this.scheduleInactivityCheck(room);
      }
      await this.persist();
      return Response.json({ ok: true, roomId: room.id });
    }

    if (url.pathname === '/internal/meta') {
      const room = this.boundRoomId
        ? this.rooms.get(this.boundRoomId)
        : [...this.rooms.values()][0];
      if (!room) return Response.json({ ok: false, error: 'missing' }, { status: 404 });
      const playerStatuses: Record<string, string> = {};
      for (const [uid, player] of Object.entries(room.players || {})) {
        playerStatuses[uid] = player.status;
      }
      return Response.json({
        ok: true,
        roomId: room.id,
        state: room.state,
        type: room.type,
        allowedUserIds: room.allowedUserIds,
        maxPlayers: room.maxPlayers,
        occupiedSlots: this.occupiedSlots(room),
        roomCode: room.roomCode,
        roomName: room.roomName,
        hostUserId: room.hostUserId,
        config: room.config,
        playerStatuses,
      });
    }

    if (url.pathname === '/internal/room-add-player' && request.method === 'POST') {
      const body = await request.json() as {
        userId?: string;
        profile?: {
          userId?: string;
          name?: string;
          avatarUrl?: string;
          level?: number;
          percentToNext?: number;
        };
        mobile?: boolean;
        expectType?: string;
      };
      const userId = String(body.userId || '').trim();
      if (!userId) return Response.json({ ok: false, error: 'invalid_user' }, { status: 400 });
      const room = this.boundRoomId
        ? this.rooms.get(this.boundRoomId)
        : [...this.rooms.values()][0];
      const expectType = body.expectType === 'tournament' ? 'tournament' : 'custom';
      if (!room || room.type !== expectType || room.state === 'disposed') {
        return Response.json({
          ok: false,
          error: expectType === 'tournament' ? 'tournament_not_found' : 'room_not_found',
        }, { status: 404 });
      }
      if (body.profile) {
        this.profiles.set(userId, {
          userId,
          name: String(body.profile.name || 'Player'),
          avatarUrl: String(body.profile.avatarUrl || ''),
          level: Number(body.profile.level) || 1,
          percentToNext: Number(body.profile.percentToNext) || 0,
        } as Profile);
      }
      if (room.type === 'tournament') {
        const error = await this.tournamentAddPlayer(room, userId, body.mobile === true);
        if (error) return Response.json({ ok: false, error }, { status: 400 });
        await this.persist();
        return Response.json({ ok: true, roomId: room.id, type: room.type });
      }
      if (body.profile) {
        this.profiles.set(userId, {
          userId,
          name: String(body.profile.name || 'Player'),
          avatarUrl: String(body.profile.avatarUrl || ''),
          level: Number(body.profile.level) || 1,
          percentToNext: Number(body.profile.percentToNext) || 0,
        } as Profile);
      }
      const existing = room.players[userId];
      let added: Player | null = null;
      if (!existing) {
        if (this.occupiedSlots(room) >= room.maxPlayers) {
          return Response.json({ ok: false, error: 'room_full' }, { status: 400 });
        }
        if (!room.allowedUserIds.includes(userId)) room.allowedUserIds.push(userId);
        added = this.createPlayer(userId, this.nextPlayerIndex(room));
        room.players[userId] = added;
      } else if (existing.status === 'left') {
        if (this.occupiedSlots(room) >= room.maxPlayers) {
          return Response.json({ ok: false, error: 'room_full' }, { status: 400 });
        }
        if (!room.allowedUserIds.includes(userId)) room.allowedUserIds.push(userId);
        added = this.createPlayer(userId, existing.index);
        room.players[userId] = added;
      }
      // Late joiners land in whatever the room is doing: mid-race they type with
      // everyone (own clock); on the results screen they wait there for the next lobby.
      // Paid rounds: late joiners didn't pay, so they wait for the next round.
      if (added && room.state === 'racing' && !this.roomStake(room)) {
        added.status = 'racing';
        added.raceStartedAt = Date.now();
      }
      if (typeof body.mobile === 'boolean' && room.players[userId]) {
        room.players[userId].mobile = body.mobile;
      }
      room.lastActivityAt = Date.now();
      this.userToRoom.set(userId, room.id);
      this.emitRoomState(room);
      await this.persist();
      return Response.json({ ok: true, roomId: room.id });
    }

    if (url.pathname === '/internal/notify-users' && request.method === 'POST') {
      const body = await request.json() as { event?: string; userIds?: unknown; payload?: unknown };
      const event = String(body.event || '');
      if (!LOBBY_RELAY_EVENTS.has(event)) {
        return Response.json({ ok: false, error: 'invalid_event' }, { status: 400 });
      }
      const userIds = Array.isArray(body.userIds) ? body.userIds.map((id) => String(id)) : [];
      for (const uid of userIds) this.emitToUser(uid, event, body.payload ?? null);
      return Response.json({ ok: true });
    }

    if (url.pathname === '/internal/room-disposed' && request.method === 'POST') {
      this.role = 'lobby';
      const body = await request.json() as {
        roomId?: string;
        userIds?: string[];
        roomCode?: string;
      };
      const roomId = String(body.roomId || '');
      const userIds = Array.isArray(body.userIds) ? body.userIds : [];
      for (const uid of userIds) {
        if (this.userToRoom.get(String(uid)) === roomId) this.userToRoom.delete(String(uid));
      }
      const code = String(body.roomCode || '').trim();
      if (code) {
        this.roomCodes.delete(code);
        for (const [c, id] of [...this.roomCodes.entries()]) {
          if (id === roomId) this.roomCodes.delete(c);
        }
      }
      this.rooms.delete(roomId);
      if (this.publicRooms.delete(roomId)) this.broadcastPublicRooms();
      await this.persist();
      return Response.json({ ok: true });
    }

    if (url.pathname === '/internal/public-room-upsert' && request.method === 'POST') {
      this.role = 'lobby';
      const entry = await request.json() as PublicRoomListing;
      const roomId = String(entry?.roomId || '');
      // Ignore late updates for rooms the lobby already forgot (disposed).
      if (!roomId || this.roomCodes.get(String(entry.roomCode || '')) !== roomId) {
        return Response.json({ ok: true, ignored: true });
      }
      this.upsertPublicRoom({
        roomId,
        roomCode: String(entry.roomCode || ''),
        roomName: String(entry.roomName || 'Public Room').slice(0, 48),
        hostName: String(entry.hostName || 'Player'),
        config: entry.config,
        maxPlayers: Number(entry.maxPlayers) || LIMITS.maxPlayersPerRoom,
        occupiedSlots: Number(entry.occupiedSlots) || 0,
        state: entry.state,
        memberIds: Array.isArray(entry.memberIds) ? entry.memberIds.map(String) : [],
        createdAt: Number(entry.createdAt) || Date.now(),
        updatedAt: Date.now(),
        kind: entry.kind === 'tournament' ? 'tournament' : 'room',
        size: Number(entry.size) || undefined,
        bestOf: Number(entry.bestOf) || undefined,
        closesAt: Number(entry.closesAt) || undefined,
      });
      await this.persist();
      return Response.json({ ok: true });
    }

    if (url.pathname === '/internal/tournament-match-done' && request.method === 'POST') {
      const body = await request.json() as { matchId?: string; winnerId?: string; score?: [number, number]; note?: string };
      const room = this.rooms.get(this.boundRoomId);
      if (!room || room.type !== 'tournament') return Response.json({ ok: false, error: 'tournament_not_found' }, { status: 404 });
      await this.recordSeriesResult(
        room,
        String(body.matchId || ''),
        String(body.winnerId || ''),
        String(body.note || 'won'),
        Array.isArray(body.score) ? [Number(body.score[0]) || 0, Number(body.score[1]) || 0] : [0, 0],
      );
      await this.persist();
      return Response.json({ ok: true });
    }

    if (url.pathname === '/internal/tournament-state') {
      const room = this.rooms.get(this.boundRoomId);
      const userId = String(url.searchParams.get('user') || '');
      if (!room || room.type !== 'tournament' || !room.players[userId]) {
        return Response.json({ ok: false, error: 'tournament_not_found' }, { status: 404 });
      }
      return Response.json({ ok: true, tournament: this.tournamentPayload(room) });
    }

    if (url.pathname === '/internal/tournament-forfeit' && request.method === 'POST') {
      const body = await request.json() as { userId?: string };
      const room = this.rooms.get(this.boundRoomId);
      const userId = String(body.userId || '');
      if (!room || room.type !== 'tournament' || !userId || !room.players[userId]) {
        return Response.json({ ok: false, error: 'tournament_not_found' }, { status: 404 });
      }
      await this.tournamentLeave(room, userId, 'left');
      await this.persist();
      return Response.json({ ok: true });
    }

    if (url.pathname === '/internal/tournament-close' && request.method === 'POST') {
      const room = this.rooms.get(this.boundRoomId);
      if (room && room.type === 'tournament') {
        await this.closeTournament(room, 'closed');
        await this.persist();
      }
      return Response.json({ ok: true });
    }

    if (url.pathname === '/internal/series-forfeit' && request.method === 'POST') {
      const body = await request.json() as { userId?: string };
      const room = this.rooms.get(this.boundRoomId);
      const userId = String(body.userId || '');
      if (room && room.type === 'tmatch' && userId) {
        await this.handleDualRaceLeave(room, userId);
        await this.persist();
      }
      return Response.json({ ok: true });
    }

    if (url.pathname === '/internal/player-abandon' && request.method === 'POST') {
      const body = await request.json() as { userId?: string };
      const userId = String(body.userId || '');
      const room = this.boundRoomId
        ? this.rooms.get(this.boundRoomId)
        : [...this.rooms.values()][0];
      if (room && userId && room.players[userId]) {
        if (room.type === 'tournament') {
          // Starting something else leaves a waiting room; a running bracket keeps its place.
          if (room.tournament?.phase === 'waiting') await this.tournamentLeave(room, userId, 'left');
          await this.persist();
        } else if (room.state !== 'racing') {
          if (room.type === 'custom') {
            const player = room.players[userId];
            if (room.state !== 'finished') await this.refundPlayerStake(room, userId, true);
            player.status = 'left';
            player.joined = false;
            this.userToRoom.delete(userId);
          } else {
            await this.handleDualRaceLeave(room, userId);
          }
          await this.persist();
        }
      }
      return Response.json({ ok: true });
    }

    if (url.pathname === '/internal/rematch' && request.method === 'POST') {
      await this.ensureLoaded();
      const body = await request.json() as { userId?: string };
      const userId = String(body.userId || '');
      const room = this.boundRoomId
        ? this.rooms.get(this.boundRoomId)
        : [...this.rooms.values()][0];
      if (!room || !userId) {
        return Response.json({ ok: false, error: 'rematch_unavailable' }, { status: 404 });
      }
      try {
        const result = await this.applyRematchVote(room, userId);
        return Response.json({ ok: true, ...result });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'rematch_unavailable';
        return Response.json({ ok: false, error: message }, { status: 400 });
      }
    }

    if (request.headers.get('Upgrade') !== 'websocket') {
      return Response.json({
        ok: true,
        service: 'usertypo-multiplayer',
        hint: 'Connect via WebSocket at /ws (lobby) or /ws?room=<id> (duel)',
        role: this.role,
      });
    }

    if (roomParam) {
      this.role = 'race';
      this.boundRoomId = roomParam;
      if (!this.rooms.has(roomParam) && !this.shooterRooms.has(roomParam)) {
        return Response.json({ ok: false, error: 'room_unavailable' }, { status: 404 });
      }
    } else if (this.role === 'unknown') {
      this.role = 'lobby';
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    await this.ensureLoaded();
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(String(message));
    } catch {
      return;
    }
    const type = String(parsed.t || '');
    if (type === 'auth') {
      await this.handleAuth(ws, (parsed.p || {}) as { token?: string; guestId?: string; mobile?: boolean });
      return;
    }
    let userId = this.wsToUser.get(ws);
    if (!userId) {
      const attachment = ws.deserializeAttachment() as { userId?: string } | null;
      if (attachment?.userId) {
        userId = attachment.userId;
        this.attachSocket(ws, userId);
      }
    }
    if (!userId) {
      ws.close(4401, 'unauthorized');
      return;
    }
    if (type === 'req' || type === 'emit') this.markRoomActivity();
    if (type === 'req') {
      await this.handleRequest(ws, userId, String(parsed.e || ''), parsed.p, String(parsed.id || ''));
    } else if (type === 'emit') {
      await this.handleEmit(ws, userId, String(parsed.e || ''), parsed.p);
    }
  }

  async webSocketClose(ws: WebSocket) {
    const userId = this.wsToUser.get(ws);
    if (!userId) return;
    this.wsToUser.delete(ws);
    const set = this.userSockets.get(userId);
    if (set) {
      set.delete(ws);
      if (!set.size) {
        this.userSockets.delete(userId);
        if (this.role !== 'race') {
          this.dropShooterListingsFor(userId);
          this.broadcastAll('multiplayer:presence', [userId, 0]);
          if (this.isPublicRoomMember(userId)) this.broadcastPublicRooms();
        } else {
          this.schedulePlayerDisconnect(userId);
        }
      }
    }
  }

  private async handleAuth(ws: WebSocket, auth: { token?: string; guestId?: string; mobile?: boolean }) {
    try {
      const session = await authenticateHandshake(this.env, auth);
      const userId = session.userId;

      const shooterRoom = this.role === 'race' ? this.shooterRooms.get(this.boundRoomId) : undefined;
      if (shooterRoom) {
        if (!shooterRoom.players.some((pl) => pl.userId === userId)) {
          ws.close(4403, 'forbidden');
          return;
        }
        ws.serializeAttachment({ userId, mobile: auth.mobile === true });
        this.attachSocket(ws, userId);
        ws.send(JSON.stringify({ t: 'ev', e: 'connect', p: null }));
        ws.send(JSON.stringify({ t: 'ev', e: 'multiplayer:ready', p: { userId, raceRoomId: shooterRoom.id } }));
        return;
      }

      if (this.role === 'race') {
        const room = this.rooms.get(this.boundRoomId) || [...this.rooms.values()][0];
        const allowed = !!(room && (
          room.allowedUserIds.includes(userId)
          || !!room.players[userId]
        ));
        if (!room || !allowed) {
          ws.close(4403, 'forbidden');
          return;
        }
        this.boundRoomId = room.id;
      } else if (this.role === 'unknown') {
        this.role = 'lobby';
      }

      const mobile = auth.mobile === true;
      ws.serializeAttachment({ userId, mobile });
      if (!this.userSockets.has(userId)) this.userSockets.set(userId, new Set());
      const sockets = this.userSockets.get(userId)!;
      if (sockets.size >= LIMITS.maxSocketsPerUser) {
        const oldest = sockets.values().next().value;
        if (oldest) {
          oldest.send(JSON.stringify({ t: 'ev', e: 'multiplayer:error', p: ['session_replaced'] }));
          oldest.close(4000, 'replaced');
          sockets.delete(oldest);
          this.wsToUser.delete(oldest);
        }
      }
      this.attachSocket(ws, userId);
      if (this.role !== 'race') this.cleanStaleMembership(userId);

      // Race sockets must authenticate quickly — avoid Supabase profile fetches + persist.
      if (this.role === 'race') {
        const room = this.rooms.get(this.boundRoomId)!;
        const player = room.players[userId];
        if (player && !!player.mobile !== mobile) {
          player.mobile = mobile;
          if (room.type === 'custom' && room.state === 'waiting') this.emitRoomState(room);
          void this.persist();
        }
        let profile = this.profiles.get(userId);
        if (!profile) {
          profile = {
            userId,
            name: player?.name || 'Player',
            avatarUrl: player?.avatarUrl || '',
            level: player?.level ?? 1,
            percentToNext: player?.percentToNext ?? 0,
          };
          this.profiles.set(userId, profile);
        }

        ws.send(JSON.stringify({
          t: 'ev',
          e: 'connect',
          p: null,
        }));
        ws.send(JSON.stringify({
          t: 'ev',
          e: 'multiplayer:ready',
          p: {
            userId,
            profile,
            listings: [],
            search: null,
            outgoingChallenges: [],
            raceRoomId: this.boundRoomId,
          },
        }));
        return;
      }

      const profile = await getProfile(this.env, userId);
      this.profiles.set(userId, profile);

      ws.send(JSON.stringify({
        t: 'ev',
        e: 'connect',
        p: null,
      }));

      const ownListing = [...this.listings.values()].find((l) => l.ownerUserId === userId && l.status === 'waiting');
      const outgoingChallenges = [...this.invites.values()]
        .filter((i) => i.fromUserId === userId)
        .map((invite) => ({
          inviteId: invite.id,
          targetUserId: invite.toUserId,
          targetName: (this.profiles.get(invite.toUserId) || { name: 'your friend' }).name,
          config: invite.config,
          createdAt: invite.createdAt,
        }));
      ws.send(JSON.stringify({
        t: 'ev',
        e: 'multiplayer:ready',
        p: {
          userId,
          profile,
          listings: this.serializeListings(),
          roomListings: this.serializePublicRooms(),
          tournamentListings: this.serializePublicRooms('tournament'),
          search: ownListing ? {
            listingId: ownListing.id,
            config: ownListing.config,
            createdAt: ownListing.createdAt,
          } : null,
          outgoingChallenges,
        },
      }));
      this.broadcastAll('multiplayer:presence', [userId, 1]);
      if (this.isPublicRoomMember(userId)) this.broadcastPublicRooms();
      await this.persist();
    } catch (error) {
      console.error('[multiplayer] auth failed:', error);
      ws.close(4401, 'unauthorized');
    }
  }

  private isOnline(userId: string): boolean {
    const set = this.userSockets.get(userId);
    return !!(set && set.size);
  }

  private emitToUser(userId: string, event: string, payload: unknown) {
    const set = this.userSockets.get(userId);
    if (!set) return;
    const msg = JSON.stringify({ t: 'ev', e: event, p: payload });
    for (const ws of set) {
      try { ws.send(msg); } catch { /* ignore */ }
    }
  }

  private broadcastAll(event: string, payload: unknown) {
    const msg = JSON.stringify({ t: 'ev', e: event, p: payload });
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(msg); } catch { /* ignore */ }
    }
  }

  broadcastToUsers(event: string, payload: unknown, userIds?: string[]) {
    if (!userIds) {
      this.broadcastAll(event, payload);
      return;
    }
    for (const uid of userIds) this.emitToUser(uid, event, payload);
  }

  private emitRoom(room: Room, event: string, payload: unknown) {
    for (const uid of room.allowedUserIds) this.emitToUser(uid, event, payload);
  }

  private serializeListings(): Array<[string, string, ReturnType<typeof serializeConfig>, number, number]> {
    const mobileIds = this.mobileUserIds();
    return [...this.listings.values()]
      .filter((l) => l.status === 'waiting')
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((listing) => {
        const owner = this.profiles.get(listing.ownerUserId);
        const ownerName = listing.ownerName
          || owner?.name
          || 'Player';
        return [
          listing.id,
          ownerName,
          serializeConfig(listing.config),
          listing.createdAt,
          mobileIds.has(listing.ownerUserId) ? 1 : 0,
        ];
      });
  }

  private broadcastListings() {
    const rows = this.serializeListings();
    this.broadcastAll('duel:listings', rows);
  }

  private removeListing(listingId: string) {
    if (!this.listings.delete(listingId)) return;
    this.broadcastListings();
    void this.persist();
  }

  private disposeRoom(roomId: string) {
    const room = this.rooms.get(roomId);
    if (!room) return;
    if (!room.stakeSettled && room.stakeHeld && room.stakeHeld.length) {
      // Room gone before the round was paid out: everyone gets their stake back.
      this.ctx.waitUntil(this.refundRoundStakes(room, true));
    }
    if (room.type === 'tournament' && room.tournament && room.tournament.locked.length) {
      const lockedIds = room.tournament.locked.slice();
      room.tournament.locked = [];
      this.ctx.waitUntil(releaseAllEntries(this.env, this.tournamentLockKey(room))
        .catch(() => undefined)
        .then(() => this.relayViaLobby('wallet:changed', lockedIds, {})));
    }
    for (const uid of room.allowedUserIds) {
      if (this.userToRoom.get(uid) === roomId) this.userToRoom.delete(uid);
    }
    this.rooms.delete(roomId);
    if (this.role === 'race') {
      void this.notifyLobbyRoomDisposed(room);
    }
    void this.persist();
  }

  private createPlayer(userId: string, index: number): Player {
    const profile = this.profiles.get(userId);
    return {
      userId,
      index,
      name: profile?.name || 'Player',
      avatarUrl: profile?.avatarUrl || '',
      level: profile?.level ?? 1,
      percentToNext: profile?.percentToNext ?? 0,
      mobile: this.mobileUserIds().has(userId),
      joined: false,
      ready: false,
      status: 'waiting',
      sequence: 0,
      completedWords: 0,
      totalKeystrokes: 0,
      correctChars: 0,
      wpm: 0,
      accuracy: 100,
      finalStats: null,
      finishedAt: null,
      leftMidGame: false,
      snapshots: [],
      lastSnapshotAt: 0,
      lastCursorAt: 0,
    };
  }

  private occupiedSlots(room: Room): number {
    const humans = Object.values(room.players).filter((p) => p.status !== 'left').length;
    return humans + (room.bot ? 1 : 0);
  }

  private nextPlayerIndex(room: Room): number {
    let max = -1;
    for (const player of Object.values(room.players)) {
      if (player.index > max) max = player.index;
    }
    if (room.bot && room.bot.index > max) max = room.bot.index;
    return max + 1;
  }

  private createCustomRoomBot(room: Room): BotPlayer {
    return {
      index: this.nextPlayerIndex(room),
      name: ROOM_BOT_NAMES[Math.floor(Math.random() * ROOM_BOT_NAMES.length)],
      status: 'waiting',
      completedWords: 0,
      correctChars: 0,
      totalKeystrokes: 0,
      wpm: 0,
      accuracy: 97 + Math.floor(Math.random() * 4),
      targetWpm: 55 + Math.floor(Math.random() * 61),
      finishedAt: null,
      snapshots: [],
    };
  }

  private emitRoomState(room: Room) {
    this.emitRoom(room, 'room:state', this.publicRoomPayload(room, 'custom'));
  }

  private remainingCustomPlayers(room: Room): Player[] {
    return Object.values(room.players).filter((p) => p.status !== 'left');
  }

  private emitReturnLobbyState(room: Room) {
    if (room.type !== 'custom') return;
    const remaining = this.remainingCustomPlayers(room);
    const votes = room.returnLobbyVotes || [];
    const agreed = remaining.filter((p) => votes.includes(p.userId));
    const needed = Math.min(LIMITS.minReturnToLobby, Math.max(1, remaining.length));
    this.emitRoom(room, 'room:return-lobby-state', [
      room.id,
      agreed.length,
      needed,
      agreed.map((p) => p.userId),
    ]);
  }

  private async resetCustomRoomToLobby(room: Room) {
    if (room.type !== 'custom' || room.state === 'disposed') return;
    await this.cancelAlarmsForRoom(room.id);
    room.state = 'waiting';
    room.prompt = await createPrompt(this.env.PUBLIC_SITE_URL || 'https://dev.usertypo.com', room.config);
    room.startsAt = null;
    room.countdownEndsAt = null;
    room.opponentLeft = false;
    room.lastResults = null;
    room.finishReason = '';
    room.returnLobbyVotes = [];
    room.bot = null;
    this.beginStakeRound(room);
    room.lastActivityAt = Date.now();
    this.scheduleInactivityCheck(room);
    for (const [uid, player] of Object.entries(room.players)) {
      if (player.status === 'left') {
        delete room.players[uid];
        room.allowedUserIds = room.allowedUserIds.filter((id) => id !== uid);
        this.userToRoom.delete(uid);
      }
    }
    Object.values(room.players).forEach((item, index) => { item.index = index; });
    for (const player of this.remainingCustomPlayers(room)) {
      this.resetPlayerForLobby(player);
      player.joined = true;
      this.userToRoom.set(player.userId, room.id);
    }
    this.emitRoomState(room);
    this.emitRoom(room, 'room:returned-to-lobby', this.publicRoomPayload(room, 'custom'));
    await this.persist();
  }

  private async maybeReturnCustomRoomToLobby(room: Room) {
    if (room.type !== 'custom' || room.state !== 'finished') return;
    const remaining = this.remainingCustomPlayers(room);
    if (!remaining.length) {
      room.bot = null;
      this.emitRoom(room, 'room:closed', [room.id, 'empty', room.roomCode || '']);
      this.disposeRoom(room.id);
      return;
    }
    const votes = room.returnLobbyVotes || [];
    const agreed = remaining.filter((p) => votes.includes(p.userId));
    const needed = Math.min(LIMITS.minReturnToLobby, Math.max(1, remaining.length));
    if (agreed.length >= needed) {
      await this.resetCustomRoomToLobby(room);
    }
  }

  private allocateRoomCode(): string {
    for (let attempt = 0; attempt < 64; attempt += 1) {
      const code = String(1000 + Math.floor(Math.random() * 9000));
      if (!this.roomCodes.has(code)) return code;
    }
    throw new Error('server_capacity');
  }

  private closeCustomRoom(room: Room, reason: string, excludeUserId?: string) {
    if (room.type !== 'custom' || room.state === 'disposed') return;
    const payload = [room.id, reason || 'closed', room.roomCode || ''];
    for (const uid of room.allowedUserIds) {
      if (excludeUserId && uid === excludeUserId) continue;
      this.emitToUser(uid, 'room:closed', payload);
    }
    this.disposeRoom(room.id);
  }

  private async handleCustomRaceLeave(userId: string, room: Room, explicit: boolean) {
    const player = room.players[userId];
    if (!player || player.status === 'left') {
      this.userToRoom.delete(userId);
      await this.notifyLobbyMembershipClear(room.id, [userId]);
      if (!this.remainingCustomPlayers(room).length) {
        room.bot = null;
        this.closeCustomRoom(room, 'empty');
      }
      return;
    }

    if (room.state === 'finished') {
      player.status = 'left';
      player.joined = false;
      if (room.returnLobbyVotes) {
        room.returnLobbyVotes = room.returnLobbyVotes.filter((id) => id !== userId);
      }
      this.userToRoom.delete(userId);
      await this.notifyLobbyMembershipClear(room.id, [userId]);
      if (userId === room.hostUserId) {
        this.closeCustomRoom(room, 'host-left', userId);
        return;
      }
      delete room.players[userId];
      room.allowedUserIds = room.allowedUserIds.filter((id) => id !== userId);
      Object.values(room.players).forEach((item, index) => { item.index = index; });
      this.emitReturnLobbyState(room);
      await this.maybeReturnCustomRoomToLobby(room);
      if (this.rooms.has(room.id) && !this.remainingCustomPlayers(room).length) {
        room.bot = null;
        this.closeCustomRoom(room, 'empty');
      }
      return;
    }

    if (room.state === 'waiting' || room.state === 'countdown') {
      await this.refundPlayerStake(room, userId, true);
      player.status = 'left';
      player.joined = false;
      this.userToRoom.delete(userId);
      await this.notifyLobbyMembershipClear(room.id, [userId]);
      if (userId === room.hostUserId) {
        this.closeCustomRoom(room, 'host-left', userId);
        return;
      }
      if (room.state === 'countdown') {
        await this.cancelAlarmsForRoom(room.id, 'countdown-tick');
        room.state = 'waiting';
        room.countdownEndsAt = null;
        room.startsAt = null;
      }
      delete room.players[userId];
      room.allowedUserIds = room.allowedUserIds.filter((id) => id !== userId);
      Object.values(room.players).forEach((item, index) => { item.index = index; });
      this.emitRoomState(room);
      if (!this.remainingCustomPlayers(room).length) {
        room.bot = null;
        this.closeCustomRoom(room, 'empty');
      }
      return;
    }

    // racing
    player.status = 'left';
    player.leftMidGame = true;
    player.joined = false;
    room.opponentLeft = true;
    this.userToRoom.delete(userId);
    await this.notifyLobbyMembershipClear(room.id, [userId]);
    this.emitRoom(room, 'race:player-left', [
      room.id,
      player.index,
      explicit ? 'left' : 'disconnected',
    ]);
    const remaining = this.remainingCustomPlayers(room);
    if (!remaining.length) {
      room.bot = null;
      this.closeCustomRoom(room, 'empty');
    } else {
      await this.maybeFinishRoom(room);
    }
  }

  private publicRoomPayload(room: Room, reason?: string) {
    return {
      roomId: room.id,
      reason: reason || room.type,
      config: room.config,
      roomName: room.roomName,
      roomCode: room.roomCode,
      hostUserId: room.hostUserId,
      maxPlayers: room.maxPlayers,
      state: room.state,
      ...this.potInfo(room),
      payout: room.lastPayout || null,
      series: room.series || null,
      roundHistory: room.type === 'custom' ? (room.roundHistory || []) : [],
      players: Object.values(room.players).map((p) => ({
        userId: p.userId,
        name: p.name,
        avatarUrl: p.avatarUrl,
        level: p.level,
        percentToNext: p.percentToNext,
        mobile: !!p.mobile,
        index: p.index,
        joined: p.joined,
        ready: p.ready,
        status: p.status,
      })),
      bot: room.bot ? {
        name: room.bot.name,
        avatarUrl: '',
        index: room.bot.index,
        isBot: true,
        ready: true,
        status: room.bot.status,
      } : null,
    };
  }

  private raceStartPayload(room: Room) {
    const endsAt = room.startsAt
      ? room.startsAt + (room.config.amount * 1000)
      : null;
    return {
      roomId: room.id,
      startsAt: room.startsAt,
      startsInMs: room.startsAt ? Math.max(0, room.startsAt - Date.now()) : 0,
      endsAt,
      endsInMs: endsAt ? Math.max(0, endsAt - Date.now()) : null,
      config: room.config,
      ...this.potInfo(room),
      words: room.prompt.words,
      textHash: room.prompt.textHash,
      players: Object.values(room.players).map((p) => ({
        index: p.index,
        userId: p.userId,
        name: p.name,
        avatarUrl: p.avatarUrl,
        level: p.level ?? 1,
        percentToNext: p.percentToNext ?? 0,
        mobile: !!p.mobile,
      })),
      bot: room.bot ? { index: room.bot.index, name: room.bot.name, isBot: true } : null,
    };
  }

  // ---- Paid matches -------------------------------------------------------

  /** Coins each player puts in this round. Bot duels are always free. */
  private roomStake(room: Room): number {
    if (room.type !== 'custom' && room.bot) return 0;
    return Math.max(0, Number(room.config?.stake) || 0);
  }

  private stakeKey(room: Room): string {
    if (room.type === 'tournament') return `tournament:${room.id}:1`;
    return `${room.type === 'custom' ? 'room' : 'duel'}:${room.id}:${room.stakeRound || 0}`;
  }

  private potInfo(room: Room) {
    const stake = this.roomStake(room);
    const heldIds = (room.stakeHeld || []).slice();
    return { stake, pot: stake * heldIds.length, heldIds };
  }

  private emitPot(room: Room) {
    this.emitRoom(room, 'race:pot', { roomId: room.id, ...this.potInfo(room) });
  }

  /** Room settings: like duels, but the entry can be anything from 0 to 1000. */
  private roomConfig(input: unknown): RaceConfig {
    const raw = input && typeof input === 'object' ? input as Record<string, unknown> : {};
    return { ...normalizeConfig(raw), stake: normalizeRoomStake(raw.stake) };
  }

  /** New round: new stake key, nothing held yet. */
  private beginStakeRound(room: Room) {
    room.stakeRound = (room.stakeRound || 0) + 1;
    room.stakeHeld = [];
    room.stakeSettled = false;
    room.lastPayout = null;
  }

  /** Throws stake_guest / stake_level / stake_insufficient / stake_unavailable. */
  private async assertCanStake(userId: string, stake: number) {
    if (!stake) return;
    if (String(userId).startsWith('guest_')) throw new Error('stake_guest');
    let status;
    try {
      status = await paidStatus(this.env, userId);
    } catch {
      throw new Error('stake_unavailable');
    }
    if ((Number(status?.level) || 1) < (Number(status?.minLevel) || 3)) throw new Error('stake_level');
    if ((Number(status?.coins) || 0) < stake) throw new Error('stake_insufficient');
  }

  /** Take one player's stake for this round. Returns an error code, or null when held. */
  private async holdPlayerStake(room: Room, userId: string): Promise<string | null> {
    const stake = this.roomStake(room);
    if (!stake) return null;
    if (!room.stakeHeld) room.stakeHeld = [];
    if (room.stakeHeld.includes(userId)) return null;
    if (String(userId).startsWith('guest_')) return 'stake_guest';
    const key = this.stakeKey(room);
    let res;
    try {
      res = await holdStake(this.env, key, userId, stake);
    } catch (err) {
      console.error('[multiplayer] stake hold failed:', err);
      return 'stake_unavailable';
    }
    if (!res || !res.ok) {
      if (res?.reason === 'level') return 'stake_level';
      if (res?.reason === 'insufficient' || res?.reason === 'no_wallet') return 'stake_insufficient';
      return 'stake_unavailable';
    }
    // The round changed or the player left while we waited: give it straight back.
    const player = room.players[userId];
    if (this.stakeKey(room) !== key || !player || player.status === 'left' || room.state === 'disposed') {
      try { await refundStake(this.env, key, userId); } catch { /* stale-hold refund catches it */ }
      this.emitToUser(userId, 'wallet:changed', {});
      return 'room_changed';
    }
    if (!room.stakeHeld.includes(userId)) room.stakeHeld.push(userId);
    this.emitToUser(userId, 'wallet:changed', { balance: res.balance });
    return null;
  }

  /** Give one player's held stake back (left the lobby, kicked, ...). */
  private async refundPlayerStake(room: Room, userId: string, relay = false) {
    if (!room.stakeHeld || !room.stakeHeld.includes(userId)) return;
    room.stakeHeld = room.stakeHeld.filter((id) => id !== userId);
    let balance: number | undefined;
    try {
      const res = await refundStake(this.env, this.stakeKey(room), userId);
      balance = res?.balance;
    } catch (err) {
      console.error('[multiplayer] stake refund failed:', err);
    }
    this.emitToUser(userId, 'wallet:changed', { balance });
    if (relay) await this.relayViaLobby('wallet:changed', [userId], { balance });
    this.emitPot(room);
  }

  /** Give every held stake of this round back (round cancelled, room closed, config changed). */
  private async refundRoundStakes(room: Room, relay = false) {
    const held = (room.stakeHeld || []).slice();
    if (!held.length || room.stakeSettled) return;
    room.stakeHeld = [];
    try {
      await refundAll(this.env, this.stakeKey(room));
    } catch (err) {
      console.error('[multiplayer] stake refund-all failed:', err);
    }
    for (const uid of held) this.emitToUser(uid, 'wallet:changed', {});
    if (relay) await this.relayViaLobby('wallet:changed', held, {});
    if (room.state !== 'disposed' && this.rooms.has(room.id)) this.emitPot(room);
  }

  /** Duels: take both stakes right before the countdown. False = someone couldn't pay. */
  private async holdDuelStakes(room: Room): Promise<boolean> {
    if (!this.roomStake(room)) return true;
    if (this.holdingRooms.has(room.id)) return false;
    this.holdingRooms.add(room.id);
    try {
      for (const p of this.remainingDualHumans(room)) {
        const error = await this.holdPlayerStake(room, p.userId);
        if (error) {
          await this.refundRoundStakes(room);
          this.emitRoom(room, 'race:stake-failed', {
            roomId: room.id,
            userId: p.userId,
            name: p.name,
            error,
          });
          return false;
        }
      }
      this.emitPot(room);
      return true;
    } finally {
      this.holdingRooms.delete(room.id);
    }
  }

  /**
   * Pay out (or refund) this round's stakes. Players with fewer than MIN_ACTIVE_WORDS
   * correct words are refunded and left out; a round with unverifiable speed is refunded.
   */
  private async settleRound(room: Room, results: Array<Array<string | number>>): Promise<void> {
    const stake = Math.max(0, Number(room.config?.stake) || 0);
    const held = (room.stakeHeld || []).slice();
    if (!stake || !held.length || room.stakeSettled) return;
    room.stakeSettled = true;
    const isActive = (uid: string) => (room.players[uid]?.completedWords || 0) >= MIN_ACTIVE_WORDS;
    let paid: Record<string, number> = {};
    let refunded: string[] = [];
    let reason = 'paid';
    const resultWpm = (uid: string) => {
      const row = results.find((r) => String(r[1]) === uid);
      return row && Number(row[12]) >= 3 ? Number(row[3]) || 0 : 0;
    };
    if (held.some((uid) => room.players[uid]?.suspect || resultWpm(uid) > SUSPECT_WPM)) {
      refunded = held;
      reason = 'unverified';
    } else if (room.type !== 'custom') {
      // Duel: either player inactive = both refunded. A leaver who typed forfeits.
      const rows = results.filter((row) => held.includes(String(row[1])));
      const [first, second] = rows;
      if (held.length < 2 || held.some((uid) => !isActive(uid))) {
        refunded = held;
        reason = held.length < 2 ? 'cancelled' : 'inactive';
      } else if (!first || String(first[6]) === 'left') {
        refunded = held;
        reason = 'cancelled';
      } else if (
        second
        && String(second[6]) === String(first[6])
        && Number(second[3]) === Number(first[3])
        && Number(second[4]) === Number(first[4])
      ) {
        refunded = held;
        reason = 'tie';
      } else {
        paid = { [String(first[1])]: duelPayout(stake * held.length) };
      }
    } else {
      // Room: inactive players get their stake back and don't place. Leavers who typed forfeit.
      refunded = held.filter((uid) => !isActive(uid));
      const paying = held.filter((uid) => !refunded.includes(uid));
      const racing = paying.filter((uid) => room.players[uid] && room.players[uid].status !== 'left');
      if (paying.length < 2 || !racing.length) {
        refunded = held;
        reason = 'not_enough_players';
      } else {
        const ranking = results
          .map((row) => String(row[1]))
          .filter((uid) => uid === 'bot' || racing.includes(uid));
        paid = roomPayouts(stake * paying.length, ranking, new Set(racing));
      }
    }
    try {
      await settleStakes(this.env, this.stakeKey(room), paid, refunded);
    } catch (err) {
      console.error('[multiplayer] stake settle failed:', err);
      // Holds stay held; the hourly stale-hold refund gives them back.
      paid = {};
      refunded = [];
      reason = 'error';
    }
    const payout: StakePayout = {
      roomId: room.id,
      stake,
      pot: stake * held.length,
      paid,
      refunded,
      reason,
    };
    room.lastPayout = payout;
    this.emitRoom(room, 'race:payout', payout);
    for (const uid of held) this.emitToUser(uid, 'wallet:changed', {});
  }

  private async createRoom(
    type: string,
    config: RaceConfig,
    allowedUserIds: string[],
    extra?: {
      hostUserId?: string;
      maxPlayers?: number;
      bot?: BotPlayer | null;
      roomCode?: string;
      roomName?: string;
      isPublic?: boolean;
      tournament?: TournamentData;
    },
  ): Promise<Room> {
    const activeRooms = new Set(this.userToRoom.values()).size;
    if (activeRooms >= LIMITS.maxActiveRooms) throw new Error('server_capacity');
    const [, prompt] = await Promise.all([
      Promise.all(allowedUserIds.map(async (uid) => {
        const profile = await getProfile(this.env, uid);
        this.profiles.set(uid, profile);
      })),
      createPrompt(this.env.PUBLIC_SITE_URL || 'https://dev.usertypo.com', config),
    ]);
    const id = shortId();
    const players: Record<string, Player> = {};
    allowedUserIds.forEach((uid, index) => {
      players[uid] = this.createPlayer(uid, index);
    });
    const room: Room = {
      id,
      type,
      config,
      prompt,
      players,
      allowedUserIds,
      hostUserId: extra?.hostUserId || allowedUserIds[0],
      maxPlayers: extra?.maxPlayers || allowedUserIds.length,
      roomName: extra?.roomName || '',
      roomCode: extra?.roomCode || '',
      isPublic: (type === 'custom' || type === 'tournament') && !!extra?.isPublic,
      tournament: extra?.tournament,
      bot: extra?.bot || null,
      state: 'waiting',
      createdAt: Date.now(),
      startsAt: null,
      countdownEndsAt: null,
      lastResults: null,
      finishReason: '',
      opponentLeft: false,
      rematchVotes: [],
      returnLobbyVotes: [],
    };

    // One DO per duel: race state lives on room:{id}, lobby only tracks membership.
    if (this.role !== 'race') {
      const initRes = await this.raceStub(id).fetch('https://race-do/internal/init-room', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(room),
      });
      if (!initRes.ok) throw new Error('race_init_failed');
      for (const uid of allowedUserIds) this.userToRoom.set(uid, id);
      if (room.roomCode) {
        this.roomCodes.set(room.roomCode, room.id);
      }
      await this.persist();
      return room;
    }

    this.rooms.set(id, room);
    for (const uid of allowedUserIds) this.userToRoom.set(uid, id);
    if (type === 'custom' && room.roomCode) {
      this.roomCodes.set(room.roomCode, room.id);
    } else if (type !== 'custom') {
      this.scheduleAlarm(LIMITS.joinTtlMs, { kind: 'room-join-expire', roomId: id });
    }
    await this.persist();
    return room;
  }

  private notifyMatchReady(room: Room, reason: string) {
    const base = this.publicRoomPayload(room, reason);
    for (const uid of room.allowedUserIds) {
      this.emitToUser(uid, 'duel:ready', base);
    }
  }

  private requiredPlayersJoined(room: Room): boolean {
    return Object.values(room.players).every((p) => p.joined && p.status !== 'left');
  }

  private async startCountdown(room: Room) {
    if (room.state !== 'waiting') return;
    room.state = 'countdown';
    let seconds = LIMITS.countdownSeconds;
    room.countdownEndsAt = Date.now() + seconds * 1000;
    this.emitRoom(room, 'race:countdown', [room.id, seconds, room.countdownEndsAt]);
    if (room.type === 'custom') {
      // Players who never pressed Ready may be sitting on a dead race socket; the
      // lobby socket tells them to resync so a host start pulls everyone in.
      this.ctx.waitUntil(this.relayViaLobby(
        'room:match-starting',
        this.remainingCustomPlayers(room).map((p) => p.userId),
        { roomId: room.id, countdownEndsAt: room.countdownEndsAt },
      ));
    }
    await this.scheduleAlarm(1000, { kind: 'countdown-tick', roomId: room.id });
    await this.persist();
  }

  private async handleCountdownTick(roomId: string) {
    const room = this.rooms.get(roomId);
    if (!room || room.state !== 'countdown' || !room.countdownEndsAt) return;
    const seconds = Math.max(0, Math.ceil((room.countdownEndsAt - Date.now()) / 1000));
    if (seconds > 0) {
      this.emitRoom(room, 'race:countdown', [room.id, seconds, room.countdownEndsAt]);
      await this.scheduleAlarm(1000, { kind: 'countdown-tick', roomId });
      return;
    }
    this.emitRoom(room, 'race:countdown', [room.id, 0, room.countdownEndsAt]);
    await this.beginRace(room);
  }

  private async beginRace(room: Room) {
    if (room.state !== 'countdown') return;
    room.state = 'racing';
    room.startsAt = Date.now();
    const paidRound = room.type === 'custom' && this.roomStake(room) > 0;
    for (const p of Object.values(room.players)) {
      if (p.status === 'left') continue;
      // Paid room round: players who didn't pay (never pressed Ready) sit this one out.
      p.status = paidRound && !(room.stakeHeld || []).includes(p.userId) ? 'waiting' : 'racing';
    }
    this.emitRoom(room, 'race:start', this.raceStartPayload(room));
    if (room.bot) {
      room.bot.status = 'racing';
      await this.scheduleAlarm(500, { kind: 'bot-tick', roomId: room.id });
    }
    const delay = room.config.amount * 1000 + 200;
    await this.scheduleAlarm(delay, { kind: 'race-end', roomId: room.id });
    await this.persist();
  }

  private async handleBotTick(roomId: string) {
    const room = this.rooms.get(roomId);
    if (!room || room.state !== 'racing' || !room.bot || !room.startsAt) return;
    const bot = room.bot;
    if (!bot.snapshots) bot.snapshots = [];
    const elapsedMinutes = Math.max((Date.now() - room.startsAt) / 60_000, 1 / 120);
    const targetChars = Math.floor(bot.targetWpm * 5 * elapsedMinutes);
    let words = bot.completedWords;
    while (words < room.prompt.targetWordCount) {
      const chars = this.cumulativeCorrectChars(room, words + 1);
      if (chars > targetChars) break;
      words += 1;
    }
    bot.completedWords = words;
    bot.correctChars = this.cumulativeCorrectChars(room, words);
    bot.totalKeystrokes = Math.ceil(bot.correctChars / (bot.accuracy / 100));
    bot.wpm = (bot.correctChars / 5) / elapsedMinutes;
    bot.snapshots.push([0, bot.completedWords, bot.totalKeystrokes, Date.now()]);
    if (bot.snapshots.length > LIMITS.maxRetainedSnapshots) bot.snapshots.shift();
    const progress = Math.round(((Date.now() - room.startsAt) / (room.config.amount * 1000)) * 100);
    this.emitRoom(room, 'race:progress', [
      bot.index,
      bot.wpm,
      Math.min(100, progress),
      0,
      bot.completedWords,
    ]);
    await this.scheduleAlarm(1000, { kind: 'bot-tick', roomId });
    await this.persist();
  }

  private cumulativeCorrectChars(room: Room, wordCount: number): number {
    let total = 0;
    for (let i = 0; i < wordCount && i < room.prompt.words.length; i += 1) {
      total += room.prompt.words[i].length + 1;
    }
    return total;
  }

  /** Most correct characters possible with `wordCount` words: the longest words plus their spaces. */
  private validCharsCap(room: Room, wordCount: number): number {
    const lengths = room.prompt.words.map((w) => w.length).sort((a, b) => b - a);
    let total = 0;
    for (let i = 0; i < wordCount && i < lengths.length; i += 1) total += lengths[i] + 1;
    return total;
  }

  private async maybeFinishRoom(room: Room) {
    if (room.state !== 'racing') return;
    const active = Object.values(room.players).filter((p) => p.status === 'racing' || p.status === 'finished');
    const everyoneDone = active.length > 0 && active.every((p) => p.status === 'finished');
    if (everyoneDone && (!room.bot || room.bot.status === 'finished')) {
      await this.finishRoom(room, 'complete');
    }
  }

  private async cancelAlarmsForRoom(roomId: string, kind?: string) {
    const run = async () => {
      const pending = await this.ctx.storage.get<AlarmEntry[]>('pendingAlarms') || [];
      const filtered = pending.filter((entry) => {
        if (entry.payload.roomId !== roomId) return true;
        if (kind && entry.payload.kind !== kind) return true;
        return false;
      });
      await this.ctx.storage.put('pendingAlarms', filtered);
      if (filtered.length) {
        filtered.sort((a, b) => a.at - b.at);
        await this.ctx.storage.setAlarm(filtered[0].at);
      }
    };
    this.alarmWriteChain = this.alarmWriteChain.then(run, run);
    await this.alarmWriteChain;
  }

  private resetPlayerForLobby(player: Player) {
    player.raceStartedAt = null;
    player.ready = false;
    player.status = 'waiting';
    player.sequence = 0;
    player.completedWords = 0;
    player.correctChars = 0;
    player.totalKeystrokes = 0;
    player.wpm = 0;
    player.accuracy = 100;
    player.finalStats = null;
    player.finishedAt = null;
    player.leftMidGame = false;
    player.suspect = false;
    player.snapshots = [];
    player.lastSnapshotAt = 0;
  }

  private remainingDualHumans(room: Room): Player[] {
    return Object.values(room.players).filter((p) => p.status !== 'left');
  }

  private pruneRematchVotes(room: Room) {
    const activeIds = new Set(this.remainingDualHumans(room).map((p) => p.userId));
    room.rematchVotes = (room.rematchVotes || []).filter((id) => activeIds.has(id));
  }

  private emitRematchState(room: Room) {
    if (room.type === 'custom' || room.state !== 'finished') return;
    this.pruneRematchVotes(room);
    const votes = room.rematchVotes || [];
    this.emitRoom(room, 'race:rematch-state', [
      room.id,
      votes.length,
      Math.max(1, this.remainingDualHumans(room).length),
      votes.slice(),
    ]);
  }

  private async applyRematchVote(room: Room, userId: string): Promise<{
    userIds: string[];
    rematchState: [string, number, number, string[]];
    rematchStart?: { roomId: string; reason: string; config: RaceConfig };
  }> {
    if (room.type === 'tmatch') return this.seriesNextGameVote(room, userId);
    if (room.type === 'custom' || room.state !== 'finished') {
      throw new Error('rematch_unavailable');
    }
    const player = room.players[userId];
    if (!player || player.status === 'left') throw new Error('rematch_unavailable');
    const rematchStake = Math.max(0, Number(room.config?.stake) || 0);
    if (rematchStake && !room.opponentLeft && this.remainingDualHumans(room).length >= 2) {
      await this.assertCanStake(userId, rematchStake);
    }
    if (!room.rematchVotes) room.rematchVotes = [];
    if (!room.rematchVotes.includes(userId)) room.rematchVotes.push(userId);
    this.pruneRematchVotes(room);
    await this.cancelAlarmsForRoom(room.id, 'room-dispose');
    this.scheduleAlarm(LIMITS.finishedRoomTtlMs, { kind: 'room-dispose', roomId: room.id });
    this.emitRematchState(room);
    const votes = room.rematchVotes.slice();
    const remaining = this.remainingDualHumans(room);
    const needed = Math.max(1, remaining.length);
    const rematchState: [string, number, number, string[]] = [
      room.id,
      votes.length,
      needed,
      votes,
    ];
    let rematchStart: { roomId: string; reason: string; config: RaceConfig } | undefined;
    if (votes.length >= needed) {
      // Solo rematch after an opponent left must be vs a bot — never a 1-player ghost race.
      const withBot = !!room.opponentLeft || remaining.length < 2;
      this.beginStakeRound(room);
      // Paid rematch: take both stakes again (the last round is already paid out).
      if (!withBot && !(await this.holdDuelStakes(room))) {
        room.rematchVotes = [];
        this.emitRematchState(room);
        await this.persist();
        return {
          userIds: room.allowedUserIds.slice(),
          rematchState: [room.id, 0, needed, []],
        };
      }
      const reason = await this.startDualRematch(room, { withBot });
      rematchStart = {
        roomId: room.id,
        reason,
        config: room.config,
      };
    }
    await this.persist();
    return {
      userIds: room.allowedUserIds.slice(),
      rematchState,
      rematchStart,
    };
  }

  private async startDualRematch(
    room: Room,
    options?: { withBot?: boolean },
  ): Promise<string> {
    if (room.type === 'custom' || room.state !== 'finished') return room.type;
    const withBot = !!(options?.withBot || room.opponentLeft);
    await this.cancelAlarmsForRoom(room.id, 'room-dispose');
    room.state = 'waiting';
    room.prompt = await createPrompt(this.env.PUBLIC_SITE_URL || 'https://dev.usertypo.com', room.config);
    room.startsAt = null;
    room.countdownEndsAt = null;
    room.opponentLeft = false;
    room.lastResults = null;
    room.finishReason = '';
    room.rematchVotes = [];

    // Drop humans who already left so countdown/join checks stay correct.
    for (const [uid, player] of Object.entries(room.players)) {
      if (player.status === 'left') {
        delete room.players[uid];
        room.allowedUserIds = room.allowedUserIds.filter((id) => id !== uid);
        this.userToRoom.delete(uid);
      }
    }
    Object.values(room.players).forEach((item, index) => { item.index = index; });

    room.bot = withBot ? this.createCustomRoomBot(room) : null;
    const reason = withBot ? 'bot' : room.type;
    for (const player of this.remainingDualHumans(room)) {
      this.resetPlayerForLobby(player);
      player.joined = true;
      this.userToRoom.set(player.userId, room.id);
    }
    this.emitRoom(room, 'race:rematch-start', {
      roomId: room.id,
      reason,
      config: room.config,
    });
    this.startCountdown(room);
    await this.persist();
    return reason;
  }

  /** Dual PvP leave: notify remaining player and (on stats) clear rematch votes. */
  private async handleDualRaceLeave(room: Room, userId: string) {
    const player = room.players[userId];
    if (!player || player.status === 'left') return;
    if (room.type === 'tmatch') {
      await this.seriesPlayerLeft(room, userId);
      return;
    }

    const priorState = room.state;
    if (priorState === 'waiting' || priorState === 'countdown') {
      await this.refundRoundStakes(room, true);
    }
    const leaveReason = priorState === 'finished'
      ? 'stats-left'
      : priorState === 'racing'
        ? 'left'
        : 'left';

    player.status = 'left';
    player.leftMidGame = priorState === 'racing';
    player.joined = false;
    this.userToRoom.delete(userId);

    if (priorState === 'racing' || priorState === 'finished') {
      room.opponentLeft = true;
    }

    if (priorState === 'finished') {
      // Force the remaining player to explicitly choose "Go against a bot".
      room.rematchVotes = [];
    }

    this.emitRoom(room, 'race:player-left', [
      room.id,
      player.index,
      leaveReason,
    ]);

    if (priorState === 'finished') {
      this.emitRematchState(room);
    } else if (priorState === 'racing') {
      await this.maybeFinishRoom(room);
    } else if (priorState === 'waiting' || priorState === 'countdown') {
      const remaining = this.remainingDualHumans(room);
      if (!remaining.length) {
        room.state = 'disposed';
        this.rooms.delete(room.id);
      }
    }
  }

  /** Start of this player's typing clock (late joiners start after room.startsAt). */
  private playerStartAt(player: Player, room: Room): number | null {
    return player.raceStartedAt || room.startsAt;
  }

  private playerResult(player: Player, room: Room): Array<string | number> {
    const startAt = this.playerStartAt(player, room);
    const progress = Math.min(100, Math.round(((Date.now() - (room.startsAt || Date.now())) / (room.config.amount * 1000)) * 100));
    const fs = player.finalStats;
    // Correct characters can't exceed the longest (finished words + 1) words of the text, so a
    // client can't report more than it could have typed. Honest numbers are never lowered.
    const reportedValid = fs?.validChars ?? player.correctChars ?? 0;
    const validChars = Math.min(reportedValid, this.validCharsCap(room, (player.completedWords || 0) + 1));
    const rawChars = fs?.rawChars ?? player.totalKeystrokes ?? 0;
    const errorsMade = fs?.errorsMade ?? Math.max(0, rawChars - validChars);
    const extraChars = fs?.extraChars ?? 0;
    const displaySeconds = fs?.displaySeconds ?? (
      player.finishedAt && startAt
        ? Math.floor((player.finishedAt - startAt) / 1000)
        : 0
    );
    // Match live race:progress WPM (continuous elapsed). Floored seconds inflated finals vs LB.
    const elapsedMinutes = (player.finishedAt && startAt)
      ? Math.max((player.finishedAt - startAt) / 60_000, 1 / 120)
      : (fs?.displaySeconds != null
        ? Math.max(displaySeconds / 60, 2 / 60)
        : Math.max(displaySeconds / 60, 1 / 120));
    // Unfinished leavers have no end time, so elapsedMinutes collapses to the floor.
    const leftUnfinished = player.status === 'left' && !player.finishedAt;
    const exactWpm = leftUnfinished ? 0 : (validChars / 5) / elapsedMinutes;
    const exactRawWpm = leftUnfinished ? 0 : (rawChars / 5) / elapsedMinutes;
    const accuracy = rawChars > 0
      ? Math.max(0, ((rawChars - errorsMade) / rawChars) * 100)
      : 100;
    const consistency = fs?.consistency != null && Number.isFinite(fs.consistency)
      ? Math.max(0, Math.min(100, Math.round(fs.consistency)))
      : computeConsistencyFromSnapshots(player.snapshots);
    return [
      player.index,
      player.userId,
      player.name,
      Math.max(0, Math.round(exactWpm)),
      Math.max(0, Math.min(100, Math.round(accuracy * 10) / 10)),
      progress,
      player.status,
      player.finishedAt || 0,
      validChars,
      rawChars,
      Math.max(0, Math.round(exactRawWpm)),
      consistency,
      displaySeconds,
      errorsMade,
      extraChars,
      player.mobile ? 1 : 0,
    ];
  }

  private botResult(bot: BotPlayer, room: Room): Array<string | number> {
    const progress = Math.min(100, Math.round(((Date.now() - (room.startsAt || Date.now())) / (room.config.amount * 1000)) * 100));
    const displaySeconds = bot.finishedAt && room.startsAt
      ? Math.floor((bot.finishedAt - room.startsAt) / 1000)
      : (room.startsAt ? Math.max(0, Math.floor((Date.now() - room.startsAt) / 1000)) : 0);
    const elapsedMinutes = (bot.finishedAt && room.startsAt)
      ? Math.max((bot.finishedAt - room.startsAt) / 60_000, 1 / 120)
      : Math.max(displaySeconds / 60, 1 / 120);
    const validChars = bot.correctChars || 0;
    const rawChars = bot.totalKeystrokes || 0;
    const errorsMade = Math.max(0, rawChars - validChars);
    return [
      bot.index,
      'bot',
      bot.name,
      Math.max(0, Math.round((validChars / 5) / elapsedMinutes)),
      Math.max(0, Math.min(100, Math.round(bot.accuracy * 10) / 10)),
      progress,
      bot.status,
      bot.finishedAt || 0,
      validChars,
      rawChars,
      Math.max(0, Math.round((rawChars / 5) / elapsedMinutes)),
      computeConsistencyFromSnapshots(bot.snapshots || []),
      displaySeconds,
      errorsMade,
      0,
    ];
  }

  private async finishRoom(room: Room, reason: string) {
    room.state = 'finished';
    room.finishReason = reason;
    room.rematchVotes = [];
    const results = Object.values(room.players)
      // Players who sat out a paid round (status 'waiting') have no result.
      .filter((p) => p.status !== 'waiting')
      .map((p) => this.playerResult(p, room));
    if (room.bot) {
      results.push(this.botResult(room.bot, room));
    }
    results.sort((a, b) => {
      const aFinished = a[6] === 'finished' ? 1 : 0;
      const bFinished = b[6] === 'finished' ? 1 : 0;
      if (aFinished !== bFinished) return bFinished - aFinished;
      const aWpm = Number(a[3]) || 0;
      const bWpm = Number(b[3]) || 0;
      if (bWpm !== aWpm) return bWpm - aWpm;
      const aAcc = Number(a[4]) || 0;
      const bAcc = Number(b[4]) || 0;
      if (bAcc !== aAcc) return bAcc - aAcc;
      return (Number(a[7]) || 0) - (Number(b[7]) || 0);
    });
    room.lastResults = results;
    room.bot = null;
    if (room.type === 'custom') this.recordRound(room, results);
    this.emitRoom(room, 'race:finished', [
      room.id,
      reason,
      results,
      room.opponentLeft ? 1 : 0,
      room.type,
      room.type === 'custom' ? (room.roundHistory || []) : [],
    ]);
    await this.settleRound(room, results);
    if (room.type === 'tmatch') {
      await this.afterSeriesGame(room, results);
      await this.persist();
      return;
    }
    if (room.type === 'custom') {
      room.returnLobbyVotes = [];
      this.emitReturnLobbyState(room);
      await this.persist();
      return;
    }
    this.scheduleAlarm(LIMITS.finishedRoomTtlMs, { kind: 'room-dispose', roomId: room.id });
    await this.persist();
  }

  private recordRound(room: Room, results: Array<Array<string | number>>) {
    if (!room.roundHistory) room.roundHistory = [];
    const rows: RoundRecord['rows'] = results
      .filter((row) => row[6] !== 'left')
      .map((row) => [
        String(row[1]) === 'bot' ? `bot:${String(row[2] || 'Bot')}` : String(row[1]),
        String(row[2] || 'Player'),
        Math.max(0, Math.round(Number(row[3]) || 0)),
        String(row[1]) === 'bot' ? 1 : 0,
        String(room.players[String(row[1])]?.avatarUrl || ''),
      ]);
    if (!rows.length) return;
    const last = room.roundHistory[room.roundHistory.length - 1];
    room.roundHistory.push({ round: (last ? last.round : 0) + 1, finishedAt: Date.now(), rows });
    if (room.roundHistory.length > MAX_ROUND_HISTORY) {
      room.roundHistory.splice(0, room.roundHistory.length - MAX_ROUND_HISTORY);
    }
  }

  private async finishRoomById(roomId: string, reason: string) {
    const room = this.rooms.get(roomId);
    if (!room || room.state !== 'racing') return;
    for (const p of Object.values(room.players)) {
      if (p.status === 'racing') {
        p.status = 'finished';
        p.finishedAt = Date.now();
      }
    }
    if (room.bot && room.bot.status === 'racing') {
      room.bot.status = 'finished';
      room.bot.finishedAt = Date.now();
    }
    await this.finishRoom(room, reason);
  }

  private async abandonStuckMembership(userId: string) {
    const roomId = this.userToRoom.get(userId);
    if (!roomId) return;
    if (this.role === 'race') {
      const room = this.rooms.get(roomId);
      if (!room || room.state === 'racing') return;
      this.userToRoom.delete(userId);
      return;
    }
    const meta = await this.fetchRaceMeta(roomId);
    if (meta && meta.state === 'racing') return;
    this.userToRoom.delete(userId);
    try {
      await this.raceStub(roomId).fetch('https://race-do/internal/player-abandon', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ userId }),
      });
    } catch { /* best-effort */ }
  }

  private cleanStaleMembership(userId: string) {
    const roomId = this.userToRoom.get(userId);
    if (!roomId) return;
    if (this.role === 'race') {
      const room = this.rooms.get(roomId);
      if (!room || room.state === 'finished' || room.state === 'disposed') {
        this.userToRoom.delete(userId);
        return;
      }
      if (room.state === 'waiting' && !this.isOnline(userId)) {
        this.userToRoom.delete(userId);
      }
      return;
    }
    // Lobby: membership is authoritative here; race DO holds live state.
    // Drop only if race DO is gone / finished.
    void this.fetchRaceMeta(roomId).then((meta) => {
      if (!meta || meta.state === 'finished' || meta.state === 'disposed') {
        if (this.userToRoom.get(userId) === roomId) {
          this.userToRoom.delete(userId);
          void this.persist();
        }
      }
    });
  }

  private purgeStaleListings() {
    const now = Date.now();
    for (const listing of [...this.listings.values()]) {
      if (this.userToRoom.has(listing.ownerUserId)) {
        this.removeListing(listing.id);
        continue;
      }
      if (!this.isOnline(listing.ownerUserId)) {
        if (now - listing.createdAt < 8000) continue;
        this.removeListing(listing.id);
      }
    }
  }

  // ---- Tournaments (race DO, room type 'tournament') ------------------------

  private tournamentLockKey(room: Room): string {
    return `tournament:${room.id}`;
  }

  private tournamentPlayers(room: Room): Player[] {
    return Object.values(room.players).filter((p) => p.status !== 'left');
  }

  private tournamentPayload(room: Room) {
    const t = room.tournament!;
    const stake = this.roomStake(room);
    const active = this.tournamentPlayers(room);
    return {
      roomId: room.id,
      tournamentId: room.id,
      roomCode: room.roomCode,
      roomName: room.roomName,
      hostUserId: room.hostUserId,
      isPublic: !!room.isPublic,
      config: room.config,
      size: t.size,
      bestOf: t.bestOf,
      phase: t.phase,
      stake,
      pot: stake * (t.phase === 'waiting' ? active.length : (room.stakeHeld || []).length),
      countdownEndsAt: t.countdownEndsAt,
      closesAt: (room.lastActivityAt || room.createdAt) + LIMITS.roomInactivityMs,
      players: Object.values(room.players)
        .sort((a, b) => a.index - b.index)
        .map((p) => ({
          userId: p.userId,
          name: p.name,
          avatarUrl: p.avatarUrl,
          level: p.level,
          percentToNext: p.percentToNext,
          mobile: !!p.mobile,
          index: p.index,
          left: p.status === 'left',
          out: t.eliminated.includes(p.userId),
          forfeited: t.forfeited.includes(p.userId),
        })),
      rounds: t.rounds,
      payouts: t.payouts,
      places: t.places,
      finishedAt: t.finishedAt,
    };
  }

  /** Everyone in the tournament gets the new state (lobby relay too once they are in their series). */
  private emitTournamentState(room: Room) {
    if (!room.tournament) return;
    const payload = this.tournamentPayload(room);
    this.emitRoom(room, 'tournament:state', payload);
    if (room.tournament.phase !== 'waiting') {
      this.ctx.waitUntil(this.relayViaLobby('tournament:state', room.allowedUserIds.slice(), payload));
    }
  }

  /** Paid tournament: lock the entry in the player's wallet. Returns an error code or null. */
  private async lockTournamentEntry(room: Room, userId: string): Promise<string | null> {
    const stake = this.roomStake(room);
    const t = room.tournament!;
    if (!stake) return null;
    if (String(userId).startsWith('guest_')) return 'stake_guest';
    let res;
    try {
      res = await lockEntry(this.env, this.tournamentLockKey(room), userId, stake);
    } catch (err) {
      console.error('[multiplayer] entry lock failed:', err);
      return 'stake_unavailable';
    }
    if (!res || !res.ok) {
      if (res?.reason === 'level') return 'stake_level';
      if (res?.reason === 'insufficient' || res?.reason === 'no_wallet') return 'stake_insufficient';
      return 'stake_unavailable';
    }
    if (!t.locked.includes(userId)) t.locked.push(userId);
    this.emitToUser(userId, 'wallet:changed', {});
    return null;
  }

  /** Give a waiting player's locked entry back (and a held stake, if the bracket started taking them). */
  private async releaseTournamentEntry(room: Room, userId: string) {
    const t = room.tournament!;
    if (t.locked.includes(userId)) {
      t.locked = t.locked.filter((id) => id !== userId);
      try {
        await releaseEntry(this.env, this.tournamentLockKey(room), userId);
      } catch (err) {
        console.error('[multiplayer] entry release failed:', err);
      }
      this.emitToUser(userId, 'wallet:changed', {});
      await this.relayViaLobby('wallet:changed', [userId], {});
    }
    if ((room.stakeHeld || []).includes(userId) && !room.stakeSettled) {
      await this.refundPlayerStake(room, userId, true);
    }
  }

  /** Lobby join by code (and the host right after creating). Returns an error code or null. */
  private async tournamentAddPlayer(room: Room, userId: string, mobile: boolean): Promise<string | null> {
    const t = room.tournament!;
    if (t.phase !== 'waiting') return 'tournament_started';
    const existing = room.players[userId];
    if (existing && existing.status !== 'left') {
      if (this.roomStake(room) && !t.locked.includes(userId)) {
        const error = await this.lockTournamentEntry(room, userId);
        if (error) return error;
      }
      existing.mobile = mobile;
      return null;
    }
    if (this.tournamentPlayers(room).length >= t.size) return 'room_full';
    const error = await this.lockTournamentEntry(room, userId);
    if (error) return error;
    // The room may have changed while the lock was being taken.
    if (t.phase !== 'waiting' || this.tournamentPlayers(room).length >= t.size) {
      await this.releaseTournamentEntry(room, userId);
      return t.phase !== 'waiting' ? 'tournament_started' : 'room_full';
    }
    const player = this.createPlayer(userId, this.nextPlayerIndex(room));
    player.mobile = mobile;
    room.players[userId] = player;
    if (!room.allowedUserIds.includes(userId)) room.allowedUserIds.push(userId);
    this.userToRoom.set(userId, room.id);
    room.lastActivityAt = Date.now();
    this.emitTournamentState(room);
    if (this.tournamentPlayers(room).length >= t.size) {
      // Give the last player's page time to connect before the online check.
      await this.scheduleAlarm(4000, { kind: 'tournament-fill', roomId: room.id });
    }
    return null;
  }

  /** A player leaves: waiting room = gone (entry unlocked); later = forfeit. */
  private async tournamentLeave(room: Room, userId: string, reason: 'left' | 'kicked' | 'entry' | 'offline') {
    const t = room.tournament;
    const player = room.players[userId];
    if (!t || !player) return;
    if (t.phase !== 'waiting') {
      await this.tournamentForfeit(room, userId);
      return;
    }
    await this.releaseTournamentEntry(room, userId);
    delete room.players[userId];
    room.allowedUserIds = room.allowedUserIds.filter((id) => id !== userId);
    this.userToRoom.delete(userId);
    await this.notifyLobbyMembershipClear(room.id, [userId]);
    if (reason !== 'left' && reason !== 'kicked') {
      const payload = { tournamentId: room.id, roomCode: room.roomCode, reason };
      this.emitToUser(userId, 'tournament:removed', payload);
      await this.relayViaLobby('tournament:removed', [userId], payload);
    }
    const remaining = this.tournamentPlayers(room).sort((a, b) => a.index - b.index);
    if (!remaining.length) {
      await this.closeTournament(room, 'empty');
      return;
    }
    // Host left: the next player (in join order) takes over.
    if (room.hostUserId === userId) room.hostUserId = remaining[0].userId;
    remaining.forEach((p, index) => { p.index = index; });
    this.emitTournamentState(room);
  }

  /** After the bracket is set: the player is out. Their live series goes to the opponent. */
  private async tournamentForfeit(room: Room, userId: string) {
    const t = room.tournament!;
    const player = room.players[userId];
    if (!player || t.phase === 'finished') return;
    if (!t.forfeited.includes(userId)) t.forfeited.push(userId);
    player.status = 'left';
    player.joined = false;
    this.userToRoom.delete(userId);
    await this.notifyLobbyMembershipClear(room.id, [userId]);
    for (const round of t.rounds) {
      for (const match of round) {
        if (match.status !== 'live' || !match.roomId) continue;
        if (match.a !== userId && match.b !== userId) continue;
        try {
          await this.raceStub(match.roomId).fetch('https://race-do/internal/series-forfeit', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ userId }),
          });
        } catch { /* the series join timeout still ends it */ }
      }
    }
    this.emitTournamentState(room);
  }

  /** Host changes settings in the waiting room. Players who can't pay a new entry are removed. */
  private async updateTournamentConfig(room: Room, userId: string, body: Record<string, unknown>) {
    const t = room.tournament!;
    if (t.phase !== 'waiting') throw new Error('tournament_locked');
    if (room.hostUserId !== userId) throw new Error('forbidden');
    const rawConfig = (body.config && typeof body.config === 'object') ? body.config as Record<string, unknown> : {};
    const config: RaceConfig = { ...tournamentConfig(rawConfig), stake: normalizeTournamentStake(rawConfig.stake) };
    const size = body.size == null ? t.size : normalizeTournamentSize(body.size);
    const bestOf = body.bestOf == null ? t.bestOf : normalizeBestOf(body.bestOf);
    const players = this.tournamentPlayers(room);
    if (size < players.length) throw new Error('tournament_too_small');
    const oldStake = this.roomStake(room);
    const stakeChanged = config.stake !== oldStake;
    room.config = config;
    if (stakeChanged && config.stake) {
      // The host has to afford it first; otherwise nothing changes.
      const hostError = await this.lockTournamentEntry(room, userId);
      if (hostError) {
        room.config = { ...config, stake: oldStake };
        if (oldStake) await this.lockTournamentEntry(room, userId);
        throw new Error(hostError);
      }
    }
    t.size = size;
    t.bestOf = bestOf;
    room.maxPlayers = size;
    if (typeof body.name === 'string' && body.name.trim()) room.roomName = body.name.trim().slice(0, 48);
    if (body.isPrivate != null) room.isPublic = !(body.isPrivate === true || body.isPrivate === 1 || body.isPrivate === '1');
    room.prompt = await createPrompt(this.env.PUBLIC_SITE_URL || 'https://dev.usertypo.com', config);
    const removed: string[] = [];
    if (stakeChanged) {
      for (const p of players) {
        if (p.userId === userId) continue;
        if (!config.stake) {
          await this.releaseTournamentEntry(room, p.userId);
          continue;
        }
        const error = await this.lockTournamentEntry(room, p.userId);
        if (error) removed.push(p.userId);
      }
      if (!config.stake) await this.releaseTournamentEntry(room, userId);
    }
    const removedNames = removed.map((uid) => room.players[uid]?.name || 'Player');
    for (const uid of removed) await this.tournamentLeave(room, uid, 'entry');
    room.lastActivityAt = Date.now();
    if (this.rooms.has(room.id)) {
      this.emitTournamentState(room);
      if (this.tournamentPlayers(room).length >= t.size) {
        await this.scheduleAlarm(4000, { kind: 'tournament-fill', roomId: room.id });
      }
    }
    return { removed: removedNames };
  }

  /** Full: drop anyone offline, turn the locked entries into stakes, set the bracket, count down. */
  private async maybeStartTournament(room: Room) {
    const t = room.tournament;
    if (!t || t.phase !== 'waiting' || room.state === 'disposed') return;
    if (this.tournamentPlayers(room).length < t.size) return;
    if (this.holdingRooms.has(room.id)) return;
    this.holdingRooms.add(room.id);
    try {
      const offline = this.tournamentPlayers(room).filter((p) => !this.isOnline(p.userId));
      if (offline.length) {
        for (const p of offline) await this.tournamentLeave(room, p.userId, 'offline');
        await this.persist();
        return;
      }
      const stake = this.roomStake(room);
      if (stake) {
        if (!room.stakeHeld) room.stakeHeld = [];
        const failed: string[] = [];
        for (const p of this.tournamentPlayers(room)) {
          if (room.stakeHeld.includes(p.userId)) continue;
          let res;
          try {
            res = await entryToStake(this.env, this.tournamentLockKey(room), p.userId, this.stakeKey(room));
          } catch (err) {
            console.error('[multiplayer] entry to stake failed:', err);
            res = null;
          }
          if (!res || !res.ok) {
            failed.push(p.userId);
            continue;
          }
          t.locked = t.locked.filter((id) => id !== p.userId);
          room.stakeHeld.push(p.userId);
          this.emitToUser(p.userId, 'wallet:changed', { balance: res.balance });
          await this.relayViaLobby('wallet:changed', [p.userId], { balance: res.balance });
        }
        if (failed.length) {
          for (const uid of failed) await this.tournamentLeave(room, uid, 'entry');
          await this.persist();
          return;
        }
      }
      if (t.phase !== 'waiting' || this.tournamentPlayers(room).length < t.size) {
        // Someone left while stakes were taken: keep waiting (held stakes stay for when it fills).
        await this.persist();
        return;
      }
      const ids = this.tournamentPlayers(room).map((p) => p.userId);
      t.rounds = buildBracket(ids, () => shortId());
      t.phase = 'countdown';
      room.state = 'countdown';
      t.countdownEndsAt = Date.now() + TOURNAMENT_START_SECONDS * 1000;
      room.stakeSettled = false;
      this.emitTournamentState(room);
      const countdown = { tournamentId: room.id, countdownEndsAt: t.countdownEndsAt, seconds: TOURNAMENT_START_SECONDS };
      this.emitRoom(room, 'tournament:countdown', countdown);
      this.ctx.waitUntil(this.relayViaLobby('tournament:countdown', ids, countdown));
      await this.scheduleAlarm(TOURNAMENT_START_SECONDS * 1000, { kind: 'tournament-start', roomId: room.id });
      await this.persist();
    } finally {
      this.holdingRooms.delete(room.id);
    }
  }

  private async handleTournamentStart(roomId: string) {
    const room = this.rooms.get(roomId);
    const t = room?.tournament;
    if (!room || !t || t.phase !== 'countdown') return;
    t.phase = 'running';
    room.state = 'racing';
    t.countdownEndsAt = null;
    for (const match of t.rounds[0] || []) {
      await this.spawnSeries(room, match);
    }
    this.emitTournamentState(room);
    await this.persist();
  }

  /** Both players known: open their series on its own race DO and send them there. */
  private async spawnSeries(room: Room, match: TMatch) {
    const t = room.tournament!;
    if (match.status !== 'pending' || !match.a || !match.b) return;
    const a = match.a;
    const b = match.b;
    const aOut = t.forfeited.includes(a);
    const bOut = t.forfeited.includes(b);
    if (aOut || bOut) {
      const winner = aOut && bOut ? randomPick([a, b]) : (aOut ? b : a);
      await this.recordSeriesResult(room, match.id, winner, aOut && bOut ? 'random' : 'forfeit', [0, 0]);
      return;
    }
    const config: RaceConfig = { ...room.config, stake: 0 };
    const id = shortId();
    let prompt: Prompt;
    try {
      prompt = await createPrompt(this.env.PUBLIC_SITE_URL || 'https://dev.usertypo.com', config);
    } catch {
      prompt = room.prompt;
    }
    const players: Record<string, Player> = {};
    [a, b].forEach((uid, index) => {
      const source = room.players[uid];
      const player = this.createPlayer(uid, index);
      if (source) {
        player.name = source.name;
        player.avatarUrl = source.avatarUrl;
        player.level = source.level;
        player.percentToNext = source.percentToNext;
        player.mobile = source.mobile;
      }
      players[uid] = player;
    });
    const series: SeriesData = {
      tournamentId: room.id,
      matchId: match.id,
      round: match.round,
      rounds: t.rounds.length,
      bestOf: t.bestOf,
      wins: { [a]: 0, [b]: 0 },
      ties: 0,
      game: 1,
      done: false,
      winnerId: null,
      reason: '',
      nextGameAt: null,
    };
    const seriesRoom: Room = {
      id,
      type: 'tmatch',
      config,
      prompt,
      players,
      allowedUserIds: [a, b],
      hostUserId: a,
      maxPlayers: 2,
      roomName: room.roomName,
      roomCode: '',
      bot: null,
      state: 'waiting',
      createdAt: Date.now(),
      startsAt: null,
      countdownEndsAt: null,
      lastResults: null,
      finishReason: '',
      opponentLeft: false,
      rematchVotes: [],
      returnLobbyVotes: [],
      series,
    };
    let ok = false;
    for (let attempt = 0; attempt < 2 && !ok; attempt += 1) {
      try {
        const res = await this.raceStub(id).fetch('https://race-do/internal/init-room', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(seriesRoom),
        });
        ok = res.ok;
      } catch {
        ok = false;
      }
    }
    if (!ok) {
      console.error('[multiplayer] series init failed', room.id, match.id);
      await this.recordSeriesResult(room, match.id, randomPick([a, b]), 'random', [0, 0]);
      return;
    }
    match.roomId = id;
    match.status = 'live';
    for (const uid of [a, b]) {
      const opponentId = uid === a ? b : a;
      const payload = {
        tournamentId: room.id,
        matchId: match.id,
        roomId: id,
        round: match.round,
        rounds: t.rounds.length,
        opponentName: room.players[opponentId]?.name || 'Opponent',
      };
      this.emitToUser(uid, 'tournament:match-ready', payload);
      this.ctx.waitUntil(this.relayViaLobby('tournament:match-ready', [uid], payload));
    }
  }

  /** A series finished: the winner moves on, the loser is out. The final ends the tournament. */
  private async recordSeriesResult(room: Room, matchId: string, winnerId: string, note: string, score: [number, number]) {
    const t = room.tournament;
    if (!t || t.phase === 'finished') return;
    let match: TMatch | undefined;
    for (const round of t.rounds) {
      match = round.find((m) => m.id === matchId);
      if (match) break;
    }
    if (!match || match.status === 'done') return;
    if (winnerId !== match.a && winnerId !== match.b) {
      winnerId = randomPick([match.a, match.b].filter(Boolean) as string[]);
    }
    const loserId = winnerId === match.a ? match.b : match.a;
    match.winner = winnerId;
    match.status = 'done';
    match.note = note;
    match.score = score;
    const roundSize = t.rounds[match.round].length;
    if (loserId) {
      if (!t.eliminated.includes(loserId)) t.eliminated.push(loserId);
      // Final loser = 2nd, semi-final losers = 3rd, quarter-final losers = 5th, ...
      t.places[loserId] = roundSize + 1;
    }
    const isFinal = match.round === t.rounds.length - 1;
    if (isFinal) {
      t.places[winnerId] = 1;
      await this.finishTournament(room);
      return;
    }
    const next = t.rounds[match.round + 1][Math.floor(match.slot / 2)];
    if (match.slot % 2 === 0) next.a = winnerId;
    else next.b = winnerId;
    this.emitTournamentState(room);
    if (next.a && next.b) await this.spawnSeries(room, next);
    this.emitTournamentState(room);
  }

  private async finishTournament(room: Room) {
    const t = room.tournament!;
    t.phase = 'finished';
    room.state = 'finished';
    t.finishedAt = Date.now();
    const stake = this.roomStake(room);
    const held = (room.stakeHeld || []).slice();
    let paid: Record<string, number> = {};
    if (stake && held.length && !room.stakeSettled) {
      paid = tournamentPayouts(stake * held.length, t.size, t.places, new Set(held));
      try {
        await settleStakes(this.env, this.stakeKey(room), paid, []);
      } catch (err) {
        console.error('[multiplayer] tournament settle failed:', err);
        paid = {};
      }
      room.stakeSettled = true;
    }
    t.payouts = paid;
    const ids = room.allowedUserIds.slice();
    this.emitTournamentState(room);
    const payload = this.tournamentPayload(room);
    this.emitRoom(room, 'tournament:finished', payload);
    await this.relayViaLobby('tournament:finished', ids, payload);
    if (held.length) await this.relayViaLobby('wallet:changed', held, {});
    for (const uid of ids) this.userToRoom.delete(uid);
    await this.notifyLobbyMembershipClear(room.id, ids);
    await this.scheduleAlarm(TOURNAMENT_KEEP_MS, { kind: 'room-dispose', roomId: room.id });
  }

  /** Waiting room closed (inactivity, empty, failed create): entries unlocked, everyone told. */
  private async closeTournament(room: Room, reason: string) {
    if (room.state === 'disposed' || !this.rooms.has(room.id)) return;
    const ids = room.allowedUserIds.slice();
    const payload = [room.id, reason || 'closed', room.roomCode || '', 'tournament'];
    for (const uid of ids) this.emitToUser(uid, 'room:closed', payload);
    await this.relayViaLobby('room:closed', ids, payload);
    this.disposeRoom(room.id);
  }

  // ---- Tournament series (race DO, room type 'tmatch') ----------------------

  private seriesPair(room: Room): [string, string] {
    const [a, b] = room.allowedUserIds;
    return [a, b];
  }

  private emitSeries(room: Room) {
    if (!room.series) return;
    this.emitRoom(room, 'race:series', { roomId: room.id, ...room.series });
  }

  /** One game finished: count it, then start the next game or end the series. */
  private async afterSeriesGame(room: Room, results: Array<Array<string | number>>) {
    const s = room.series;
    if (!s || s.done) return;
    const [a, b] = this.seriesPair(room);
    const pa = room.players[a];
    const pb = room.players[b];
    const isActive = (p?: Player) => !!p && (p.completedWords || 0) >= MIN_ACTIVE_WORDS;
    let seriesWinner: string | null = null;
    let reason = '';
    if (!pa || pa.status === 'left' || !pb || pb.status === 'left') {
      seriesWinner = (!pa || pa.status === 'left') ? b : a;
      reason = 'forfeit';
    } else if (!isActive(pa) && !isActive(pb)) {
      // Both inactive: one of them goes through at random.
      seriesWinner = randomPick([a, b]);
      reason = 'random';
    } else if (!isActive(pa) || !isActive(pb)) {
      // One inactive: that player is disqualified.
      seriesWinner = isActive(pa) ? a : b;
      reason = 'inactive';
    } else {
      const [first, second] = results;
      const tie = !!first && !!second
        && String(first[6]) === String(second[6])
        && Number(first[3]) === Number(second[3])
        && Number(first[4]) === Number(second[4]);
      if (tie || !first) {
        s.ties += 1;
        reason = 'tie';
        if (s.ties >= SERIES_MAX_TIES) {
          seriesWinner = randomPick([a, b]);
          reason = 'ties';
        }
      } else {
        const gameWinner = String(first[1]);
        s.ties = 0;
        s.wins[gameWinner] = (s.wins[gameWinner] || 0) + 1;
        reason = 'game';
        if (s.wins[gameWinner] >= winsNeeded(s.bestOf)) {
          seriesWinner = gameWinner;
          reason = 'won';
        }
      }
    }
    s.reason = reason;
    if (seriesWinner) {
      await this.endSeries(room, seriesWinner, reason);
      return;
    }
    s.nextGameAt = Date.now() + SERIES_NEXT_GAME_MS;
    this.emitSeries(room);
    await this.scheduleAlarm(SERIES_NEXT_GAME_MS, { kind: 'tmatch-next', roomId: room.id });
  }

  private async endSeries(room: Room, winnerId: string, reason: string) {
    const s = room.series!;
    if (s.done) return;
    s.done = true;
    s.winnerId = winnerId;
    s.reason = reason;
    s.nextGameAt = null;
    await this.cancelAlarmsForRoom(room.id, 'tmatch-next');
    this.emitSeries(room);
    const [a, b] = this.seriesPair(room);
    try {
      await this.raceStub(s.tournamentId).fetch('https://race-do/internal/tournament-match-done', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          matchId: s.matchId,
          winnerId,
          score: [s.wins[a] || 0, s.wins[b] || 0],
          note: reason,
        }),
      });
    } catch (err) {
      console.error('[multiplayer] series result not delivered:', err);
    }
    await this.cancelAlarmsForRoom(room.id, 'room-dispose');
    await this.scheduleAlarm(TOURNAMENT_KEEP_MS, { kind: 'room-dispose', roomId: room.id });
  }

  /** Next game of the series: new text, the normal duel countdown. */
  private async seriesNextGame(roomId: string) {
    const room = this.rooms.get(roomId);
    const s = room?.series;
    if (!room || !s || s.done || room.state !== 'finished') return;
    await this.cancelAlarmsForRoom(room.id, 'tmatch-next');
    await this.cancelAlarmsForRoom(room.id, 'room-dispose');
    room.state = 'waiting';
    room.prompt = await createPrompt(this.env.PUBLIC_SITE_URL || 'https://dev.usertypo.com', room.config);
    room.startsAt = null;
    room.countdownEndsAt = null;
    room.opponentLeft = false;
    room.lastResults = null;
    room.finishReason = '';
    room.rematchVotes = [];
    s.game += 1;
    s.nextGameAt = null;
    for (const player of Object.values(room.players)) {
      this.resetPlayerForLobby(player);
      player.joined = true;
    }
    this.emitRoom(room, 'race:rematch-start', { roomId: room.id, reason: 'tmatch', config: room.config });
    this.emitSeries(room);
    await this.startCountdown(room);
    await this.persist();
  }

  /** "Next game": both players pressing it skips the wait. */
  private async seriesNextGameVote(room: Room, userId: string): Promise<{
    userIds: string[];
    rematchState: [string, number, number, string[]];
  }> {
    const s = room.series;
    const player = room.players[userId];
    if (!s || s.done || room.state !== 'finished' || !player || player.status === 'left') {
      throw new Error('rematch_unavailable');
    }
    if (!room.rematchVotes.includes(userId)) room.rematchVotes.push(userId);
    this.emitRematchState(room);
    const votes = room.rematchVotes.slice();
    const rematchState: [string, number, number, string[]] = [room.id, votes.length, 2, votes];
    if (votes.length >= 2) await this.seriesNextGame(room.id);
    else await this.persist();
    return { userIds: room.allowedUserIds.slice(), rematchState };
  }

  /** Leaving (or disconnecting) during a series forfeits it. After the series it changes nothing. */
  private async seriesPlayerLeft(room: Room, userId: string) {
    const s = room.series!;
    const player = room.players[userId];
    if (!player || s.done) return;
    const [a, b] = this.seriesPair(room);
    const other = userId === a ? b : a;
    const priorState = room.state;
    player.status = 'left';
    player.joined = false;
    player.leftMidGame = priorState === 'racing';
    room.opponentLeft = true;
    this.userToRoom.delete(userId);
    this.emitRoom(room, 'race:player-left', [room.id, player.index, 'left']);
    if (priorState === 'racing') {
      await this.cancelAlarmsForRoom(room.id, 'race-end');
      await this.finishRoomById(room.id, 'opponent-left');
      return;
    }
    await this.cancelAlarmsForRoom(room.id, 'countdown-tick');
    await this.cancelAlarmsForRoom(room.id, 'tmatch-next');
    room.state = 'finished';
    room.countdownEndsAt = null;
    await this.endSeries(room, other, 'forfeit');
  }

  /** The series opened but someone never came: they forfeit (nobody came = random). */
  private async seriesJoinExpired(room: Room) {
    const s = room.series;
    if (!s || s.done || room.state !== 'waiting' || s.game > 1) return;
    const [a, b] = this.seriesPair(room);
    const aIn = !!room.players[a]?.joined && room.players[a].status !== 'left';
    const bIn = !!room.players[b]?.joined && room.players[b].status !== 'left';
    if (aIn && bIn) return;
    const winner = aIn ? a : (bIn ? b : randomPick([a, b]));
    const loser = winner === a ? b : a;
    if (room.players[loser]) {
      room.players[loser].status = 'left';
      room.players[loser].joined = false;
    }
    room.state = 'finished';
    await this.endSeries(room, winner, aIn || bIn ? 'no_show' : 'random');
    await this.persist();
  }


  private async handleRequest(ws: WebSocket, userId: string, event: string, payload: unknown, reqId: string) {
    try {
      if (event.startsWith('shooter:')) {
        await this.handleShooterRequest(ws, userId, event, payload, reqId);
        return;
      }
      const lobbyRoomEvents = new Set([
        'room:create',
        'room:join-code',
        'room:list',
        'room:invite',
      ]);
      const raceRoomEvents = new Set([
        'room:ready',
        'room:update-config',
        'room:add-bot',
        'room:remove-player',
        'room:start',
        'room:return-lobby',
      ]);
      const isRaceEvent = event.startsWith('match:')
        || event.startsWith('race:')
        || raceRoomEvents.has(event);
      const isLobbyEvent = event.startsWith('duel:') || event.startsWith('tournament:') || lobbyRoomEvents.has(event);
      // Rematch must work from the lobby socket after idle tabs lose the race DO connection.
      if (this.role === 'lobby' && event === 'race:rematch') {
        const roomId = String(payload || this.userToRoom.get(userId) || '');
        if (!roomId) throw new Error('rematch_unavailable');
        const res = await this.raceStub(roomId).fetch('https://race-do/internal/rematch', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ userId }),
        });
        let body: {
          ok?: boolean;
          error?: string;
          userIds?: string[];
          rematchState?: [string, number, number, string[]];
          rematchStart?: { roomId: string; reason: string; config: RaceConfig };
        } = {};
        try { body = await res.json(); } catch { /* ignore */ }
        if (!res.ok || !body.ok) throw new Error(body.error || 'rematch_unavailable');
        const recipients = Array.isArray(body.userIds) ? body.userIds : [userId];
        if (body.rematchState) {
          for (const uid of recipients) this.emitToUser(uid, 'race:rematch-state', body.rematchState);
        }
        if (body.rematchStart) {
          for (const uid of recipients) this.emitToUser(uid, 'race:rematch-start', body.rematchStart);
        }
        safeAck(ws, reqId, { ok: true });
        return;
      }
      if (this.role === 'lobby' && isRaceEvent) {
        throw new Error('connect_race_socket');
      }
      if (this.role === 'race' && isLobbyEvent) {
        throw new Error('use_lobby_socket');
      }
      if (event === 'duel:list') {
        safeAck(ws, reqId, { ok: true, listings: this.serializeListings() });
        return;
      }
      if (event === 'duel:create') {
        await this.abandonStuckMembership(userId);
        this.purgeStaleListings();
        for (const l of this.listings.values()) {
          if (l.ownerUserId === userId) throw new Error('already_searching');
        }
        const config = normalizeConfig(payload);
        await this.assertCanStake(userId, config.stake);
        const profile = this.profiles.get(userId) || await getProfile(this.env, userId);
        this.profiles.set(userId, profile);
        for (const listing of [...this.listings.values()]) {
          if (
            listing.ownerUserId !== userId
            && listing.status === 'waiting'
            && listing.key === configKey(config)
          ) {
            if (this.userToRoom.has(listing.ownerUserId)) {
              this.removeListing(listing.id);
              continue;
            }
            if (!this.isOnline(listing.ownerUserId)) {
              if (Date.now() - listing.createdAt < 8000) continue;
              this.removeListing(listing.id);
              continue;
            }
            this.removeListing(listing.id);
            const room = await this.createRoom('public', config, [listing.ownerUserId, userId]);
            this.notifyMatchReady(room, 'auto-match');
            safeAck(ws, reqId, { ok: true, roomId: room.id });
            await this.persist();
            return;
          }
        }
        const listing: Listing = {
          id: shortId(),
          ownerUserId: userId,
          ownerName: profile.name,
          config,
          key: configKey(config),
          status: 'waiting',
          createdAt: Date.now(),
          expiresAt: Date.now() + LIMITS.listingTtlMs,
          awaitingChoice: false,
        };
        this.listings.set(listing.id, listing);
        this.scheduleAlarm(LIMITS.listingTtlMs, { kind: 'listing-search-timeout', listingId: listing.id });
        this.broadcastListings();
        safeAck(ws, reqId, { ok: true, listingId: listing.id });
        await this.persist();
        return;
      }
      if (event === 'duel:extend-search') {
        const listingId = String(payload || '');
        const listing = this.listings.get(listingId);
        if (!listing || listing.ownerUserId !== userId || listing.status !== 'waiting') {
          throw new Error('listing_unavailable');
        }
        listing.awaitingChoice = false;
        listing.expiresAt = Date.now() + LIMITS.listingTtlMs;
        this.scheduleAlarm(LIMITS.listingTtlMs, { kind: 'listing-search-timeout', listingId: listing.id });
        this.broadcastListings();
        safeAck(ws, reqId, { ok: true, listingId: listing.id });
        await this.persist();
        return;
      }
      if (event === 'duel:cancel') {
        for (const [id, l] of this.listings) {
          if (l.ownerUserId === userId) this.removeListing(id);
        }
        safeAck(ws, reqId, { ok: true, removed: true });
        return;
      }
      if (event === 'duel:join-listing') {
        const listingId = String(payload || '');
        const listing = this.listings.get(listingId);
        if (!listing || listing.status !== 'waiting') throw new Error('listing_unavailable');
        if (listing.ownerUserId === userId) throw new Error('own_listing');
        if (await areBlocked(this.env, userId, listing.ownerUserId)) throw new Error('blocked');
        await this.assertCanStake(userId, Number(listing.config.stake) || 0);
        await this.abandonStuckMembership(userId);
        if (!this.isOnline(listing.ownerUserId)) {
          this.removeListing(listing.id);
          throw new Error('listing_unavailable');
        }
        if (this.userToRoom.has(listing.ownerUserId)) {
          const ownerRoomId = this.userToRoom.get(listing.ownerUserId)!;
          const meta = await this.fetchRaceMeta(ownerRoomId);
          if (!meta || meta.state === 'racing') {
            this.removeListing(listing.id);
            throw new Error('listing_unavailable');
          }
          this.userToRoom.delete(listing.ownerUserId);
        }
        this.removeListing(listing.id);
        const joiner = this.profiles.get(userId) || { name: 'Opponent' };
        const acceptedPayload = {
          listingId,
          fromUserId: userId,
          fromName: joiner.name || 'Opponent',
          config: listing.config,
        };
        this.emitToUser(listing.ownerUserId, 'duel:accepted', acceptedPayload);
        this.emitToUser(userId, 'duel:accepted', acceptedPayload);
        const room = await this.createRoom('public', listing.config, [listing.ownerUserId, userId]);
        this.notifyMatchReady(room, 'listing');
        safeAck(ws, reqId, { ok: true, roomId: room.id });
        return;
      }
      if (event === 'duel:play-bot') {
        const listingId = String(payload || '');
        const listing = this.listings.get(listingId);
        if (!listing || listing.ownerUserId !== userId) throw new Error('listing_unavailable');
        this.removeListing(listing.id);
        await this.abandonStuckMembership(userId);
        const bot: BotPlayer = {
          index: 1,
          name: ROOM_BOT_NAMES[Math.floor(Math.random() * ROOM_BOT_NAMES.length)],
          status: 'waiting',
          completedWords: 0,
          correctChars: 0,
          totalKeystrokes: 0,
          wpm: 0,
          accuracy: 97 + Math.floor(Math.random() * 4),
          targetWpm: 55 + Math.floor(Math.random() * 61),
          finishedAt: null,
          snapshots: [],
        };
        const room = await this.createRoom('public', { ...listing.config, stake: 0 }, [userId], { bot });
        this.notifyMatchReady(room, 'bot');
        safeAck(ws, reqId, { ok: true, roomId: room.id });
        return;
      }
      if (event === 'match:join' || event === 'match:resume') {
        if (this.role !== 'race') {
          throw new Error('connect_race_socket');
        }
        const roomId = String(payload || '');
        const room = this.rooms.get(roomId);
        if (!room || !room.allowedUserIds.includes(userId)) throw new Error('room_unavailable');
        const player = room.players[userId];
        if (!player || player.status === 'left') throw new Error('room_unavailable');
        if (room.type === 'tournament') {
          // Reconnect resync for the tournament page (it is not a race).
          player.joined = true;
          safeAck(ws, reqId, { ok: true, tournament: this.tournamentPayload(room), state: room.state });
          return;
        }
        player.joined = true;
        player.status = player.status === 'left' ? 'waiting' : player.status;
        if (
          room.type === 'custom'
          && room.state === 'racing'
          && player.raceStartedAt
          && player.status === 'racing'
          && player.sequence === 0
        ) {
          player.raceStartedAt = Date.now();
        }
        this.userToRoom.set(userId, room.id);

        // Refresh levels/names for anyone still stuck at the level-1 stub.
        const needsRefresh = Object.values(room.players).filter((p) => (
          p.status !== 'left' && (!p.level || p.level <= 1)
        ));
        if (needsRefresh.length) {
          await Promise.all(needsRefresh.map(async (p) => {
            try {
              const profile = await getProfile(this.env, p.userId);
              this.profiles.set(p.userId, profile);
              if (profile.name) p.name = profile.name;
              if (profile.avatarUrl) p.avatarUrl = profile.avatarUrl;
              if (profile.level > 1 || (p.level || 1) <= 1) {
                p.level = profile.level;
                p.percentToNext = profile.percentToNext;
              }
            } catch {
              /* keep existing stub */
            }
          }));
        }

        const base = this.publicRoomPayload(room, room.type);
        if (room.state === 'countdown' || room.state === 'racing' || room.state === 'finished') {
          safeAck(ws, reqId, {
            ok: true,
            room: base,
            state: room.state,
            countdown: room.state === 'countdown'
              ? Math.max(0, Math.ceil(((room.countdownEndsAt || 0) - Date.now()) / 1000))
              : null,
            countdownEndsAt: room.state === 'countdown' ? room.countdownEndsAt : null,
            race: (room.state === 'countdown' || room.state === 'racing')
              ? this.raceStartPayload(room)
              : null,
            results: room.state === 'finished' ? room.lastResults : null,
            finishReason: room.state === 'finished' ? room.finishReason : null,
            opponentLeft: room.state === 'finished' ? (room.opponentLeft ? 1 : 0) : 0,
          });
          return;
        }
        safeAck(ws, reqId, {
          ok: true,
          room: base,
          state: 'waiting',
          countdown: null,
          race: null,
        });
        this.emitRoom(room, 'race:joined', [room.id, player.index, Object.keys(room.players).length]);
        if (room.type === 'custom') {
          this.emitRoomState(room);
        }
        if (room.type !== 'custom' && this.requiredPlayersJoined(room) && room.state === 'waiting') {
          if (await this.holdDuelStakes(room)) {
            this.startCountdown(room);
          } else if (!this.holdingRooms.has(room.id) && room.state === 'waiting') {
            // Someone couldn't pay: the match is off (everyone already refunded).
            const ids = room.allowedUserIds.slice();
            this.disposeRoom(room.id);
            await this.notifyLobbyMembershipClear(room.id, ids);
            return;
          }
        }
        await this.persist();
        return;
      }
      if (event === 'race:leave') {
        const roomId = String(payload || '');
        const rid = roomId || this.userToRoom.get(userId) || '';
        const room = this.rooms.get(rid);
        if (room && room.type === 'tournament') {
          // Leaving the page only leaves a waiting room. After the bracket is set,
          // forfeiting is its own action (tournament:forfeit).
          if (room.tournament?.phase === 'waiting') await this.tournamentLeave(room, userId, 'left');
          safeAck(ws, reqId, { ok: true });
          await this.persist();
          return;
        }
        if (room && room.type === 'custom') {
          await this.handleCustomRaceLeave(userId, room, true);
          safeAck(ws, reqId, { ok: true });
          await this.persist();
          return;
        }
        if (room) {
          await this.handleDualRaceLeave(room, userId);
        } else {
          this.userToRoom.delete(userId);
        }
        if (this.role === 'race' && rid) {
          await this.notifyLobbyMembershipClear(rid, [userId]);
        }
        safeAck(ws, reqId, { ok: true });
        await this.persist();
        return;
      }
      if (event === 'race:consistency') {
        const arr = Array.isArray(payload) ? payload : [];
        const room = this.rooms.get(String(arr[0] || ''));
        if (!room || room.state !== 'racing') throw new Error('race_not_active');
        const player = room.players[userId];
        if (!player || player.status === 'left') throw new Error('player_not_active');
        const consistency = Number(arr[1]);
        if (!Number.isFinite(consistency)) throw new Error('invalid_payload');
        if (!player.finalStats) player.finalStats = {};
        player.finalStats.consistency = Math.max(0, Math.min(100, Math.round(consistency)));
        safeAck(ws, reqId, { ok: true });
        await this.persist();
        return;
      }
      if (event === 'race:progress') {
        const arr = Array.isArray(payload) ? payload : [];
        const room = this.rooms.get(String(arr[0] || ''));
        if (!room || room.state !== 'racing') throw new Error('race_not_active');
        const player = room.players[userId];
        if (!player || player.status === 'left') throw new Error('player_not_active');
        const sequence = Number(arr[1]);
        const completedWords = Number(arr[2]);
        const totalKeystrokes = Number(arr[3]);
        const isFinal = Number(arr[4]) === 1;
        const finalStatsPayload = Array.isArray(arr[5]) ? arr[5] : null;
        if (player.status === 'finished' && !isFinal) {
          safeAck(ws, reqId, { ok: true, ignored: true });
          return;
        }
        if (player.status !== 'racing' && player.status !== 'finished') {
          throw new Error('player_not_active');
        }
        if (
          sequence === player.sequence
          && completedWords === player.completedWords
          && totalKeystrokes === player.totalKeystrokes
        ) {
          safeAck(ws, reqId, { ok: true, duplicate: true });
          return;
        }
        if (!Number.isInteger(sequence) || sequence <= player.sequence) throw new Error('invalid_sequence');
        if (!Number.isInteger(completedWords) || completedWords < player.completedWords) {
          throw new Error('invalid_progress');
        }
        if (!Number.isInteger(totalKeystrokes) || totalKeystrokes < player.totalKeystrokes) {
          throw new Error('invalid_keystrokes');
        }
        if (completedWords > room.prompt.targetWordCount) throw new Error('target_overflow');
        const now = Date.now();
        if (room.startsAt && now < room.startsAt) throw new Error('early_progress');
        const deltaWords = completedWords - player.completedWords;
        if (room.type === 'custom') {
          if (!isFinal && (now - player.lastSnapshotAt) < 450) {
            safeAck(ws, reqId, { ok: true, throttled: true });
            return;
          }
          if (deltaWords < 0) throw new Error('invalid_progress');
        }
        if (Array.isArray(finalStatsPayload)) {
          if (finalStatsPayload.length >= 6) {
            const consistency = Number(finalStatsPayload[5]);
            if (Number.isFinite(consistency)) {
              if (!player.finalStats) player.finalStats = {};
              player.finalStats.consistency = Math.max(0, Math.min(100, Math.round(consistency)));
            }
          }
          if (isFinal && finalStatsPayload.length >= 4) {
            const validChars = Number(finalStatsPayload[0]);
            const rawChars = Number(finalStatsPayload[1]);
            const errorsMade = Number(finalStatsPayload[2]);
            const extraChars = Number(finalStatsPayload[3]);
            const displaySeconds = Number(finalStatsPayload[4]);
            if (
              Number.isFinite(validChars)
              && Number.isFinite(rawChars)
              && Number.isFinite(errorsMade)
              && Number.isFinite(extraChars)
            ) {
              const reportedConsistency = finalStatsPayload.length >= 6
                ? Number(finalStatsPayload[5])
                : NaN;
              player.finalStats = {
                validChars: Math.max(0, Math.floor(validChars)),
                rawChars: Math.max(0, Math.floor(rawChars)),
                errorsMade: Math.max(0, Math.floor(errorsMade)),
                extraChars: Math.max(0, Math.floor(extraChars)),
                displaySeconds: Number.isFinite(displaySeconds) && displaySeconds >= 0
                  ? Math.floor(displaySeconds)
                  : undefined,
                consistency: Number.isFinite(reportedConsistency)
                  ? Math.max(0, Math.min(100, Math.round(reportedConsistency)))
                  : player.finalStats?.consistency,
              };
            }
          }
        }
        player.sequence = sequence;
        player.completedWords = completedWords;
        player.totalKeystrokes = totalKeystrokes;
        player.correctChars = this.cumulativeCorrectChars(room, completedWords);
        const playerStart = this.playerStartAt(player, room);
        player.wpm = (player.correctChars / 5) / Math.max((Date.now() - (playerStart || Date.now())) / 60_000, 1 / 120);
        // Faster than any human over 3+ seconds: the payout for this round can't be trusted.
        if (playerStart && Date.now() - playerStart >= 3000 && player.wpm > SUSPECT_WPM) player.suspect = true;
        player.accuracy = totalKeystrokes > 0
          ? (player.correctChars / totalKeystrokes) * 100
          : 100;
        player.snapshots.push([sequence, completedWords, totalKeystrokes, now]);
        if (player.snapshots.length > LIMITS.maxRetainedSnapshots) {
          player.snapshots.shift();
        }
        player.lastSnapshotAt = now;
        if (isFinal) {
          player.status = 'finished';
          player.finishedAt = Date.now();
          await this.maybeFinishRoom(room);
        }
        const elapsed = playerStart ? Math.max((Date.now() - playerStart) / 60_000, 1 / 120) : 1;
        const wpm = (player.correctChars / 5) / elapsed;
        const progress = Math.round(((Date.now() - (room.startsAt || Date.now())) / (room.config.amount * 1000)) * 100);
        this.emitRoom(room, 'race:progress', [
          player.index,
          wpm,
          Math.min(100, progress),
          isFinal ? 1 : 0,
          completedWords,
        ]);
        // Ack immediately so clients do not time out during typing.
        safeAck(ws, reqId, { ok: true });
        if (isFinal || (now - (player.lastPersistAt || 0)) > 2500) {
          player.lastPersistAt = now;
          await this.persist();
        }
        return;
      }
      if (event === 'duel:challenge') {
        if (String(userId).startsWith('guest_')) throw new Error('unauthorized');
        const body = payload as { toUserId?: string; config?: unknown };
        const toUserId = String(body?.toUserId || '');
        if (!toUserId || toUserId === userId) throw new Error('invalid_target');
        if (!this.isOnline(toUserId)) throw new Error('friend_offline');
        await this.abandonStuckMembership(userId);
        if (this.userToRoom.has(toUserId)) throw new Error('friend_in_match');
        if (await areBlocked(this.env, userId, toUserId)) throw new Error('blocked');
        if (!(await areFriends(this.env, userId, toUserId))) throw new Error('not_friends');
        const config = normalizeConfig(body?.config);
        await this.assertCanStake(userId, config.stake);
        const invite: Invite = {
          id: shortId(),
          fromUserId: userId,
          toUserId,
          config,
          createdAt: Date.now(),
          expiresAt: Date.now() + LIMITS.inviteTtlMs,
        };
        this.invites.set(invite.id, invite);
        this.scheduleAlarm(LIMITS.inviteTtlMs, { kind: 'invite-expire', inviteId: invite.id });
        const from = this.profiles.get(userId) || { name: 'Player', avatarUrl: '' };
        let fromAvatarUrl = from.avatarUrl || '';
        if (fromAvatarUrl && await hasBlocked(this.env, userId, toUserId)) fromAvatarUrl = '';
        this.emitToUser(toUserId, 'duel:incoming', {
          inviteId: invite.id,
          fromUserId: userId,
          fromName: from.name,
          fromAvatarUrl,
          config,
          createdAt: invite.createdAt,
        });
        safeAck(ws, reqId, { ok: true, inviteId: invite.id });
        await this.persist();
        return;
      }
      if (event === 'duel:respond') {
        const arr = Array.isArray(payload) ? payload : [];
        const inviteId = String(arr[0] || '');
        const accepted = Number(arr[1]) === 1;
        const invite = this.invites.get(inviteId);
        if (!invite || invite.toUserId !== userId) throw new Error('invite_not_found');
        // Can't afford a paid invite: say so and keep it open (they can still decline).
        if (accepted) await this.assertCanStake(userId, Number(invite.config.stake) || 0);
        this.invites.delete(inviteId);
        if (!accepted) {
          this.emitToUser(invite.fromUserId, 'duel:rejected', [inviteId, userId, (this.profiles.get(userId) || {}).name]);
          safeAck(ws, reqId, { ok: true, accepted: false });
          await this.persist();
          return;
        }
        // Notify both players immediately — createRoom (prompt + race DO) can take seconds.
        const accepter = this.profiles.get(userId) || { name: 'Opponent' };
        const acceptedPayload = {
          inviteId,
          fromUserId: userId,
          fromName: accepter.name || 'Opponent',
          config: invite.config,
        };
        this.emitToUser(invite.fromUserId, 'duel:accepted', acceptedPayload);
        this.emitToUser(invite.toUserId, 'duel:accepted', acceptedPayload);
        const room = await this.createRoom('friend', invite.config, [invite.fromUserId, invite.toUserId]);
        this.notifyMatchReady(room, 'friend-accepted');
        safeAck(ws, reqId, { ok: true, accepted: true, roomId: room.id });
        await this.persist();
        return;
      }
      if (event === 'duel:cancel-invite') {
        const inviteId = String(payload || '');
        const invite = this.invites.get(inviteId);
        if (!invite || invite.fromUserId !== userId) throw new Error('invite_not_found');
        this.invites.delete(inviteId);
        this.emitToUser(invite.toUserId, 'duel:expired', [inviteId, userId]);
        safeAck(ws, reqId, { ok: true });
        await this.persist();
        return;
      }
      if (event === 'race:rematch') {
        const roomId = String(payload || '');
        const room = this.rooms.get(roomId);
        if (!room) throw new Error('rematch_unavailable');
        await this.applyRematchVote(room, userId);
        safeAck(ws, reqId, { ok: true });
        return;
      }
      if (event === 'tournament:list') {
        safeAck(ws, reqId, { ok: true, tournaments: this.serializePublicRooms('tournament') });
        return;
      }
      if (event === 'tournament:create') {
        await this.abandonStuckMembership(userId);
        const body = (payload && typeof payload === 'object')
          ? payload as Record<string, unknown>
          : {};
        const rawConfig = (body.config && typeof body.config === 'object') ? body.config as Record<string, unknown> : {};
        const config: RaceConfig = { ...tournamentConfig(rawConfig), stake: normalizeTournamentStake(rawConfig.stake) };
        await this.assertCanStake(userId, config.stake);
        const size = normalizeTournamentSize(body.size);
        const bestOf = normalizeBestOf(body.bestOf);
        const roomCode = this.allocateRoomCode();
        const isPrivate = body.isPrivate === true || body.isPrivate === 1 || body.isPrivate === '1';
        const roomName = String(body.name || (isPrivate ? 'Private Tournament' : 'Public Tournament')).slice(0, 48);
        const tournament: TournamentData = {
          size,
          bestOf,
          phase: 'waiting',
          rounds: [],
          countdownEndsAt: null,
          forfeited: [],
          eliminated: [],
          payouts: null,
          places: {},
          finishedAt: null,
          locked: [],
        };
        const room = await this.createRoom('tournament', config, [userId], {
          hostUserId: userId,
          maxPlayers: size,
          roomCode,
          roomName,
          isPublic: !isPrivate,
          tournament,
        });
        // The race DO locks the host's entry (paid tournaments).
        const profile = this.profiles.get(userId) || await getProfile(this.env, userId);
        const addRes = await this.raceStub(room.id).fetch('https://race-do/internal/room-add-player', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            userId,
            profile: {
              userId,
              name: profile.name,
              avatarUrl: profile.avatarUrl,
              level: profile.level,
              percentToNext: profile.percentToNext,
            },
            mobile: this.mobileUserIds().has(userId),
            expectType: 'tournament',
          }),
        });
        const addBody = await addRes.json().catch(() => ({})) as { ok?: boolean; error?: string };
        if (!addRes.ok || !addBody.ok) {
          try {
            await this.raceStub(room.id).fetch('https://race-do/internal/tournament-close', { method: 'POST' });
          } catch { /* best-effort */ }
          this.userToRoom.delete(userId);
          this.roomCodes.delete(roomCode);
          await this.persist();
          throw new Error(addBody.error || 'tournament_not_found');
        }
        safeAck(ws, reqId, {
          ok: true,
          roomId: room.id,
          roomCode,
          roomName: room.roomName,
          isPrivate: !room.isPublic,
        });
        await this.persist();
        return;
      }
      if (event === 'tournament:get') {
        const tournamentId = String(payload || '');
        if (!tournamentId) throw new Error('tournament_not_found');
        const res = await this.raceStub(tournamentId).fetch(
          `https://race-do/internal/tournament-state?user=${encodeURIComponent(userId)}`,
        );
        const body = await res.json().catch(() => ({})) as { ok?: boolean; tournament?: unknown; error?: string };
        if (!res.ok || !body.ok) throw new Error(body.error || 'tournament_not_found');
        safeAck(ws, reqId, { ok: true, tournament: body.tournament });
        return;
      }
      if (event === 'tournament:forfeit') {
        const tournamentId = String(payload || '');
        if (!tournamentId) throw new Error('tournament_not_found');
        try {
          await this.raceStub(tournamentId).fetch('https://race-do/internal/tournament-forfeit', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ userId }),
          });
        } catch { /* best-effort */ }
        if (this.userToRoom.get(userId) === tournamentId) this.userToRoom.delete(userId);
        safeAck(ws, reqId, { ok: true });
        await this.persist();
        return;
      }
      if (event === 'room:list') {
        safeAck(ws, reqId, { ok: true, rooms: this.serializePublicRooms() });
        return;
      }
      if (event === 'room:create') {
        await this.abandonStuckMembership(userId);
        const body = (payload && typeof payload === 'object')
          ? payload as Record<string, unknown>
          : {};
        const config = this.roomConfig(body.config);
        await this.assertCanStake(userId, config.stake);
        const maxPlayers = clampInteger(body.maxPlayers, 2, LIMITS.maxPlayersPerRoom, 8);
        const roomCode = this.allocateRoomCode();
        const isPrivate = body.isPrivate === true || body.isPrivate === 1 || body.isPrivate === '1';
        const roomName = String(body.name || body.roomName || (isPrivate ? 'Private Room' : 'Public Room')).slice(0, 48);
        const room = await this.createRoom('custom', config, [userId], {
          hostUserId: userId,
          maxPlayers,
          roomCode,
          roomName,
          isPublic: !isPrivate,
        });
        if (room.isPublic) {
          const host = room.players[userId];
          this.upsertPublicRoom({
            roomId: room.id,
            roomCode,
            roomName: room.roomName,
            hostName: host?.name || 'Player',
            config: room.config,
            maxPlayers: room.maxPlayers,
            occupiedSlots: 1,
            state: room.state,
            memberIds: [userId],
            createdAt: room.createdAt,
            updatedAt: Date.now(),
          });
        }
        safeAck(ws, reqId, {
          ok: true,
          roomId: room.id,
          roomCode,
          roomName: room.roomName,
          isPrivate: !room.isPublic,
        });
        await this.persist();
        return;
      }
      if (event === 'room:join-code' || event === 'tournament:join-code') {
        const expectType = event === 'tournament:join-code' ? 'tournament' : 'custom';
        const notFound = expectType === 'tournament' ? 'tournament_not_found' : 'room_not_found';
        const roomCodeValue = String(payload || '').trim();
        const existingRoomId = this.userToRoom.get(userId);
        if (existingRoomId) {
          const meta = await this.fetchRaceMeta(existingRoomId);
          if (
            meta
            && meta.type === expectType
            && meta.roomCode === roomCodeValue
          ) {
            safeAck(ws, reqId, { ok: true, roomId: existingRoomId, type: expectType });
            return;
          }
          await this.abandonStuckMembership(userId);
        }
        const roomId = this.roomCodes.get(roomCodeValue);
        if (!roomId) throw new Error(notFound);
        const profile = await getProfile(this.env, userId);
        this.profiles.set(userId, profile);
        const addRes = await this.raceStub(roomId).fetch('https://race-do/internal/room-add-player', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            userId,
            profile: {
              userId,
              name: profile.name,
              avatarUrl: profile.avatarUrl,
              level: profile.level,
              percentToNext: profile.percentToNext,
            },
            mobile: this.mobileUserIds().has(userId),
            expectType,
          }),
        });
        const addBody = await addRes.json().catch(() => ({})) as { ok?: boolean; error?: string; roomId?: string };
        if (!addRes.ok || !addBody.ok) {
          throw new Error(addBody.error || (addRes.status === 404 ? notFound : 'room_full'));
        }
        this.userToRoom.set(userId, roomId);
        safeAck(ws, reqId, { ok: true, roomId, type: expectType });
        await this.persist();
        return;
      }
      if (event === 'room:invite') {
        const body = (payload && typeof payload === 'object')
          ? payload as { roomId?: string; toUserId?: string }
          : {};
        const roomId = String(body.roomId || '');
        const toUserId = String(body.toUserId || '');
        const meta = await this.fetchRaceMeta(roomId);
        if (!meta || (meta.type !== 'custom' && meta.type !== 'tournament') || meta.state !== 'waiting') {
          throw new Error('room_not_found');
        }
        if (!meta.allowedUserIds.includes(userId)) throw new Error('forbidden');
        if (!toUserId || toUserId === userId) throw new Error('invalid_target');
        const targetStatus = meta.playerStatuses?.[toUserId];
        if (targetStatus && targetStatus !== 'left') throw new Error('already_in_room');
        if (this.userToRoom.has(toUserId)) throw new Error('friend_in_match');
        if (!this.isOnline(toUserId)) throw new Error('friend_offline');
        if ((meta.occupiedSlots || 0) >= (meta.maxPlayers || LIMITS.maxPlayersPerRoom)) {
          throw new Error('room_full');
        }
        if (!(await areFriends(this.env, userId, toUserId))) throw new Error('not_friends');
        const from = this.profiles.get(userId) || { name: 'Player', avatarUrl: '' };
        this.emitToUser(toUserId, 'room:invite', {
          roomId: meta.roomId,
          roomCode: meta.roomCode,
          roomName: meta.roomName,
          fromUserId: userId,
          fromName: from.name,
          config: meta.config,
          kind: meta.type === 'tournament' ? 'tournament' : 'room',
        });
        safeAck(ws, reqId, { ok: true });
        return;
      }
      // ---- Room chat (custom rooms; everyone in the room; gone when the room closes) ----
      if (event === 'race:chat-history' || event === 'race:chat-send' || event === 'race:chat-typing') {
        const p = (payload && typeof payload === 'object' ? payload : {}) as { roomId?: unknown; body?: unknown };
        const room = this.rooms.get(String(p.roomId || '') || this.userToRoom.get(userId) || '');
        if (
          !room
          || (room.type !== 'custom' && room.type !== 'tournament')
          || room.state === 'disposed'
          || !room.allowedUserIds.includes(userId)
        ) {
          throw new Error('room_not_found');
        }
        const list = await this.loadRoomChat(room.id);
        if (event === 'race:chat-history') {
          safeAck(ws, reqId, { ok: true, messages: list });
          return;
        }
        const player = room.players[userId];
        if (!player || player.status === 'left') throw new Error('not_in_room');
        if (event === 'race:chat-typing') {
          // "X is typing..." for the others in the room; at most one per person every 2.5 s.
          const now = Date.now();
          if (now - (this.roomTypingAt.get(userId) || 0) >= 2500) {
            this.roomTypingAt.set(userId, now);
            if (this.roomTypingAt.size > 5000) this.roomTypingAt.clear();
            for (const uid of room.allowedUserIds) {
              if (uid !== userId) this.emitToUser(uid, 'race:chat-typing', { roomId: room.id, userId, name: player.name });
            }
          }
          safeAck(ws, reqId, { ok: true });
          return;
        }
        const body = cleanRoomChatBody(p.body);
        if (!this.roomChatAllowed(userId)) throw new Error('chat_rate_limited');
        const message: RoomChatMessage = {
          id: (list.length ? list[list.length - 1].id : 0) + 1,
          userId,
          name: player.name,
          avatarUrl: player.avatarUrl || '',
          level: player.level || 1,
          percentToNext: player.percentToNext || 0,
          body,
          at: Date.now(),
        };
        list.push(message);
        if (list.length > ROOM_CHAT_KEEP) list.splice(0, list.length - ROOM_CHAT_KEEP);
        safeAck(ws, reqId, { ok: true, message });
        for (const uid of room.allowedUserIds) {
          if (uid !== userId) this.emitToUser(uid, 'race:chat', message);
        }
        // The sender's other tabs.
        const own = this.userSockets.get(userId);
        if (own) {
          const msg = JSON.stringify({ t: 'ev', e: 'race:chat', p: message });
          for (const sock of own) if (sock !== ws) { try { sock.send(msg); } catch { /* ignore */ } }
        }
        await this.ctx.storage.put(`chat:${room.id}`, list);
        return;
      }
      if (event === 'race:tournament-sync') {
        const p = (payload && typeof payload === 'object' ? payload : {}) as { roomId?: unknown };
        const room = this.rooms.get(String(p.roomId || '') || this.boundRoomId);
        if (!room || room.type !== 'tournament' || !room.tournament) throw new Error('tournament_not_found');
        const player = room.players[userId];
        if (!player) throw new Error('tournament_not_found');
        if (player.status !== 'left') player.joined = true;
        safeAck(ws, reqId, { ok: true, tournament: this.tournamentPayload(room) });
        await this.persist();
        return;
      }
      if (event === 'race:tournament-config') {
        const body = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
        const room = this.rooms.get(String(body.roomId || ''));
        if (!room || room.type !== 'tournament' || !room.tournament) throw new Error('tournament_not_found');
        const result = await this.updateTournamentConfig(room, userId, body);
        safeAck(ws, reqId, { ok: true, ...result });
        await this.persist();
        return;
      }
      if (event === 'room:ready') {
        const room = this.rooms.get(String(payload || ''));
        const player = room && room.players[userId];
        if (!room || room.type !== 'custom' || room.state !== 'waiting' || !player) {
          throw new Error('room_not_found');
        }
        if (!player.ready) {
          const stakeError = await this.holdPlayerStake(room, userId);
          if (stakeError) throw new Error(stakeError);
          if (room.state !== 'waiting' || player.status === 'left') throw new Error('room_not_found');
        }
        player.ready = true;
        this.emitRoomState(room);
        safeAck(ws, reqId, { ok: true });
        if (userId === room.hostUserId) {
          for (const [uid, item] of Object.entries(room.players)) {
            if (uid !== userId && item.status !== 'left') {
              this.emitToUser(uid, 'room:host-ready', {
                roomId: room.id,
                roomName: room.roomName,
                hostName: player.name,
              });
            }
          }
        }
        await this.persist();
        return;
      }
      if (event === 'room:return-lobby') {
        const room = this.rooms.get(String(payload || ''));
        const player = room && room.players[userId];
        if (!room || room.type !== 'custom' || room.state !== 'finished' || !player || player.status === 'left') {
          throw new Error('room_not_found');
        }
        if (!room.returnLobbyVotes) room.returnLobbyVotes = [];
        if (!room.returnLobbyVotes.includes(userId)) room.returnLobbyVotes.push(userId);
        this.emitReturnLobbyState(room);
        await this.maybeReturnCustomRoomToLobby(room);
        safeAck(ws, reqId, { ok: true });
        await this.persist();
        return;
      }
      if (event === 'room:add-bot') {
        const room = this.rooms.get(String(payload || ''));
        if (!room || room.type !== 'custom' || room.state !== 'waiting') {
          throw new Error('room_not_found');
        }
        if (room.hostUserId !== userId) throw new Error('forbidden');
        if (room.bot) throw new Error('bot_already_added');
        if (this.occupiedSlots(room) >= room.maxPlayers) throw new Error('room_full');
        room.bot = this.createCustomRoomBot(room);
        this.emitRoomState(room);
        safeAck(ws, reqId, { ok: true, bot: this.publicRoomPayload(room, 'custom').bot });
        await this.persist();
        return;
      }
      if (event === 'room:update-config') {
        const body = (payload && typeof payload === 'object')
          ? payload as { roomId?: string; config?: unknown }
          : {};
        const room = this.rooms.get(String(body.roomId || ''));
        if (!room || room.type !== 'custom' || room.state !== 'waiting') {
          throw new Error('room_not_found');
        }
        if (room.hostUserId !== userId) throw new Error('forbidden');
        const newConfig = this.roomConfig(body.config);
        await this.assertCanStake(userId, newConfig.stake);
        // Settings changed: everyone has to press Ready again, so hand back their stakes.
        await this.refundRoundStakes(room);
        this.beginStakeRound(room);
        room.config = newConfig;
        room.prompt = await createPrompt(this.env.PUBLIC_SITE_URL || 'https://dev.usertypo.com', newConfig);
        for (const player of Object.values(room.players)) player.ready = false;
        this.emitRoomState(room);
        safeAck(ws, reqId, { ok: true });
        await this.persist();
        return;
      }
      if (event === 'room:remove-player') {
        const body = (payload && typeof payload === 'object')
          ? payload as { roomId?: string; targetUserId?: string }
          : {};
        const room = this.rooms.get(String(body.roomId || ''));
        if (room && room.type === 'tournament') {
          if (room.tournament?.phase !== 'waiting') throw new Error('tournament_locked');
          if (room.hostUserId !== userId) throw new Error('forbidden');
          const target = String(body.targetUserId || '');
          if (!target || target === userId || !room.players[target]) throw new Error('player_not_found');
          this.emitToUser(target, 'room:kicked', { roomId: room.id, roomCode: room.roomCode || '', byUserId: userId, kind: 'tournament' });
          await this.relayViaLobby('room:kicked', [target], { roomId: room.id, roomCode: room.roomCode || '', byUserId: userId, kind: 'tournament' });
          await this.tournamentLeave(room, target, 'kicked');
          safeAck(ws, reqId, { ok: true });
          await this.persist();
          return;
        }
        if (!room || room.type !== 'custom' || room.state !== 'waiting') {
          throw new Error('room_not_found');
        }
        if (room.hostUserId !== userId) throw new Error('forbidden');
        const targetUserId = String(body.targetUserId || '');
        if (!targetUserId || targetUserId === userId) throw new Error('invalid_target');
        if (targetUserId === 'bot') {
          if (!room.bot) throw new Error('bot_not_found');
          room.bot = null;
          this.emitRoomState(room);
          if (!this.remainingCustomPlayers(room).length) {
            this.closeCustomRoom(room, 'empty');
          }
          safeAck(ws, reqId, { ok: true });
          await this.persist();
          return;
        }
        const target = room.players[targetUserId];
        if (!target || target.status === 'left') throw new Error('player_not_found');
        await this.refundPlayerStake(room, targetUserId, true);
        this.emitToUser(targetUserId, 'room:kicked', {
          roomId: room.id,
          roomCode: room.roomCode || '',
          byUserId: userId,
        });
        target.status = 'left';
        target.joined = false;
        this.userToRoom.delete(targetUserId);
        await this.notifyLobbyMembershipClear(room.id, [targetUserId]);
        delete room.players[targetUserId];
        room.allowedUserIds = room.allowedUserIds.filter((id) => id !== targetUserId);
        Object.values(room.players).forEach((item, index) => { item.index = index; });
        this.emitRoomState(room);
        if (!this.remainingCustomPlayers(room).length) {
          room.bot = null;
          this.closeCustomRoom(room, 'empty');
        }
        safeAck(ws, reqId, { ok: true });
        await this.persist();
        return;
      }
      if (event === 'room:start') {
        const body = (payload && typeof payload === 'object')
          ? payload as { roomId?: string; force?: boolean }
          : { roomId: String(payload || ''), force: false };
        const roomId = String(body.roomId || '');
        const force = !!body.force;
        const room = this.rooms.get(roomId);
        if (!room || room.type !== 'custom') throw new Error('room_not_found');
        if (room.hostUserId !== userId) throw new Error('forbidden');
        if (room.state === 'countdown' || room.state === 'racing') {
          safeAck(ws, reqId, { ok: true, alreadyStarted: true });
          return;
        }
        if (room.state !== 'waiting') throw new Error('race_not_active');
        const readyPlayers = Object.values(room.players).filter(
          (item) => item.ready && item.status !== 'left',
        );
        const readyCount = readyPlayers.length + (room.bot ? 1 : 0);
        if (readyCount < LIMITS.minReadyToStart) throw new Error('not_enough_ready');
        if (!force) {
          const activePlayers = Object.values(room.players).filter((item) => item.status !== 'left');
          const allReady = activePlayers.length >= 2
            && activePlayers.every((item) => item.joined && item.ready);
          if (!allReady) throw new Error('players_not_ready');
        }
        this.startCountdown(room);
        safeAck(ws, reqId, { ok: true });
        await this.persist();
        return;
      }
      safeAck(ws, reqId, { ok: false, error: 'not_implemented' });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'request_failed';
      safeAck(ws, reqId, { ok: false, error: message });
    }
  }

  // ───────────── Type Shooter ─────────────

  private shooterListingsPayload() {
    return [...this.shooterListings.values()]
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((l) => ({
        id: l.id, userId: l.userId, name: l.name, avatarUrl: l.avatarUrl, goal: l.goal, game: l.game || 'shooter', createdAt: l.createdAt,
      }));
  }

  private broadcastShooterListings() {
    this.broadcastAll('shooter:listings', this.shooterListingsPayload());
  }

  private dropShooterListingsFor(userId: string) {
    let changed = false;
    for (const [id, l] of this.shooterListings) {
      if (l.userId === userId) { this.shooterListings.delete(id); changed = true; }
    }
    if (changed) this.broadcastShooterListings();
  }

  private shooterPlayer(userId: string): ShooterPlayer {
    const pr = this.profiles.get(userId);
    return { userId, name: pr?.name || 'Player', avatarUrl: pr?.avatarUrl || '' };
  }

  /** Lobby: pair two players, build the field, start the match DO, tell both. */
  private async startShooterMatch(a: string, b: string, goal: number, game: MiniGame = 'shooter') {
    this.dropShooterListingsFor(a);
    this.dropShooterListingsFor(b);
    for (const [id, inv] of this.shooterInvites) {
      if ([a, b].includes(inv.fromUserId) || [a, b].includes(inv.toUserId)) this.shooterInvites.delete(id);
    }
    const origin = this.env.PUBLIC_SITE_URL || 'https://usertypo.com';
    const players: [ShooterPlayer, ShooterPlayer] = [this.shooterPlayer(a), this.shooterPlayer(b)];
    let id: string;
    let room: MatchRoom;
    if (game === 'tug') {
      id = 'tt_' + shortId();
      room = createTugRoom(id, players, buildTugWords(await loadWordList(origin, 'english')));
    } else if (game === 'fighter') {
      id = 'tf_' + shortId();
      room = createFighterRoom(id, players, buildTugWords(await loadWordList(origin, 'english')));
    } else if (game === 'bomb') {
      id = 'tb_' + shortId();
      room = createBombRoom(id, players, buildBombPool(await loadWordList(origin, 'english')));
    } else {
      const [early, later] = await Promise.all([loadWordList(origin, 'english'), loadWordList(origin, 'english_1k')]);
      id = 'ts_' + shortId();
      room = createShooterRoom(id, goal, players, buildShapes(early, later));
    }
    const res = await this.raceStub(id).fetch('https://race-do/internal/init-shooter', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(room),
    });
    if (!res.ok) throw new Error('shooter_init_failed');
    const base = { roomId: id, goal, game };
    this.emitToUser(a, 'shooter:ready', { ...base, opponent: { name: room.players[1].name, avatarUrl: room.players[1].avatarUrl } });
    this.emitToUser(b, 'shooter:ready', { ...base, opponent: { name: room.players[0].name, avatarUrl: room.players[0].avatarUrl } });
    await this.persist();
    return id;
  }

  private async handleShooterRequest(ws: WebSocket, userId: string, event: string, payload: unknown, reqId: string) {
    const body = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    if (this.role === 'race') {
      if (event === 'shooter:join') return this.shooterJoin(ws, userId, reqId, body);
      if (event === 'shooter:leave') return this.shooterLeave(userId, reqId, ws);
      throw new Error('use_lobby_socket');
    }
    if (event === 'shooter:list') {
      safeAck(ws, reqId, { ok: true, listings: this.shooterListingsPayload() });
      return;
    }
    if (event === 'shooter:host') {
      const game = miniGame(body.game);
      const goal = game !== 'shooter' ? 0 : normalizeGoal(body.goal);
      this.dropShooterListingsFor(userId);
      const match = [...this.shooterListings.values()]
        .filter((l) => (l.game || 'shooter') === game && l.goal === goal && l.userId !== userId && this.isOnline(l.userId))
        .sort((x, y) => x.createdAt - y.createdAt)[0];
      if (match) {
        const roomId = await this.startShooterMatch(match.userId, userId, goal, game);
        safeAck(ws, reqId, { ok: true, matched: true, roomId });
        return;
      }
      const me = this.shooterPlayer(userId);
      const listing: ShooterListing = { id: shortId(), userId, name: me.name, avatarUrl: me.avatarUrl, goal, game, createdAt: Date.now() };
      this.shooterListings.set(listing.id, listing);
      this.scheduleAlarm(SHOOTER_LISTING_TTL_MS, { kind: 'shooter-listing-expire', listingId: listing.id });
      this.broadcastShooterListings();
      safeAck(ws, reqId, { ok: true, listingId: listing.id });
      await this.persist();
      return;
    }
    if (event === 'shooter:join-listing') {
      const listing = this.shooterListings.get(String(body.listingId || ''));
      if (!listing || !this.isOnline(listing.userId)) throw new Error('listing_gone');
      if (listing.userId === userId) throw new Error('own_listing');
      const roomId = await this.startShooterMatch(listing.userId, userId, listing.goal, listing.game || 'shooter');
      safeAck(ws, reqId, { ok: true, roomId });
      return;
    }
    if (event === 'shooter:cancel') {
      this.dropShooterListingsFor(userId);
      safeAck(ws, reqId, { ok: true });
      await this.persist();
      return;
    }
    if (event === 'shooter:invite') {
      if (String(userId).startsWith('guest_')) throw new Error('unauthorized');
      const toUserId = String(body.toUserId || '');
      if (!toUserId || toUserId === userId) throw new Error('invalid_target');
      if (!this.isOnline(toUserId)) throw new Error('friend_offline');
      if (await areBlocked(this.env, userId, toUserId)) throw new Error('blocked');
      if (!(await areFriends(this.env, userId, toUserId))) throw new Error('not_friends');
      const game = miniGame(body.game);
      const goal = game !== 'shooter' ? 0 : normalizeGoal(body.goal);
      const invite: ShooterInvite = { id: shortId(), fromUserId: userId, toUserId, goal, game, createdAt: Date.now() };
      this.shooterInvites.set(invite.id, invite);
      this.scheduleAlarm(SHOOTER_INVITE_TTL_MS, { kind: 'shooter-invite-expire', inviteId: invite.id });
      const from = this.shooterPlayer(userId);
      let fromAvatarUrl = from.avatarUrl;
      if (fromAvatarUrl && await hasBlocked(this.env, userId, toUserId)) fromAvatarUrl = '';
      this.emitToUser(toUserId, 'shooter:incoming', {
        inviteId: invite.id, fromUserId: userId, fromName: from.name, fromAvatarUrl, goal, game, createdAt: invite.createdAt,
      });
      safeAck(ws, reqId, { ok: true, inviteId: invite.id });
      await this.persist();
      return;
    }
    if (event === 'shooter:respond') {
      const inviteId = String(body.inviteId || '');
      const accept = body.accept === true || body.accept === 1;
      const invite = this.shooterInvites.get(inviteId);
      if (!invite || invite.toUserId !== userId) throw new Error('invite_not_found');
      this.shooterInvites.delete(inviteId);
      if (!accept) {
        this.emitToUser(invite.fromUserId, 'shooter:declined', { inviteId, name: this.shooterPlayer(userId).name });
        safeAck(ws, reqId, { ok: true, accepted: false });
        await this.persist();
        return;
      }
      if (!this.isOnline(invite.fromUserId)) throw new Error('friend_offline');
      const roomId = await this.startShooterMatch(invite.fromUserId, userId, invite.goal, invite.game || 'shooter');
      safeAck(ws, reqId, { ok: true, accepted: true, roomId });
      return;
    }
    // After a match: both players press Rematch → a new match with the same goal.
    if (event === 'shooter:rematch') {
      const withUserId = String(body.withUserId || '');
      if (!withUserId || withUserId === userId) throw new Error('bad_request');
      const theirs = this.shooterRematch.get(withUserId + '>' + userId);
      if (theirs) {
        this.shooterRematch.delete(withUserId + '>' + userId);
        this.shooterRematch.delete(userId + '>' + withUserId);
        const roomId = await this.startShooterMatch(withUserId, userId, theirs.goal, theirs.game);
        safeAck(ws, reqId, { ok: true, started: true, roomId });
        return;
      }
      const game = miniGame(body.game);
      const goal = game !== 'shooter' ? 0 : normalizeGoal(body.goal);
      this.shooterRematch.set(userId + '>' + withUserId, { goal, game, at: Date.now() });
      this.scheduleAlarm(60_000, { kind: 'shooter-rematch-expire', userId, toUserId: withUserId });
      this.emitToUser(withUserId, 'shooter:rematch-ask', { fromUserId: userId, name: this.shooterPlayer(userId).name });
      safeAck(ws, reqId, { ok: true, waiting: true });
      return;
    }
    if (event === 'shooter:rematch-cancel') {
      const withUserId = String(body.withUserId || '');
      this.shooterRematch.delete(userId + '>' + withUserId);
      this.shooterRematch.delete(withUserId + '>' + userId);
      if (withUserId) this.emitToUser(withUserId, 'shooter:rematch-off', { fromUserId: userId });
      safeAck(ws, reqId, { ok: true });
      return;
    }
    if (event === 'shooter:cancel-invite') {
      const invite = this.shooterInvites.get(String(body.inviteId || ''));
      if (!invite || invite.fromUserId !== userId) throw new Error('invite_not_found');
      this.shooterInvites.delete(invite.id);
      this.emitToUser(invite.toUserId, 'shooter:expired', { inviteId: invite.id });
      safeAck(ws, reqId, { ok: true });
      await this.persist();
      return;
    }
    throw new Error('not_implemented');
  }

  /** Match DO: a player opened the match. Both in → countdown → start. */
  private async shooterJoin(ws: WebSocket, userId: string, reqId: string, body: Record<string, unknown> = {}) {
    const room = this.shooterRooms.get(this.boundRoomId);
    if (!room) throw new Error('room_unavailable');
    const p = room.players.findIndex((pl) => pl.userId === userId);
    if (p < 0) throw new Error('forbidden');
    const now = Date.now();
    if (room.game === 'fighter') {
      // Each player brings the fighter they picked.
      if (room.state === 'waiting' && !room.joined[p]) room.fighters[p] = normalizeFighter(body.fighter);
      room.joined[p] = true;
      if (room.state === 'waiting' && room.joined[0] && room.joined[1]) {
        room.state = 'running';
        startFighterRound(room, 1, now + FIGHT_COUNT_MS);
        this.scheduleAlarm(room.roundEnd - now, { kind: 'shooter-fighter-time', roomId: room.id, round: room.round });
        this.emitShooter(room, 'shooter:start', { startAt: room.startAt, serverNow: now, fighters: room.fighters, round: room.round });
      }
      safeAck(ws, reqId, { ok: true, you: p, serverNow: now, room: fighterRoomPayload(room) });
      await this.persist();
      return;
    }
    room.joined[p] = true;
    if (room.game === 'bomb') {
      if (room.state === 'waiting' && room.joined[0] && room.joined[1]) {
        room.state = 'running';
        room.startAt = now + BOMB_COUNT_MS;
        await this.startBombRoundNow(room, 0, room.startAt, now);
      }
      safeAck(ws, reqId, { ok: true, you: p, serverNow: now, room: bombRoomPayload(room, p, now) });
      await this.persist();
      return;
    }
    if (room.game === 'tug') {
      if (room.state === 'waiting' && room.joined[0] && room.joined[1]) {
        room.state = 'running';
        room.startAt = now + SHOOTER_COUNTDOWN_MS;
        this.scheduleAlarm(SHOOTER_COUNTDOWN_MS + TUG_CAP_MS, { kind: 'shooter-time-up', roomId: room.id });
        this.emitShooter(room, 'shooter:start', { startAt: room.startAt, serverNow: now });
      }
      safeAck(ws, reqId, { ok: true, you: p, serverNow: now, room: tugRoomPayload(room) });
      await this.persist();
      return;
    }
    if (room.state === 'waiting' && room.joined[0] && room.joined[1]) {
      room.state = 'running';
      room.startAt = now + SHOOTER_COUNTDOWN_MS;
      this.scheduleAlarm(SHOOTER_COUNTDOWN_MS + SHOOTER_CAP_MS, { kind: 'shooter-time-up', roomId: room.id });
      this.scheduleAlarm(SHOOTER_COUNTDOWN_MS + 9000 + Math.random() * 6000, { kind: 'shooter-cube', roomId: room.id });
      this.emitShooter(room, 'shooter:start', { startAt: room.startAt, serverNow: now });
    }
    safeAck(ws, reqId, {
      ok: true,
      you: p,
      serverNow: now,
      room: {
        id: room.id, goal: room.goal, players: room.players, state: room.state, startAt: room.startAt,
        shapes: room.shapes, st: room.st, coins: room.coins, xp: room.xp,
        bonus: room.bonus, held: room.held, cubes: liveCubes(room, now),
      },
    });
    await this.persist();
  }

  private emitShooter(room: MatchRoom, event: string, payload: unknown) {
    for (const pl of room.players) this.emitToUser(pl.userId, event, payload);
  }

  private async endShooter(room: MatchRoom) {
    this.emitShooter(room, 'shooter:end', room.game === 'tug' ? tugEndPayload(room) : room.game === 'bomb' ? bombEndPayload(room)
      : room.game === 'fighter' ? fighterEndPayload(room) : endPayload(room));
    this.scheduleAlarm(5 * 60_000, { kind: 'shooter-dispose', roomId: room.id });
    await this.persist();
  }

  private async shooterLeave(userId: string, reqId: string, ws: WebSocket) {
    const room = this.shooterRooms.get(this.boundRoomId);
    if (room) {
      const p = room.players.findIndex((pl) => pl.userId === userId);
      if (p >= 0 && (room.state === 'running' || room.state === 'waiting')) {
        room.left[p] = true;
        this.finishMatch(room, 1 - p, 'left');
        await this.endShooter(room);
      }
    }
    safeAck(ws, reqId, { ok: true });
  }

  private finishMatch(room: MatchRoom, winner: number, reason: string) {
    if (room.game === 'tug') finishTug(room, winner, reason);
    else if (room.game === 'bomb') finishBomb(room, winner, reason);
    else if (room.game === 'fighter') finishFighter(room, winner, reason);
    else finishShooter(room, winner, reason);
  }

  // ── Type Bomb ──

  /** A round: tell both when the bomb is thrown and to whom; the word, the blink and the fuse come by alarm. */
  private async startBombRoundNow(room: BombRoom, round: number, throwAt: number, now: number) {
    startBombRound(room, round, throwAt);
    // [round, first, startIn, wins0, wins1]
    this.emitShooter(room, 'bomb:round', [round, room.first, throwAt - now, room.roundsWon[0], room.roundsWon[1]]);
    await this.scheduleAlarm(throwAt - now, { kind: 'shooter-bomb-deal', roomId: room.id, round });
    await this.scheduleAlarm(room.fuseAt - BOMB_BLINK_MS - now, { kind: 'shooter-bomb-blink', roomId: room.id, round });
    await this.scheduleAlarm(room.fuseAt - now, { kind: 'shooter-bomb-fuse', roomId: room.id, round });
    await this.scheduleBombHold(room, now);
  }

  /** Nobody may hold the bomb longer than BOMB_HOLD_MS: check when the current holder's time is up. */
  private async scheduleBombHold(room: BombRoom, now: number) {
    await this.scheduleAlarm(Math.max(1, bombHoldEnds(room) - now), { kind: 'shooter-bomb-hold', roomId: room.id, round: room.round, pass: room.pass });
  }

  /** The word goes to the holder only. [round, wordIdx, word, landIn] */
  private sendBombWord(room: BombRoom, now: number) {
    const pl = room.players[room.holder];
    if (pl) this.emitToUser(pl.userId, 'bomb:word', [room.round, room.wordIdx, room.word, room.landAt - now]);
  }

  /** Type Bomb match DO: one correct letter from the holder [roomId, round, wordIdx, count]. */
  private async bombKey(ws: WebSocket, userId: string, payload: unknown) {
    if (this.role !== 'race') return;
    const room = this.shooterRooms.get(this.boundRoomId);
    if (!room || room.game !== 'bomb') return;
    const arr = Array.isArray(payload) ? payload : [];
    const round = Math.floor(Number(arr[1]));
    const wordIdx = Math.floor(Number(arr[2]));
    const count = Math.floor(Number(arr[3]));
    const p = room.players.findIndex((pl) => pl.userId === userId);
    if (p < 0 || !Number.isFinite(round) || !Number.isFinite(wordIdx) || !Number.isFinite(count)) return;
    const now = Date.now();
    const r = applyBombKey(room, p, round, wordIdx, count, now);
    if (!r.ok) {
      try { ws.send(JSON.stringify({ t: 'ev', e: 'bomb:reject', p: [round, wordIdx, r.prog ?? 0, r.reason] })); } catch { /* ignore */ }
      return;
    }
    if (!r.passed) {
      // Only the holder hears about their letters. [round, wordIdx, count, xp]
      try { ws.send(JSON.stringify({ t: 'ev', e: 'bomb:prog', p: [round, wordIdx, r.count, room.xp[p]] })); } catch { /* ignore */ }
      return;
    }
    // [round, nextWordIdx, from, landIn, coins0, coins1, xp0, xp1]
    this.emitShooter(room, 'bomb:pass', [round, room.wordIdx, p, room.landAt - now, room.coins[0], room.coins[1], room.xp[0], room.xp[1]]);
    this.sendBombWord(room, now);
    await this.scheduleBombHold(room, now);
    await this.persist();
  }

  private async handleBombAlarm(room: BombRoom, payload: AlarmPayload) {
    if (room.state !== 'running' || payload.round !== room.round || room.boomed) return;
    const now = Date.now();
    if (payload.kind === 'shooter-bomb-deal') {
      this.sendBombWord(room, now);
      return;
    }
    if (payload.kind === 'shooter-bomb-blink') {
      this.emitShooter(room, 'bomb:blink', [room.round]);
      return;
    }
    if (payload.kind === 'shooter-bomb-hold') {
      // Held it too long: it goes off in their hands. A stale alarm (the bomb was passed) does nothing.
      if (!bombHeldTooLong(room, Number(payload.round), Number(payload.pass), now)) return;
    } else {
      if (payload.kind !== 'shooter-bomb-fuse') return;
      if (!bombGoesOff(room, now)) {
        // Still in the air: it lands, then it goes off.
        await this.scheduleAlarm(Math.max(1, room.landAt - now), { kind: 'shooter-bomb-fuse', roomId: room.id, round: room.round });
        return;
      }
    }
    const loser = room.holder;
    // [round, loser, wins0, wins1, coins0, coins1, xp0, xp1, cause]
    this.emitShooter(room, 'bomb:boom', [room.round, loser, room.roundsWon[0], room.roundsWon[1], room.coins[0], room.coins[1], room.xp[0], room.xp[1], room.cause]);
    if ((room.state as BombRoom['state']) === 'finished') {
      await this.endShooter(room);
      return;
    }
    await this.startBombRoundNow(room, room.round + 1, now + BOMB_AFTER_BOOM_MS + BOMB_COUNT_MS, now);
    await this.persist();
  }

  // ── Type Fighter ──

  /** Type Fighter match DO: one correct letter [roomId, round, wordIndex, count]. The result is broadcast. */
  private async fighterKey(ws: WebSocket, userId: string, payload: unknown) {
    if (this.role !== 'race') return;
    const room = this.shooterRooms.get(this.boundRoomId);
    if (!room || room.game !== 'fighter') return;
    const arr = Array.isArray(payload) ? payload : [];
    const round = Math.floor(Number(arr[1]));
    const idx = Math.floor(Number(arr[2]));
    const count = Math.floor(Number(arr[3]));
    const p = room.players.findIndex((pl) => pl.userId === userId);
    if (p < 0 || !Number.isFinite(round) || !Number.isFinite(idx) || !Number.isFinite(count)) return;
    const now = Date.now();
    const r = applyFighterKey(room, p, round, idx, count, now);
    if (!r.ok) {
      try { ws.send(JSON.stringify({ t: 'ev', e: 'fighter:reject', p: [round, idx, r.prog ?? 0, r.reason] })); } catch { /* ignore */ }
      return;
    }
    // [round, wordIndex, player, count, done, tier (0: no attack), damage, hp0, hp1, meter0, meter1, xp0, xp1, coins0, coins1]
    this.emitShooter(room, 'fighter:prog', [round, idx, p, r.count, r.done ? 1 : 0, r.tier, r.damage,
      room.hp[0], room.hp[1], room.meter[0], room.meter[1], room.xp[0], room.xp[1], room.coins[0], room.coins[1]]);
    if (r.roundOver) await this.fighterRoundOver(room, now);
    else if (r.done) await this.persist();
  }

  /** Type Fighter: the EX special [roomId, round]. */
  private async fighterEx(userId: string, payload: unknown) {
    if (this.role !== 'race') return;
    const room = this.shooterRooms.get(this.boundRoomId);
    if (!room || room.game !== 'fighter') return;
    const arr = Array.isArray(payload) ? payload : [];
    const p = room.players.findIndex((pl) => pl.userId === userId);
    if (p < 0) return;
    const now = Date.now();
    const r = applyFighterEx(room, p, Math.floor(Number(arr[1])), now);
    if (!r.ok) return;
    // [round, player, damage, hp0, hp1, meter0, meter1, xp0, xp1, coins0, coins1, nextWordIndex, nextWordIn]
    this.emitShooter(room, 'fighter:ex', [room.round, p, r.damage, room.hp[0], room.hp[1], room.meter[0], room.meter[1],
      room.xp[0], room.xp[1], room.coins[0], room.coins[1], room.idx, Math.max(0, room.nextAt - now)]);
    if (r.roundOver) await this.fighterRoundOver(room, now);
    else await this.persist();
  }

  /** A round ended: tell both, then the match ends or the next round is set up. */
  private async fighterRoundOver(room: FighterRoom, now: number) {
    this.emitShooter(room, 'fighter:ko', fighterKoPayload(room, now));
    if (room.state === 'finished') {
      await this.endShooter(room);
      return;
    }
    nextFighterRound(room);
    this.scheduleAlarm(room.roundEnd - now, { kind: 'shooter-fighter-time', roomId: room.id, round: room.round });
    await this.persist();
  }

  /** Tug of Type match DO: one correct letter [roomId, wordIndex, count]. The result is broadcast. */
  private async tugKey(ws: WebSocket, userId: string, payload: unknown) {
    if (this.role !== 'race') return;
    const room = this.shooterRooms.get(this.boundRoomId);
    if (!room || room.game !== 'tug') return;
    const arr = Array.isArray(payload) ? payload : [];
    const idx = Math.floor(Number(arr[1]));
    const count = Math.floor(Number(arr[2]));
    const p = room.players.findIndex((pl) => pl.userId === userId);
    if (p < 0 || !Number.isFinite(idx) || !Number.isFinite(count)) return;
    const r = applyTugKey(room, p, idx, count, Date.now());
    if (!r.ok) {
      try { ws.send(JSON.stringify({ t: 'ev', e: 'tug:reject', p: [idx, r.prog ?? 0, r.reason] })); } catch { /* ignore */ }
      return;
    }
    if (!r.pulled) {
      // [wordIndex, player, count, xp0, xp1]
      this.emitShooter(room, 'tug:prog', [idx, p, r.count, room.xp[0], room.xp[1]]);
      return;
    }
    // [wordIndex, player, pos, wins0, wins1, xp0, xp1, coins0, coins1]
    this.emitShooter(room, 'tug:pull', [idx, p, room.pos, room.wins[0], room.wins[1], room.xp[0], room.xp[1], room.coins[0], room.coins[1]]);
    if (r.finished) await this.endShooter(room);
    else await this.persist();
  }

  /** Match DO: one correct letter. Fire-and-forget from the client; the result is broadcast. */
  private async shooterKey(ws: WebSocket, userId: string, payload: unknown) {
    if (this.role !== 'race') return;
    const room = this.shooterRooms.get(this.boundRoomId);
    if (!room || room.game !== 'shooter') return;
    const p = room.players.findIndex((pl) => pl.userId === userId);
    if (p < 0) return;
    const arr = Array.isArray(payload) ? payload : [];
    // [roomId, shapeId, count] — roomId first so the client routes it to this DO.
    const shapeId = Math.floor(Number(arr[1]));
    const count = Math.floor(Number(arr[2]));
    if (!Number.isFinite(shapeId) || !Number.isFinite(count)) return;
    const r = applyKey(room, p, shapeId, count, Date.now());
    if (!r.ok) {
      try {
        ws.send(JSON.stringify({ t: 'ev', e: 'shooter:reject', p: [shapeId, r.prog ?? 0, r.blocked ? 1 : 0, r.reason] }));
      } catch { /* ignore */ }
      // A shut-out player's ball meets the leader's: both players see it.
      if (r.reason === 'blocked') this.emitShooter(room, 'shooter:clash', [shapeId, p]);
      return;
    }
    if (r.cube) {
      // [cubeId, player, count, xp0, xp1], then [player, powerType, cubeId] when grabbed.
      this.emitShooter(room, 'shooter:cprog', [shapeId, p, r.count, room.xp[0], room.xp[1]]);
      if (r.taken) {
        this.emitShooter(room, 'shooter:power', [p, r.power, shapeId]);
        await this.persist();
      }
      return;
    }
    // [shapeId, player, count, leader, blockedPlayer, blasted, coins0, coins1, xp0, xp1, bonus0, bonus1]
    this.emitShooter(room, 'shooter:prog', [
      shapeId, p, r.count, r.leader, r.blockedNow, r.blasted ? 1 : 0,
      room.coins[0], room.coins[1], room.xp[0], room.xp[1], room.bonus[0], room.bonus[1],
    ]);
    if (r.finished) await this.endShooter(room);
    else if (r.blasted) await this.persist();
  }

  private async handleShooterAlarm(payload: AlarmPayload) {
    if (payload.kind === 'shooter-listing-expire' && payload.listingId) {
      if (this.shooterListings.delete(payload.listingId)) {
        this.broadcastShooterListings();
        await this.persist();
      }
      return;
    }
    if (payload.kind === 'shooter-invite-expire' && payload.inviteId) {
      const inv = this.shooterInvites.get(payload.inviteId);
      if (inv) {
        this.shooterInvites.delete(inv.id);
        this.emitToUser(inv.fromUserId, 'shooter:expired', { inviteId: inv.id });
        this.emitToUser(inv.toUserId, 'shooter:expired', { inviteId: inv.id });
        await this.persist();
      }
      return;
    }
    if (payload.kind === 'shooter-rematch-expire' && payload.userId && payload.toUserId) {
      const key = payload.userId + '>' + payload.toUserId;
      const ask = this.shooterRematch.get(key);
      if (ask && Date.now() - ask.at >= 59_000) {
        this.shooterRematch.delete(key);
        this.emitToUser(payload.userId, 'shooter:rematch-off', { fromUserId: payload.toUserId });
        this.emitToUser(payload.toUserId, 'shooter:rematch-off', { fromUserId: payload.userId });
      }
      return;
    }
    const room = payload.roomId ? this.shooterRooms.get(payload.roomId) : undefined;
    if (!room) return;
    if (payload.kind.startsWith('shooter-bomb-')) {
      if (room.game === 'bomb') await this.handleBombAlarm(room, payload);
      return;
    }
    if (payload.kind === 'shooter-fighter-time') {
      if (room.game !== 'fighter' || room.state !== 'running' || room.between || payload.round !== room.round) return;
      const now = Date.now();
      endFighterRoundByTime(room, now);
      await this.fighterRoundOver(room, now);
      return;
    }
    if (payload.kind === 'shooter-join-expire') {
      if (room.state === 'waiting') {
        this.finishMatch(room, room.joined[0] && !room.joined[1] ? 0 : room.joined[1] && !room.joined[0] ? 1 : -1, 'no_show');
        await this.endShooter(room);
      }
    } else if (payload.kind === 'shooter-cube') {
      if (room.state !== 'running' || room.game !== 'shooter') return;
      const cube = spawnCube(room, Date.now());
      if (cube) {
        this.emitShooter(room, 'shooter:cube', { id: cube.id, word: cube.word, row: cube.row, wx: cube.wx, t: cube.t });
      }
      const next = cube ? 12000 + Math.random() * 10000 : 4000;
      this.scheduleAlarm(next, { kind: 'shooter-cube', roomId: room.id });
      await this.persist();
    } else if (payload.kind === 'shooter-time-up') {
      if (room.state === 'running') {
        if (room.game === 'tug') finishTugByTime(room);
        else if (room.game === 'shooter') finishByTime(room);
        else return;
        await this.endShooter(room);
      }
    } else if (payload.kind === 'shooter-disconnect' && payload.userId) {
      if (this.isOnline(payload.userId)) return;
      const p = room.players.findIndex((pl) => pl.userId === payload.userId);
      if (p >= 0 && (room.state === 'running' || room.state === 'waiting')) {
        room.left[p] = true;
        this.finishMatch(room, 1 - p, 'left');
        await this.endShooter(room);
      }
    } else if (payload.kind === 'shooter-dispose') {
      room.state = 'disposed';
      this.shooterRooms.delete(room.id);
      await this.persist();
    }
  }

  private async handleEmit(_ws: WebSocket, userId: string, event: string, payload: unknown) {
    if (event === 'shooter:key') {
      await this.shooterKey(_ws, userId, payload);
      return;
    }
    if (event === 'tug:key') {
      await this.tugKey(_ws, userId, payload);
      return;
    }
    if (event === 'bomb:key') {
      await this.bombKey(_ws, userId, payload);
      return;
    }
    if (event === 'fighter:key') {
      await this.fighterKey(_ws, userId, payload);
      return;
    }
    if (event === 'fighter:ex') {
      await this.fighterEx(userId, payload);
      return;
    }
    if (event === 'fighter:miss') {
      if (this.role !== 'race') return;
      const room = this.shooterRooms.get(this.boundRoomId);
      if (!room || room.game !== 'fighter') return;
      const p = room.players.findIndex((pl) => pl.userId === userId);
      if (p >= 0) applyFighterMiss(room, p, Math.floor(Number((Array.isArray(payload) ? payload : [])[1])));
      return;
    }
    if (event === 'shooter:use') {
      if (this.role !== 'race') return;
      const room = this.shooterRooms.get(this.boundRoomId);
      if (!room || room.game !== 'shooter') return;
      const p = room.players.findIndex((pl) => pl.userId === userId);
      if (p < 0) return;
      const used = usePower(room, p, Date.now());
      if (used) {
        // [player, powerType, ms]
        this.emitShooter(room, 'shooter:used', [p, used.type, used.ms]);
        await this.persist();
      }
      return;
    }
    if (event !== 'race:cursor') return;
    if (this.role === 'lobby') return;
    const arr = Array.isArray(payload) ? payload : [];
    const room = this.rooms.get(String(arr[0] || ''));
    if (!room || room.state !== 'racing') return;
    const player = room.players[userId];
    if (!player || player.status !== 'racing') return;
    const now = Date.now();
    if (now < (room.startsAt || 0)) return;
    let wordIndex = Math.max(0, Math.floor(Number(arr[2]) || 0));
    let charIndex = Math.max(0, Math.floor(Number(arr[3]) || 0));
    const lastWord = Math.max(0, room.prompt.words.length - 1);
    wordIndex = Math.min(wordIndex, lastWord);
    const maxChar = room.prompt.words[wordIndex]
      ? room.prompt.words[wordIndex].length + 12
      : 12;
    charIndex = Math.min(charIndex, maxChar);
    player.lastCursorAt = now;
    this.emitRoom(room, 'race:cursor', [
      player.index,
      Math.max(0, Math.round(Number(arr[1]) || 0)),
      wordIndex,
      charIndex,
    ]);
  }
}
