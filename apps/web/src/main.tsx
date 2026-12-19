import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@/styles/foundation.css";
import "@/styles/materials.css";
import "@/styles/silan-motion.css";
import "@/styles/silan-ui-icons.css";
import "@/styles/silan-agent-motion.css";
import { App } from "@/App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
