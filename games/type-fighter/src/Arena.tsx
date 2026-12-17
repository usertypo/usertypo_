import { useEffect, useRef, useState, type ReactNode } from "react";
import Phaser from "phaser";
import { STAGE } from "../shared/stage";
import { EX_DURATION_MS } from "../shared/ex";
import {
  AttackCycle,
  getVisualAttackDefinition,
  MALE_ATTACK_CYCLE,
  REGULAR_ATTACK_CYCLE,
  type VisualAttackMove,
} from "../shared/attack-cycle";
import {
  MALE_ATTACK_PROFILES,
  attackMotionX,
  attackMotionY,
} from "../shared/male-attacks";
import {
  comboWindow,
  freshPendingInput,
  stepMotionDuration,
} from "../shared/animation-pacing";
import {
  FIGHTERS,
  type Fighter,
  type GameEvent,
  type Phase,
} from "../shared/game";
import {
  ATTACK_MOVES,
  FIGHTER_STYLES,
  MOVES,
  getAttackMove,
  getMoveName,
  getHitReaction,
  type AttackMove,
} from "../shared/moves";
import {
  GROUND_Y,
  FIGHTER_SCALE,
  poseBaseline,
} from "../shared/fighter-geometry";
type AttackVisual = Pick<
  GameEvent,
  "move" | "word" | "special" | "damage" | "combo" | "durationMs"
> & { tier?: number };
// usertypo_: attack sizes 1-3 (how far ahead in the word) pick from these moves;
// each fighter has its own set (the quick ones combo, the heavy ones slam).
const TIER_MOVES: Record<number, readonly VisualAttackMove[]> = {
  1: ["jab", "double-strike", "thrust"],
  2: ["dash-strike", "sweep", "overhead"],
  3: ["launcher", "aerial-slam", "overhead"],
};
const FIGHTER_TIER_MOVES: Partial<Record<Fighter, Record<number, readonly VisualAttackMove[]>>> = {
  kael: { 1: ["jab", "double-strike", "thrust"], 2: ["dash-strike", "sweep", "double-strike"], 3: ["launcher", "aerial-slam"] },
  mira: { 1: ["thrust", "jab"], 2: ["dash-strike", "thrust", "sweep"], 3: ["launcher", "dash-strike", "aerial-slam"] },
  brakka: { 1: ["jab", "overhead"], 2: ["overhead", "sweep"], 3: ["aerial-slam", "overhead", "launcher"] },
  vex: { 1: ["double-strike", "jab"], 2: ["dash-strike", "double-strike"], 3: ["aerial-slam", "dash-strike", "launcher"] },
  sora: { 1: ["jab", "thrust", "sweep"], 2: ["sweep", "overhead", "dash-strike"], 3: ["launcher", "aerial-slam"] },
};
const TIER_PUSH = [0, 14, 26, 44];
type AttackRequest = {
  side: number;
  event?: AttackVisual;
  predicted: boolean;
  preview: boolean;
};
type Frame = {
  x: number;
  y: number;
  width: number;
  height: number;
  originX: number;
  originY: number;
  offsetY: number;
  scale?: number;
};
type Atlas = Record<
  Fighter,
  {
    sheet: string;
    frames: Record<string, Frame>;
    knockdown: { sheet: string; frame: Frame };
    stance?: { sheet: string; frame: Frame; facesLeft: boolean };
    actions?: Record<
      string,
      { sheet: string; frame: Frame; facesLeft: boolean }
    >;
  }
>;
export const arenaBus = new EventTarget();
export function animateAttack(
  side: number,
  event?: AttackVisual,
  predicted = false,
  preview = false,
) {
  arenaBus.dispatchEvent(
    new CustomEvent("attack", { detail: { side, event, predicted, preview } }),
  );
}
export function animateLetter(side: number, combo: number) {
  arenaBus.dispatchEvent(
    new CustomEvent("letter", { detail: { side, combo } }),
  );
}

export function animatePhase(phase: Phase, winnerSide: number | null = null) {
  arenaBus.dispatchEvent(
    new CustomEvent("phase", { detail: { phase, winnerSide } }),
  );
}
export function previewAllMoves() {
  arenaBus.dispatchEvent(new Event("showcase"));
}
export function previewKnockdown() {
  arenaBus.dispatchEvent(new Event("knockdown-preview"));
}

// usertypo_: the site sets where the art is, its font, and whether the stage
// image is drawn here (on the site it is a page background instead).
// tempo > 1 plays the moves slower; calm shows every hit's damage and name
// (the site sends one swing per word instead of one per letter).
// zoom > 1 shows the fighters bigger, the camera centred on (480, focusY).
export const arenaConfig = { base: "", stage: true, font: "monospace", tempo: 1, calm: false, zoom: 1, focusY: 240 };
/** One attack with a random move; its damage lands when the weapon connects. */
export function animateSwing(side: number, damage: number, tier = 1) {
  arenaBus.dispatchEvent(new CustomEvent("swing", { detail: { side, damage, tier } }));
}
/** The EX: the attacker lunges in (the site blacks the screen out after this). */
export function animateExStrike(side: number) {
  arenaBus.dispatchEvent(new CustomEvent("ex-strike", { detail: { side } }));
}
/** The EX lands: the rival lies on the ground for holdMs, then gets up. */
export function animateExDown(side: number, damage: number, holdMs: number) {
  arenaBus.dispatchEvent(new CustomEvent("ex-down", { detail: { side, damage, holdMs } }));
}
export class ArenaScene extends Phaser.Scene {
  fighters: Fighter[];
  actors: Phaser.GameObjects.Image[] = [];
  atlas!: Atlas;
  bases = [310, 650];
  busy = [false, false];
  poses = ["idle", "idle"];
  unsubscribers: (() => void)[] = [];
  private motionTokens = [0, 0];
  private timers: Phaser.Time.TimerEvent[][] = [[], []];
  private motionEnds = [0, 0];
  private shadows: Phaser.GameObjects.Ellipse[] = [];
  private phaseVersion = 0;
  private finished = false;
  private motionKinds = ["idle", "idle"];
  private pendingLetters: (number | null)[] = [null, null];
  private pendingLetterTimes = [0, 0];
  private chainReadyAt = [0, 0];
  private pendingAttacks: AttackRequest[][] = [[], []];
  private attackCycles = [new AttackCycle(), new AttackCycle()];
  private pendingImpacts: (AttackVisual | null)[] = [null, null];
  private pendingSwings = [0, 0];
  private pendingTiers = [0, 0];
  private lastSwing = ["", ""];
  private contactActive = [false, false];
  private exSide: number | null = null;
  private exEndsAt = 0;
  constructor(
    private readSelection: () => Fighter[],
    private onLoaded: () => void,
    private onProgress: (progress: number) => void,
  ) {
    super("arena");
    this.fighters = readSelection();
  }
  preload() {
    this.load.on("progress", this.onProgress);
    if (arenaConfig.base) this.load.setPath(arenaConfig.base);
    if (arenaConfig.stage) this.load.image(STAGE.texture, STAGE.image);
    this.load.json("atlas", "assets/fighters/frames.json");
    FIGHTERS.forEach((f) => {
      this.load.image(f, `assets/fighters/${f}-poses.webp`);
      this.load.image(`${f}-knockdown`, `assets/fighters/${f}-knockdown.webp`);
    });
  }
  create() {
    if (arenaConfig.zoom !== 1)
      this.cameras.main.setZoom(arenaConfig.zoom).centerOn(480, arenaConfig.focusY);
    // Read the latest choices after asynchronous texture loading completes.
    this.fighters = this.readSelection();
    this.atlas = this.cache.json.get("atlas") as Atlas;
    for (const f of FIGHTERS) {
      for (const [name, frame] of Object.entries(this.atlas[f].frames))
        this.textures
          .get(f)
          .add(name, 0, frame.x, frame.y, frame.width, frame.height);
      const frame = this.atlas[f].knockdown.frame;
      this.textures
        .get(`${f}-knockdown`)
        .add("knockdown", 0, frame.x, frame.y, frame.width, frame.height);
      const stance = this.atlas[f].stance?.frame;
      if (stance)
        this.textures
          .get(`${f}-stance`)
          .add("stance", 0, stance.x, stance.y, stance.width, stance.height);
      for (const [name, action] of Object.entries(
        this.atlas[f].actions ?? {},
      )) {
        const frame = action.frame;
        this.textures
          .get(`${f}-${name}`)
          .add(name, 0, frame.x, frame.y, frame.width, frame.height);
      }
    }
    if (arenaConfig.stage) this.drawStage();
    this.shadows = this.bases.map((x) =>
      this.add.ellipse(x, GROUND_Y, 155, 16, 0x090913, 0.65),
    );
    this.actors = this.fighters.map((f, i) =>
      this.add
        .image(this.bases[i], GROUND_Y, f, "idle")
        .setOrigin(
          this.atlas[f].frames.idle.originX,
          this.atlas[f].frames.idle.originY,
        )
        .setScale(FIGHTER_SCALE)
        .setFlipX(i === 1),
    );
    this.actors.forEach((_, side) => this.pose(side, "idle"));
    const onAttack = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail.preview) this.phaseVersion++;
      const move = detail.event?.move as AttackMove | undefined;
      if (this.exSide !== null && move !== "finisher") return;
      // Letters drive the ordered animation cycle. Confirmed hits only resolve
      // impact/reactions, so streak milestones cannot replay or skip a pose.
      if (!detail.preview && !detail.predicted && move && move !== "finisher") {
        if (MALE_ATTACK_PROFILES[this.fighters[detail.side]]) {
          if (this.contactActive[detail.side])
            this.impact(detail.side, move, detail.event, true, false);
          else {
            const previous = this.pendingImpacts[detail.side];
            this.pendingImpacts[detail.side] = {
              ...detail.event,
              damage: (previous?.damage ?? 0) + (detail.event?.damage ?? 0),
            };
          }
        } else this.impact(detail.side, move, detail.event, true, false);
      } else this.attack(detail);
    };
    const onSwing = (e: Event) => {
      const { side, damage, tier } = (e as CustomEvent<{ side: number; damage: number; tier: number }>).detail;
      this.swing(side, damage, tier);
    };
    const onExStrike = (e: Event) =>
      this.exStrike((e as CustomEvent<{ side: number }>).detail.side);
    const onExDown = (e: Event) => {
      const d = (e as CustomEvent<{ side: number; damage: number; holdMs: number }>).detail;
      this.exDown(d.side, d.damage, d.holdMs);
    };
    const onLetter = (e: Event) => {
      const { side, combo } = (
        e as CustomEvent<{ side: number; combo: number }>
      ).detail;
      this.letterMotion(side, combo);
    };
    const onShowcase = () => {
      this.resetActors();
      const version = this.phaseVersion;
      ATTACK_MOVES.forEach((move, i) =>
        this.time.delayedCall(i * 1300, () => {
          if (version === this.phaseVersion)
            this.attack({
              side: 0,
              event: { move },
              predicted: false,
              preview: true,
            });
        }),
      );
      this.time.delayedCall(ATTACK_MOVES.length * 1300, () => {
        if (version === this.phaseVersion) this.showKnockdown();
      });
    };
    const onKnockdown = () => {
      this.resetActors();
      this.showKnockdown();
    };
    const onReset = () => this.resetActors();
    const onPhase = (e: Event) => {
      const { phase, winnerSide } = (
        e as CustomEvent<{ phase: Phase; winnerSide: number | null }>
      ).detail;
      if (
        phase === "waiting" ||
        phase === "countdown" ||
        phase === "fighting"
      ) {
        this.resetActors();
      } else {
        const version = this.phaseVersion;
        const wait = Math.min(
          1000,
          Math.max(150, ...this.motionEnds.map((t) => t - this.time.now + 40)),
        );
        this.time.delayedCall(wait, () => {
          if (version === this.phaseVersion) this.finishPose(winnerSide);
        });
      }
    };
    for (const [type, listener] of [
      ["attack", onAttack],
      ["letter", onLetter],
      ["swing", onSwing],
      ["ex-strike", onExStrike],
      ["ex-down", onExDown],
      ["reset", onReset],
      ["phase", onPhase],
      ["showcase", onShowcase],
      ["knockdown-preview", onKnockdown],
    ] as const) {
      arenaBus.addEventListener(type, listener);
      this.unsubscribers.push(() =>
        arenaBus.removeEventListener(type, listener),
      );
    }
    const cleanup = () => {
      this.unsubscribers.forEach((f) => f());
      this.unsubscribers = [];
      this.timers.flat().forEach((t) => t.remove());
      this.actors = [];
    };
    this.events.once("shutdown", cleanup);
    this.events.once("destroy", cleanup);
    this.resetActors();
    this.onLoaded();
  }
  setFighters(next: Fighter[]) {
    if (!next.some((fighter, side) => fighter !== this.fighters[side])) return;
    this.fighters = [...next];
    if (this.actors.length) this.resetActors();
  }
  drawStage() {
    // Cover the 2:1 arena without stretching the supplied 16:9 image. Bottom
    // alignment preserves its stone fighting platform under the shared floor.
    const background = this.add
      .image(480, 480, STAGE.texture)
      .setOrigin(0.5, 1);
    background.setScale(
      Math.max(960 / background.width, 480 / background.height),
    );
    // Give health bars contrast while leaving the courtyard artwork unobscured.
    const shade = this.add.graphics();
    shade.fillGradientStyle(
      0x080815,
      0x080815,
      0x080815,
      0x080815,
      0.6,
      0.6,
      0,
      0,
    );
    shade.fillRect(0, 0, 960, 125);
    this.add.text(19, 451, STAGE.name.toUpperCase(), {
      fontFamily: arenaConfig.font,
      fontSize: "12px",
      color: "#fff2db",
      stroke: "#251b28",
      strokeThickness: 3,
      letterSpacing: 2,
    });
  }
  pose(side: number, name: string) {
    const a = this.actors[side];
    if (!a?.scene) return;
    const f = this.fighters[side],
      stance = name === "idle" ? this.atlas[f].stance : undefined,
      action = this.atlas[f].actions?.[name],
      frame = action
        ? action.frame
        : stance
          ? stance.frame
          : name === "knockdown"
            ? this.atlas[f].knockdown.frame
            : this.atlas[f].frames[name];
    a.setTexture(
      action
        ? `${f}-${name}`
        : stance
          ? `${f}-stance`
          : name === "knockdown"
            ? `${f}-knockdown`
            : f,
      stance ? "stance" : name,
    )
      .setOrigin(frame.originX, frame.originY)
      .setScale(FIGHTER_SCALE * (frame.scale ?? 1))
      .setFlipX((action ?? stance)?.facesLeft ? side === 0 : side === 1)
      .setRotation(0);
    this.poses[side] = name;
  }
  private cancelMotion(side: number) {
    this.motionTokens[side]++;
    this.contactActive[side] = false;
    this.timers[side].forEach((t) => t.remove());
    this.timers[side] = [];
    const actor = this.actors[side];
    if (actor?.scene) this.tweens.killTweensOf(actor);
    return this.motionTokens[side];
  }
  private later(side: number, delay: number, token: number, fn: () => void) {
    const timer = this.time.delayedCall(delay, () => {
      this.timers[side] = this.timers[side].filter(
        (pending) => pending !== timer,
      );
      if (this.actors[side]?.scene && token === this.motionTokens[side]) fn();
    });
    this.timers[side].push(timer);
  }
  private recoverMotion(side: number) {
    this.cancelMotion(side);
    this.pose(side, "idle");
    this.actors[side]
      .setPosition(this.bases[side], GROUND_Y)
      .setAlpha(1)
      .clearTint();
    this.busy[side] = false;
    this.motionKinds[side] = "idle";
    this.motionEnds[side] = 0;
    this.continueMotion(side);
  }
  private resetActors() {
    this.phaseVersion++;
    this.finished = false;
    this.exSide = null;
    this.exEndsAt = 0;
    this.actors.forEach((actor, i) => {
      this.cancelMotion(i);
      actor
        .setPosition(this.bases[i], GROUND_Y)
        .setScale(FIGHTER_SCALE)
        .setRotation(0)
        .setAlpha(1)
        .clearTint();
      this.pose(i, "idle");
      this.busy[i] = false;
      this.motionKinds[i] = "idle";
      this.motionEnds[i] = 0;
      this.pendingLetters[i] = null;
      this.pendingLetterTimes[i] = 0;
      this.chainReadyAt[i] = 0;
      this.pendingAttacks[i] = [];
      this.attackCycles[i].reset(this.fighters[i]);
      this.pendingImpacts[i] = null;
      this.pendingSwings[i] = 0;
      this.pendingTiers[i] = 0;
      this.lastSwing[i] = "";
      this.contactActive[i] = false;
    });
  }
  private baseline(side: number, pose: string) {
    const atlas = this.atlas[this.fighters[side]];
    return poseBaseline(
      (
        atlas.actions?.[pose]?.frame ??
        (pose === "knockdown" ? atlas.knockdown.frame : atlas.frames[pose])
      ).offsetY,
    );
  }
  private showKnockdown() {
    arenaBus.dispatchEvent(
      new CustomEvent("move-started", {
        detail: { side: 0, move: "knockdown", preview: true },
      }),
    );
    this.knockdown(0, -1);
  }
  private swing(side: number, damage: number, tier = 1) {
    if (this.finished || !this.actors[side]?.scene) return;
    // A swing still recovering can be cut short (as the original chains letters).
    const chain =
      this.busy[side] &&
      this.motionKinds[side] === "letter" &&
      !this.contactActive[side] &&
      !this.pendingImpacts[side] &&
      this.time.now >= this.chainReadyAt[side];
    if ((this.busy[side] && !chain) || this.exSide !== null) {
      this.pendingSwings[side] += damage;
      this.pendingTiers[side] = Math.max(this.pendingTiers[side], tier);
      return;
    }
    const fighter = this.fighters[side];
    const moves: readonly VisualAttackMove[] = FIGHTER_TIER_MOVES[fighter]?.[tier] ?? TIER_MOVES[tier]
      ?? (MALE_ATTACK_PROFILES[fighter] ? MALE_ATTACK_CYCLE : REGULAR_ATTACK_CYCLE);
    const choices = moves.filter((m) => m !== this.lastSwing[side]);
    const move = choices[Math.floor(Math.random() * choices.length)];
    this.lastSwing[side] = move;
    const definition = getVisualAttackDefinition(move, fighter);
    this.pendingImpacts[side] = { move: definition.effectMove, damage, tier };
    this.busy[side] = false;
    this.letterMotion(side, 0, move);
  }
  private exStrike(side: number) {
    const actor = this.actors[side];
    if (!actor?.scene || this.finished) return;
    const token = this.cancelMotion(side);
    this.cancelMotion(1 - side);
    const dir = side === 0 ? 1 : -1;
    const strikePose = MALE_ATTACK_PROFILES[this.fighters[side]]?.strike ?? "attack";
    this.busy[side] = true;
    this.motionKinds[side] = "attack";
    // The stale-motion check in update() must not stand it back up mid-lunge.
    this.motionEnds[side] = this.time.now + 900;
    this.pose(side, "windup");
    this.tweens.add({ targets: actor, x: this.bases[side] - dir * 18, duration: 110 });
    this.later(side, 130, token, () => {
      this.pose(side, strikePose);
      this.tweens.add({
        targets: actor,
        x: attackMotionX(this.fighters[side], this.bases[side], this.actors[1 - side].x, dir, 120, true),
        duration: 120,
        ease: "Quad.easeOut",
      });
      this.maleWeaponTrail(side, "finisher", strikePose);
    });
  }
  private exDown(side: number, damage: number, holdMs: number) {
    const target = this.actors[side], attacker = this.actors[1 - side];
    if (!target?.scene || !attacker?.scene) return;
    const a = 1 - side, dir = a === 0 ? 1 : -1;
    const tt = this.cancelMotion(side), at = this.cancelMotion(a);
    this.pendingImpacts[a] = null;
    this.pendingSwings = [0, 0];
    this.busy = [true, true];
    this.motionKinds[side] = "knockdown";
    this.motionKinds[a] = "attack";
    // Their real ends, so update()'s stale-motion check leaves the rival on the ground.
    this.motionEnds[side] = this.time.now + holdMs + 260;
    this.motionEnds[a] = this.time.now + 640;
    // The attacker stands over the rival, who lies on the ground.
    this.pose(a, "guard");
    attacker.setPosition(this.bases[a] + dir * 40, GROUND_Y).setAlpha(1).clearTint();
    this.pose(side, "knockdown");
    target.setPosition(this.bases[side] + dir * 46, this.baseline(side, "knockdown")).setAlpha(1).clearTint();
    const label = this.add
      .text(target.x, GROUND_Y - 150, `−${damage}`, {
        fontFamily: arenaConfig.font,
        fontSize: "42px",
        fontStyle: "bold",
        color: FIGHTER_STYLES[this.fighters[a]].hex,
        stroke: "#16121e",
        strokeThickness: 6,
      })
      .setOrigin(0.5)
      .setDepth(4);
    this.tweens.add({ targets: label, y: GROUND_Y - 210, alpha: 0, delay: 500, duration: 700, onComplete: () => label.destroy() });
    this.later(a, 380, at, () => {
      this.pose(a, "idle");
      this.tweens.add({ targets: attacker, x: this.bases[a], duration: 220 });
      this.later(a, 230, at, () => {
        this.busy[a] = false;
        this.motionKinds[a] = "idle";
      });
    });
    this.later(side, holdMs, tt, () => {
      this.pose(side, "low");
      target.setY(this.baseline(side, "low"));
      this.tweens.add({ targets: target, x: this.bases[side], duration: 200 });
      this.later(side, 220, tt, () => {
        this.pose(side, "idle");
        target.setPosition(this.bases[side], GROUND_Y);
        this.busy[side] = false;
        this.motionKinds[side] = "idle";
      });
    });
  }
  private continueMotion(side: number) {
    if (this.finished || this.exSide !== null) return;
    if (this.pendingSwings[side] > 0) {
      const damage = this.pendingSwings[side];
      const tier = this.pendingTiers[side] || 1;
      this.pendingSwings[side] = 0;
      this.pendingTiers[side] = 0;
      this.swing(side, damage, tier);
      return;
    }
    const attack = this.pendingAttacks[side].shift();
    if (attack) {
      this.attack(attack);
      return;
    }
    const combo = this.pendingLetters[side];
    this.pendingLetters[side] = null;
    if (
      combo !== null &&
      freshPendingInput(this.time.now, this.pendingLetterTimes[side])
    )
      this.letterMotion(side, combo);
  }
  private letterMotion(side: number, combo: number, forced?: VisualAttackMove) {
    const T = arenaConfig.tempo;
    const actor = this.actors[side];
    if (!actor?.scene || this.finished || this.exSide !== null) return;
    const fighter = this.fighters[side];
    const style = FIGHTER_STYLES[fighter];
    const dir = side === 0 ? 1 : -1;
    if (MALE_ATTACK_PROFILES[fighter] && !forced) {
      // Immediate, subtle input acknowledgement; this is not a damage effect.
      const pulse = this.add.graphics().setDepth(2);
      pulse.lineStyle(1, style.color, 0.45);
      pulse.strokeCircle(actor.x + dir * 25, GROUND_Y - 110, 5);
      this.tweens.add({
        targets: pulse,
        alpha: 0,
        duration: 80,
        onComplete: () => pulse.destroy(),
      });
    }
    if (!MALE_ATTACK_PROFILES[fighter] && !forced) {
      const x = actor.x + dir * 64;
      const y = 290 + (combo % 3) * 12;
      const spark = this.add.graphics().setDepth(3);
      spark.lineStyle(3, style.color, 0.8);
      spark.lineBetween(x - dir * 17, y + 15, x + dir * 17, y - 15);
      this.tweens.add({
        targets: spark,
        alpha: 0,
        duration: 145,
        onComplete: () => spark.destroy(),
      });
    }
    // Keep the full silhouette readable even when several letters arrive at once.
    // Coalesce excess letters so animations never build a long delayed backlog.
    if (this.busy[side] && !forced) {
      this.pendingLetters[side] = combo;
      this.pendingLetterTimes[side] = this.time.now;
      if (
        this.motionKinds[side] !== "letter" ||
        this.time.now < this.chainReadyAt[side]
      )
        return;
      // Recovery is cancellable, but wind-up, contact and multi-hit swings are not.
      this.busy[side] = false;
      this.pendingLetters[side] = null;
      if (this.pendingAttacks[side].length) {
        this.pendingLetters[side] = combo;
        this.continueMotion(side);
        return;
      }
    }
    // Advance only when a motion actually starts, not for coalesced letters.
    const token = this.cancelMotion(side);
    const move = forced ?? this.attackCycles[side].next();
    const definition = getVisualAttackDefinition(move, fighter);
    const effectMove = definition.effectMove;
    this.busy[side] = true;
    this.motionKinds[side] = "letter";
    this.contactActive[side] = false;
    this.motionEnds[side] = this.time.now + (definition.steps.at(-1)!.at + 90) * T;
    const window = comboWindow(definition, !!MALE_ATTACK_PROFILES[fighter]) * T;
    this.chainReadyAt[side] = this.time.now + window;
    actor.setAlpha(1).setRotation(0).clearTint();
    arenaBus.dispatchEvent(
      new CustomEvent("move-started", {
        detail: { side, move, preview: false },
      }),
    );
    for (const [i, step] of definition.steps.entries()) {
      const apply = () => {
        this.pose(side, step.pose);
        if (!step.impact) this.contactActive[side] = false;
        const y = attackMotionY(
          fighter,
          this.baseline(side, step.pose),
          step.lift,
        );
        if (
          MALE_ATTACK_PROFILES[fighter] &&
          !step.lift &&
          Math.abs(actor.y - GROUND_Y) < 1
        )
          actor.setY(y);
        const duration =
          stepMotionDuration(definition, i, !!MALE_ATTACK_PROFILES[fighter]) * T;
        this.tweens.add({
          targets: actor,
          x: attackMotionX(
            fighter,
            this.bases[side],
            this.actors[1 - side].x,
            dir,
            step.advance,
            !!step.impact,
          ),
          y,
          duration,
          ease: step.lift ? "Sine.easeOut" : "Quad.easeOut",
        });
        if (step.impact) {
          this.later(side, duration, token, () => {
            this.contactActive[side] = true;
            if (MALE_ATTACK_PROFILES[fighter]) {
              this.maleWeaponTrail(side, effectMove, step.pose);
              const hit = this.pendingImpacts[side];
              this.pendingImpacts[side] = null;
              if (hit) this.impact(side, hit.move ?? "jab", hit, true, false);
            } else {
              this.slash(
                side,
                effectMove,
                this.bases[side] + dir * 175,
                step.pose === "low" ? 355 : step.pose === "special" ? 255 : 325,
              );
              if (effectMove === "launcher") this.afterimage(side, style.color);
            }
          });
        }
        if (i === definition.steps.length - 1) {
          this.later(side, duration, token, () => {
            actor.setPosition(this.bases[side], GROUND_Y);
            this.busy[side] = false;
            this.contactActive[side] = false;
            this.motionKinds[side] = "idle";
            this.continueMotion(side);
          });
        }
      };
      if (step.at === 0) apply();
      else this.later(side, step.at * T, token, apply);
    }
    this.later(side, window, token, () => {
      const queued = this.pendingLetters[side] !== null;
      if (
        this.pendingAttacks[side].length ||
        (queued &&
          freshPendingInput(this.time.now, this.pendingLetterTimes[side]))
      ) {
        this.busy[side] = false;
        this.continueMotion(side);
      } else if (queued) this.pendingLetters[side] = null;
    });
  }
  private knockdown(side: number, dir: number) {
    // Repeated heavy hits must not cancel and restart the get-up timer.
    // Hit flashes/damage still resolve while this recovery finishes.
    if (this.motionKinds[side] === "knockdown") return;
    const actor = this.actors[side];
    const token = this.cancelMotion(side);
    this.busy[side] = true;
    this.motionKinds[side] = "knockdown";
    this.motionEnds[side] = this.time.now + 1050;
    this.pose(side, "guard");
    actor.setRotation(0).setAlpha(1);
    this.tweens.add({
      targets: actor,
      x: this.bases[side] + dir * 22,
      y: GROUND_Y - 30,
      duration: 100,
      ease: "Quad.easeOut",
    });
    this.later(side, 100, token, () => {
      this.pose(side, "knockdown");
      this.tweens.add({
        targets: actor,
        x: this.bases[side] + dir * 38,
        y: this.baseline(side, "knockdown"),
        duration: 140,
        ease: "Bounce.easeOut",
      });
      const dust = this.add.ellipse(actor.x, GROUND_Y, 145, 15, 0xd7c3b0, 0.28);
      this.tweens.add({
        targets: dust,
        scaleX: 1.5,
        alpha: 0,
        duration: 260,
        onComplete: () => dust.destroy(),
      });
    });
    this.later(side, 760, token, () => {
      this.pose(side, "low");
      actor.setY(this.baseline(side, "low"));
      this.tweens.add({ targets: actor, x: this.bases[side], duration: 160 });
    });
    this.later(side, 960, token, () => {
      this.pose(side, "idle");
      actor.setPosition(this.bases[side], GROUND_Y);
      this.busy[side] = false;
      this.motionKinds[side] = "idle";
      this.continueMotion(side);
    });
  }
  attack({ side, event, predicted, preview }: AttackRequest) {
    const actor = this.actors[side];
    if (!actor?.scene || this.finished) return;
    const isEx = !preview && !predicted && event?.move === "finisher";
    if (isEx) this.beginEx(side, event?.durationMs ?? EX_DURATION_MS);
    else if (this.exSide !== null) return;
    if (!preview && !predicted && this.busy[side]) {
      const queue = this.pendingAttacks[side];
      if (queue.length < 3) queue.push({ side, event, predicted, preview });
      else if (event?.move === "finisher")
        queue[queue.length - 1] = { side, event, predicted, preview };
      return;
    }
    const token = this.cancelMotion(side),
      dir = side === 0 ? 1 : -1;
    const move =
      event?.move ?? getAttackMove(event?.combo ?? 1, event?.special ?? false);
    const definition = getVisualAttackDefinition(move, this.fighters[side]);
    this.busy[side] = true;
    this.motionKinds[side] = "attack";
    if (MALE_ATTACK_PROFILES[this.fighters[side]] && move === "finisher")
      this.pendingImpacts[side] = null;
    actor.setAlpha(1).setRotation(0).setScale(FIGHTER_SCALE).clearTint();
    if (predicted) {
      this.motionEnds[side] = this.time.now + 790;
      this.pose(side, definition.anticipation);
      this.tweens.add({
        targets: actor,
        x: this.bases[side] - dir * 12,
        y: this.baseline(side, definition.anticipation),
        duration: 85,
      });
      this.later(side, 650, token, () => {
        this.pose(side, "guard");
        this.tweens.add({
          targets: actor,
          x: this.bases[side],
          y: GROUND_Y,
          duration: 120,
        });
        this.later(side, 140, token, () => {
          this.pose(side, "idle");
          this.busy[side] = false;
          this.motionKinds[side] = "idle";
        });
      });
      return;
    }
    arenaBus.dispatchEvent(
      new CustomEvent("move-started", { detail: { side, move, preview } }),
    );
    this.motionEnds[side] = this.time.now + definition.steps.at(-1)!.at + 90;
    if (preview) this.moveLabel(side, move, "MOVE LAB");
    for (const [i, step] of definition.steps.entries()) {
      const apply = () => {
        this.pose(side, step.pose);
        const duration =
          step.pose === "idle"
            ? 90
            : Math.min(
                85,
                (definition.steps[i + 1]?.at ?? step.at + 90) - step.at,
              );
        this.tweens.add({
          targets: actor,
          x: attackMotionX(
            this.fighters[side],
            this.bases[side],
            this.actors[1 - side].x,
            dir,
            step.advance,
            !!step.impact,
          ),
          y: attackMotionY(
            this.fighters[side],
            this.baseline(side, step.pose),
            step.lift,
          ),
          duration,
          ease: step.lift ? "Sine.easeOut" : "Quad.easeOut",
        });
        if (
          !MALE_ATTACK_PROFILES[this.fighters[side]] &&
          (move === "finisher" || move === "launcher")
        )
          this.afterimage(side, FIGHTER_STYLES[this.fighters[side]].color);
        if (step.impact)
          this.later(side, duration, token, () => {
            if (MALE_ATTACK_PROFILES[this.fighters[side]])
              this.maleWeaponTrail(side, move, step.pose);
            this.impact(side, move, event, step.impact === "main", preview);
          });
        if (i === definition.steps.length - 1)
          this.later(side, duration, token, () => {
            this.busy[side] = false;
            this.motionKinds[side] = "idle";
            this.continueMotion(side);
          });
      };
      if (step.at === 0) apply();
      else this.later(side, step.at, token, apply);
    }
  }
  private beginEx(side: number, duration: number) {
    this.exSide = side;
    this.exEndsAt = this.time.now + duration;
    for (let i = 0; i < this.actors.length; i++) {
      this.cancelMotion(i);
      this.pendingLetters[i] = null;
      this.pendingAttacks[i] = [];
      this.pendingImpacts[i] = null;
      this.actors[i]
        .setPosition(this.bases[i], GROUND_Y)
        .clearTint()
        .setAlpha(1);
      this.pose(i, i === side ? "idle" : "guard");
      this.busy[i] = i !== side;
      this.motionKinds[i] = i === side ? "idle" : "ex-stun";
      this.motionEnds[i] = this.exEndsAt;
    }
  }
  private endEx() {
    const target = this.exSide === null ? null : 1 - this.exSide;
    this.exSide = null;
    this.exEndsAt = 0;
    if (target !== null && this.motionKinds[target] === "ex-stun")
      this.recoverMotion(target);
  }
  private afterimage(side: number, color: number) {
    const actor = this.actors[side];
    const ghost = this.add
      .image(actor.x, actor.y, actor.texture.key, actor.frame.name)
      .setOrigin(actor.originX, actor.originY)
      .setScale(actor.scaleX, actor.scaleY)
      .setFlipX(actor.flipX)
      .setRotation(actor.rotation)
      .setTint(color)
      .setAlpha(0.22);
    // Place afterimages behind the fighters, above the stage.
    this.children.moveBelow(ghost, actor);
    this.tweens.add({
      targets: ghost,
      alpha: 0,
      duration: 210,
      onComplete: () => ghost.destroy(),
    });
  }
  private moveLabel(side: number, move: AttackMove, prefix = "") {
    const style = FIGHTER_STYLES[this.fighters[side]];
    const label = this.add
      .text(
        side === 0 ? 24 : 936,
        114,
        `${prefix ? prefix + " / " : ""}${getMoveName(this.fighters[side], move).toUpperCase()}`,
        {
          fontFamily: arenaConfig.font,
          fontSize: "14px",
          fontStyle: "bold",
          color: style.hex,
          stroke: "#171421",
          strokeThickness: 4,
        },
      )
      .setOrigin(side === 0 ? 0 : 1, 0);
    this.tweens.add({
      targets: label,
      y: 102,
      alpha: 0,
      delay: 350,
      duration: 420,
      onComplete: () => label.destroy(),
    });
  }
  private impact(
    side: number,
    move: AttackMove,
    event: AttackVisual | undefined,
    main: boolean,
    preview: boolean,
  ) {
    const targetSide = 1 - side,
      target = this.actors[targetSide],
      dir = side === 0 ? 1 : -1;
    const x = this.bases[targetSide] - dir * 35,
      y = move === "sweep" ? 355 : move === "launcher" ? 255 : 285;
    const style = FIGHTER_STYLES[this.fighters[side]];
    if (MALE_ATTACK_PROFILES[this.fighters[side]]) {
      // Contact flashes stay on the opponent; the weapon trail stays on the attacker.
      const flash = this.add.graphics().setDepth(3);
      flash.lineStyle(main ? 3 : 2, 0xffe6bd, 0.9);
      for (let i = 0; i < 6; i++) {
        const angle = (i * Math.PI) / 3;
        flash.lineBetween(
          x + Math.cos(angle) * 5,
          y + Math.sin(angle) * 5,
          x + Math.cos(angle) * 20,
          y + Math.sin(angle) * 20,
        );
      }
      this.tweens.add({
        targets: flash,
        alpha: 0,
        duration: 120,
        onComplete: () => flash.destroy(),
      });
    } else this.slash(side, move, x, y);
    if (target?.scene) {
      target.setTint(main ? 0xffd2b6 : 0xfff5de);
      this.time.delayedCall(100, () => {
        if (target.scene) target.clearTint();
      });
      // A fighter already attacking keeps that action: simultaneous hits can trade.
      const reaction = getHitReaction(move, main);
      const attacking =
        this.motionKinds[targetSide] === "attack" ||
        (!!MALE_ATTACK_PROFILES[this.fighters[targetSide]] &&
          this.motionKinds[targetSide] === "letter" &&
          this.contactActive[targetSide]);
      if (event?.tier) {
        // usertypo_: the one hit defends (guard), pushed back further by bigger attacks.
        const kind = this.motionKinds[targetSide];
        if (!attacking && kind !== "knockdown") {
          const token = this.cancelMotion(targetSide);
          const push = TIER_PUSH[event.tier] ?? 14;
          const hold = 200 + event.tier * 70;
          this.busy[targetSide] = true;
          this.motionKinds[targetSide] = "reaction";
          this.motionEnds[targetSide] = this.time.now + hold + 120;
          this.pose(targetSide, "guard");
          target.setY(GROUND_Y);
          this.tweens.add({
            targets: target,
            x: this.bases[targetSide] + dir * push,
            duration: 70 + event.tier * 15,
            ease: "Quad.easeOut",
          });
          this.later(targetSide, hold, token, () => {
            this.tweens.add({ targets: target, x: this.bases[targetSide], duration: 120 });
            this.later(targetSide, 120, token, () => {
              target.setPosition(this.bases[targetSide], GROUND_Y);
              this.pose(targetSide, "idle");
              this.busy[targetSide] = false;
              this.motionKinds[targetSide] = "idle";
              this.continueMotion(targetSide);
            });
          });
        }
      } else if (this.exSide === side && this.motionKinds[targetSide] === "ex-stun") {
        // EX owns the whole sequence. Hit reactions cannot create counterattack
        // timers or restart knockdowns beyond the shared protection window.
        this.pose(targetSide, main ? "guard" : "knockdown");
        target.setPosition(
          this.bases[targetSide] + dir * (main ? 12 : 28),
          GROUND_Y,
        );
      } else if (reaction === "knockdown" && !attacking) {
        this.knockdown(targetSide, dir);
      } else if (reaction && !this.busy[targetSide]) {
        const token = this.cancelMotion(targetSide);
        this.busy[targetSide] = true;
        this.motionKinds[targetSide] = "reaction";
        this.motionEnds[targetSide] = this.time.now + 320;
        this.pose(targetSide, "guard");
        this.tweens.add({
          targets: target,
          x: this.bases[targetSide] + dir * (move === "finisher" ? 30 : 15),
          duration: 75,
          yoyo: true,
          repeat: 1,
        });
        this.later(targetSide, 320, token, () => {
          target.setPosition(this.bases[targetSide], GROUND_Y);
          this.pose(targetSide, "idle");
          this.busy[targetSide] = false;
          this.motionKinds[targetSide] = "idle";
          this.continueMotion(targetSide);
        });
      }
    }
    arenaBus.dispatchEvent(
      new CustomEvent("impact", {
        detail: { move, main, side, damage: main ? (event?.damage ?? 0) : 0, tier: event?.tier ?? 0 },
      }),
    );
    if (!main) return;
    if (!preview && move !== "jab") this.moveLabel(side, move);
    if (!preview && move === "jab" && !arenaConfig.calm) return;
    const label = this.add
      .text(x, y - 42, preview ? "" : `−${event?.damage ?? 0}`, {
        fontFamily: arenaConfig.font,
        fontSize: move === "finisher" ? "35px" : event?.tier ? `${20 + event.tier * 6}px` : "27px",
        fontStyle: "bold",
        color: style.hex,
        stroke: "#16121e",
        strokeThickness: 5,
      })
      .setOrigin(0.5);
    this.tweens.add({
      targets: label,
      y: y - 80,
      alpha: 0,
      duration: 580,
      onComplete: () => label.destroy(),
    });
    if (move === "finisher") this.cameras.main.shake(180, 0.006);
    else if (move === "overhead") this.cameras.main.shake(75, 0.002);
  }
  private maleWeaponTrail(side: number, move: AttackMove, pose: string) {
    const fighter = this.fighters[side];
    const profile = MALE_ATTACK_PROFILES[fighter];
    const actor = this.actors[side];
    if (!profile || !actor?.scene) return;
    const dir = side === 0 ? 1 : -1;
    const low = pose === "low";
    const y = GROUND_Y - (low ? 75 : 125);
    const tip = actor.x + dir * profile.reach;
    const trail = this.add.graphics().setDepth(2);
    const heavy = move === "overhead" || move === "finisher";
    const color = FIGHTER_STYLES[fighter].color;
    if (fighter === "kael") {
      // The staff spins: rings along its path.
      trail.lineStyle(2, 0xffc48a, 0.8);
      for (let i = 0; i < 4; i++)
        trail.strokeEllipse(actor.x + dir * (55 + i * 28), y + (low ? 10 : -6) + i * 3, 26 - i * 3, 12);
    } else if (fighter === "mira") {
      // The trident's three prongs streak straight ahead.
      trail.lineStyle(heavy ? 3 : 2, color, 0.8);
      for (const o of [-9, 0, 9])
        trail.lineBetween(actor.x + dir * 50, y + o, tip + dir * 15, y + o * 0.6);
    } else if (fighter === "vex") {
      // Two quick dagger cuts crossing.
      trail.lineStyle(2, 0xe6d8ff, 0.85);
      trail.lineBetween(tip - dir * 40, y - 22, tip + dir * 5, y + 18);
      trail.lineBetween(tip - dir * 40, y + 18, tip + dir * 5, y - 22);
    } else {
      // Hammer and glaive: one wide arc (the glaive's is a long crescent).
      trail.lineStyle(heavy ? 4 : 3, color, 0.75);
      const radius = fighter === "brakka" ? 44 : 60;
      trail.beginPath();
      trail.arc(
        tip - dir * 20,
        y,
        radius,
        dir === 1 ? -Math.PI * 0.65 : Math.PI * 0.35,
        dir === 1 ? Math.PI * 0.35 : Math.PI * 1.35,
      );
      trail.strokePath();
    }
    this.tweens.add({
      targets: trail,
      alpha: 0,
      delay: 40,
      duration: 140,
      onComplete: () => trail.destroy(),
    });
  }
  private slash(side: number, move: AttackMove, x: number, y: number) {
    const fighter = this.fighters[side],
      style = FIGHTER_STYLES[fighter],
      dir = side === 0 ? 1 : -1;
    const g = this.add.graphics().setDepth(2);
    g.lineStyle(move === "finisher" ? 5 : 3, style.color, 0.9);
    if (move === "jab" || move === "thrust") {
      for (let i = -1; i <= 1; i++)
        g.lineBetween(x - dir * 75, y + i * 11, x + dir * 35, y + i * 4);
    } else if (move === "sweep") {
      g.beginPath();
      g.arc(x, y - 25, 75, 0.1 * Math.PI, 0.95 * Math.PI);
      g.strokePath();
    } else if (move === "overhead") {
      g.lineBetween(x - dir * 35, y - 105, x + dir * 25, y + 55);
      g.lineBetween(x - dir * 18, y - 95, x + dir * 36, y + 35);
    } else {
      g.beginPath();
      g.arc(
        x,
        y + 10,
        move === "finisher" ? 100 : 70,
        Math.PI * 0.85,
        Math.PI * 1.8,
      );
      g.strokePath();
      if (move === "finisher") {
        g.strokeCircle(x, y, 42);
        g.strokeCircle(x, y, 62);
      }
    }
    // Each weapon has its own trail language, in addition to the move silhouette.
    if (fighter === "kael") {
      // Embers fly off the staff.
      g.lineStyle(2, 0xffb070, 0.9);
      for (let i = 0; i < 7; i++)
        g.strokeRect(x - dir * (10 + i * 12), y - 18 + Math.sin(i * 1.3) * 16, 5, 5);
    } else if (fighter === "mira") {
      // A splash: rising droplets in a fan.
      g.lineStyle(3, style.color, 0.85);
      for (let i = 0; i < 6; i++) {
        const a = -Math.PI / 2 + (i - 2.5) * 0.35;
        g.strokeCircle(x + Math.cos(a) * 44, y + Math.sin(a) * 44, 4);
      }
    } else if (fighter === "brakka") {
      // A shockwave ring along the ground and cracks.
      g.lineStyle(4, style.color, 0.9);
      g.strokeEllipse(x, y + 30, 110, 26);
      g.lineStyle(3, 0xfff0c8, 0.8);
      for (const o of [-1, 1]) g.lineBetween(x, y + 30, x + o * 46, y + 44);
    } else if (fighter === "vex") {
      // A flurry of thin slashes.
      g.lineStyle(2, style.color, 0.9);
      for (let i = 0; i < 5; i++) {
        const ox = (i - 2) * 12;
        g.lineBetween(x + ox - 18, y - 30 + i * 4, x + ox + 18, y + 26 - i * 4);
      }
    } else if (fighter === "sora") {
      // A long crescent and leaves.
      g.lineStyle(5, style.color, 0.8);
      g.beginPath();
      g.arc(x, y, 80, Math.PI * 0.65, Math.PI * 1.9);
      g.strokePath();
      g.lineStyle(2, 0xd8f5b0, 0.9);
      for (let i = 0; i < 5; i++) g.strokeEllipse(x - dir * (20 + i * 15), y - 30 + i * 13, 8, 4);
    } else {
      g.lineStyle(5, style.color, 0.75);
      g.lineBetween(x - dir * 50, y + 42, x + dir * 35, y - 48);
    }
    for (let i = 0; i < (move === "finisher" ? 14 : 8); i++) {
      const a = (i * Math.PI) / 4;
      g.lineBetween(
        x + Math.cos(a) * 12,
        y + Math.sin(a) * 12,
        x + Math.cos(a) * 38,
        y + Math.sin(a) * 38,
      );
    }
    this.tweens.add({
      targets: g,
      alpha: 0,
      duration: move === "finisher" ? 380 : 240,
      onComplete: () => g.destroy(),
    });
  }
  private finishPose(winnerSide: number | null) {
    this.finished = true;
    this.exSide = null;
    this.exEndsAt = 0;
    this.actors.forEach((actor, side) => {
      this.cancelMotion(side);
      this.busy[side] = true;
      actor.clearTint().setScale(FIGHTER_SCALE);
      if (winnerSide === null) {
        this.pose(side, "guard");
        this.tweens.add({
          targets: actor,
          x: this.bases[side],
          y: GROUND_Y,
          duration: 180,
        });
      } else if (side === winnerSide) {
        this.pose(
          side,
          this.atlas[this.fighters[side]].stance ? "idle" : "guard",
        );
        actor.setPosition(this.bases[side], GROUND_Y);
      } else {
        this.pose(side, "knockdown");
        actor.setRotation(0).setAlpha(1);
        this.tweens.add({
          targets: actor,
          x: this.bases[side],
          y: this.baseline(side, "knockdown"),
          duration: 400,
          ease: "Quad.easeOut",
        });
      }
    });
  }
  update() {
    if (this.exSide !== null && this.time.now >= this.exEndsAt) this.endEx();
    this.actors.forEach((actor, i) => {
      // A cancelled/stale completion must never hold the action queue forever.
      // Round-end poses deliberately stay still until the next round resets them.
      if (
        !this.finished &&
        this.busy[i] &&
        this.motionEnds[i] > 0 &&
        this.time.now > this.motionEnds[i] + 150
      )
        this.recoverMotion(i);
      if (!this.busy[i] && !this.finished) actor.y = GROUND_Y;
      const lift = Math.max(0, GROUND_Y - actor.y);
      this.shadows[i]
        ?.setX(actor.x)
        .setScale(Math.max(0.45, 1 - lift / 230), 1)
        .setAlpha(0.65 - Math.min(0.35, lift / 300));
    });
    if (this.actors.length === 2)
      arenaBus.dispatchEvent(
        new CustomEvent("anchors", {
          detail: [this.actors[0].x / 960, this.actors[1].x / 960],
        }),
      );
    const actor = this.actors[0];
    if (actor?.scene)
      arenaBus.dispatchEvent(
        new CustomEvent("typing-anchor", {
          detail: {
            x: (actor.x / 960) * 100,
            y: ((actor.getBounds().top - 14) / 480) * 100,
          },
        }),
      );
  }
}
export default function Arena({
  left,
  right,
  onReady,
  typingPrompt,
}: {
  left: Fighter;
  right: Fighter;
  onReady: (ready: boolean) => void;
  typingPrompt: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const scene = useRef<ArenaScene | null>(null);
  const [progress, setProgress] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const selection = useRef([left, right]);
  selection.current = [left, right];
  useEffect(() => {
    if (!ref.current) return;
    onReady(false);
    setLoaded(false);
    let disposed = false;
    const update = () => {
      if (disposed) return;
      setLoaded(true);
      onReady(true);
    };
    const arenaScene = new ArenaScene(
      () => selection.current,
      update,
      (value) => {
        if (!disposed) setProgress(value);
      },
    );
    scene.current = arenaScene;
    // Keep the prompt attached to the sprite without React renders per frame.
    const followFighter = (e: Event) => {
      const { x, y } = (e as CustomEvent<{ x: number; y: number }>).detail;
      ref.current?.style.setProperty("--fighter-x", `${x}%`);
      ref.current?.style.setProperty("--fighter-y", `${y}%`);
    };
    arenaBus.addEventListener("typing-anchor", followFighter);
    const game = new Phaser.Game({
      type: Phaser.AUTO,
      parent: ref.current,
      width: 960,
      height: 480,
      transparent: true,
      pixelArt: true,
      antialias: false,
      scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
      scene: [arenaScene],
      audio: { noAudio: true },
      banner: false,
    });
    const fitArena = () => {
      if (disposed || !game.isBooted) return;
      // refresh() alone reuses the old parent dimensions from selection mode.
      // Read the new arena bounds before scaling the canvas and typing anchor.
      game.scale.getParentBounds();
      game.scale.refresh();
    };
    const resize = new ResizeObserver(fitArena);
    resize.observe(ref.current);
    document.addEventListener("fullscreenchange", fitArena);
    return () => {
      disposed = true;
      if (scene.current === arenaScene) scene.current = null;
      resize.disconnect();
      document.removeEventListener("fullscreenchange", fitArena);
      arenaBus.removeEventListener("typing-anchor", followFighter);
      game.destroy(true);
    };
  }, []);
  useEffect(() => {
    scene.current?.setFighters([left, right]);
  }, [left, right]);
  return (
    <div
      ref={ref}
      className="phaser-arena"
      role="group"
      aria-label={`${left} and ${right} in the ${STAGE.name} arena`}
    >
      {loaded && typingPrompt}
      {!loaded && (
        <div className="arena-loading" role="status">
          <strong>PREPARING THE ARENA</strong>
          <span>Loading your fighters · {Math.round(progress * 100)}%</span>
          <div>
            <i style={{ width: `${progress * 100}%` }} />
          </div>
        </div>
      )}
    </div>
  );
}
