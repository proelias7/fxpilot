import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import Control from "./Control";
import { isControlWindow } from "./api";
// Fontes do design system da página (offline, dentro do app).
import "@fontsource/nunito/400.css";
import "@fontsource/nunito/600.css";
import "@fontsource/nunito/700.css";
import "@fontsource/geist-mono/400.css";
import "./app.css";

if (isControlWindow) document.documentElement.dataset.view = "control";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isControlWindow ? <Control /> : <App />}
  </React.StrictMode>,
);
