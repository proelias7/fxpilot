import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import Control from "./Control";
import { isControlWindow } from "./api";
import "./app.css";

if (isControlWindow) document.documentElement.dataset.view = "control";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isControlWindow ? <Control /> : <App />}
  </React.StrictMode>,
);
