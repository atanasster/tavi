import { describe, expect, it } from "vitest";

import { summarizeLoads, thirdPartyPackages } from "../scripts/serve-loads.mjs";

const packageOf = (url: string): string =>
  url.startsWith("node:") ? "node (built-in)" : url.includes("/zod/") ? "zod" : url.includes("/cli/") ? "@tavi/cli" : "(other)";

describe("serve-loads' listing", () => {
  const records = [
    { url: "file:///w/apps/cli/dist/executable.mjs", format: "module", bytes: 100, at: 1010 },
    { url: "node:fs", format: "builtin", bytes: 0, at: 1011 },
    { url: "file:///w/node_modules/zod/v4/index.js", format: "module", bytes: 400, at: 1050 },
    { url: "file:///w/node_modules/zod/v3/index.cjs", format: "commonjs", bytes: 300, at: 1200 },
    { url: "file:///w/elsewhere.mjs", format: null, bytes: 5, at: 1300 },
  ];

  it("splits what loaded before and after ready, and sums each package largest first", () => {
    const summary = summarizeLoads(records, { startedAt: 1000, readyAt: 1100, packageOf });
    expect(summary.totals).toEqual({
      modules: 5,
      bytes: 805,
      beforeReady: { modules: 3, bytes: 500 },
      afterReady: { modules: 2, bytes: 305 },
    });
    expect(summary.packages[0]).toEqual({
      package: "zod",
      modules: 2,
      bytes: 700,
      formats: { module: 1, commonjs: 1 },
      firstLoadMs: 50,
      beforeReady: 1,
      afterReady: 1,
    });
    // A listing names a module from its package folder down, not by this machine's folders.
    expect(summary.files.map((file) => file.path)).toContain("zod/v3/index.cjs");
    expect(summary.files.find((file) => file.path === "/w/elsewhere.mjs")?.format).toBe("unknown");
  });

  it("counts everything as before ready when there is no ready time", () => {
    expect(summarizeLoads(records, { startedAt: 1000, packageOf }).totals.afterReady).toEqual({ modules: 0, bytes: 0 });
  });

  it("lists only npm packages as third-party", () => {
    expect(thirdPartyPackages(summarizeLoads(records, { startedAt: 1000, packageOf }))).toEqual(["zod"]);
  });
});
