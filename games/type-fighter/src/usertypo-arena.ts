// The fight scene for the usertypo_ site (minigames/src/type-fighter/game.js).
//
// The site runs the game itself (rules, words, rounds, bot, 2-player); this
// module only draws the two fighters with the original Phaser scene. The stage
// image is not drawn here: the site shows it as the page background.
//
// Built with `npm run build:fighter` at the site's root into
// minigames/type-fighter-game/arena.js (Phaser is bundled in).
import Phaser from "phaser";
import {
  ArenaScene,
  arenaBus,
  arenaConfig,
  animateAttack,
  animateLetter,
  animatePhase,
  animateSwing,
  animateExStrike,
  animateExDown,
} from "./Arena";
import { FIGHTERS, type Fighter, type Phase } from "../shared/game";
import type { AttackMove } from "../shared/moves";

export { FIGHTERS };

type Hit = {
  move: AttackMove;
  damage?: number;
  combo?: number;
  word?: string;
  special?: boolean;
  durationMs?: number;
};

export type ArenaOptions = {
  left: Fighter;
  right: Fighter;
  base: string; // URL of the folder holding assets/
  font?: string;
  onReady?: () => void;
  onProgress?: (p: number) => void;
  onAnchors?: (x: [number, number]) => void; // fighters' x, 0-1 of the scene width
  onImpact?: (move: AttackMove, main: boolean, side: number, damage: number, tier: number) => void;
  tempo?: number; // > 1 plays the moves slower
  zoom?: number; // > 1 shows the fighters bigger
  focusY?: number; // the scene y the camera centres on when zoomed
};

let live: { destroy: () => void } | null = null;

export function mountArena(parent: HTMLElement, opts: ArenaOptions) {
  live?.destroy();
  arenaConfig.base = opts.base;
  arenaConfig.stage = false;
  arenaConfig.font = opts.font || "monospace";
  arenaConfig.tempo = opts.tempo || 1;
  arenaConfig.calm = true;
  arenaConfig.zoom = opts.zoom || 1;
  arenaConfig.focusY = opts.focusY ?? 240;
  let fighters: Fighter[] = [opts.left, opts.right];
  let disposed = false;
  const scene = new ArenaScene(
    () => fighters,
    () => {
      if (!disposed) opts.onReady?.();
    },
    (p) => {
      if (!disposed) opts.onProgress?.(p);
    },
  );
  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent,
    width: 960,
    height: 480,
    transparent: true,
    pixelArt: true,
    antialias: false,
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
    scene: [scene],
    audio: { noAudio: true },
    banner: false,
  });
  const onAnchors = (e: Event) =>
    opts.onAnchors?.((e as CustomEvent<[number, number]>).detail);
  const onImpact = (e: Event) => {
    const d = (e as CustomEvent<{ move: AttackMove; main: boolean; side: number; damage: number; tier: number }>).detail;
    opts.onImpact?.(d.move, d.main, d.side, d.damage, d.tier);
  };
  arenaBus.addEventListener("anchors", onAnchors);
  arenaBus.addEventListener("impact", onImpact);
  const fit = () => {
    if (disposed || !game.isBooted) return;
    game.scale.getParentBounds();
    game.scale.refresh();
  };
  const ro = new ResizeObserver(fit);
  ro.observe(parent);

  const api = {
    canvas: () => game.canvas as HTMLCanvasElement | undefined,
    setFighters(left: Fighter, right: Fighter) {
      fighters = [left, right];
      scene.setFighters(fighters);
    },
    /** A correct letter: the fighter swings (side 0 = left, 1 = right). */
    letter(side: number, combo: number) {
      animateLetter(side, combo);
    },
    /** One attack with a random move of the eight; `damage` shows when it connects. */
    swing(side: number, damage: number, tier = 1) {
      animateSwing(side, damage, tier);
    },
    /** The EX: the attacker lunges in; then exDown(rival) once the screen is black. */
    exStrike(side: number) {
      animateExStrike(side);
    },
    exDown(side: number, damage: number, holdMs: number) {
      animateExDown(side, damage, holdMs);
    },
    /** A hit that landed (or the EX special: move "finisher"). */
    hit(side: number, hit: Hit) {
      animateAttack(side, hit);
    },
    phase(phase: Phase, winnerSide: number | null = null) {
      animatePhase(phase, winnerSide);
    },
    reset() {
      arenaBus.dispatchEvent(new Event("reset"));
    },
    destroy() {
      if (disposed) return;
      disposed = true;
      ro.disconnect();
      arenaBus.removeEventListener("anchors", onAnchors);
      arenaBus.removeEventListener("impact", onImpact);
      game.destroy(true);
      if (live === api) live = null;
    },
  };
  live = api;
  return api;
}
