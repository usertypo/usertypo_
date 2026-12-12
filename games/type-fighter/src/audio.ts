import type { AttackMove } from "../shared/moves";
let audio: AudioContext | undefined;
export function playSound(
  type: "key" | "error" | "hit" | "special" | "start",
  enabled: boolean,
) {
  if (!enabled) return;
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume();
    const o = audio.createOscillator(),
      g = audio.createGain();
    o.connect(g);
    g.connect(audio.destination);
    o.type = type === "hit" ? "sawtooth" : "square";
    const freq = { key: 540, error: 150, hit: 95, special: 240, start: 660 }[
      type
    ];
    o.frequency.setValueAtTime(freq, audio.currentTime);
    o.frequency.exponentialRampToValueAtTime(
      type === "special" ? 880 : freq * 0.5,
      audio.currentTime + 0.09,
    );
    g.gain.setValueAtTime(type === "key" ? 0.018 : 0.045, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.12);
    o.start();
    o.stop(audio.currentTime + 0.13);
  } catch {
    /* Audio support is optional */
  }
}

export function playCombatSound(move: AttackMove, enabled: boolean) {
  if (!enabled) return;
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume();
    const voice = {
      jab: [180, 55, 0.09],
      thrust: [360, 70, 0.15],
      sweep: [250, 45, 0.22],
      overhead: [110, 28, 0.25],
      launcher: [160, 740, 0.28],
      finisher: [480, 38, 0.42],
    }[move];
    const layers = move === "finisher" ? 3 : move === "launcher" ? 2 : 1;
    for (let layer = 0; layer < layers; layer++) {
      const oscillator = audio.createOscillator(),
        gain = audio.createGain(),
        start = audio.currentTime + layer * 0.045;
      oscillator.type =
        move === "sweep" || move === "finisher"
          ? "sawtooth"
          : move === "launcher"
            ? "triangle"
            : "square";
      oscillator.frequency.setValueAtTime(voice[0] * (1 + layer * 0.35), start);
      oscillator.frequency.exponentialRampToValueAtTime(
        voice[1],
        start + voice[2],
      );
      gain.gain.setValueAtTime(0.035 / layers, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + voice[2]);
      oscillator.connect(gain);
      gain.connect(audio.destination);
      oscillator.start(start);
      oscillator.stop(start + voice[2] + 0.02);
    }
  } catch {
    /* Audio is optional. */
  }
}
