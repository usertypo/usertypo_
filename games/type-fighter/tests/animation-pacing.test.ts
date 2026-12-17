import test from "node:test";
import assert from "node:assert/strict";
import { MALE_FIGHTERS, MALE_ATTACK_CYCLE, REGULAR_ATTACK_CYCLE, getVisualAttackDefinition } from "../shared/attack-cycle";
import { comboWindow, stepMotionDuration, freshPendingInput, CONTACT_HOLD_MS, PENDING_INPUT_MAX_AGE_MS } from "../shared/animation-pacing";

test("male attacks can chain before idle recovery without cutting any contact frame", () => {
  for (const fighter of MALE_FIGHTERS) {
    for (const move of MALE_ATTACK_CYCLE) {
      const definition = getVisualAttackDefinition(move, fighter);
      const ready = comboWindow(definition, true);
      assert.ok(ready < definition.steps.at(-1)!.at + 90, `${fighter}/${move} reduces recovery wait`);
      definition.steps.forEach((step, index) => {
        if (step.impact)
          assert.ok(ready >= step.at + stepMotionDuration(definition, index, true) + CONTACT_HOLD_MS);
      });
    }
  }
});

test("multi-hit actions keep the second swing before the combo window opens", () => {
  const definition = getVisualAttackDefinition("double-strike", "brakka");
  const echo = definition.steps.findIndex((step) => step.impact === "echo");
  assert.ok(comboWindow(definition, true) >= definition.steps[echo].at + stepMotionDuration(definition, echo, true) + CONTACT_HOLD_MS);
});

test("pending inputs expire instead of replaying long after typing stops", () => {
  assert.equal(freshPendingInput(1000, 1000), true);
  assert.equal(freshPendingInput(1000 + PENDING_INPUT_MAX_AGE_MS, 1000), true);
  assert.equal(freshPendingInput(1001 + PENDING_INPUT_MAX_AGE_MS, 1000), false);
  assert.equal(freshPendingInput(999, 1000), false);
});

test("base move timings retain their generic duration behavior", () => {
  for (const move of REGULAR_ATTACK_CYCLE) {
    const definition = getVisualAttackDefinition(move);
    definition.steps.forEach((step, index) => {
      const original = step.pose === "idle" ? 90 : Math.min(85, (definition.steps[index + 1]?.at ?? step.at + 90) - step.at);
      assert.equal(stepMotionDuration(definition, index, false), original);
    });
  }
});
