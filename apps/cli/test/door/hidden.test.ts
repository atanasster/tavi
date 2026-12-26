import { describe, expect, it } from "vitest";

import { hiddenFromNetwork, type HidingHost } from "../../src/features/door/hidden.js";

const on = async (host: Partial<HidingHost>) =>
  await hiddenFromNetwork({ platform: "linux", release: "6.8.0-generic", run: async () => undefined, has: async () => false, ...host });
const WSL = "5.15.153.1-microsoft-standard-WSL2";

describe("why a new device may not find this Tavi", () => {
  it("is nothing that can be told on an ordinary computer", async () => {
    expect(await on({})).toBeUndefined();
    expect(await on({ platform: "darwin", has: async () => true })).toBeUndefined();
  });

  it("is WSL2, unless its network is the mirrored one", async () => {
    expect(await on({ release: WSL })).toBe("wsl");
    expect(await on({ release: WSL, run: async () => "nat\n" })).toBe("wsl");
    expect(await on({ release: WSL, run: async () => "mirrored\n" })).toBeUndefined();
  });

  it("is a container, Docker's or Podman's, whatever runs it", async () => {
    for (const mark of ["/.dockerenv", "/run/.containerenv"])
      expect(await on({ release: WSL, has: async (path) => path === mark })).toBe("container");
  });
});
