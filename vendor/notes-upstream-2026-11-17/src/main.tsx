// The app's collections, declared before anything opens one.
import app from "../schema";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { PublishedApp } from "./app/PublishedApp";
import { ErrorBoundary } from "./app/ErrorBoundary";
import { UiProvider } from "./app/ui-context";
import { WorkspaceProvider } from "./app/workspace-context";
import "./styles/index.css";

/* Two boundaries, so a render error never leaves a blank window. One inside
   the workspace, around what draws it: the workspace stays open behind the
   message and goes on saving what was written. One outside everything, for
   an error in the workspace itself: Try again opens it afresh.

   A page at a publication's link, `/@<handle>/<name>`, is that page alone,
   read through its publication (spec/notes-publish). */
const root = createRoot(document.getElementById("root")!);
if (app.publication.link()) {
  root.render(
    <StrictMode>
      <ErrorBoundary>
        <PublishedApp />
      </ErrorBoundary>
    </StrictMode>,
  );
} else root.render(
  <StrictMode>
    <ErrorBoundary>
      <WorkspaceProvider>
        <ErrorBoundary>
          <UiProvider>
            <App />
          </UiProvider>
        </ErrorBoundary>
      </WorkspaceProvider>
    </ErrorBoundary>
  </StrictMode>,
);
