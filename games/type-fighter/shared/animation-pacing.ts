import type { MoveDefinition } from "./moves";

export const CONTACT_HOLD_MS = 60;
export const PENDING_INPUT_MAX_AGE_MS = 180;

export function stepMotionDuration(definition: MoveDefinition, index: number, male: boolean) {
  const step = definition.steps[index];
  if (step.pose === "idle") return 90;
  const gap = (definition.steps[index + 1]?.at ?? step.at + 90) - step.at;
  return male && step.impact
    ? Math.min(105, gap - CONTACT_HOLD_MS)
    : Math.min(85, gap);
}

export function comboWindow(definition: MoveDefinition, male: boolean) {
  let ready = 0;
  definition.steps.forEach((step, index) => {
    if (step.impact)
      ready = Math.max(ready, step.at + stepMotionDuration(definition, index, male) + CONTACT_HOLD_MS);
  });
  return ready || definition.steps.at(-1)!.at + 90;
}

export function freshPendingInput(now: number, receivedAt: number) {
  return now >= receivedAt && now - receivedAt <= PENDING_INPUT_MAX_AGE_MS;
}
