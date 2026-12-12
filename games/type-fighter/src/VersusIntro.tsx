import { useState, type CSSProperties } from "react";
import { fighterName, type Fighter } from "../shared/game";
import { FIGHTER_STYLES } from "../shared/moves";
import { STAGE } from "../shared/stage";

const GLYPHS = [
  ["1100011", "1100011", "1100011", "1100011", "0110110", "0110110", "0011100"],
  ["0111111", "1100000", "1100000", "0111110", "0000011", "0000011", "1111110"],
];
const VS_PATH = GLYPHS.flatMap((glyph, letter) =>
  glyph.flatMap((row, y) =>
    [...row].flatMap((pixel, x) =>
      pixel === "1" ? [`M${x * 10 + letter * 85},${y * 10}h10v10h-10z`] : [],
    ),
  ),
).join("");
const nameSize = (fighter: Fighter) =>
  ({
    "--name-size": `${42 / fighterName(fighter).length}cqw`,
  }) as CSSProperties;

export default function VersusIntro({
  left,
  right,
  leftTitle,
  rightTitle,
  countdown,
}: {
  left: Fighter;
  right: Fighter;
  leftTitle: string;
  rightTitle: string;
  countdown: number;
}) {
  const [loaded, setLoaded] = useState(0);
  const finishImage = () => setLoaded((value) => Math.min(2, value + 1));
  return (
    <section
      className="versus-screen"
      role="status"
      aria-label={`${fighterName(left)} versus ${fighterName(right)}. ${STAGE.name}. Match starting.`}
    >
      <div className="versus-composition">
        <div
          className="versus-side versus-left"
          style={
            { "--fighter-color": FIGHTER_STYLES[left].hex } as CSSProperties
          }
        />
        <div
          className="versus-side versus-right"
          style={
            { "--fighter-color": FIGHTER_STYLES[right].hex } as CSSProperties
          }
        />
        <div className="versus-divider" aria-hidden="true" />
        <div className="versus-art versus-art-left">
          <img
            className="versus-portrait"
            src={`assets/fighters/${left}-portrait.webp`}
            alt=""
            draggable={false}
            onLoad={finishImage}
            onError={finishImage}
          />
        </div>
        <div className="versus-art versus-art-right">
          <img
            className="versus-portrait"
            src={`assets/fighters/${right}-portrait.webp`}
            alt=""
            draggable={false}
            onLoad={finishImage}
            onError={finishImage}
          />
        </div>
        <p className="versus-stage">{STAGE.name.toUpperCase()}</p>
        <div className="versus-center" aria-hidden="true">
          <svg viewBox="-10 -10 175 90" className="versus-mark">
            <defs>
              <linearGradient id="versus-ink" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0.42" stopColor="#fffaf0" />
                <stop offset="0.43" stopColor="#ff714b" />
                <stop offset="1" stopColor="#ef4c37" />
              </linearGradient>
            </defs>
            <path d={VS_PATH} fill="url(#versus-ink)" />
          </svg>
          <span className="versus-count" key={countdown}>
            {countdown}
          </span>
        </div>
        <span className="sr-only">Match starts in {countdown}.</span>
        <div className="versus-name versus-name-left" style={nameSize(left)}>
          <strong>{fighterName(left)}</strong>
          <span>{leftTitle}</span>
        </div>
        <div className="versus-name versus-name-right" style={nameSize(right)}>
          <strong>{fighterName(right)}</strong>
          <span>{rightTitle}</span>
        </div>
        {loaded < 2 && (
          <div
            className="versus-loading"
            aria-label="Loading fighter portraits"
          >
            <span>LOADING…</span>
            <progress value={loaded} max={2} />
          </div>
        )}
      </div>
    </section>
  );
}
