// Entry for the usertypo_ site: only the Type Fighter game (no Keyclash home
// page). Built by vite.usertypo.config.ts into ../../minigames/type-fighter-game/
// and shown in an iframe on /minigames/type-fighter.
import React, { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
const App = lazy(() => import("./App"));
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Suspense
      fallback={
        <div className="game-route-loading" role="status">
          Loading Type Fighter…
        </div>
      }
    >
      <App />
    </Suspense>
  </React.StrictMode>,
);
