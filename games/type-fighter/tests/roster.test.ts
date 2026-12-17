import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { BattleEngine, DEFAULT_FIGHTER, FIGHTERS, normalizeFighter, practiceOpponent } from "../shared/game";

test("only the five original fighters are available in the roster and asset atlas", async () => {
  assert.deepEqual(FIGHTERS, ["kael", "mira", "brakka", "vex", "sora"]);
  const atlas = JSON.parse(await readFile(new URL("../public/assets/fighters/frames.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(atlas).sort(), [...FIGHTERS].sort());
  const files = await readdir(new URL("../public/assets/fighters/", import.meta.url));
  for (const removed of ["maki", "mikasa", "mitsuri", "yoo-mira", "kurapika", "scythe-warrior", "gaban", "chainsaw-fighter", "spiked-club-fighter"])
    assert.ok(!files.some(file => file.startsWith(removed + "-")));
  for (const fighter of FIGHTERS) assert.ok(FIGHTERS.includes(practiceOpponent(fighter)));
});

test("old saved selections and invalid runtime inputs resolve to the current default", () => {
  for (const value of ["maki", "mikasa", "mitsuri", "yoo-mira", "gaban", "unknown", null, 42]) {
    assert.equal(normalizeFighter(value), DEFAULT_FIGHTER);
    const engine = new BattleEngine("practice");
    assert.equal(engine.addPlayer("a", "Player", value as never).fighter, DEFAULT_FIGHTER);
  }
  for (const fighter of FIGHTERS) assert.equal(normalizeFighter(fighter), fighter);
});
