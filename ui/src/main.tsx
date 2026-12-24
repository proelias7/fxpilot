import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import Draw from "./Draw";
import GameActions from "./GameActions";
import { actionsPlayer, isDrawWindow, keepAlive } from "./api";
// Fontes do design system da página (offline, dentro do app).
import "@fontsource/nunito/400.css";
import "@fontsource/nunito/600.css";
import "@fontsource/nunito/700.css";
import "@fontsource/geist-mono/400.css";
import "./app.css";

if (isDrawWindow) document.documentElement.dataset.view = "draw";
if (actionsPlayer) document.documentElement.dataset.view = "actions";
if (!isDrawWindow && !actionsPlayer) void keepAlive();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isDrawWindow ? <Draw /> : actionsPlayer ? <GameActions player={actionsPlayer} /> : <App />}
  </React.StrictMode>,
);
