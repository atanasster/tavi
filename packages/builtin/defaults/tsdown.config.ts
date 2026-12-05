import { defineConfig } from "tsdown";

import { oneByteOutput } from "../../../scripts/tsdown-preset.mjs";
export default defineConfig({
  entry: ["src/heartbeat.ts", "src/ideas.ts", "src/memory.ts", "src/onboarding.ts"],
  format: ["esm"],
  platform: "node",
  dts: true,
  clean: true,
  sourcemap: true,
  target: "node22",
  ...oneByteOutput(),
});
