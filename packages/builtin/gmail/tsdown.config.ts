import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/descriptor.ts", "src/connector.ts", "src/tools.ts", "src/channel.ts"],
  format: ["esm"],
  platform: "node",
  dts: true,
  clean: true,
  sourcemap: true,
  target: "node22",
});
