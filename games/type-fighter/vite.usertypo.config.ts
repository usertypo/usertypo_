// Builds the game for the usertypo_ site: `npm run build:fighter` at the site's
// root. Output goes to minigames/type-fighter-game/ and is committed (the site has
// no build step for it), served at /minigames/type-fighter-game/usertypo.html.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
export default defineConfig({
  plugins: [react()],
  base: "/minigames/type-fighter-game/",
  build: {
    outDir: here("../../minigames/type-fighter-game"),
    emptyOutDir: true,
    chunkSizeWarningLimit: 1600,
    rollupOptions: {
      input: here("usertypo.html"),
      output: { manualChunks: { phaser: ["phaser"] } },
    },
  },
});
