import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { FIGHTERS } from "../shared/game";
import { MALE_FIGHTERS, MALE_ATTACK_CYCLE, REGULAR_ATTACK_CYCLE, getVisualAttackDefinition } from "../shared/attack-cycle";
import { MALE_ATTACK_PROFILES, attackMotionX, attackMotionY } from "../shared/male-attacks";
import { GROUND_Y } from "../shared/fighter-geometry";
import { MOVES } from "../shared/moves";

test("male weapon attacks stay grounded apart from controlled hops and Brakka Ironhide's EX", () => {
  for (const fighter of MALE_FIGHTERS) {
    for (const move of [...MALE_ATTACK_CYCLE, "finisher"] as const) {
      const definition = getVisualAttackDefinition(move, fighter);
      for (const step of definition.steps) {
        assert.ok(Math.abs(step.advance) <= 100, `${fighter}/${move} stride`);
        if (fighter === "brakka" && move === "finisher" && step.pose.startsWith("ex-"))
          assert.ok((step.lift ?? 0) <= 24);
        else if (move === "aerial-slam" && step.pose === "special")
          assert.equal(step.lift, 24);
        else {
          assert.equal(step.lift ?? 0, 0, `${fighter}/${move} grounded`);
          assert.notEqual(step.pose, "special", `${fighter}/${move} avoids airborne artwork`);
        }
      }
      const last = definition.steps.at(-1)!;
      assert.equal(last.pose, "idle");
      assert.equal(last.advance, 0);
    }
  }
});

test("male strikes use the weapon-extension pose rather than their running pose", () => {
  for (const fighter of MALE_FIGHTERS) {
    const profile = MALE_ATTACK_PROFILES[fighter]!;
    for (const move of ["jab", "thrust", "dash-strike", "double-strike"] as const) {
      const main = getVisualAttackDefinition(move, fighter).steps.find((step) => step.impact === "main")!;
      assert.equal(main.pose, profile.strike, `${fighter}/${move}`);
    }
  }
});

test("male attacks have visible anticipation and a held contact frame before recovery", () => {
  for (const fighter of MALE_FIGHTERS) {
    for (const move of MALE_ATTACK_CYCLE) {
      const steps = getVisualAttackDefinition(move, fighter).steps;
      const i = steps.findIndex((step) => step.impact === "main");
      assert.ok(steps[i].at >= 90, `${fighter}/${move} anticipation`);
      assert.ok(steps[i + 1].at - steps[i].at - 85 >= 50, `${fighter}/${move} contact hold`);
    }
  }
});

test("male choreography only references available supplied sprite frames", async () => {
  const atlas = JSON.parse(await readFile(new URL("../public/assets/fighters/frames.json", import.meta.url), "utf8"));
  for (const fighter of MALE_FIGHTERS)
    for (const move of [...MALE_ATTACK_CYCLE, "finisher"] as const)
      for (const step of getVisualAttackDefinition(move, fighter).steps)
        assert.ok(atlas[fighter].frames[step.pose] ?? atlas[fighter].actions?.[step.pose], `${fighter}/${move}/${step.pose}`);
});

test("all active fighters use the shared ground plane for attack height", () => {
  for (const fighter of FIGHTERS) {
    assert.equal(attackMotionY(fighter, 383.6), GROUND_Y);
    assert.equal(attackMotionY(fighter, 383.6, 24), GROUND_Y - 24);
  }
});

test("male weapon extensions reach the opponent without bodies crossing", () => {
  for (const fighter of MALE_FIGHTERS) {
    const reach = MALE_ATTACK_PROFILES[fighter]!.reach;
    const left = attackMotionX(fighter, 310, 650, 1, 45, true);
    const right = attackMotionX(fighter, 650, 310, -1, 45, true);
    assert.equal(left + reach, 615, fighter);
    assert.equal(right - reach, 345, fighter);
    assert.ok(left <= 480 && right >= 480);
    assert.equal(attackMotionX(fighter, 310, 650, 1, 0, false), 310);
  }
});
