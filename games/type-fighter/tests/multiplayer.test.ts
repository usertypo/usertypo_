import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@colyseus/sdk";
import type { Snapshot } from "../shared/game";

test(
  "two real clients join a private room, fight, reject duplicates, and isolate rooms",
  { timeout: 20000 },
  async () => {
    const port = 28000 + Math.floor(Math.random() * 1000),
      url = `http://127.0.0.1:${port}`,
      dir = await mkdtemp(path.join(tmpdir(), "keyclash-"));
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "server/index.ts"],
      {
        env: {
          ...process.env,
          PORT: String(port),
          DATA_DIRECTORY: dir,
          SIMULATED_LATENCY_MS: "150",
        },
        stdio: "pipe",
      },
    );
    let log = "";
    child.stderr.on("data", (d) => (log += String(d)));
    try {
      let healthy = false;
      for (let i = 0; i < 60; i++) {
        try {
          if ((await fetch(url + "/health")).ok) {
            healthy = true;
            break;
          }
        } catch {}
        await delay(100);
      }
      assert.ok(healthy, log);
      const a = await new Client(url).create("battle", {
          name: "Alice",
          fighter: "spiked-club-fighter",
        }),
        b = await new Client(url).joinById(a.roomId, {
          name: "Bob",
          fighter: "chainsaw-fighter",
        });
      let sa: Snapshot | undefined,
        sb: Snapshot | undefined,
        epoch = 1,
        hits = 0;
      for (const [room, set] of [
        [
          a,
          (s: Snapshot) => {
            sa = s;
          },
        ],
        [
          b,
          (s: Snapshot) => {
            sb = s;
          },
        ],
      ] as const) {
        room.reconnection.minUptime = 0;
        room.onMessage("snapshot", set);
        room.onMessage("event", (e) => {
          if (room === a && e.type === "attack") hits++;
        });
        room.onMessage("resync", (r) => {
          set(r.snapshot);
          if (room === a) epoch = r.epoch;
        });
        room.onMessage("error", () => {});
        room.send("sync", {});
      }
      await delay(450);
      assert.equal(sa?.players.length, 2);
      assert.equal(sb?.players.length, 2);
      assert.equal(
        sa?.players.find((p) => p.id === a.sessionId)?.fighter,
        "spiked-club-fighter",
      );
      assert.equal(
        sb?.players.find((p) => p.id === b.sessionId)?.fighter,
        "chainsaw-fighter",
      );
      const third = new Client(url);
      await assert.rejects(() =>
        third.joinById(a.roomId, { name: "Eve", fighter: "gaban" }),
      );
      a.send("ready", {});
      b.send("ready", {});
      for (let i = 0; i < 50 && sa?.phase !== "fighting"; i++) await delay(100);
      assert.equal(sa?.phase, "fighting");
      let seq = 0;
      const round = sa!.round;
      const openingWord = sa!.words[0];
      const expectedHealth =
        100 - openingWord.length - Math.floor(openingWord.length / 6);
      for (const char of openingWord)
        a.send("input", { round, seq: ++seq, kind: "insert", char, epoch });
      const duplicate = { round, seq, kind: "insert", char: "e", epoch };
      a.send("input", duplicate);
      await delay(650);
      assert.equal(
        sa!.players.find((p) => p.id === b.sessionId)!.hp,
        expectedHealth,
      );
      assert.equal(
        sb!.players.find((p) => p.id === b.sessionId)!.hp,
        expectedHealth,
      );
      assert.equal(hits, openingWord.length);
      const recovered = new Promise<void>((resolve) =>
        a.onReconnect(() => resolve()),
      );
      a.connection.close(4010);
      await Promise.race([
        recovered,
        delay(5000).then(() => {
          throw new Error("Reconnect timed out");
        }),
      ]);
      await delay(350);
      assert.equal(
        sa!.players.find((p) => p.id === a.sessionId)!.connected,
        true,
      );
      assert.equal(
        sa!.players.find((p) => p.id === b.sessionId)!.hp,
        expectedHealth,
      );
      const c = await new Client(url).create("battle", {
        name: "Carol",
        fighter: "chainsaw-fighter",
      });
      let isolated: Snapshot | undefined;
      c.onMessage("snapshot", (s) => {
        isolated = s;
      });
      c.onMessage("resync", (r) => {
        isolated = r.snapshot;
      });
      c.onMessage("event", () => {});
      c.send("sync", {});
      await delay(450);
      assert.equal(isolated?.players.length, 1);
      assert.equal(isolated?.players[0].fighter, "chainsaw-fighter");
      assert.equal(isolated?.phase, "waiting");
      await c.leave();
      await b.leave();
      await delay(450);
      assert.equal(sa!.phase, "matchEnd");
      assert.equal(sa!.winner, a.sessionId);
      await a.leave();
    } finally {
      child.kill("SIGTERM");
      await delay(150);
      await rm(dir, { recursive: true, force: true });
    }
  },
);
