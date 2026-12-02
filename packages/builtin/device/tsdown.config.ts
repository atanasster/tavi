import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/speech.ts"],
  format: ["esm"],
  platform: "node",
  dts: true,
  clean: true,
  sourcemap: true,
  target: "node22",
});
