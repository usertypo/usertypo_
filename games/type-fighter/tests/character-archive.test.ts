import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { FIGHTERS } from "../shared/game";

test("the repository contains all five complete male source collections with exact hashes", async () => {
  const manifest = JSON.parse(await readFile(new URL("../original-assets/fighters/male-characters.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.characters.map((character: { id: string }) => character.id), [...FIGHTERS]);
  for (const character of manifest.characters) {
    const names = character.files.map((file: { sourceName: string }) => file.sourceName);
    for (const name of ["character.png", "action-poses.png", "knockdown.png", "fighting pose.png", "running left.png", "running right.png"])
      assert.ok(names.includes(name), `${character.id}: ${name}`);
    if (character.id === "gaban")
      for (const name of ["EX attack 1.png", "EX attack 2.png"]) assert.ok(names.includes(name));
    for (const file of character.files) {
      const bytes = await readFile(new URL(`../${file.path}`, import.meta.url));
      assert.equal(bytes.length, file.bytes, file.path);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), file.sha256, file.path);
    }
  }
});
