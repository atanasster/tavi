import { fileURLToPath } from "node:url";

import { defineConfig, mergeConfig } from "vite";

import canvas from "./vite.config.js";

/**
 * The gallery of what a chat shows of the home (`src/gallery/`): the canvas's own cards over a home that nobody lives
 * in, in every way that one can stand, to look at and to take pictures of before and after a change to them. Built like
 * the canvas, from its stylesheet and its sources, but apart from it and into a folder that is not the package's: `tavi
 * ui` never serves it. Its addresses are relative, so any static server shows it from any folder.
 */
export default mergeConfig(
  canvas,
  defineConfig({
    root: fileURLToPath(new URL("gallery/", import.meta.url)),
    base: "./",
    publicDir: false,
    build: {
      outDir: fileURLToPath(new URL("../../.cache/home-gallery/", import.meta.url)),
      emptyOutDir: true,
    },
  }),
);
