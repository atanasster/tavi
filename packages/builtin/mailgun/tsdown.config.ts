import { defineConfig } from "tsdown";

import { oneByteOutput } from "../../../scripts/tsdown-preset.mjs";

export default defineConfig({
  entry: ["src/descriptor.ts", "src/channel.ts", "src/connector.ts", "src/inbound.ts", "src/webhook.ts"],
  format: ["esm"],
  platform: "node",
  dts: true,
  clean: true,
  sourcemap: true,
  target: "node22",
  ...oneByteOutput(),
});
