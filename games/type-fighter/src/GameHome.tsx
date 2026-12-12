import { useEffect, useRef, useState } from "react";
import GamePreview, { type ImportedGameId } from "./GamePreview";

const games: { name: string; route: string; description: string; players: string; modes: string; icon: string; preview?: ImportedGameId }[] = [
  {
    name: "Tile Type",
    route: "#/tile-type",
    preview: "tile-type",
    description: "Type the falling tiles before they reach the bottom.",
    players: "1",
    modes: "Solo",
    icon: "keyboard",
  },
  {
    name: "Tug of Type",
    preview: "tug-of-type",
    route: "#/tug-of-type",
    description: "Out-type your rival to pull the rope to your side.",
    players: "2",
    modes: "Bot",
    icon: "players",
  },
  {
    name: "Type Bomb",
    route: "#/type-bomb",
    preview: "type-bomb",
    description: "Type the word to pass the bomb before it goes off.",
    players: "2",
    modes: "Bot",
    icon: "bomb",
  },
  {
    name: "Type Shooter",
    preview: "type-shooter",
    route: "#/type-shooter",
    description: "Type words to fire and blast what comes at you.",
    players: "1–2",
    modes: "Solo · Bot",
    icon: "target",
  },
  {
    name: "Type Fighter",
    route: "#/type-fighter",
    description: "Land hits by typing faster than your opponent.",
    players: "1–2",
    modes: "Solo · 2P",
    icon: "swords",
  },
];

function GameIcon({ kind }: { kind: string }) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      stroke="currentColor"
      strokeWidth="4.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === "keyboard" ? (
        <>
          <rect x="7" y="15" width="50" height="35" rx="4" />
          {[22, 30, 38].flatMap((y) =>
            [16, 24, 32, 40, 48].map((x) => (
              <path key={`${x}-${y}`} d={`M${x} ${y}h1`} />
            )),
          )}
          <path d="M23 44h18" />
        </>
      ) : kind === "players" ? (
        <>
          <circle cx="26" cy="20" r="10" />
          <path d="M6 53v-7c0-14 40-14 40 0v7H6ZM43 10c14 0 14 20 0 20M49 36c9 2 10 9 10 17h-6" />
        </>
      ) : kind === "target" ? (
        <>
          <path d="M32 7a25 25 0 1 0 22 13M32 17a15 15 0 1 0 13 9M32 7v25l8-7" />
          <circle cx="32" cy="32" r="4" />
        </>
      ) : kind === "bomb" ? (
        <>
          <circle cx="30" cy="38" r="18" />
          <path d="M37 21l5-8h9M49 6l3 4M56 13h4" />
        </>
      ) : (
        <>
          <path d="m13 6 10 2 29 34-10 10L8 18 6 8l7-2ZM51 6l-10 2L12 42l10 10 34-34 2-10-7-2Z" />
          <path d="m8 39 17 17M39 8l17 17M14 50l-6 8M50 50l8 8M39 39l17 17" />
        </>
      )}
    </svg>
  );
}

export default function GameHome() {
  const [notice, setNotice] = useState("");
  const grid = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [entered, setEntered] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    const element = grid.current;
    if (!element) return;
    let hoverTimer: ReturnType<typeof setTimeout>;
    let scrollTimer: ReturnType<typeof setTimeout>;
    let current: Element | null = null;
    let scrolling = false;
    let pointerX = -1;
    let pointerY = -1;
    const cardAt = (target: EventTarget | null) => {
      const card = target instanceof Element ? target.closest(".game-card") : null;
      return card && element.contains(card) ? card : null;
    };
    const arm = (card: Element | null) => {
      clearTimeout(hoverTimer);
      if (!card || scrolling) return;
      hoverTimer = setTimeout(() => {
        if (current === card && !scrolling) setHovered(card.getAttribute("data-game"));
      }, 100);
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType && event.pointerType !== "mouse") return;
      if (event.clientX === pointerX && event.clientY === pointerY) return;
      pointerX = event.clientX;
      pointerY = event.clientY;
      if (scrolling) return;
      const card = cardAt(event.target);
      if (card !== current) {
        setHovered(null);
        current = card;
        arm(card);
      }
    };
    const scroll = () => {
      scrolling = true;
      clearTimeout(hoverTimer);
      setHovered(null);
      current = null;
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        scrolling = false;
        if (pointerX < 0) return;
        current = cardAt(document.elementFromPoint(pointerX, pointerY));
        arm(current);
      }, 150);
    };
    const leave = () => {
      clearTimeout(hoverTimer);
      setHovered(null);
      current = null;
    };
    document.addEventListener("pointermove", move, { passive: true });
    document.addEventListener("scroll", scroll, { passive: true, capture: true });
    element.addEventListener("mouseleave", leave);
    return () => {
      clearTimeout(hoverTimer);
      clearTimeout(scrollTimer);
      document.removeEventListener("pointermove", move);
      document.removeEventListener("scroll", scroll, true);
      element.removeEventListener("mouseleave", leave);
    };
  }, []);
  return (
    <main className="games-home">
      <h1 className="sr-only">Typing minigames</h1>
      <div ref={grid} className="games-grid">
        {games.map((game) => {
          const playable = !!game.route;
          const fallback = (
            <>
              <GameIcon kind={game.icon} />
              <span>{playable ? "PLAY NOW" : "PREVIEW SOON"}</span>
            </>
          );
          const preview = game.preview ? <GamePreview game={game.preview} fallback={fallback} /> : fallback;
          return (
            <article
              className={`game-card ${entered.has(game.name) ? "" : "is-entering"} ${hovered === game.name ? "is-lifted" : ""}`}
              key={game.name}
              data-game={game.name}
              style={{ animationDelay: `${games.indexOf(game) * 60}ms` }}
              onAnimationEnd={event => {
                if (event.target === event.currentTarget)
                  setEntered(previous => new Set(previous).add(game.name));
              }}
            >
              {playable ? (
                <a
                  className="game-preview"
                  href={game.route}
                  aria-label={`Open ${game.name}`}
                >
                  {preview}
                </a>
              ) : (
                <div className="game-preview">{preview}</div>
              )}
              <h2>
                {playable ? (
                  <a href={game.route}>{game.name}</a>
                ) : (
                  game.name
                )}
              </h2>
              <p>{game.description}</p>
              <dl className="game-details">
                <div>
                  <dt>PLAYERS</dt>
                  <dd>{game.players}</dd>
                </div>
                <div>
                  <dt>MODES</dt>
                  <dd>{game.modes}</dd>
                </div>
              </dl>
              {playable ? (
                <a
                  className="game-play"
                  href={game.route}
                  aria-label={`Play ${game.name}`}
                >
                  <span aria-hidden="true">▷</span> Play
                </a>
              ) : (
                <button
                  className="game-play"
                  onClick={() =>
                    setNotice(
                      `${game.name} is coming soon. Type Fighter is ready to play.`,
                    )
                  }
                  aria-label={`Play ${game.name}`}
                >
                  <span aria-hidden="true">▷</span> Play
                </button>
              )}
            </article>
          );
        })}
      </div>
      {notice && (
        <div className="games-notice" role="status">
          {notice}
          <button
            onClick={() => setNotice("")}
            aria-label="Dismiss notification"
          >
            ×
          </button>
        </div>
      )}
    </main>
  );
}
