import test from "node:test";
import assert from "node:assert/strict";
import {
  AttackCycle, REGULAR_ATTACK_CYCLE, MALE_ATTACK_CYCLE, MALE_FIGHTERS,
  EXTRA_ATTACKS, getVisualAttackDefinition,
} from "../shared/attack-cycle";
import { FIGHTERS } from "../shared/game";
import { MOVES } from "../shared/moves";

test("default fighter cycles through all eight regular actions and repeats", () => {
  const cycle = new AttackCycle();
  assert.deepEqual(
    Array.from({ length: 16 }, () => cycle.next()),
    [...MALE_ATTACK_CYCLE, ...MALE_ATTACK_CYCLE],
  );
  assert.equal(new Set(REGULAR_ATTACK_CYCLE).size, 5);
});

test("fighters advance independently and reset at the start of a round", () => {
  const player = new AttackCycle();
  const bot = new AttackCycle();
  assert.equal(player.next(), "jab");
  assert.equal(player.next(), "thrust");
  assert.equal(bot.next(), "jab");
  assert.equal(player.next(), "sweep");
  player.reset();
  assert.equal(player.next(), "jab");
  assert.equal(bot.next(), "thrust");
});

test("the cycle has distinct motion sequences and uses every offensive sheet pose", () => {
  const motions = REGULAR_ATTACK_CYCLE.map((move) => JSON.stringify(MOVES[move].steps));
  assert.equal(new Set(motions).size, 5);
  const poses = new Set(REGULAR_ATTACK_CYCLE.flatMap((move) => MOVES[move].steps.map((step) => step.pose)));
  for (const pose of ["attack", "windup", "low", "special"])
    assert.ok(poses.has(pose as "attack" | "windup" | "low" | "special"));
  assert.ok(!REGULAR_ATTACK_CYCLE.some((move: string) => move === "finisher"));
});

test("only male fighters receive the three extra actions, in order", () => {
  for (const fighter of FIGHTERS) {
    const sequence = MALE_FIGHTERS.includes(fighter) ? MALE_ATTACK_CYCLE : REGULAR_ATTACK_CYCLE;
    const cycle = new AttackCycle(fighter);
    assert.deepEqual(Array.from({ length: sequence.length * 2 }, () => cycle.next()), [...sequence, ...sequence], fighter);
  }
});

test("extra actions have distinct choreography and return to a grounded stance", () => {
  assert.equal(new Set(Object.values(EXTRA_ATTACKS).map((move) => JSON.stringify(move.steps))).size, 3);
  for (const move of MALE_ATTACK_CYCLE) {
    const definition = getVisualAttackDefinition(move);
    const last = definition.steps.at(-1)!;
    assert.equal(last.pose, "idle", move);
    assert.equal(last.advance, 0, move);
    assert.equal(last.lift ?? 0, 0, move);
    assert.equal(definition.steps.filter((step) => step.impact === "main").length, 1, move);
    for (let i = 1; i < definition.steps.length; i++)
      assert.ok(definition.steps[i].at > definition.steps[i - 1].at, move);
  }
});

test("switching fighters resets the cycle and selects the correct action set", () => {
  const cycle = new AttackCycle("gaban");
  for (let i = 0; i < 6; i++) cycle.next();
  cycle.reset("kurapika");
  assert.deepEqual(Array.from({ length: 8 }, () => cycle.next()), MALE_ATTACK_CYCLE);
  cycle.reset("gaban");
  assert.deepEqual(Array.from({ length: 8 }, () => cycle.next()), MALE_ATTACK_CYCLE);
});
