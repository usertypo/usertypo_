import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { EX_DURATION_MS } from "../shared/ex";
import { getVisualAttackDefinition } from "../shared/attack-cycle";
import { FIGHTER_SCALE, GROUND_Y } from "../shared/fighter-geometry";

test("Gaban's EX uses both supplied transparent actions and finishes within protection", async () => {
  const atlas = JSON.parse(
    await readFile(
      new URL("../public/assets/fighters/frames.json", import.meta.url),
      "utf8",
    ),
  );
  const definition = getVisualAttackDefinition("finisher", "gaban");
  assert.deepEqual(
    definition.steps.filter((step) => step.impact).map((step) => step.pose),
    ["ex-one", "ex-two"],
  );
  assert.equal(definition.steps.at(-1)!.at + 90, EX_DURATION_MS);
  for (const pose of ["ex-one", "ex-two"]) {
    const asset = atlas.gaban.actions[pose];
    const original = await readFile(
      new URL(`../original-assets/fighters/gaban-${pose}.png`, import.meta.url),
    );
    assert.equal(
      createHash("sha256").update(original).digest("hex"),
      asset.sourceSha256,
    );
    const texture = await readFile(
      new URL(`../public${asset.sheet}`, import.meta.url),
    );
    assert.equal(texture.toString("ascii", 12, 16), "VP8L");
    assert.ok(texture[24] & 0x10, `${pose}: transparent glow survives import`);
    const frame = asset.frame;
    const bootY =
      GROUND_Y +
      (frame.contactY - frame.originY * frame.height) *
        FIGHTER_SCALE *
        frame.scale;
    assert.ok(
      Math.abs(bootY - GROUND_Y) < 0.01,
      `${pose}: boot anchor aligns with the arena`,
    );
  }
});
