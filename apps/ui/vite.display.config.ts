import { fileURLToPath } from "node:url";

import { defineConfig } from "vite";

/**
 * The face page (`/display/` on the web canvas's address), a screen on the LAN: built apart from the canvas, with no
 * React and nothing of the canvas's chunks, so a tablet loads it small. It takes from `@tavi/contracts` the face alone
 * (`@tavi/contracts/face`, its sources) and only types of the rest. Built into `dist/display/` after the canvas.
 */
export default defineConfig({
  root: fileURLToPath(new URL("display/", import.meta.url)),
  base: "/display/",
  resolve: {
    alias: [
      { find: /^@tavi\/contracts\/face$/, replacement: fileURLToPath(new URL("../../packages/contracts/src/face.ts", import.meta.url)) },
    ],
  },
  build: {
    outDir: fileURLToPath(new URL("dist/display/", import.meta.url)),
    emptyOutDir: true,
    assetsDir: "assets",
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    sourcemap: false,
    target: "es2022",
  },
});
