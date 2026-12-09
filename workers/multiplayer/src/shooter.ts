/**
 * Type Shooter 2-player: shared field, first to the coin goal wins.
 *
 * The server builds the whole stream of shapes up front (same rules as the
 * solo game, twice as dense) and sends it to both players, so both see the
 * same field. Both carts roll at the same speed, set by time since the start
 * (`camAt`), which the client computes with the same formula.
 *
 * Every correct letter a player types on a shape is a `shooter:key`. The
 * server is the referee:
 *  - a player's count on a shape must go up by one each time;
 *  - the first to type on a shape leads it; if the other player then gets
 *    strictly ahead, they take the lead and the old leader is blocked on that
 *    shape (their further balls collide with the new leader's balls);
 *  - every accepted letter is 1 XP (2 with the 2x XP power-up);
 *  - finishing the word blasts the shape: its coins go to that player (with
 *    2x coins, the same again as bonus coins that do not count toward the goal);
 *  - green power-up cubes (ids from CUBE_BASE) come now and then while at
 *    least one player has a free slot; the first to type a cube's word gets a
 *    random power-up, used with `shooter:use`;
 *  - bombs (kind 'bomb') pay nothing; whoever finishes one is frozen for
 *    BOMB_FREEZE_MS (their keys are refused);
 *  - the first player to reach the goal wins. After SHOOTER_CAP_MS the one
 *    with more coins wins (a tie is a draw).
 *
 * Keep the shape rules in step with minigames/src/type-shooter/game.js
 * (`shooterCamAt`, `buildMatchShapes`, the referee), which runs the same
 * thing locally for matches against the bot.
 */

export type ShapeKind = 'tri' | 'dia' | 'orb' | 'bomb';

export const SHOOTER_GOALS = [50, 100, 200, 300];
export const SHOOTER_DEFAULT_GOAL = 100;
export const SHOOTER_CAP_MS = 5 * 60_000;
export const SHOOTER_COUNTDOWN_MS = 3_500;
export const SHOOTER_LISTING_TTL_MS = 15 * 60_000;
export const SHOOTER_INVITE_TTL_MS = 60_000;
export const SHOOTER_JOIN_TTL_MS = 60_000;

const KIND_COINS: Record<ShapeKind, number> = { tri: 3, dia: 5, orb: 8, bomb: 0 };
/** Bombs: never type them. Whoever finishes one is frozen for BOMB_FREEZE_MS. */
export const BOMB_CHANCE = 0.07;
export const BOMB_FREEZE_MS = 3000;

export const CUBE_BASE = 100000;
export const CUBE_SPEED = 0.42;           // world units per second
/** 0: 2x coins, 1: 2x XP, 2: freeze the rival, 3: unlimited ammo (client side). */
export const POWER_MS = [15000, 15000, 3000, 5000];
const KIND_LEN: Record<ShapeKind, [number, number]> = { tri: [3, 4], dia: [5, 6], orb: [7, 14], bomb: [4, 6] };

/** World units per level: the cart levels up every LEVEL_SPAN it rolls. */
export const LEVEL_SPAN = 4;
const FADE_FAR = 1.18;

export function travelFor(level: number): number {
  return Math.max(2.8, 5.2 * Math.pow(0.93, level - 1));
}
/** World units between shapes: half the solo spacing (twice as many shapes). */
export function gapFor(level: number): number {
  return Math.max(0.08, 0.31 * Math.pow(0.86, level - 1));
}
function mixFor(level: number): [number, number, number] {
  const l = level - 1;
  return l === 0 ? [0.75, 0.25, 0] : l === 1 ? [0.6, 0.3, 0.1] : l < 5 ? [0.45, 0.35, 0.2] : [0.35, 0.38, 0.27];
}

/** How far the carts have rolled `ms` after the start (piecewise: one speed per level). */
export function camAt(ms: number): number {
  let t = Math.max(0, ms) / 1000;
  let cam = 0;
  for (let level = 1; level < 200; level += 1) {
    const span = LEVEL_SPAN * travelFor(level);
    if (t <= span) return cam + t / travelFor(level);
    t -= span;
    cam += LEVEL_SPAN;
  }
  return cam;
}

export interface ShooterShape {
  id: number;
  kind: ShapeKind;
  word: string;
  row: number;
  wx: number;
  wz: number;
}

export interface ShooterShapeState {
  prog: [number, number];
  leader: number;          // -1 none, else player index
  blocked: [boolean, boolean];
  by: number;              // -1 not blasted, else who blasted it
}

export interface ShooterCube {
  id: number;
  word: string;
  row: number;
  wx: number;
  t: number;               // ms after the start when it appeared at the far end
  prog: [number, number];
  by: number;
}

export interface PlayerFx {
  coins2: number;          // until (epoch ms)
  xp2: number;
  frozen: number;
}

export interface ShooterPlayer {
  userId: string;
  name: string;
  avatarUrl: string;
}

export interface ShooterRoom {
  game?: 'shooter';
  id: string;
  goal: number;
  players: [ShooterPlayer, ShooterPlayer];
  joined: [boolean, boolean];
  left: [boolean, boolean];
  state: 'waiting' | 'running' | 'finished' | 'disposed';
  createdAt: number;
  startAt: number;
  shapes: ShooterShape[];
  st: Record<number, ShooterShapeState>;
  coins: [number, number];
  xp: [number, number];
  letters: [number, number];
  bonus: [number, number];
  held: [number, number];  // power-up held, -1 none
  fx: [PlayerFx, PlayerFx];
  cubes: Record<number, ShooterCube>;
  cubeSeq: number;
  winner: number;          // -1 draw / none
  reason: string;
}

export function normalizeGoal(raw: unknown): number {
  const n = Math.round(Number(raw) || 0);
  return SHOOTER_GOALS.includes(n) ? n : SHOOTER_DEFAULT_GOAL;
}

function bucketWords(words: string[]): Record<ShapeKind, string[]> {
  const out: Record<ShapeKind, string[]> = { tri: [], dia: [], orb: [], bomb: [] };
  for (const w of words) {
    if (typeof w !== 'string' || !/^[a-z]+$/.test(w)) continue;
    for (const k of ['tri', 'dia', 'orb', 'bomb'] as ShapeKind[]) {
      const [min, max] = KIND_LEN[k];
      if (w.length >= min && w.length <= max) out[k].push(w);
    }
  }
  return out;
}

/**
 * The shared stream of shapes. `early` is the english list (levels 1-2),
 * `later` adds english_1k from level 3 on.
 */
export function buildShapes(early: string[], later: string[]): ShooterShape[] {
  const a = bucketWords(early);
  const b = bucketWords(later);
  const shapes: ShooterShape[] = [];
  const end = camAt(SHOOTER_CAP_MS) + 2;
  let wz = 0.95;
  let id = 0;
  while (wz < end && shapes.length < 2000) {
    const level = 1 + Math.floor(Math.max(0, wz - FADE_FAR) / LEVEL_SPAN);
    const mix = mixFor(level);
    const r = Math.random();
    const bomb = id >= 4 && Math.random() < BOMB_CHANCE;
    const kind: ShapeKind = bomb ? 'bomb' : r < mix[0] ? 'tri' : r < mix[0] + mix[1] ? 'dia' : 'orb';
    const pools = [a[kind]];
    if (level >= 3 && b[kind].length) pools.push(b[kind]);
    // Shapes close together never share a first letter, so the first key picks one.
    const recent = new Set(shapes.slice(-14).map((s) => s.word[0]));
    let word = '';
    for (let tries = 0; tries < 40 && !word; tries += 1) {
      const list = pools[Math.floor(Math.random() * pools.length)];
      const w = list[Math.floor(Math.random() * list.length)];
      if (w && !recent.has(w[0])) word = w;
    }
    if (!word) {
      const list = pools[0].length ? pools[0] : a.dia;
      word = list[Math.floor(Math.random() * list.length)] || 'type';
    }
    let row = 0;
    let wx = 0;
    for (let tries = 0; tries < 16; tries += 1) {
      row = Math.floor(Math.random() * 3);
      wx = Math.round((Math.random() * 1.7 - 0.85) * 1000) / 1000;
      const clash = shapes.slice(-12).some((s) => s.row === row && Math.abs(s.wz - wz) < 0.4 && Math.abs(s.wx - wx) < 0.5);
      if (!clash) break;
    }
    shapes.push({ id, kind, word, row, wx, wz: Math.round(wz * 1000) / 1000 });
    id += 1;
    wz += gapFor(level);
  }
  return shapes;
}

export function createShooterRoom(id: string, goal: number, players: [ShooterPlayer, ShooterPlayer], shapes: ShooterShape[]): ShooterRoom {
  return {
    id,
    goal,
    players,
    joined: [false, false],
    left: [false, false],
    state: 'waiting',
    createdAt: Date.now(),
    startAt: 0,
    shapes,
    st: {},
    coins: [0, 0],
    xp: [0, 0],
    letters: [0, 0],
    bonus: [0, 0],
    held: [-1, -1],
    fx: [{ coins2: 0, xp2: 0, frozen: 0 }, { coins2: 0, xp2: 0, frozen: 0 }],
    cubes: {},
    cubeSeq: 0,
    winner: -1,
    reason: '',
  };
}

function cubeZ(room: ShooterRoom, cube: ShooterCube, now: number): number {
  return FADE_FAR - ((now - room.startAt) - cube.t) / 1000 * CUBE_SPEED;
}

/** A new cube if someone has a free slot, with a word whose first letter is not on screen. */
export function spawnCube(room: ShooterRoom, now: number): ShooterCube | null {
  if (room.held[0] >= 0 && room.held[1] >= 0) return null;
  for (const [k, c] of Object.entries(room.cubes)) {
    if (c.by >= 0 || cubeZ(room, c, now) < -0.5) delete room.cubes[Number(k)];
  }
  const ms = now - room.startAt;
  const cam = camAt(ms);
  const avoid = new Set<string>();
  for (const s of room.shapes) {
    const z = s.wz - cam;
    if (z > -0.1 && z < FADE_FAR + 0.8) avoid.add(s.word[0]);
  }
  for (const c of Object.values(room.cubes)) avoid.add(c.word[0]);
  let word = '';
  for (let i = 0; i < 80 && !word; i += 1) {
    const w = room.shapes[Math.floor(Math.random() * room.shapes.length)]?.word || '';
    if (w.length >= 3 && w.length <= 5 && !avoid.has(w[0])) word = w;
  }
  if (!word) return null;
  room.cubeSeq += 1;
  const cube: ShooterCube = {
    id: CUBE_BASE + room.cubeSeq,
    word,
    row: Math.floor(Math.random() * 3),
    wx: Math.round((Math.random() * 1.5 - 0.75) * 1000) / 1000,
    t: ms,
    prog: [0, 0],
    by: -1,
  };
  room.cubes[cube.id] = cube;
  return cube;
}

export function liveCubes(room: ShooterRoom, now: number) {
  return Object.values(room.cubes)
    .filter((c) => c.by < 0 && cubeZ(room, c, now) > -0.25)
    .map((c) => ({ id: c.id, word: c.word, row: c.row, wx: c.wx, t: c.t, prog: c.prog }));
}

/** Player p uses their power-up. */
export function usePower(room: ShooterRoom, p: number, now: number): { type: number; ms: number } | null {
  if (room.state !== 'running' || now < room.startAt) return null;
  const type = room.held[p];
  if (type < 0) return null;
  room.held[p] = -1;
  const ms = POWER_MS[type] || 0;
  if (type === 0) room.fx[p].coins2 = now + ms;
  else if (type === 1) room.fx[p].xp2 = now + ms;
  else if (type === 2) room.fx[1 - p].frozen = now + ms;
  return { type, ms };
}

export type KeyResult =
  | { ok: false; reason: string; prog?: number; blocked?: boolean }
  | {
    ok: true; count: number; leader: number; blockedNow: number; blasted: boolean; finished: boolean;
    cube?: boolean; taken?: boolean; power?: number;
  };

function applyCubeKey(room: ShooterRoom, p: number, id: number, count: number, now: number): KeyResult {
  const cube = room.cubes[id];
  if (!cube) return { ok: false, reason: 'no_shape' };
  if (cube.by >= 0) return { ok: false, reason: 'gone', prog: cube.prog[p] };
  if (room.held[p] >= 0) return { ok: false, reason: 'full', prog: cube.prog[p] };
  const z = cubeZ(room, cube, now);
  if (z > FADE_FAR + 0.15 || z < -0.25) return { ok: false, reason: 'out_of_reach', prog: cube.prog[p] };
  if (count !== cube.prog[p] + 1 || count > cube.word.length) return { ok: false, reason: 'seq', prog: cube.prog[p] };
  cube.prog[p] = count;
  room.letters[p] += 1;
  room.xp[p] += now < room.fx[p].xp2 ? 2 : 1;
  let taken = false;
  let power = -1;
  if (count >= cube.word.length) {
    taken = true;
    cube.by = p;
    power = Math.floor(Math.random() * POWER_MS.length);
    room.held[p] = power;
  }
  return { ok: true, count, leader: -1, blockedNow: -1, blasted: false, finished: false, cube: true, taken, power };
}

/** One correct letter from player `p` on shape `shapeId`, now at `count` letters. */
export function applyKey(room: ShooterRoom, p: number, shapeId: number, count: number, now: number): KeyResult {
  if (room.state !== 'running' || now < room.startAt) return { ok: false, reason: 'not_running' };
  if (now < room.fx[p].frozen) return { ok: false, reason: 'frozen', prog: room.st[shapeId]?.prog[p] ?? 0 };
  if (shapeId >= CUBE_BASE) return applyCubeKey(room, p, shapeId, count, now);
  const shape = room.shapes[shapeId];
  if (!shape) return { ok: false, reason: 'no_shape' };
  let st = room.st[shapeId];
  if (!st) {
    st = { prog: [0, 0], leader: -1, blocked: [false, false], by: -1 };
    room.st[shapeId] = st;
  }
  if (st.by >= 0) return { ok: false, reason: 'gone', prog: st.prog[p] };
  if (st.blocked[p]) return { ok: false, reason: 'blocked', prog: st.prog[p], blocked: true };
  // Only shapes on screen can be typed (a little slack for lag).
  const z = shape.wz - camAt(now - room.startAt);
  if (z > FADE_FAR + 0.15 || z < -0.25) return { ok: false, reason: 'out_of_reach', prog: st.prog[p] };
  if (count !== st.prog[p] + 1 || count > shape.word.length) return { ok: false, reason: 'seq', prog: st.prog[p] };

  st.prog[p] = count;
  room.letters[p] += 1;
  if (shape.kind === 'bomb') {
    // No lead, no XP. Whoever finishes it is frozen.
    const boom = count >= shape.word.length;
    if (boom) {
      st.by = p;
      room.fx[p].frozen = now + BOMB_FREEZE_MS;
    }
    return { ok: true, count, leader: -1, blockedNow: -1, blasted: boom, finished: false };
  }
  room.xp[p] += now < room.fx[p].xp2 ? 2 : 1;
  const q = 1 - p;
  let blockedNow = -1;
  if (st.leader < 0) st.leader = p;
  else if (st.leader === q && st.prog[p] > st.prog[q]) {
    st.leader = p;
    st.blocked[q] = true;
    blockedNow = q;
  }
  let blasted = false;
  let finished = false;
  if (count >= shape.word.length) {
    blasted = true;
    st.by = p;
    room.coins[p] += KIND_COINS[shape.kind];
    // 2x coins: the extra goes to the wallet, not toward the goal.
    if (now < room.fx[p].coins2) room.bonus[p] += KIND_COINS[shape.kind];
    if (room.coins[p] >= room.goal) {
      finishShooter(room, p, 'goal');
      finished = true;
    }
  }
  return { ok: true, count, leader: st.leader, blockedNow, blasted, finished };
}

export function finishShooter(room: Pick<ShooterRoom, 'state' | 'winner' | 'reason'>, winner: number, reason: string) {
  if (room.state === 'finished' || room.state === 'disposed') return;
  room.state = 'finished';
  room.winner = winner;
  room.reason = reason;
}

/** Time's up: more coins wins, equal is a draw. */
export function finishByTime(room: ShooterRoom) {
  const w = room.coins[0] === room.coins[1] ? -1 : room.coins[0] > room.coins[1] ? 0 : 1;
  finishShooter(room, w, 'time');
}

export function endPayload(room: ShooterRoom) {
  return {
    roomId: room.id,
    winner: room.winner,
    reason: room.reason,
    coins: room.coins,
    xp: room.xp,
    bonus: room.bonus,
    letters: room.letters,
    goal: room.goal,
  };
}
