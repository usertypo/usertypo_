// Builds the fight scene for the usertypo_ site: `npm run build:fighter` at the
// site's root. Output goes to minigames/type-fighter-game/ and is committed (the
// site has no build step for it): arena.js (the scene, Phaser bundled in) and
// the art in assets/. The site's minigames/src/type-fighter/game.js imports
// /minigames/type-fighter-game/arena.js?v=N (bump N in that file after a build).
import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
export default defineConfig({
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: here("../../minigames/type-fighter-game"),
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      input: here("src/usertypo-arena.ts"),
      preserveEntrySignatures: "exports-only",
      output: { entryFileNames: "arena.js", inlineDynamicImports: true },
    },
  },
});
