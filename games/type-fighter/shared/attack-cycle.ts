import type { Fighter } from "./game";
import { MOVES, type AttackMove, type MoveDefinition } from "./moves";
import { getMaleAttackDefinition } from "./male-attacks";

// Visual attacks rotate independently of clean streaks and authoritative damage.
export const REGULAR_ATTACK_CYCLE = [
  "jab",
  "thrust",
  "sweep",
  "overhead",
  "launcher",
] as const satisfies readonly AttackMove[];

export const EXTRA_ATTACKS = {
  "dash-strike": {
    title: "Dash strike",
    trigger: "Male fighter attack cycle",
    anticipation: "guard",
    effectMove: "thrust",
    steps: [
      { at: 0, pose: "guard", advance: -20 },
      { at: 90, pose: "attack", advance: 70 },
      { at: 180, pose: "windup", advance: 150, impact: "main" },
      { at: 330, pose: "guard", advance: 55 },
      { at: 470, pose: "idle", advance: 0 },
    ],
  },
  "double-strike": {
    title: "Double strike",
    trigger: "Male fighter attack cycle",
    anticipation: "windup",
    effectMove: "jab",
    steps: [
      { at: 0, pose: "windup", advance: -12 },
      { at: 110, pose: "attack", advance: 115, impact: "main" },
      { at: 245, pose: "guard", advance: 70 },
      { at: 355, pose: "low", advance: 145, impact: "echo" },
      { at: 500, pose: "guard", advance: 40 },
      { at: 640, pose: "idle", advance: 0 },
    ],
  },
  "aerial-slam": {
    title: "Aerial slam",
    trigger: "Male fighter attack cycle",
    anticipation: "low",
    effectMove: "launcher",
    steps: [
      { at: 0, pose: "low", advance: -15 },
      { at: 125, pose: "special", advance: 85, lift: 85 },
      { at: 290, pose: "windup", advance: 140, lift: 30 },
      { at: 435, pose: "low", advance: 155, impact: "main" },
      { at: 600, pose: "guard", advance: 45 },
      { at: 740, pose: "idle", advance: 0 },
    ],
  },
} as const satisfies Record<string, MoveDefinition & { effectMove: AttackMove }>;

export type VisualAttackMove = AttackMove | keyof typeof EXTRA_ATTACKS;
export const MALE_FIGHTERS: readonly Fighter[] = [
  "kurapika", "scythe-warrior", "gaban", "chainsaw-fighter", "spiked-club-fighter",
];
export const MALE_ATTACK_CYCLE = [
  ...REGULAR_ATTACK_CYCLE, "dash-strike", "double-strike", "aerial-slam",
] as const;

export function getVisualAttackDefinition(move: VisualAttackMove, fighter?: Fighter): MoveDefinition & { effectMove: AttackMove } {
  const maleDefinition = fighter && getMaleAttackDefinition(fighter, move);
  if (maleDefinition) return maleDefinition;
  if (move === "dash-strike" || move === "double-strike" || move === "aerial-slam")
    return EXTRA_ATTACKS[move];
  return { ...MOVES[move], effectMove: move };
}

export class AttackCycle {
  private index = 0;
  constructor(private fighter: Fighter = "gaban") {}

  next(): VisualAttackMove {
    const sequence = MALE_FIGHTERS.includes(this.fighter)
      ? MALE_ATTACK_CYCLE : REGULAR_ATTACK_CYCLE;
    const move = sequence[this.index];
    this.index = (this.index + 1) % sequence.length;
    return move;
  }

  reset(fighter = this.fighter) {
    this.fighter = fighter;
    this.index = 0;
  }
}
