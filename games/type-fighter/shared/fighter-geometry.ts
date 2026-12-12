// One floor plane for sprites, shadows, recoveries and round-ending poses.
export const GROUND_Y = 410;
export const FIGHTER_SCALE = 0.48;
export const poseBaseline = (offsetY: number) =>
  GROUND_Y + offsetY * FIGHTER_SCALE;
