import { Client, type Room } from "@colyseus/sdk";
import {
  BattleEngine,
  EX_MAX,
  practiceOpponent,
  type Snapshot,
  type GameEvent,
  type Fighter,
  type InputAction,
} from "../shared/game";
export class BattleClient {
  engine?: BattleEngine;
  room?: Room;
  state: Snapshot;
  me = "you";
  status = "local";
  ping = 0;
  jitter = 0;
  offset = 0;
  onState = (_: Snapshot) => {};
  onEvent = (_: GameEvent) => {};
  onStatus = (_: string) => {};
  onError = (_: string) => {};
  private tickTimer?: ReturnType<typeof setInterval>;
  private pingTimer?: ReturnType<typeof setInterval>;
  private nextBot = 0;
  private botSeq = 0;
  private botRound = 0;
  private botWpm = 35;
  private botCorrecting = false;
  private intentional = false;
  private epoch = 1;
  private reconnectAttempt?: Promise<boolean>;
  constructor() {
    this.state = this.preview("gaban", "You");
  }
  preview(fighter: Fighter, name: string, botFighter = practiceOpponent(fighter)) {
    const e = new BattleEngine("practice");
    e.addPlayer("you", name, fighter);
    e.addPlayer("bot", "CPU · Ronin", botFighter);
    this.state = e.snapshot();
    this.onState(this.state);
    return this.state;
  }
  async stop() {
    this.intentional = true;
    clearInterval(this.tickTimer);
    clearInterval(this.pingTimer);
    this.tickTimer = undefined;
    this.pingTimer = undefined;
    const localMatch = this.engine;
    this.engine = undefined;
    this.botRound = 0;
    this.botSeq = 0;
    this.botCorrecting = false;
    this.nextBot = 0;
    if (localMatch) {
      const player = localMatch.player("you")!;
      const bot = localMatch.player("bot")!;
      // A stopped simulation must never retain a frozen "fighting" snapshot.
      this.preview(player.fighter, player.name, bot.fighter);
    }
    if (this.room) {
      sessionStorage.removeItem("keyclash:reconnect");
      const room = this.room;
      this.room = undefined;
      try {
        await room.leave();
      } catch {}
    }
    this.intentional = false;
  }
  async practice(
    fighter: Fighter,
    name: string,
    wpm: number,
    botFighter = practiceOpponent(fighter),
  ) {
    await this.stop();
    this.me = "you";
    this.status = "local";
    this.onStatus(this.status);
    this.botWpm = wpm;
    this.botRound = 0;
    this.botCorrecting = false;
    this.engine = new BattleEngine("practice");
    this.engine.addPlayer("you", name, fighter);
    this.engine.addPlayer("bot", "CPU · Ronin", botFighter);
    const now = Date.now();
    this.engine.ready("you", now);
    this.engine.ready("bot", now);
    this.publishLocal();
    this.tickTimer = setInterval(() => {
      const now = Date.now();
      this.engine?.tick(now);
      this.bot(now);
      this.publishLocal();
    }, 50);
  }
  private bot(now: number) {
    const e = this.engine;
    if (!e || e.state.phase !== "fighting") return;
    if (this.botRound !== e.state.round) {
      this.botRound = e.state.round;
      this.botSeq = 0;
      this.nextBot = now + 300;
      this.botCorrecting = false;
    }
    if (now < this.nextBot) return;
    const p = e.player("bot")!,
      word = e.state.words[p.wordIndex];
    if (!word) return;
    const kind = p.meter === EX_MAX
      ? "special"
      : this.botCorrecting
        ? "delete"
        : p.buffer === word
          ? "advance"
          : "insert";
    const char = kind === "insert" ? word[p.buffer.length] : undefined;
    const typo = kind === "insert" && Math.random() < 0.025;
    e.input(
      "bot",
      {
        round: e.state.round,
        seq: ++this.botSeq,
        kind,
        char: typo ? "z" : char,
      },
      now,
    );
    if (kind !== "special") this.botCorrecting = typo;
    this.nextBot =
      now + (60000 / (this.botWpm * 5)) * (0.7 + Math.random() * 0.6);
  }
  private publishLocal() {
    if (!this.engine) return;
    this.state = this.engine.snapshot();
    this.onState(this.state);
    this.engine.drainEvents().forEach((e) => this.onEvent(e));
  }
  input(action: InputAction) {
    if (this.engine) {
      this.engine.input(this.me, action, Date.now());
      this.publishLocal();
    } else if (this.status === "online" && this.room)
      this.room.send("input", { ...action, epoch: this.epoch });
  }
  ready() {
    this.room?.send("ready", {});
  }
  rematch() {
    if (this.engine) {
      this.engine.rematch(Date.now());
      this.publishLocal();
    } else this.room?.send("rematch", {});
  }
  async online(create: boolean, code: string, fighter: Fighter, name: string) {
    await this.stop();
    this.onStatus("connecting");
    this.status = "connecting";
    try {
      const url =
        import.meta.env.VITE_GAME_SERVER_URL ||
        (location.port === "5173" ? "http://localhost:2567" : location.origin);
      const client = new Client(url);
      const room = create
        ? await client.create("battle", { name, fighter })
        : await client.joinById(code.trim().toUpperCase(), { name, fighter });
      this.attach(room);
    } catch (e) {
      this.status = "offline";
      this.onStatus(this.status);
      this.onError(
        e instanceof Error ? e.message : "Could not connect to the arena.",
      );
      throw e;
    }
  }
  private attach(room: Room) {
    Object.assign(room.reconnection, {
      minUptime: 0,
      minDelay: 250,
      delay: 250,
      maxDelay: 1500,
      maxRetries: 6,
      maxEnqueuedMessages: 0,
    });
    this.room = room;
    this.me = room.sessionId;
    this.status = "online";
    this.onStatus(this.status);
    sessionStorage.setItem("keyclash:reconnect", room.reconnectionToken);
    room.onMessage("snapshot", (state: Snapshot) => {
      this.state = state;
      this.onState(state);
    });
    room.onMessage(
      "resync",
      ({ snapshot, epoch }: { snapshot: Snapshot; epoch: number }) => {
        this.epoch = epoch;
        this.onStatus("reconnecting");
        this.state = snapshot;
        this.onState(snapshot);
        this.onStatus("online");
      },
    );
    room.onMessage("event", (event: GameEvent) => this.onEvent(event));
    room.onMessage("error", (message: string) => this.onError(message));
    room.onMessage(
      "pong",
      ({ sent, serverNow }: { sent: number; serverNow: number }) => {
        const rtt = performance.now() - sent;
        this.jitter = Math.round(Math.abs(rtt - this.ping));
        this.ping = Math.round(rtt);
        this.offset = serverNow - (Date.now() - rtt / 2);
      },
    );
    room.onDrop(() => {
      this.status = "reconnecting";
      this.onStatus(this.status);
    });
    room.onReconnect(() => {
      this.status = "online";
      this.onStatus(this.status);
      sessionStorage.setItem("keyclash:reconnect", room.reconnectionToken);
      room.send("sync", {});
    });
    room.onLeave(() => {
      if (this.room !== room || this.intentional) return;
      this.status = "offline";
      this.onStatus(this.status);
      sessionStorage.removeItem("keyclash:reconnect");
    });
    room.send("sync", {});
    room.send("ping", { sent: performance.now() });
    this.pingTimer = setInterval(() => {
      if (this.status === "online")
        room.send("ping", { sent: performance.now() });
    }, 2000);
  }
  reconnect() {
    return (this.reconnectAttempt ??= this.tryReconnect());
  }
  private async tryReconnect() {
    const token = sessionStorage.getItem("keyclash:reconnect");
    if (!token) return false;
    try {
      const url =
        import.meta.env.VITE_GAME_SERVER_URL ||
        (location.port === "5173" ? "http://localhost:2567" : location.origin);
      this.attach(await new Client(url).reconnect(token));
      return true;
    } catch {
      sessionStorage.removeItem("keyclash:reconnect");
      return false;
    }
  }
}
