import type { Fighter } from "./game";
import type { AttackMove, MoveDefinition, MotionStep, Pose } from "./moves";
import { GROUND_Y } from "./fighter-geometry";
import { EX_DURATION_MS } from "./ex";

type WeaponProfile = {
  strike: Pose;
  approach: Pose;
  reach: number;
};

// These associations follow the supplied artwork, not a generic jumping pose.
export const MALE_ATTACK_PROFILES: Partial<Record<Fighter, WeaponProfile>> = {
  kurapika: { strike: "attack", approach: "guard", reach: 155 },
  "scythe-warrior": { strike: "attack", approach: "windup", reach: 155 },
  gaban: { strike: "windup", approach: "attack", reach: 135 },
  "chainsaw-fighter": { strike: "windup", approach: "attack", reach: 145 },
  "spiked-club-fighter": { strike: "windup", approach: "attack", reach: 160 },
};

export function attackMotionY(fighter: Fighter, baseline: number, lift = 0) {
  // Male aerial poses previously received both a sheet offset and a second jump.
  return (MALE_ATTACK_PROFILES[fighter] ? GROUND_Y : baseline) - lift;
}

export function attackMotionX(
  fighter: Fighter, base: number, target: number, direction: number,
  advance: number, contact: boolean,
) {
  const profile = MALE_ATTACK_PROFILES[fighter];
  if (!profile || !contact) return base + direction * advance;
  // Put the actual weapon tip at the opponent's front, without passing through them.
  const distance = direction * (target - base) - profile.reach - 35;
  return base + direction * Math.max(0, Math.min(170, distance));
}

export function getMaleAttackDefinition(
  fighter: Fighter,
  move: string,
): (MoveDefinition & { effectMove: AttackMove }) | null {
  const profile = MALE_ATTACK_PROFILES[fighter];
  if (!profile) return null;
  const strike = profile.strike;
  let steps: MotionStep[];
  let effectMove: AttackMove;
  let title: string;
  switch (move) {
    case "jab":
      title = "Quick weapon cut";
      effectMove = "jab";
      steps = [
        { at: 0, pose: "guard", advance: -5 },
        { at: 90, pose: strike, advance: 45, impact: "main" },
        { at: 240, pose: "guard", advance: 25 },
        { at: 340, pose: "idle", advance: 0 },
      ];
      break;
    case "thrust":
      title = "Stepping thrust";
      effectMove = "thrust";
      steps = [
        { at: 0, pose: "guard", advance: -10 },
        { at: 105, pose: profile.approach, advance: 25 },
        { at: 185, pose: strike, advance: 80, impact: "main" },
        { at: 345, pose: "guard", advance: 40 },
        { at: 450, pose: "idle", advance: 0 },
      ];
      break;
    case "sweep":
      title = "Low weapon sweep";
      effectMove = "sweep";
      steps = [
        { at: 0, pose: "guard", advance: -8 },
        { at: 150, pose: "low", advance: 65, impact: "main" },
        { at: 345, pose: "guard", advance: 30 },
        { at: 455, pose: "idle", advance: 0 },
      ];
      break;
    case "overhead":
      title = "Heavy cleave";
      effectMove = "overhead";
      steps = [
        { at: 0, pose: "guard", advance: -12 },
        { at: 125, pose: strike, advance: 20 },
        { at: 235, pose: "low", advance: 75, impact: "main" },
        { at: 435, pose: "guard", advance: 35 },
        { at: 550, pose: "idle", advance: 0 },
      ];
      break;
    case "launcher":
      title = "Grounded rising cut";
      effectMove = "launcher";
      steps = [
        { at: 0, pose: "low", advance: -8 },
        { at: 150, pose: strike, advance: 70, impact: "main" },
        { at: 340, pose: "guard", advance: 35 },
        { at: 470, pose: "idle", advance: 0 },
      ];
      break;
    case "dash-strike":
      title = "Dash cut";
      effectMove = "thrust";
      steps = [
        { at: 0, pose: "guard", advance: -10 },
        { at: 100, pose: profile.approach, advance: 45 },
        { at: 195, pose: strike, advance: 100, impact: "main" },
        { at: 350, pose: "guard", advance: 55 },
        { at: 475, pose: "idle", advance: 0 },
      ];
      break;
    case "double-strike":
      title = "Two-hit weapon combination";
      effectMove = "jab";
      steps = [
        { at: 0, pose: "guard", advance: -8 },
        { at: 120, pose: strike, advance: 55, impact: "main" },
        { at: 290, pose: "guard", advance: 45 },
        { at: 390, pose: "low", advance: 85, impact: "echo" },
        { at: 550, pose: "guard", advance: 40 },
        { at: 675, pose: "idle", advance: 0 },
      ];
      break;
    case "aerial-slam":
      title = "Short-hop cleave";
      effectMove = "overhead";
      steps = [
        { at: 0, pose: "low", advance: -8 },
        { at: 150, pose: "special", advance: 45, lift: 24 },
        { at: 285, pose: "low", advance: 80, impact: "main" },
        { at: 490, pose: "guard", advance: 40 },
        { at: 620, pose: "idle", advance: 0 },
      ];
      break;
    case "finisher":
      title = "Weapon finisher";
      effectMove = "finisher";
      steps = fighter === "gaban" ? [
        { at: 0, pose: "guard", advance: -12 },
        { at: 160, pose: "ex-one", advance: 65, lift: 24, impact: "main" },
        { at: 590, pose: "ex-two", advance: 95, lift: 18, impact: "echo" },
        { at: 1050, pose: "guard", advance: 40 },
        { at: EX_DURATION_MS - 90, pose: "idle", advance: 0 },
      ] : [
        { at: 0, pose: "guard", advance: -12 },
        { at: 150, pose: strike, advance: 65, impact: "main" },
        { at: 350, pose: "guard", advance: 50 },
        { at: 470, pose: "low", advance: 95, impact: "echo" },
        { at: 710, pose: "guard", advance: 40 },
        { at: EX_DURATION_MS - 90, pose: "idle", advance: 0 },
      ];
      break;
    default:
      return null;
  }
  return { title, trigger: "Ordered weapon attack cycle", anticipation: steps[0].pose, steps, effectMove };
}
