import React from "react";
import { createRoot } from "react-dom/client";
import "./tokens.css";
import App from "./App.jsx";
import "./styles.css";
import "./workspace.css";
import "./assessment.css";
import "./proctoring.css";
import "./initial-exam-setup.css";
import "./exam-room.css";
import "./cv-update.css";
import "./interview.css";
import "./design-system.css";
import "./landing.css";
import "./app-shell.css";
import "./jobs.css";

// Non-render-blocking web fonts (BRW-15): index.html loads the stylesheet as
// media="print"; apply it once it has arrived.
const webfonts = document.getElementById("sb-webfonts");
if (webfonts && webfonts.media !== "all") {
  const apply = () => { webfonts.media = "all"; };
  if (webfonts.sheet) apply();
  else webfonts.addEventListener("load", apply, { once: true });
}

// Small compatibility shims for older Safari/Edge/Chromium builds.
if (typeof String.prototype.replaceAll !== "function") {
  Object.defineProperty(String.prototype, "replaceAll", {
    configurable: true,
    writable: true,
    value(search, replacement) {
      if (search instanceof RegExp) {
        if (!search.global)
          throw new TypeError("replaceAll must be called with a global RegExp");
        return this.replace(search, replacement);
      }
      return this.split(String(search)).join(String(replacement));
    },
  });
}
if (typeof Promise.allSettled !== "function") {
  Promise.allSettled = (promises) =>
    Promise.all(
      Array.from(promises, (promise) =>
        Promise.resolve(promise).then(
          (value) => ({ status: "fulfilled", value }),
          (reason) => ({ status: "rejected", reason }),
        ),
      ),
    );
}

// Public documentation is independent of session/workspace state. Normal links
// preserve the existing hash router and make /doc directly reloadable.
const DocumentationPage = React.lazy(() => import("./DocumentationPage.jsx"));
const isDocumentationPage = /^\/doc\/?$/.test(window.location.pathname);
createRoot(document.getElementById("root")).render(
  isDocumentationPage
    ? <React.Suspense fallback={<main className="wrap" role="status">Opening the product guide…</main>}><DocumentationPage /></React.Suspense>
    : <App />,
);
