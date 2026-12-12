import { useEffect, useRef, useState, type ReactNode } from "react";

export type ImportedGameId = "tile-type" | "tug-of-type" | "type-bomb" | "type-shooter";
type PreviewHandle = { stop: () => void };
type PreviewApi = {
  attach: (box: HTMLElement, game: ImportedGameId, options: { compact: boolean; fps: number }) => PreviewHandle | null;
};
type PreviewWindow = Window & { usertypoMinigamePreviews?: PreviewApi };
let loading: Promise<PreviewApi> | undefined;

function loadPreviews() {
  const existing = (window as PreviewWindow).usertypoMinigamePreviews;
  if (existing) return Promise.resolve(existing);
  if (!loading) {
    loading = new Promise<PreviewApi>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/vendor/usertypo/minigames/src/previews.js";
      script.onload = () => {
        const api = (window as PreviewWindow).usertypoMinigamePreviews;
        if (api) resolve(api);
        else reject(new Error("Preview renderer did not load"));
      };
      script.onerror = () => {
        script.remove();
        reject(new Error("Could not load game previews"));
      };
      document.head.appendChild(script);
    }).catch(error => {
      loading = undefined;
      throw error;
    });
  }
  return loading;
}

export default function GamePreview({ game, fallback }: { game: ImportedGameId; fallback: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let disposed = false;
    let handle: PreviewHandle | null = null;
    const element = box.current;
    setReady(false);
    loadPreviews().then(api => {
      if (disposed || !element) return;
      handle = api.attach(element, game, { compact: true, fps: 30 });
      setReady(!!handle);
    }).catch(() => { /* Keep the icon visible if a preview cannot load. */ });
    return () => {
      disposed = true;
      handle?.stop();
    };
  }, [game]);
  return (
    <>
      <div ref={box} className="imported-game-preview" data-preview={game} aria-hidden="true" />
      {!ready && fallback}
    </>
  );
}
