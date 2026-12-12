import test from "node:test";
import assert from "node:assert/strict";
import { BattleClient } from "../src/client";
import { FIGHTERS, practiceOpponent } from "../shared/game";
import type { GameEvent } from "../shared/game";

test("practice preview uses the selected bot from the complete roster", () => {
  const client = new BattleClient();
  for (const bot of FIGHTERS) {
    const state = client.preview("gaban", "Player", bot);
    assert.equal(state.players.find((player) => player.id === "you")?.fighter, "gaban");
    assert.equal(state.players.find((player) => player.id === "bot")?.fighter, bot);
  }
});

test("practice starts with the chosen player and bot, including mirror matches", async () => {
  const client = new BattleClient();
  try {
    await client.practice("gaban", "Player", 35, "gaban");
    assert.equal(client.state.phase, "countdown");
    assert.equal(client.state.players.find((player) => player.id === "you")?.fighter, "gaban");
    assert.equal(client.state.players.find((player) => player.id === "bot")?.fighter, "gaban");
  } finally {
    await client.stop();
  }
});

test("practice without an explicit bot retains its default opponent", async () => {
  const client = new BattleClient();
  try {
    await client.practice("kurapika", "Player", 35);
    assert.equal(client.state.players.find((player) => player.id === "bot")?.fighter, practiceOpponent("kurapika"));
  } finally {
    await client.stop();
  }
});

test("changing selections between practice matches never restores a stale fighter", async () => {
  const client = new BattleClient();
  try {
    for (let i = 0; i < FIGHTERS.length; i++) {
      const fighter = FIGHTERS[i];
      const bot = FIGHTERS[(i + 3) % FIGHTERS.length];
      client.preview(fighter, "Player", bot);
      await client.practice(fighter, "Player", 35, bot);
      assert.equal(client.state.players.find((player) => player.id === "you")?.fighter, fighter);
      assert.equal(client.state.players.find((player) => player.id === "bot")?.fighter, bot);
      await client.stop();
    }
  } finally {
    await client.stop();
  }
});

test("stopping practice clears the fighting snapshot and preserves both selections", async () => {
  const client = new BattleClient();
  await client.practice("gaban", "Player", 35, "scythe-warrior");
  const now = client.engine!.state.startsAt + 1;
  client.engine!.tick(now);
  client.state = client.engine!.snapshot(now);
  assert.equal(client.state.phase, "fighting");
  await client.stop();
  assert.equal(client.engine, undefined);
  assert.equal(client.state.phase, "waiting");
  assert.equal(client.state.players[0].fighter, "gaban");
  assert.equal(client.state.players[1].fighter, "scythe-warrior");
});

test("every selected bot types, emits animation events, and deals damage", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 10000 });
  const client = new BattleClient();
  const events: GameEvent[] = [];
  client.onEvent = (event) => events.push(event);
  try {
    for (const fighter of FIGHTERS) {
      events.length = 0;
      await client.practice("kurapika", "Player", 35, fighter);
      for (let step = 0; step < 200; step++) t.mock.timers.tick(50);
      const bot = client.state.players.find((player) => player.id === "bot")!;
      assert.equal(bot.fighter, fighter);
      assert.ok(bot.accepted >= 5, `${fighter} types`);
      assert.ok(bot.damage > 0, `${fighter} attacks`);
      assert.ok(client.state.players[0].hp < 100, `${fighter} hits the player`);
      assert.ok(events.some((event) => event.type === "letter" && event.playerId === "bot"), `${fighter} animates`);
      assert.ok(events.some((event) => event.type === "attack" && event.playerId === "bot"), `${fighter} confirms hits`);
      await client.stop();
    }
  } finally {
    await client.stop();
    t.mock.timers.reset();
  }
});

test("the bot resumes attacking in the next round and after a rematch", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 10000 });
  const client = new BattleClient();
  try {
    await client.practice("kurapika", "Player", 100, "gaban");
    for (let step = 0; step < 3000 && client.state.phase !== "matchEnd"; step++)
      t.mock.timers.tick(50);
    assert.equal(client.state.phase, "matchEnd");
    assert.ok(client.state.round >= 2);
    client.rematch();
    for (let step = 0; step < 200; step++) t.mock.timers.tick(50);
    assert.equal(client.state.phase, "fighting");
    assert.ok(client.state.players[1].accepted > 0);
    assert.ok(client.state.players[1].damage > 0);
    assert.equal(client.state.players[1].fighter, "gaban");
  } finally {
    await client.stop();
    t.mock.timers.reset();
  }
});
