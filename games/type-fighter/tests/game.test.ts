import { test } from "node:test";
import assert from "node:assert/strict";
import { BattleEngine, wpm, type Fighter } from "../shared/game";
function battle(options = {}, fighter: Fighter = "kurapika") {
  const e = new BattleEngine("friends", "test", {
    seed: 42,
    countdownDuration: 0,
    ...options,
  });
  e.addPlayer("a", "Alice", fighter);
  e.addPlayer("b", "Bob", "scythe-warrior");
  e.ready("a", 1000);
  e.ready("b", 1000);
  e.tick(1000);
  e.drainEvents();
  e.state.words[0] = "strike"; // Fixed fixture; production rounds use shuffled words.
  return e;
}
function typeWord(e: BattleEngine, id = "a", now = 1001) {
  const p = e.player(id)!;
  const word = e.state.words[p.wordIndex];
  for (const char of word)
    assert.equal(
      e.input(
        id,
        { round: e.state.round, seq: p.lastSeq + 1, kind: "insert", char },
        now,
      ),
      true,
    );
  assert.equal(p.buffer, word);
  assert.equal(
    e.input(
      id,
      { round: e.state.round, seq: p.lastSeq + 1, kind: "advance" },
      now,
    ),
    true,
  );
  assert.equal(p.buffer, "");
  return {
    round: e.state.round,
    seq: p.lastSeq,
    kind: "advance" as const,
  };
}
test("server requires real input sequence", () => {
  const e = battle();
  assert.equal(
    e.input("a", { round: 1, seq: 10, kind: "insert", char: "s" }, 1002),
    false,
  );
  assert.equal(
    e.input("a", { round: 0, seq: 2, kind: "insert", char: "s" }, 1002),
    false,
  );
});
test("each leading letter hits once and Space advances without another hit", () => {
  const e = battle();
  const action = typeWord(e);
  e.input("a", action, 1002);
  e.tick(1051);
  assert.equal(e.player("b")!.hp, 93);
  assert.equal(e.player("a")!.wordIndex, 1);
  assert.equal(e.drainEvents().filter((e) => e.type === "attack").length, 6);
});
test("typos break the letter streak and deleting a correct letter cannot farm hits", () => {
  const e = battle();
  const p = e.player("a")!;
  e.input("a", { round: 1, seq: 1, kind: "insert", char: "s" }, 1001);
  e.input("a", { round: 1, seq: 2, kind: "delete" }, 1002);
  assert.equal(p.buffer, "s");
  assert.equal(p.accepted, 1);
  e.input(
    "a",
    { round: 1, seq: p.lastSeq + 1, kind: "insert", char: "z" },
    1002,
  );
  assert.equal(p.clean, 0);
  e.input("a", { round: 1, seq: p.lastSeq + 1, kind: "delete" }, 1002);
  e.input(
    "a",
    { round: 1, seq: p.lastSeq + 1, kind: "insert", char: "t" },
    1003,
  );
  assert.equal(p.clean, 1);
  assert.equal(p.accepted, 2);
  assert.equal(p.errors, 1);
});
test("same-window lethal attacks trade and produce a double knockout", () => {
  const e = battle();
  e.player("a")!.hp = 1;
  e.player("b")!.hp = 1;
  e.input("a", { round: 1, seq: 1, kind: "insert", char: "s" }, 1001);
  e.input("b", { round: 1, seq: 1, kind: "insert", char: "s" }, 1001);
  e.input("b", { round: 1, seq: 2, kind: "insert", char: "t" }, 1001);
  e.tick(1051);
  assert.equal(e.state.phase, "roundEnd");
  assert.equal(e.state.winner, null);
  assert.equal(e.state.reason, "Double knockout");
  assert.equal(e.player("a")!.wins, 0);
});
test("late inputs cannot change a finished round", () => {
  const e = battle({ roundDuration: 100 });
  e.tick(1101);
  const p = e.player("a")!;
  assert.equal(
    e.input("a", { round: 1, seq: 1, kind: "insert", char: "s" }, 1102),
    false,
  );
  assert.equal(p.chars, 0);
});
test("new rounds reject old-round inputs and reset input sequencing", () => {
  const e = battle({ roundDuration: 100, breakDuration: 50 });
  e.player("a")!.hp = 99;
  e.tick(1101);
  e.tick(1151);
  e.tick(1151);
  assert.equal(e.state.round, 2);
  assert.equal(e.player("a")!.lastSeq, 0);
  assert.equal(
    e.input("a", { round: 1, seq: 1, kind: "insert", char: "s" }, 1152),
    false,
  );
  assert.equal(
    e.input("a", { round: 2, seq: 1, kind: "insert", char: "s" }, 1152),
    true,
  );
});
test("only first-time correct letters count toward WPM", () => {
  const e = battle();
  const p = e.player("a")!;
  for (let i = 0; i < 20; i++) {
    e.input(
      "a",
      { round: 1, seq: p.lastSeq + 1, kind: "insert", char: "z" },
      1001,
    );
    e.input("a", { round: 1, seq: p.lastSeq + 1, kind: "delete" }, 1001);
  }
  assert.equal(wpm(p, 60000), 0);
  assert.equal(p.pace, 0);
  typeWord(e);
  assert.equal(p.accepted, 6);
});
test("only the faster current WPM lands hits, and pace decays", () => {
  const e = battle();
  e.input("a", { round: 1, seq: 1, kind: "insert", char: "s" }, 1001);
  e.input("b", { round: 1, seq: 1, kind: "insert", char: "s" }, 1001);
  e.tick(1051);
  assert.equal(e.player("b")!.hp, 99);
  assert.equal(e.player("a")!.hp, 100);
  e.input("b", { round: 1, seq: 2, kind: "insert", char: "t" }, 1100);
  e.tick(1151);
  assert.equal(e.player("a")!.hp, 99);
  e.tick(6100);
  assert.equal(e.player("a")!.pace, 0);
  assert.equal(e.player("b")!.pace, 0);
});
test("charged EX stays full until a special input consumes it", () => {
  const e = battle();
  e.player("a")!.meter = 39;
  e.input("a", { round: 1, seq: 1, kind: "insert", char: "s" }, 1001);
  assert.equal(e.player("a")!.meter, 40);
  e.input("a", { round: 1, seq: 2, kind: "special" }, 1002);
  e.tick(1051);
  const hit = e.drainEvents().find((e) => e.type === "attack" && e.special)!;
  assert.equal(hit.special, true);
  assert.equal(hit.move, "finisher");
  assert.equal(hit.damage, 6);
  assert.equal(e.player("a")!.meter, 0);
});
test("all six attacks can fire for the four featured fighters", () => {
  for (const fighter of [
    "scythe-warrior",
    "gaban",
    "chainsaw-fighter",
    "spiked-club-fighter",
  ] as const) {
    const e = battle({}, fighter);
    const p = e.player("a")!;
    while (p.accepted < 40) {
      const word = e.state.words[p.wordIndex];
      if (p.buffer === word) {
        e.input("a", { round: 1, seq: p.lastSeq + 1, kind: "advance" }, 1001);
        continue;
      }
      for (const char of word) {
        if (p.accepted === 40) break;
        assert.equal(
          e.input(
            "a",
            { round: 1, seq: p.lastSeq + 1, kind: "insert", char },
            1001,
          ),
          true,
        );
      }
    }
    e.tick(1051); // Resolve regular attacks before EX deliberately clears queued hits.
    e.input("a", { round: 1, seq: p.lastSeq + 1, kind: "special" }, 1052);
    e.tick(1051);
    const moves = new Set(
      e
        .drainEvents()
        .filter((event) => event.type === "attack")
        .map((event) => event.move),
    );
    assert.deepEqual(
      [...moves].sort(),
      ["jab", "thrust", "sweep", "overhead", "launcher", "finisher"].sort(),
      fighter,
    );
  }
});
test("forfeit ends match and disconnected players cannot rematch", () => {
  const e = battle();
  e.connected("b", false);
  e.forfeit("b");
  assert.equal(e.state.phase, "matchEnd");
  assert.equal(e.state.winner, "a");
  assert.equal(
    e.drainEvents().find((event) => event.phase === "matchEnd")?.winnerId,
    "a",
  );
  assert.equal(e.player("a")!.wins, 2);
  const id = e.state.id;
  e.rematch(2000);
  assert.equal(e.state.id, id);
});

test("round vocabulary has hundreds of unique words and a varied opener", () => {
  const openers = new Set<string>();
  for (const seed of [1, 42, 99, 314]) {
    const e = new BattleEngine("practice", "words", {
      seed,
      countdownDuration: 0,
    });
    e.addPlayer("a", "A", "gaban");
    e.addPlayer("b", "B", "scythe-warrior");
    e.ready("a", 1000);
    e.ready("b", 1000);
    const first = [...e.state.words];
    assert.ok(first.length >= 400);
    assert.equal(new Set(first).size, first.length);
    assert.ok(first.every((word) => /^[a-z]+$/.test(word)));
    openers.add(first[0]);
    e.tick(e.state.endsAt + 1);
    e.tick(e.state.nextAt + 1);
    assert.notDeepEqual(e.state.words, first);
    assert.equal(new Set(e.state.words).size, e.state.words.length);
  }
  assert.ok(openers.size > 1);
});

test("finished words wait for Space; Space can also skip an unfinished word", () => {
  const e = battle();
  const p = e.player("a")!;
  for (const char of "strike")
    e.input("a", { round: 1, seq: p.lastSeq + 1, kind: "insert", char }, 1001);
  assert.equal(p.wordIndex, 0);
  assert.equal(p.buffer, "strike");
  const accepted = p.accepted;
  e.input(
    "a",
    { round: 1, seq: p.lastSeq + 1, kind: "insert", char: "x" },
    1001,
  );
  assert.equal(p.buffer, "strike");
  e.input("a", { round: 1, seq: p.lastSeq + 1, kind: "advance" }, 1001);
  assert.equal(p.wordIndex, 1);
  assert.equal(p.words, 1);
  assert.equal(p.buffer, "");
  e.input("a", { round: 1, seq: p.lastSeq + 1, kind: "advance" }, 1001);
  assert.equal(p.wordIndex, 2);
  assert.equal(p.words, 1);
  assert.equal(p.clean, 0);
  assert.equal(p.accepted, accepted);
});
