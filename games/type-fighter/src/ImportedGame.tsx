import { useEffect, useRef } from "react";
import type { ImportedGameId } from "./GamePreview";

export default function ImportedGame({ game }: { game: ImportedGameId }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const name = { "tile-type": "Tile Type", "tug-of-type": "Tug of Type", "type-bomb": "Type Bomb", "type-shooter": "Type Shooter" }[game];
  useEffect(() => {
    const back = (event: MessageEvent) => {
      if (event.origin !== location.origin || event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === "keyclash:minigame-back") location.hash = "";
    };
    window.addEventListener("message", back);
    return () => window.removeEventListener("message", back);
  }, []);
  return (
    <section className="imported-game-shell" aria-label={name}>
      <iframe
        key={game}
        ref={frame}
        className="imported-game-frame"
        src={`/vendor/usertypo/index.html?game=${game}`}
        title={name}
        allow="fullscreen"
      />
    </section>
  );
}
