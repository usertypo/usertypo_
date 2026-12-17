import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  GROUND_Y,
  FIGHTER_SCALE,
  poseBaseline,
} from "../shared/fighter-geometry";
import {
  ATTACK_MOVES,
  MOVES,
  getAttackMove,
  getMoveName,
  getHitReaction,
} from "../shared/moves";
import {
  FIGHTERS,
  BattleEngine,
  fighterName,
  practiceOpponent,
} from "../shared/game";

test("all grounded poses place their visible support on the shared floor", async () => {
  const atlas = JSON.parse(
    await readFile(
      new URL("../public/assets/fighters/frames.json", import.meta.url),
      "utf8",
    ),
  );
  for (const fighter of FIGHTERS) {
    const poses = {
      ...atlas[fighter].frames,
      knockdown: atlas[fighter].knockdown.frame,
    };
    for (const [name, raw] of Object.entries(poses)) {
      const frame = raw as {
        contactY: number;
        height: number;
        originY: number;
        offsetY: number;
        scale?: number;
      };
      assert.ok(
        frame.contactY > 0 && frame.contactY <= frame.height,
        `${fighter}/${name} contact`,
      );
      if (frame.offsetY !== 0) continue; // Explicit aerial poses retain their lift.
      const scale = FIGHTER_SCALE * (frame.scale ?? 1);
      const contactOnScreen =
        poseBaseline(frame.offsetY) +
        (frame.contactY - frame.originY * frame.height) * scale;
      assert.ok(
        Math.abs(contactOnScreen - GROUND_Y) < 0.01,
        `${fighter}/${name} floats at ${contactOnScreen}`,
      );
    }
    assert.equal(atlas[fighter].frames.idle.offsetY, 0);
    assert.equal(atlas[fighter].frames.guard.offsetY, 0);
  }
});

test("every roster fighter is accepted by the engine and available as a practice opponent", () => {
  const opponents = new Set();
  for (const fighter of FIGHTERS) {
    const engine = new BattleEngine("friends");
    assert.equal(engine.addPlayer("a", "Player", fighter).fighter, fighter);
    engine.configure("a", "Player", fighter);
    assert.equal(engine.snapshot().players[0].fighter, fighter);
    assert.notEqual(practiceOpponent(fighter), fighter);
    opponents.add(practiceOpponent(fighter));
    assert.ok(!fighterName(fighter).includes("-"));
  }
  assert.equal(opponents.size, FIGHTERS.length);
});

test("heavy main impacts knock down; finisher echoes cannot cancel recovery", () => {
  for (const move of ["sweep", "launcher", "finisher"] as const)
    assert.equal(getHitReaction(move, true), "knockdown");
  for (const move of ["jab", "thrust", "overhead"] as const)
    assert.equal(getHitReaction(move, true), "guard");
  for (const move of ATTACK_MOVES)
    assert.equal(getHitReaction(move, false), null);
});

test("each fighter has its own transparent knockdown texture with valid sizing", async () => {
  const atlas = JSON.parse(
    await readFile(
      new URL("../public/assets/fighters/frames.json", import.meta.url),
      "utf8",
    ),
  );
  for (const fighter of FIGHTERS) {
    const { sheet, sheetWidth, sheetHeight, frame } = atlas[fighter].knockdown;
    assert.ok(frame.width > 0 && frame.height > 0);
    assert.ok(frame.x + frame.width <= sheetWidth);
    assert.ok(frame.y + frame.height <= sheetHeight);
    assert.ok(frame.scale > 0 && frame.scale < 1);
    assert.ok(frame.originY > 0 && frame.originY <= 1);
    const file = await readFile(new URL(`../public${sheet}`, import.meta.url));
    assert.equal(file.toString("ascii", 8, 12), "WEBP");
    // Lossless WebP retains the alpha channel from the supplied PNG.
    assert.equal(file.toString("ascii", 12, 16), "VP8L");
    assert.ok(file[24] & 0x10, `${fighter} alpha`);
  }
});

test("letter streaks reach every move and charged hits become finishers", () => {
  assert.equal(getAttackMove(1, false), "jab");
  assert.equal(getAttackMove(6, false), "thrust");
  assert.equal(getAttackMove(12, false), "sweep");
  assert.equal(getAttackMove(16, false), "overhead");
  assert.equal(getAttackMove(24, false), "launcher");
  assert.equal(getAttackMove(40, true), "finisher");
});

test("every move has exactly one main impact and returns to a grounded idle", () => {
  for (const move of ATTACK_MOVES) {
    const steps = MOVES[move].steps;
    assert.equal(steps.filter((s) => s.impact === "main").length, 1, move);
    for (let i = 1; i < steps.length; i++)
      assert.ok(steps[i].at > steps[i - 1].at, move);
    const last = steps.at(-1)!;
    assert.equal(last.pose, "idle", move);
    assert.equal(last.advance, 0, move);
    assert.equal(last.lift ?? 0, 0, move);
  }
  assert.equal(
    MOVES.finisher.steps.filter((s) => s.impact === "echo").length,
    1,
  );
});

test("all six original poses are exercised and exist for every roster fighter", async () => {
  const atlas = JSON.parse(
    await readFile(
      new URL("../public/assets/fighters/frames.json", import.meta.url),
      "utf8",
    ),
  );
  const used = new Set(
    ATTACK_MOVES.flatMap((move) => MOVES[move].steps.map((s) => s.pose)),
  );
  assert.deepEqual([...used].sort(), [
    "attack",
    "guard",
    "idle",
    "low",
    "special",
    "windup",
  ]);
  for (const fighter of FIGHTERS) {
    assert.equal(
      new Set(ATTACK_MOVES.map((move) => getMoveName(fighter, move))).size,
      6,
    );
    for (const pose of used) {
      const rect = atlas[fighter].frames[pose];
      assert.ok(rect, `${fighter}/${pose}`);
      assert.ok(
        rect.x >= 0 &&
          rect.y >= 0 &&
          rect.x + rect.width <= atlas[fighter].sheetWidth &&
          rect.y + rect.height <= atlas[fighter].sheetHeight,
        `${fighter}/${pose} bounds`,
      );
      assert.ok(
        Number.isFinite(rect.offsetY),
        `${fighter}/${pose} feet offset`,
      );
    }
    for (const sheet of [atlas[fighter].sheet, atlas[fighter].portrait])
      assert.equal(
        (
          await readFile(new URL(`../public${sheet}`, import.meta.url))
        ).toString("ascii", 8, 12),
        "WEBP",
      );
  }
});
