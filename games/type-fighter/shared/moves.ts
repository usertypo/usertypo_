import type { Fighter } from "./game";

export const ATTACK_MOVES = [
  "jab",
  "thrust",
  "sweep",
  "overhead",
  "launcher",
  "finisher",
] as const;
export type AttackMove = (typeof ATTACK_MOVES)[number];
export type Pose = "idle" | "attack" | "windup" | "low" | "special" | "guard" | "ex-one" | "ex-two";
// Reactions are visual: players can continue typing and trade attacks.
export function getHitReaction(move: AttackMove, main: boolean) {
  if (!main) return null;
  return move === "sweep" || move === "launcher" || move === "finisher"
    ? "knockdown"
    : "guard";
}
export type MotionStep = {
  at: number;
  pose: Pose;
  advance: number;
  lift?: number;
  impact?: "main" | "echo";
};
export type MoveDefinition = {
  title: string;
  trigger: string;
  anticipation: Pose;
  steps: readonly MotionStep[];
};

export function getAttackMove(combo: number, special: boolean): AttackMove {
  if (special) return "finisher";
  if (combo > 0 && combo % 24 === 0) return "launcher";
  if (combo > 0 && combo % 16 === 0) return "overhead";
  if (combo > 0 && combo % 12 === 0) return "sweep";
  return combo > 0 && combo % 6 === 0 ? "thrust" : "jab";
}

export const MOVES: Record<AttackMove, MoveDefinition> = {
  jab: {
    title: "Quick strike",
    trigger: "Each leading letter",
    anticipation: "guard",
    steps: [
      { at: 0, pose: "guard", advance: -6 },
      { at: 65, pose: "attack", advance: 95, impact: "main" },
      { at: 155, pose: "guard", advance: 30 },
      { at: 270, pose: "idle", advance: 0 },
    ],
  },
  thrust: {
    title: "Weapon thrust",
    trigger: "Every 6th clean letter",
    anticipation: "windup",
    steps: [
      { at: 0, pose: "windup", advance: -15 },
      { at: 105, pose: "attack", advance: 125, impact: "main" },
      { at: 240, pose: "guard", advance: 40 },
      { at: 380, pose: "idle", advance: 0 },
    ],
  },
  sweep: {
    title: "Low sweep",
    trigger: "Every 12th clean letter",
    anticipation: "low",
    steps: [
      { at: 0, pose: "guard", advance: -12 },
      { at: 115, pose: "low", advance: 115, impact: "main" },
      { at: 260, pose: "guard", advance: 35 },
      { at: 420, pose: "idle", advance: 0 },
    ],
  },
  overhead: {
    title: "Overhead cleave",
    trigger: "Every 16th clean letter",
    anticipation: "windup",
    steps: [
      { at: 0, pose: "windup", advance: -15, lift: 15 },
      { at: 160, pose: "windup", advance: 110, impact: "main" },
      { at: 265, pose: "low", advance: 65 },
      { at: 490, pose: "idle", advance: 0 },
    ],
  },
  launcher: {
    title: "Rising attack",
    trigger: "Every 24th clean letter",
    anticipation: "low",
    steps: [
      { at: 0, pose: "low", advance: -10 },
      { at: 140, pose: "special", advance: 110, lift: 65, impact: "main" },
      { at: 315, pose: "attack", advance: 60, lift: 25 },
      { at: 540, pose: "idle", advance: 0 },
    ],
  },
  finisher: {
    title: "EX special",
    trigger: "Full EX meter + Enter",
    anticipation: "windup",
    steps: [
      { at: 0, pose: "guard", advance: -20 },
      { at: 120, pose: "windup", advance: 5, lift: 20 },
      { at: 275, pose: "special", advance: 145, lift: 85, impact: "main" },
      { at: 455, pose: "attack", advance: 120, lift: 25, impact: "echo" },
      { at: 635, pose: "low", advance: 60 },
      { at: 850, pose: "idle", advance: 0 },
    ],
  },
};

export const FIGHTER_STYLES: Record<
  Fighter,
  { color: number; hex: string; names: Record<AttackMove, string> }
> = {
  kurapika: {
    color: 0xffd67c,
    hex: "#ffd67c",
    names: {
      jab: "Chain snap",
      thrust: "Chain spear",
      sweep: "Chain sweep",
      overhead: "Chain hammer",
      launcher: "Sky chain",
      finisher: "Judgment chain",
    },
  },
  "scythe-warrior": {
    color: 0x9ae4e1,
    hex: "#9ae4e1",
    names: {
      jab: "Hook strike",
      thrust: "Scythe rush",
      sweep: "Low harvest",
      overhead: "Reaper cleave",
      launcher: "Crescent rise",
      finisher: "Harvest storm",
    },
  },
  gaban: {
    color: 0xc4f77a,
    hex: "#c4f77a",
    names: {
      jab: "Axe snap",
      thrust: "Twin axe rush",
      sweep: "Low timber",
      overhead: "Mountain splitter",
      launcher: "Rising axes",
      finisher: "Red green tempest",
    },
  },
  "chainsaw-fighter": {
    color: 0xff8e8e,
    hex: "#ff8e8e",
    names: {
      jab: "Saw jab",
      thrust: "Motor rush",
      sweep: "Low shred",
      overhead: "Overdrive cleave",
      launcher: "Rev rise",
      finisher: "Full throttle storm",
    },
  },
  "spiked-club-fighter": {
    color: 0xe8c67c,
    hex: "#e8c67c",
    names: {
      jab: "Club snap",
      thrust: "Shoulder rush",
      sweep: "Low crusher",
      overhead: "Spiked slam",
      launcher: "Rising club",
      finisher: "Thunder crash",
    },
  },
};
export const getMoveName = (fighter: Fighter, move: AttackMove) =>
  FIGHTER_STYLES[fighter].names[move];
