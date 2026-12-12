import { getAttackMove, type AttackMove } from "./moves";
import { EX_DURATION_MS } from "./ex";
export const FIGHTERS = [
  "kurapika",
  "scythe-warrior",
  "gaban",
  "chainsaw-fighter",
  "spiked-club-fighter",
] as const;
export type Fighter = (typeof FIGHTERS)[number];
export const DEFAULT_FIGHTER: Fighter = "gaban";
export const normalizeFighter = (value: unknown): Fighter =>
  FIGHTERS.includes(value as Fighter) ? value as Fighter : DEFAULT_FIGHTER;
export const FIGHTER_NAMES: Record<Fighter, string> = {
  kurapika: "Kurapika",
  "scythe-warrior": "Scythe Warrior",
  gaban: "Gaban",
  "chainsaw-fighter": "Chainsaw Fighter",
  "spiked-club-fighter": "Spiked Club Fighter",
};
export type Phase =
  "waiting" | "countdown" | "fighting" | "roundEnd" | "matchEnd";
export type Mode = "practice" | "friends";
export const EX_MAX = 40;
export const EX_DAMAGE = 6;
export type InputAction = {
  round: number;
  seq: number;
  kind: "insert" | "delete" | "advance" | "special";
  char?: string;
};
export type Player = {
  id: string;
  name: string;
  fighter: Fighter;
  hp: number;
  wins: number;
  ready: boolean;
  connected: boolean;
  wordIndex: number;
  buffer: string;
  clean: number;
  wordError: boolean;
  chars: number;
  correct: number;
  errors: number;
  words: number;
  accepted: number;
  pace: number;
  damage: number;
  meter: number;
  lastSeq: number;
};
export type Snapshot = {
  id: string;
  mode: Mode;
  phase: Phase;
  round: number;
  players: Player[];
  words: string[];
  startsAt: number;
  endsAt: number;
  nextAt: number;
  winner: string | null;
  reason: string;
  revision: number;
  serverNow: number;
  ex: { playerId: string; until: number } | null;
  saved?: boolean;
};
export type GameEvent = {
  id: string;
  type: "attack" | "letter" | "phase" | "error";
  playerId?: string;
  targetId?: string;
  damage?: number;
  special?: boolean;
  move?: AttackMove;
  combo?: number;
  word?: string;
  phase?: Phase;
  winnerId?: string | null;
  message?: string;
  durationMs?: number;
};
// Shuffle a broad vocabulary once per round instead of sampling with replacement.
const BANK = [
  ...new Set(
    `
anchor apple apricot arch arrow artist autumn avenue badge bamboo banner basket
beach beacon beauty beetle bell berry bicycle bird blanket blossom board boat
bottle branch bread breeze bridge brook brush bubble bucket butter button cabin
cactus candle canyon captain carrot castle cave cedar cherry chest circle city
cliff clock clover coast coffee comet compass coral cotton courage cradle creek
cricket crown crystal curtain cushion daisy dancer dawn desert diamond dinner
dolphin dragon dream drizzle drum eagle earth echo ember engine evening falcon
feather fern festival field fire flame flight flower flute forest fountain fox
freedom frost garden gate gem ginger glacier glass globe golden grain grape
grass gravel grove guitar harbor harvest hawk hazel heart hill honey horizon
horse house island jacket jasmine jewel journey jungle kettle kitten ladder
lagoon lake lantern lemon letter library lily linen lion lizard lotus luggage
lunar maple marble meadow melody melon midnight mirror mist moment monkey moon
morning moss mountain museum music needle nest night north notebook ocean olive
orange orchard otter owl palace panda paper peach pebble pepper petal piano
picnic pigeon pillow pine planet pocket pond poppy portrait potato pottery
prairie prism pumpkin puzzle rabbit rainbow raven reef ribbon river robin
rocket rose ruby sail sailor sand scarlet school season shadow shell shield
shore silver sky snow soap sparrow spice spider spirit spring squirrel star
station steel stone story stream street strike summer summit sunrise sunset
swallow sword temple thunder tiger timber tomato torch tower train trail tree
tulip turtle valley velvet village violet violin vision volcano voyage walnut
water wave willow wind window winter wisdom wolf wonder wooden world yellow
zephyr zebra acorn almond amber anvil armor atlas balcony ballet basil bay
bench biscuit blackbird bloom bonnet border bow bowl brass bronze cabin cable
canvas carpet carriage chalk charm chestnut chimney cinema clay cloud cocoa
collar colony column copper crane crescent crocus cyclone dagger dahlia dart
december delight dew doorway drift dune dusk elm emerald envelope family
fable fabric fairy fan farmer fence fiddle finch flag flannel fleet fog forest
fortune fossil frame galaxy garage garlic gazelle gentle giant gift glow goose
granite green guardian hammock handle harmony haven helmet heron holly humming
iceberg idea ink iris ivory jade jar jigsaw joy juniper kayak kestrel key
kindness kitchen kiwi knight lace lamp lavender leaf leather legend leopard
light lightning lime linen lock lodge lucky magnolia mandarin mango mantis
market marsh match maze mermaid meteor mint mitten monarch morning mulberry
nectar neon noodle nutmeg oasis oatmeal opal opera orbit origami oyster paddle
paint palm pancake panther parchment parsley pasture patch pearl pencil penguin
perfume phoenix pilot plum polar pollen pony porch powder prince promise quail
quartz queen quiet quilt radish rain ranger rapids record redwood rhythm rice
ridge ring ripple riverbank road rope rosemary saddle saffron sage salmon scarf
sculpture secret seed sequoia shelter shimmer silk slate sleigh smile smoke
snail snowflake solar song sorrel south spark spear sphere spinach spiral
sprout stable stage steam stitch storm sugar sunbeam sunflower swan tangerine
teapot terrace thistle thread tide toast topaz tractor treasure triangle tunnel
twilight umbrella velvet vessel walnut waterfall weather wheat whistle whisper
wildflower wings wish yarn youth zenith zipper balance brave bright clever
cosmic crimson fearless focus mighty motion power pulse silent swift vibrant
warrior energy magic chain blade battle arcade typing victory
`
      .trim()
      .split(/\s+/),
  ),
];
const cleanName = (name: string) =>
  name
    .replace(/[<>\u0000-\u001f]/g, "")
    .trim()
    .slice(0, 18) || "Player";
export const fighterName = (f: string) =>
  FIGHTER_NAMES[f as Fighter] ?? f.charAt(0).toUpperCase() + f.slice(1);
export const practiceOpponent = (fighter: Fighter): Fighter =>
  FIGHTERS[(FIGHTERS.indexOf(fighter) + 1) % FIGHTERS.length];
export const accuracy = (p?: Player) =>
  !p || p.chars === 0 ? 100 : Math.round((p.correct / p.chars) * 100);
export const wpm = (p: Player | undefined, elapsedMs: number) =>
  !p || elapsedMs < 1000 ? 0 : Math.round(p.accepted / 5 / (elapsedMs / 60000));

export class BattleEngine {
  state: Snapshot;
  events: GameEvent[] = [];
  private attacks: {
    playerId: string;
    damage: number;
    special: boolean;
    move: AttackMove;
    combo: number;
    word: string;
    id: string;
    durationMs?: number;
  }[] = [];
  private seed: number;
  private serial = 0;
  private lastResolve = 0;
  private recentLetters = new Map<string, number[]>();
  readonly roundDuration: number;
  readonly countdownDuration: number;
  readonly breakDuration: number;
  constructor(
    mode: Mode,
    id: string = crypto.randomUUID(),
    options: {
      seed?: number;
      roundDuration?: number;
      countdownDuration?: number;
      breakDuration?: number;
    } = {},
  ) {
    this.seed = options.seed ?? Math.floor(Math.random() * 2 ** 31);
    this.roundDuration = options.roundDuration ?? 60000;
    this.countdownDuration = options.countdownDuration ?? 3000;
    this.breakDuration = options.breakDuration ?? 4000;
    this.state = {
      id,
      mode,
      phase: "waiting",
      round: 0,
      players: [],
      words: this.makeWords(),
      startsAt: 0,
      endsAt: 0,
      nextAt: 0,
      winner: null,
      reason: "",
      revision: 0,
      serverNow: Date.now(),
      ex: null,
    };
  }
  private random() {
    this.seed = (Math.imul(1664525, this.seed) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }
  private makeWords() {
    const deck = [...BANK];
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return deck;
  }
  private changed() {
    this.state.revision++;
  }
  private event(event: Omit<GameEvent, "id"> & { id?: string }) {
    this.events.push({
      ...event,
      id: event.id ?? `${this.state.id}:${++this.serial}`,
    });
  }
  addPlayer(id: string, name: string, fighter: Fighter): Player {
    if (
      this.state.players.length >= 2 ||
      this.state.players.some((p) => p.id === id)
    )
      throw new Error("This arena is full.");
    const p: Player = {
      id,
      name: cleanName(name),
      fighter: normalizeFighter(fighter),
      hp: 100,
      wins: 0,
      ready: false,
      connected: true,
      wordIndex: 0,
      buffer: "",
      clean: 0,
      wordError: false,
      chars: 0,
      correct: 0,
      errors: 0,
      words: 0,
      accepted: 0,
      pace: 0,
      damage: 0,
      meter: 0,
      lastSeq: 0,
    };
    this.state.players.push(p);
    this.changed();
    return p;
  }
  configure(id: string, name: string, fighter: Fighter) {
    const p = this.player(id);
    if (!p || this.state.phase !== "waiting") return;
    p.name = cleanName(name);
    if (FIGHTERS.includes(fighter)) p.fighter = fighter;
    this.changed();
  }
  player(id: string) {
    return this.state.players.find((p) => p.id === id);
  }
  ready(id: string, now: number) {
    const p = this.player(id);
    if (!p || !p.connected || this.state.phase !== "waiting") return;
    p.ready = true;
    this.changed();
    if (
      this.state.players.length === 2 &&
      this.state.players.every((p) => p.ready && p.connected)
    )
      this.beginRound(now);
  }
  private beginRound(now: number) {
    this.state.round++;
    this.state.words = this.makeWords();
    this.state.phase = "countdown";
    this.state.startsAt = now + this.countdownDuration;
    this.state.endsAt = this.state.startsAt + this.roundDuration;
    this.state.winner = null;
    this.state.reason = "";
    this.state.ex = null;
    this.attacks = [];
    this.lastResolve = now;
    this.recentLetters.clear();
    for (const p of this.state.players)
      Object.assign(p, {
        hp: 100,
        wordIndex: 0,
        buffer: "",
        clean: 0,
        wordError: false,
        chars: 0,
        correct: 0,
        errors: 0,
        words: 0,
        accepted: 0,
        pace: 0,
        damage: 0,
        meter: 0,
        lastSeq: 0,
      });
    this.changed();
    this.event({ type: "phase", phase: "countdown" });
  }
  input(id: string, input: InputAction, now: number): boolean {
    this.tick(now);
    const p = this.player(id);
    if (
      !p ||
      !p.connected ||
      this.state.phase !== "fighting" ||
      input.round !== this.state.round ||
      !Number.isSafeInteger(input.seq)
    )
      return false;
    if (input.seq <= p.lastSeq) return true;
    if (input.seq !== p.lastSeq + 1) return false;
    const expected = this.state.words[p.wordIndex];
    if (!expected) return false;
    if (input.kind === "insert") {
      if (
        typeof input.char !== "string" ||
        !/^[a-z]$/.test(input.char) ||
        p.buffer.length >= 30
      )
        return false;
      if (p.buffer === expected) {
        p.lastSeq = input.seq;
        this.changed();
        return true;
      }
      p.chars++;
      const correct =
        p.buffer === expected.slice(0, p.buffer.length) &&
        input.char === expected[p.buffer.length];
      if (correct) {
        p.correct++;
        p.accepted++;
        p.clean++;
        p.meter = Math.min(EX_MAX, p.meter + 1);
        const recent = this.recentLetters.get(id) ?? [];
        recent.push(now);
        this.recentLetters.set(id, recent);
        this.updatePace(now);
        const target = this.state.players.find((other) => other.id !== id);
        const move = getAttackMove(p.clean, false);
        if (!this.state.ex)
          this.event({ type: "letter", playerId: id, move, combo: p.clean });
        if (!this.state.ex && target && p.pace > target.pace) {
          const damage =
            move === "launcher"
                ? 3
                : move === "jab"
                  ? 1
                  : 2;
          this.attacks.push({
            playerId: id,
            damage,
            special: false,
            move,
            combo: p.clean,
            word: expected,
            id: `${this.state.id}:${this.state.round}:${id}:${input.seq}`,
          });
        }
      } else {
        p.errors++;
        p.wordError = true;
        p.clean = 0;
      }
      p.buffer += input.char;
    } else if (input.kind === "special") {
      if (p.meter === EX_MAX && !this.state.ex) {
        p.meter = 0;
        this.state.ex = { playerId: id, until: now + EX_DURATION_MS };
        // EX wins priority immediately, including hits still waiting in the
        // normal resolution window. Neither side can queue regular attacks.
        this.attacks = [];
        this.attacks.push({
          playerId: id,
          damage: EX_DAMAGE,
          special: true,
          move: "finisher",
          combo: p.clean,
          word: expected,
          id: `${this.state.id}:${this.state.round}:${id}:${input.seq}`,
          durationMs: EX_DURATION_MS,
        });
        this.resolve();
      }
    } else if (input.kind === "advance") {
      if (p.buffer === expected) p.words++;
      else p.clean = 0;
      p.wordIndex++;
      p.buffer = "";
      p.wordError = false;
    } else if (input.kind === "delete") {
      if (p.buffer !== expected.slice(0, p.buffer.length))
        p.buffer = p.buffer.slice(0, -1);
    } else return false;
    p.lastSeq = input.seq;
    this.changed();
    return true;
  }
  tick(now: number) {
    this.state.serverNow = now;
    if (this.state.ex && now >= this.state.ex.until) {
      this.state.ex = null;
      this.changed();
    }
    if (this.state.phase === "countdown" && now >= this.state.startsAt) {
      this.state.phase = "fighting";
      this.lastResolve = now;
      this.changed();
      this.event({ type: "phase", phase: "fighting" });
    }
    if (this.state.phase === "fighting") {
      this.updatePace(now);
      if (now - this.lastResolve >= 50 || now >= this.state.endsAt) {
        this.resolve();
        this.lastResolve = now;
      }
      const dead = this.state.players.filter((p) => p.hp <= 0);
      if (dead.length)
        this.finishRound(
          dead.length === 2
            ? null
            : this.state.players.find((p) => p.hp > 0)!.id,
          dead.length === 2 ? "Double knockout" : "Knockout",
          now,
        );
      else if (now >= this.state.endsAt) {
        const [a, b] = this.state.players;
        this.finishRound(
          a.hp === b.hp ? null : a.hp > b.hp ? a.id : b.id,
          a.hp === b.hp ? "Draw — equal health" : "Time up",
          now,
        );
      }
    }
    if (this.state.phase === "roundEnd" && now >= this.state.nextAt)
      this.beginRound(now);
  }
  private updatePace(now: number) {
    for (const p of this.state.players) {
      const recent = this.recentLetters.get(p.id) ?? [];
      while (recent.length && recent[0] <= now - 5000) recent.shift();
      const elapsed = Math.min(5000, Math.max(1000, now - this.state.startsAt));
      const next = Math.round((recent.length / 5 / elapsed) * 60000);
      if (next !== p.pace) {
        p.pace = next;
        this.changed();
      }
    }
  }
  private resolve() {
    for (const a of this.attacks) {
      const attacker = this.player(a.playerId)!;
      const target = this.state.players.find((p) => p.id !== a.playerId)!;
      target.hp = Math.max(0, target.hp - a.damage);
      attacker.damage += a.damage;
      this.event({ ...a, type: "attack", targetId: target.id });
      this.changed();
    }
    this.attacks = [];
  }
  private finishRound(winner: string | null, reason: string, now: number) {
    if (winner) this.player(winner)!.wins++;
    this.state.winner = winner;
    this.state.reason = reason;
    this.state.endsAt = now;
    this.state.phase = this.state.players.some((p) => p.wins >= 2)
      ? "matchEnd"
      : "roundEnd";
    this.state.nextAt = now + this.breakDuration;
    this.attacks = [];
    this.state.ex = null;
    this.changed();
    this.event({ type: "phase", phase: this.state.phase, winnerId: winner });
  }
  connected(id: string, connected: boolean) {
    const p = this.player(id);
    if (p) {
      p.connected = connected;
      this.changed();
    }
  }
  forfeit(id: string) {
    if (this.state.phase === "matchEnd") return;
    if (this.state.phase === "waiting") {
      this.state.players = this.state.players.filter((p) => p.id !== id);
      for (const p of this.state.players) p.ready = false;
      this.changed();
      return;
    }
    this.state.winner = this.state.players.find((p) => p.id !== id)?.id ?? null;
    if (this.state.winner) this.player(this.state.winner)!.wins = 2;
    this.state.endsAt = this.state.serverNow;
    this.state.reason = "Opponent left";
    this.state.phase = "matchEnd";
    this.attacks = [];
    this.state.ex = null;
    this.changed();
    this.event({
      type: "phase",
      phase: "matchEnd",
      winnerId: this.state.winner,
    });
  }
  rematch(now: number) {
    if (
      this.state.phase !== "matchEnd" ||
      this.state.players.some((p) => !p.connected)
    )
      return;
    for (const p of this.state.players) p.wins = 0;
    this.state.round = 0;
    this.state.id = crypto.randomUUID();
    this.beginRound(now);
  }
  drainEvents() {
    const events = this.events;
    this.events = [];
    return events;
  }
  snapshot(now = Date.now()): Snapshot {
    return {
      ...this.state,
      serverNow: now,
      players: this.state.players.map((p) => ({ ...p })),
      words: [...this.state.words],
      ex: this.state.ex ? { ...this.state.ex } : null,
    };
  }
}
