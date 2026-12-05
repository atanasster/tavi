import { defineConfig } from "tsdown";

import { oneByteOutput } from "../../../scripts/tsdown-preset.mjs";

export default defineConfig({
  entry: ["src/descriptor.ts", "src/connector.ts", "src/tools.ts", "src/channel.ts"],
  format: ["esm"],
  platform: "node",
  dts: true,
  clean: true,
  sourcemap: true,
  target: "node22",
  ...oneByteOutput(),
});
