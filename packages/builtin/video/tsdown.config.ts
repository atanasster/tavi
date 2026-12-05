import { defineConfig } from "tsdown";

import { oneByteOutput } from "../../../scripts/tsdown-preset.mjs";
export default defineConfig({
  entry: ["src/index.ts", "src/internals.ts"],
  format: ["esm"],
  platform: "node",
  dts: true,
  clean: true,
  sourcemap: true,
  target: "node24",
  ...oneByteOutput(),
});
