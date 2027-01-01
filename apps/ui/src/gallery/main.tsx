import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { setLocale, storedLocale } from "../lib/i18n.js";
import "../styles/index.css";
import "./gallery.css";
import { Gallery } from "./Gallery.js";
import { MADE_UP_HOME } from "./made-up-home.js";

/**
 * The gallery's page (`pnpm --filter @tavi/canvas run gallery`): built apart from the canvas and never served by
 * `tavi ui`. It asks no owner anything.
 */
const root = document.getElementById("root");
if (root !== null) {
  const only = new URLSearchParams(window.location.search).get("only") ?? undefined;
  // The page's own language, as the canvas would open in: the cards' words come from the same catalogue.
  void setLocale(storedLocale(), { keep: false }).finally(() =>
    createRoot(root).render(
      <StrictMode>
        <Gallery home={MADE_UP_HOME} only={only} />
      </StrictMode>,
    ),
  );
}
