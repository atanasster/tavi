import { defineConfig } from "tsdown";

import { oneByteOutput } from "../../scripts/tsdown-preset.mjs";

export default defineConfig({
  tsconfig: "tsconfig.build.json",
  // `main` is the importable library surface; `executable` is the binary.
  entry: { main: "src/main.ts", executable: "src/bin/executable.ts" },
  format: ["esm"],
  platform: "node",
  dts: { sourcemap: true },
  clean: true,
  sourcemap: true,
  target: "node24",
  ...oneByteOutput(),
  // The add-ons are found where they are installed, beside Tavi, never built into it:
  // the pose add-on's child is a file of its own package. So is a pack's first-party package, which the CLI keeps as a
  // dev dependency (an install may leave the pack out) and loads only by `optionalImport`. Each is named exactly as it is
  // imported (a built-in channel's code by its `/channel` subpath): a name here also matching a subpath would keep that
  // subpath out even when `alwaysBundle` names it, so a pack's manifest or descriptor the catalog reads as data goes in
  // `alwaysBundle` and is inlined.
  deps: {
    neverBundle: [
      "better-sqlite3",
      "@tavi/pdf-ocr",
      "@tavi/matter",
      "@tavi/speech",
      "@tavi/video-pose",
      "@tavi/video-transcribe",
      "@tavi/plugin-sensors",
      "@tavi/plugin-router",
      "@tavi/plugin-guard",
      "@tavi/plugin-flights",
      "@tavi/plugin-desktop",
      "@tavi/plugin-collectors",
      "@tavi/plugin-video",
      "@tavi/plugin-pdf/host",
      "@tavi/plugin-browser/chromium",
      "@tavi/plugin-browser/identity",
      "@tavi/plugin-browser/live",
      "@tavi/plugin-browser/playwright",
      "@tavi/plugin-browser/render",
      "@tavi/plugin-site-skills",
      "@tavi/plugin-telegram/channel",
      "@tavi/plugin-gmail/channel",
      "@tavi/plugin-mailgun/channel",
    ],
    alwaysBundle: [
      "@tavi/plugin-router/manifest",
      "@tavi/plugin-guard/manifest",
      "@tavi/plugin-browser-view/manifest",
      "@tavi/plugin-telegram/descriptor",
      "@tavi/plugin-gmail/descriptor",
      "@tavi/plugin-mailgun/descriptor",
    ],
  },
});
