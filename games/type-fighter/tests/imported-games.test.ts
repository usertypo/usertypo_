import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, access } from "node:fs/promises";

test("all imported game source and dependencies match the pinned upstream commit exactly", async () => {
  const manifest = JSON.parse(await readFile(new URL("../public/vendor/usertypo/IMPORT.json", import.meta.url), "utf8"));
  assert.equal(manifest.commit, "f4bf86b436689f0bf7968d28b53f2c49f3dcbef7");
  for (const file of manifest.files) {
    const bytes = await readFile(new URL(`../public/${file.local}`, import.meta.url));
    const hash = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    assert.equal(hash, file.gitBlobSha, file.upstream);
  }
});

test("all four requested upstream minigames are imported", async () => {
  const manifest = JSON.parse(await readFile(new URL("../public/vendor/usertypo/IMPORT.json", import.meta.url), "utf8"));
  const games = manifest.files.filter((file: { upstream: string }) => file.upstream.endsWith("/game.js"));
  assert.deepEqual(games.map((file: { upstream: string }) => file.upstream), [
    "minigames/src/tug-of-type/game.js", "minigames/src/type-shooter/game.js",
    "minigames/src/type-bomb/game.js", "minigames/src/tile-type/game.js",
  ]);
});

test("Tile Type includes its original page and songs, and the catalog preview source is retained", async () => {
  const page = await readFile(new URL("../public/vendor/usertypo/pages/minigames/tile-type.html", import.meta.url), "utf8");
  assert.ok(page.includes('id="tt-song-list"'));
  assert.ok(page.includes('id="tt-canvas"'));
  const songs = await readFile(new URL("../public/vendor/usertypo/minigames/src/tile-type/songs.js", import.meta.url), "utf8");
  assert.ok(songs.includes("usertypoTileTypeSongs"));
  const catalog = await readFile(new URL("../public/vendor/usertypo/pages/minigames.html", import.meta.url), "utf8");
  assert.ok(catalog.includes("HOVER_DELAY_MS = 100"));
  assert.ok(catalog.includes("compact: true, fps: 30"));
});

test("the imported source is accompanied by its license, attribution, and source download", async () => {
  const license = await readFile(new URL("../public/vendor/usertypo/LICENSE", import.meta.url), "utf8");
  assert.ok(license.includes("GNU AFFERO GENERAL PUBLIC LICENSE"));
  const notice = await readFile(new URL("../public/vendor/usertypo/NOTICE.md", import.meta.url), "utf8");
  assert.ok(notice.includes("f4bf86b436689f0bf7968d28b53f2c49f3dcbef7"));
  await access(new URL("../public/vendor/usertypo/source.zip", import.meta.url));
});
