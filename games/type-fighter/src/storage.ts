import type { Snapshot } from "../shared/game";
export type History = {
  id: string;
  date: string;
  mode: string;
  fighter: string;
  opponent: string;
  won: boolean;
  wpm: number;
  accuracy: number;
  score: string;
};
export function readLocal<T>(key: string, fallback: T): T {
  try {
    return (
      JSON.parse(localStorage.getItem(`keyclash:${key}`) ?? "null") ?? fallback
    );
  } catch {
    return fallback;
  }
}
export function writeLocal(key: string, value: unknown) {
  try {
    localStorage.setItem(`keyclash:${key}`, JSON.stringify(value));
  } catch {
    /* private mode or full storage: gameplay remains available */
  }
}
export function saveMatch(
  state: Snapshot,
  playerId: string,
  speed: number,
  accuracy: number,
) {
  const p = state.players.find((p) => p.id === playerId);
  const opponent = state.players.find((p) => p.id !== playerId);
  if (!p || !opponent) return;
  const history = readLocal<History[]>("history", []);
  if (history.some((m) => m.id === state.id)) return;
  history.unshift({
    id: state.id,
    date: new Date().toISOString(),
    mode: state.mode,
    fighter: p.fighter,
    opponent: opponent.name,
    won: state.winner === playerId,
    wpm: speed,
    accuracy,
    score: `${p.wins} : ${opponent.wins}`,
  });
  writeLocal("history", history.slice(0, 100));
}
