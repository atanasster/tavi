import { defineConfig } from "tsdown";

import { oneByteOutput } from "../../scripts/tsdown-preset.mjs";
export default defineConfig({
  entry: {
    heartbeat: "src/heartbeat/index.ts",
    ideas: "src/ideas/index.ts",
    memory: "src/memory/index.ts",
    onboarding: "src/onboarding/index.ts",
  },
  format: ["esm"],
  platform: "node",
  dts: true,
  clean: true,
  sourcemap: true,
  target: "node22",
  ...oneByteOutput({ utf8Chunks: ["ideas"] }),
});
