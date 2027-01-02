import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ItemMenus } from "./components/ItemMenu";
import "./index.css";

window.addEventListener("unhandledrejection", (event) => {
  console.error("[UnhandledRejection]", event.reason);
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary fullScreen label="Dragonwilds: Sync">
      <ItemMenus><App /></ItemMenus>
    </ErrorBoundary>
  </React.StrictMode>
);
