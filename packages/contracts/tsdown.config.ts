import { defineConfig } from "tsdown";

import { oneByteOutput } from "../../scripts/tsdown-preset.mjs";

export default defineConfig({
  entry: [
    "src/index.ts",
    "src/i18n.ts",
    "src/face.ts",
    "src/inbound-parts.ts",
    "src/locales/core.ts",
    "src/locales/core-bg.ts",
    "src/locales/core-server.ts",
    "src/locales/core-en.ts",
    "src/locales/core-canvas.ts",
    "src/locales/core-canvas-en.ts",
    "src/locales/core-canvas-bg.ts",
    "src/plugin-sdk.ts",
    "src/print-theme.ts",
    "src/schema-rules.ts",
    "src/thing-words.ts",
    "src/url-text.ts",
    "src/util.ts",
    "src/zod-util.ts",
  ],
  format: ["esm"],
  platform: "node",
  dts: true,
  clean: true,
  sourcemap: true,
  target: "node24",
  // The Bulgarian catalogues stay UTF-8: an escaped letter is six characters against two bytes.
  ...oneByteOutput({ utf8Chunks: ["core-bg", "core-canvas-bg"] }),
});
