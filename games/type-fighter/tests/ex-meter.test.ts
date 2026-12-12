import test from "node:test";
import assert from "node:assert/strict";
import { BattleEngine, EX_MAX, EX_DAMAGE } from "../shared/game";
import { BattleClient } from "../src/client";
import { EX_DURATION_MS } from "../shared/ex";

test("EX interrupts queued hits immediately and blocks counters only through its recovery", () => {
  const engine = battle();
  const player = engine.player("you")!;
  const bot = engine.player("bot")!;
  player.meter = bot.meter = EX_MAX;
  engine.input("bot", { round: 1, seq: 1, kind: "insert", char: "s" }, 1001);
  engine.input("you", { round: 1, seq: 1, kind: "special" }, 1002);
  assert.equal(bot.hp, 100 - EX_DAMAGE, "EX fires immediately rather than waiting behind another action");
  assert.equal(player.hp, 100, "queued counterattack was interrupted");
  assert.deepEqual(engine.state.ex, { playerId: "you", until: 1002 + EX_DURATION_MS });
  engine.input("bot", { round: 1, seq: 2, kind: "special" }, 1003);
  assert.equal(bot.meter, EX_MAX, "a blocked counter-EX preserves its charge");
  engine.input("bot", { round: 1, seq: 3, kind: "insert", char: "t" }, 1100);
  engine.input("bot", { round: 1, seq: 4, kind: "insert", char: "r" }, 1200);
  engine.tick(1001 + EX_DURATION_MS);
  assert.equal(player.hp, 100);
  assert.equal(bot.buffer, "str", "typing remains synchronized during the protected animation");
  assert.equal(bot.accepted, 3);
  const events = engine.drainEvents();
  assert.equal(events.filter(event => event.type === "attack").length, 1);
  assert.ok(!events.some(event => event.type === "letter" && event.combo! > 1));
  engine.tick(1002 + EX_DURATION_MS);
  assert.equal(engine.state.ex, null);
  engine.input("bot", { round: 1, seq: 5, kind: "insert", char: "i" }, 1003 + EX_DURATION_MS);
  engine.tick(1053 + EX_DURATION_MS);
  assert.ok(player.hp < 100, "normal attacks resume after protection ends");
  engine.input("bot", { round: 1, seq: 6, kind: "special" }, 1054 + EX_DURATION_MS);
  assert.equal(bot.meter, 0);
  assert.equal(engine.snapshot().ex?.playerId, "bot", "the opponent can use EX afterward");
});

test("EX protection resets on a knockout and the next round", () => {
  const engine = battle();
  engine.player("you")!.meter = EX_MAX;
  engine.player("bot")!.hp = EX_DAMAGE;
  engine.input("you", { round: 1, seq: 1, kind: "special" }, 1001);
  engine.tick(1002);
  assert.equal(engine.state.phase, "roundEnd");
  assert.equal(engine.state.ex, null);
  engine.tick(engine.state.nextAt);
  assert.equal(engine.state.ex, null);
  assert.equal(engine.state.players[1].hp, 100);
});

function battle() {
  const engine = new BattleEngine("practice", "ex-test", { seed: 42, countdownDuration: 0 });
  engine.addPlayer("you", "Player", "gaban");
  engine.addPlayer("bot", "CPU", "scythe-warrior");
  engine.ready("you", 1000);
  engine.ready("bot", 1000);
  engine.tick(1000);
  engine.drainEvents();
  engine.state.words = Array(100).fill("strike");
  return engine;
}

function charge(engine: BattleEngine, letters = EX_MAX) {
  const player = engine.player("you")!;
  for (let i = 0; i < letters; i++) {
    if (player.buffer === engine.state.words[player.wordIndex])
      engine.input("you", { round: 1, seq: player.lastSeq + 1, kind: "advance" }, 1001);
    const char = engine.state.words[player.wordIndex][player.buffer.length];
    assert.equal(engine.input("you", { round: 1, seq: player.lastSeq + 1, kind: "insert", char }, 1001), true);
  }
}

test("EX charges from correct letters, caps at full, and never auto-activates", () => {
  const engine = battle();
  charge(engine, EX_MAX + 2);
  engine.tick(1051);
  assert.equal(engine.player("you")!.meter, EX_MAX);
  assert.ok(!engine.drainEvents().some((event) => event.move === "finisher"));
});

test("special input spends full EX once without changing the current word or typing stats", () => {
  const engine = battle();
  charge(engine);
  engine.tick(1051);
  engine.drainEvents();
  const player = engine.player("you")!;
  const before = { buffer: player.buffer, wordIndex: player.wordIndex, accepted: player.accepted, clean: player.clean };
  const hp = engine.player("bot")!.hp;
  const action = { round: 1, seq: player.lastSeq + 1, kind: "special" as const };
  assert.equal(engine.input("you", action, 1052), true);
  assert.equal(engine.input("you", action, 1053), true);
  assert.equal(engine.input("you", { ...action, seq: action.seq + 1 }, 1054), true);
  engine.tick(1102);
  const hits = engine.drainEvents().filter((event) => event.move === "finisher");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].damage, EX_DAMAGE);
  assert.equal(engine.player("bot")!.hp, hp - EX_DAMAGE);
  assert.equal(player.meter, 0);
  assert.deepEqual({ buffer: player.buffer, wordIndex: player.wordIndex, accepted: player.accepted, clean: player.clean }, before);
});

test("an empty EX input is a safe no-op and does not desynchronize later typing", () => {
  const engine = battle();
  assert.equal(engine.input("you", { round: 1, seq: 1, kind: "special" }, 1001), true);
  assert.equal(engine.input("you", { round: 1, seq: 2, kind: "insert", char: "s" }, 1002), true);
  assert.equal(engine.player("you")!.meter, 1);
  assert.equal(engine.player("you")!.buffer, "s");
  assert.ok(!engine.drainEvents().some((event) => event.move === "finisher"));
});

test("EX cannot activate with a stale round or after the fight ends", () => {
  const engine = battle();
  engine.player("you")!.meter = EX_MAX;
  assert.equal(engine.input("you", { round: 0, seq: 1, kind: "special" }, 1001), false);
  assert.equal(engine.player("you")!.meter, EX_MAX);
  engine.forfeit("you");
  assert.equal(engine.input("you", { round: 1, seq: 1, kind: "special" }, 1002), false);
  assert.equal(engine.player("you")!.meter, EX_MAX);
});

test("a fully charged EX can be used even without a WPM lead", () => {
  const engine = battle();
  engine.player("you")!.meter = EX_MAX;
  assert.equal(engine.player("you")!.pace, 0);
  engine.input("you", { round: 1, seq: 1, kind: "special" }, 1001);
  engine.tick(1051);
  assert.equal(engine.player("bot")!.hp, 100 - EX_DAMAGE);
  assert.equal(engine.player("you")!.meter, 0);
});

test("the practice bot uses charged EX through the same special input rules", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 10000 });
  const client = new BattleClient();
  let specials = 0;
  client.onEvent = (event) => { if (event.type === "attack" && event.playerId === "bot" && event.special) specials++; };
  try {
    await client.practice("kurapika", "Player", 100, "gaban");
    for (let i = 0; i < 300; i++) t.mock.timers.tick(50);
    assert.ok(specials > 0);
    assert.ok(client.state.players[1].meter < EX_MAX);
  } finally {
    await client.stop();
    t.mock.timers.reset();
  }
});
