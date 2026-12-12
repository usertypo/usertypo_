import { useEffect, useRef, useState } from "react";
import { fighterName, type Fighter } from "../shared/game";

type Props = {
  fighter: Fighter;
  onPlay: (mode: "practice" | "friends") => void;
  onControls: () => void;
  onProfile: () => void;
  onHistory: () => void;
  sound: boolean;
  onSound: () => void;
  botSpeed: number;
  onBotSpeed: (value: number) => void;
  blocked: boolean;
};

// On usertypo_ the game runs in an iframe: leave to the site's minigames page.
const leaveGame = () => {
  (window.top ?? window).location.href = "/minigames";
};
export default function TitleMenu(props: Props) {
  const [selected, setSelected] = useState(1);
  const [options, setOptions] = useState(false);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const items = [
    {
      label: "Play online",
      description: "Create a private arena or join a friend’s challenge.",
      action: () => props.onPlay("friends"),
    },
    {
      label: "Versus computer",
      description:
        "Pick your fighter, choose the computer’s speed, and enter the arena.",
      action: () => props.onPlay("practice"),
    },
    {
      label: "Controls",
      description:
        "Learn the keys, build your combos, and land the finishing blow.",
      action: props.onControls,
    },
    {
      label: "Options",
      description: "Set your sound and preferred computer typing speed.",
      action: () => setOptions((value) => !value),
    },
    {
      label: "Player profile",
      description: "Choose the name your opponent sees. Saved on this device.",
      action: props.onProfile,
    },
    {
      label: "Battle log",
      description:
        "Look back at your recent fights, accuracy, and typing speed.",
      action: props.onHistory,
    },
    {
      label: "Back to games",
      description: "Return to the minigames homepage.",
      action: () => {
        leaveGame();
      },
    },
  ];
  useEffect(() => {
    const navigate = (event: KeyboardEvent) => {
      if (
        props.blocked ||
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLSelectElement
      )
        return;
      const direction = ["ArrowDown", "s", "S"].includes(event.key)
        ? 1
        : ["ArrowUp", "w", "W"].includes(event.key)
          ? -1
          : 0;
      if (direction) {
        event.preventDefault();
        const next =
          (selected + direction + buttons.current.length) %
          buttons.current.length;
        setSelected(next);
        if (next !== 3) setOptions(false);
        buttons.current[next]?.focus();
      } else if (event.key === "Escape") {
        event.preventDefault();
        if (options) setOptions(false);
        else leaveGame();
      } else if (
        event.key === "Enter" &&
        !buttons.current.includes(
          document.activeElement as HTMLButtonElement,
        ) &&
        !(event.target instanceof HTMLButtonElement)
      ) {
        event.preventDefault();
        buttons.current[selected]?.click();
      }
    };
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  }, [selected, options, props.blocked]);

  return (
    <section
      className="fighter-title"
      aria-label="Type Fighter main menu"
      inert={props.blocked}
      aria-hidden={props.blocked ? true : undefined}
    >
      <div className="title-content">
        <header className="title-heading">
          <p>KEYCLASH</p>
          <h1>TYPE FIGHTER</h1>
          <div className="title-status">PRACTICE & ONLINE FRIEND BATTLES</div>
        </header>
        <nav className="title-choices" aria-label="Game menu">
          {items.map((item, index) => (
            <button
              key={item.label}
              ref={(el) => {
                buttons.current[index] = el;
              }}
              className={index === selected ? "highlighted" : ""}
              onFocus={() => {
                setSelected(index);
                if (index !== 3) setOptions(false);
              }}
              onMouseEnter={() => {
                setSelected(index);
                if (index !== 3) setOptions(false);
              }}
              onClick={item.action}
            >
              <span aria-hidden="true" className="title-cursor">
                »
              </span>
              {item.label}
            </button>
          ))}
        </nav>
        <div className="title-description" aria-live="polite">
          {options ? (
            <div className="title-options">
              <button onClick={props.onSound}>
                Sound: {props.sound ? "On" : "Off"}
              </button>
              <label htmlFor="title-bot-speed">
                Computer speed: {props.botSpeed} WPM
              </label>
              <input
                id="title-bot-speed"
                type="range"
                min="15"
                max="100"
                step="5"
                value={props.botSpeed}
                onChange={(e) => props.onBotSpeed(Number(e.target.value))}
              />
            </div>
          ) : (
            <p>{items[selected].description}</p>
          )}
        </div>
        <footer className="title-keys">
          ↑ / ↓ : SELECT <span>·</span> ENTER : CONFIRM <span>·</span> ESC :
          BACK
        </footer>
      </div>
      <figure
        className="title-character"
        aria-label={fighterName(props.fighter)}
      >
        <img
          src={`assets/fighters/${props.fighter}-portrait.webp`}
          alt={fighterName(props.fighter)}
          draggable={false}
        />
        <figcaption>{fighterName(props.fighter)}</figcaption>
      </figure>
    </section>
  );
}
