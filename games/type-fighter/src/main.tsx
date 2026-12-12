import React, { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import GameHome from "./GameHome";
import "./styles.css";
const App = lazy(() => import("./App"));
const ImportedGame = lazy(() => import("./ImportedGame"));
type Route = "home" | "type-fighter" | "tile-type" | "tug-of-type" | "type-bomb" | "type-shooter";
const gameRoute = (): Route => {
  if (location.hash === "#/tile-type") return "tile-type";
  if (location.hash === "#/tug-of-type") return "tug-of-type";
  if (location.hash === "#/type-bomb") return "type-bomb";
  if (location.hash === "#/type-shooter") return "type-shooter";
  if (location.hash === "#/type-fighter" || new URLSearchParams(location.search).has("room")) return "type-fighter";
  return "home";
};
const names = { home: "Typing Minigames", "type-fighter": "Type Fighter", "tile-type": "Tile Type", "tug-of-type": "Tug of Type", "type-bomb": "Type Bomb", "type-shooter": "Type Shooter" };
function Router() {
  const [route, setRoute] = useState(gameRoute);
  useEffect(() => {
    const navigate = () => {
      setRoute(gameRoute());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  useEffect(() => {
    document.title = `${names[route]} — Keyclash`;
  }, [route]);
  return route !== "home" ? (
    <Suspense
      fallback={
        <div className="game-route-loading" role="status">
          Loading {names[route]}…
        </div>
      }
    >
      {route === "type-fighter" ? <App /> : <ImportedGame game={route} />}
    </Suspense>
  ) : (
    <GameHome />
  );
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Router />
  </React.StrictMode>,
);
