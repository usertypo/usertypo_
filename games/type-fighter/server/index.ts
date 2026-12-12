import "dotenv/config";
import { Server, Room, type Client } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import express from "express";
import cors from "cors";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import {
  BattleEngine,
  FIGHTERS,
  type Fighter,
  type InputAction,
  type Snapshot,
} from "../shared/game";

let saveQueue = Promise.resolve();
function saveResult(snapshot: Snapshot) {
  saveQueue = saveQueue
    .then(async () => {
      const dir = path.resolve(process.env.DATA_DIRECTORY ?? "data");
      await mkdir(dir, { recursive: true });
      const file = path.join(dir, "matches.json");
      let records: Snapshot[] = [];
      try {
        records = JSON.parse(await readFile(file, "utf8"));
      } catch {}
      if (records.some((r) => r.id === snapshot.id)) return;
      records.unshift(snapshot);
      const temp = file + ".tmp";
      await writeFile(temp, JSON.stringify(records.slice(0, 1000), null, 2));
      await rename(temp, file);
    })
    .catch((error) =>
      console.error("Local result save failed:", error.message),
    );
}
class BattleRoom extends Room {
  maxClients = 2;
  maxMessagesPerSecond = 120;
  engine!: BattleEngine;
  private sentRevision = -1;
  private saved = new Set<string>();
  private rematches = new Set<string>();
  private epochs = new Map<string, number>();
  async onCreate() {
    this.roomId = randomBytes(4).toString("hex").toUpperCase();
    await this.setPrivate(true);
    this.engine = new BattleEngine("friends");
    this.onMessage(
      "input",
      (client, payload: InputAction & { epoch?: number }) => {
        if (
          !payload ||
          typeof payload !== "object" ||
          payload.epoch !== this.epochs.get(client.sessionId)
        ) {
          this.resync(client);
          return;
        }
        const accepted = this.engine.input(
          client.sessionId,
          payload,
          Date.now(),
        );
        if (!accepted) this.resync(client);
        this.flushEvents();
      },
    );
    this.onMessage("ready", (client) => {
      this.engine.ready(client.sessionId, Date.now());
      this.publish();
    });
    this.onMessage("sync", (client) => this.resync(client));
    this.onMessage("ping", (client, payload) => {
      if (
        payload &&
        typeof payload.sent === "number" &&
        Number.isFinite(payload.sent)
      )
        client.send("pong", { sent: payload.sent, serverNow: Date.now() });
    });
    this.onMessage("rematch", (client) => {
      if (this.engine.state.phase !== "matchEnd") return;
      this.rematches.add(client.sessionId);
      if (
        this.engine.state.players.length === 2 &&
        this.engine.state.players.every(
          (p) => p.connected && this.rematches.has(p.id),
        )
      ) {
        this.rematches.clear();
        this.engine.rematch(Date.now());
        this.publish();
      } else
        client.send("error", "Rematch requested. Waiting for your opponent.");
    });
    this.setSimulationInterval(() => {
      this.engine.tick(Date.now());
      this.flushEvents();
    }, 25);
    this.clock.setInterval(() => {
      if (this.sentRevision !== this.engine.state.revision) this.publish();
    }, 100);
    this.clock.setTimeout(
      () => {
        if (this.engine.state.phase === "waiting" && this.clients.length < 2)
          void this.disconnect();
      },
      15 * 60 * 1000,
    );
  }
  onAuth(_client: Client, options: unknown) {
    if (!options || typeof options !== "object")
      throw new Error("Invalid player");
    const o = options as { name?: unknown; fighter?: unknown };
    if (
      typeof o.name !== "string" ||
      o.name.length > 40 ||
      typeof o.fighter !== "string" ||
      !FIGHTERS.includes(o.fighter as Fighter)
    )
      throw new Error("Choose a name and fighter.");
    return true;
  }
  onJoin(client: Client, options: { name: string; fighter: Fighter }) {
    if (this.engine.state.phase !== "waiting")
      throw new Error("This match has already started.");
    this.epochs.set(client.sessionId, 1);
    this.engine.addPlayer(client.sessionId, options.name, options.fighter);
  }
  onDrop(client: Client) {
    this.epochs.set(
      client.sessionId,
      (this.epochs.get(client.sessionId) ?? 0) + 1,
    );
    this.engine.connected(client.sessionId, false);
    this.publish();
    void this.allowReconnection(client, 10).catch(() => {});
  }
  onReconnect(client: Client) {
    this.engine.connected(client.sessionId, true);
    this.resync(client);
    this.publish();
  }
  onLeave(client: Client) {
    this.engine.connected(client.sessionId, false);
    this.engine.forfeit(client.sessionId);
    this.rematches.delete(client.sessionId);
    this.epochs.delete(client.sessionId);
    this.publish();
    this.flushEvents();
  }
  private resync(client: Client) {
    client.send("resync", {
      snapshot: this.engine.snapshot(),
      epoch: this.epochs.get(client.sessionId) ?? 1,
    });
  }
  private publish() {
    this.sentRevision = this.engine.state.revision;
    this.broadcast("snapshot", this.engine.snapshot());
  }
  private flushEvents() {
    const events = this.engine.drainEvents();
    for (const event of events) this.broadcast("event", event);
    if (events.length) this.publish();
    if (
      this.engine.state.phase === "matchEnd" &&
      !this.saved.has(this.engine.state.id)
    ) {
      this.saved.add(this.engine.state.id);
      saveResult(this.engine.snapshot());
    }
  }
}
const allowed = (
  process.env.ALLOWED_ORIGINS ?? "http://localhost:5173,http://localhost:2567"
).split(",");
const server = new Server({
  greet: false,
  transport: new WebSocketTransport({ maxPayload: 4096, pingInterval: 3000 }),
  express: (app) => {
    app.disable("x-powered-by");
    app.use(
      cors({
        origin: (origin, callback) =>
          callback(
            null,
            !origin ||
              allowed.includes(origin) ||
              origin.endsWith(".trycloudflare.com") ||
              origin ===
                "https://keyclash-type-to-fight.super-evil-c-4953.chatgpt.site",
          ),
      }),
    );
    app.get("/health", (_req, res) =>
      res.json({
        ok: true,
        game: "Keyclash",
        storage: "local",
        now: Date.now(),
      }),
    );
    app.use(express.static(path.resolve("dist"), { dotfiles: "deny" }));
    app.get("/", (_req, res) => res.sendFile(path.resolve("dist/index.html")));
  },
});
server.define("battle", BattleRoom);
if (
  process.env.NODE_ENV !== "production" &&
  Number(process.env.SIMULATED_LATENCY_MS) > 0
)
  server.simulateLatency(
    Math.min(1000, Number(process.env.SIMULATED_LATENCY_MS)),
  );
const port = Number(process.env.PORT ?? 2567);
await server.listen(port, "0.0.0.0");
console.log(`Keyclash arena ready at http://localhost:${port}`);
export { server, BattleRoom };
