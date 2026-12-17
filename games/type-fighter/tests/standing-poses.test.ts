import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { MALE_FIGHTERS } from "../shared/attack-cycle";
import { FIGHTER_SCALE, GROUND_Y } from "../shared/fighter-geometry";

test("each male default stance retains its supplied artwork and a transparent texture", async () => {
  const atlas = JSON.parse(await readFile(new URL("../public/assets/fighters/frames.json", import.meta.url), "utf8"));
  for (const fighter of MALE_FIGHTERS) {
    const stance = atlas[fighter].stance;
    assert.ok(stance, fighter);
    assert.equal(stance.facesLeft, true, `${fighter}: source direction`);
    const original = await readFile(new URL(`../original-assets/fighters/${fighter}-stance.png`, import.meta.url));
    assert.equal(createHash("sha256").update(original).digest("hex"), stance.sourceSha256);
    const texture = await readFile(new URL(`../public${stance.sheet}`, import.meta.url));
    assert.equal(texture.toString("ascii", 8, 12), "WEBP");
    assert.equal(texture.toString("ascii", 12, 16), "VP8L");
    assert.ok(texture[24] & 0x10, `${fighter}: transparency`);
  }
});

test("new stances preserve arena height and put their boots on the shared floor", async () => {
  const atlas = JSON.parse(await readFile(new URL("../public/assets/fighters/frames.json", import.meta.url), "utf8"));
  for (const fighter of MALE_FIGHTERS) {
    const { frame, sheetWidth, sheetHeight } = atlas[fighter].stance;
    assert.ok(frame.x >= 0 && frame.x + frame.width <= sheetWidth);
    assert.ok(frame.y >= 0 && frame.y + frame.height <= sheetHeight);
    assert.ok(frame.originX > 0 && frame.originX < 1);
    const scale = FIGHTER_SCALE * frame.scale;
    const floor = GROUND_Y + (frame.contactY - frame.originY * frame.height) * scale;
    assert.ok(Math.abs(floor - GROUND_Y) < 0.01, `${fighter}: grounded`);
    assert.ok(Math.abs(frame.contactY * scale - atlas[fighter].frames.idle.contactY * FIGHTER_SCALE) < 0.01, `${fighter}: consistent height`);
  }
});
