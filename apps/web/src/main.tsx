import "./polyfill";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import { registerSW } from "./lib/push";
import { isTeamDevice } from "./lib/lifeboat";

registerSW();
isTeamDevice(); // reads ?team=1 / ?team=0 on any page

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
