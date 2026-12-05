import { defineConfig } from "tsdown";

import { oneByteOutput } from "../../../scripts/tsdown-preset.mjs";

export default defineConfig({
  entry: ["src/chromium.ts", "src/identity.ts", "src/live.ts", "src/playwright.ts", "src/render.ts"],
  format: ["esm"],
  platform: "node",
  dts: true,
  clean: true,
  sourcemap: true,
  target: "node24",
  ...oneByteOutput(),
});
