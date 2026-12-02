import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { compileCacheDirectory } from "../../src/shared/compile-cache.js";
import { defaultDataDirectory } from "../../src/shared/data-directory.js";

describe("compileCacheDirectory", () => {
  it("is a per-user cache folder on each platform, never the data directory", () => {
    expect(compileCacheDirectory({}, "linux", "/home/p")).toBe(join("/home/p", ".cache", "tavi", "compile"));
    expect(compileCacheDirectory({}, "darwin", "/Users/p")).toBe(join("/Users/p", "Library", "Caches", "tavi", "compile"));
    expect(compileCacheDirectory({ LOCALAPPDATA: "C:\\L" }, "win32", "C:\\p")).toBe(join("C:\\L", "tavi-cache", "compile"));
    expect(compileCacheDirectory({}, "win32", "C:\\p")).toBe(join("C:\\p", "AppData", "Local", "tavi-cache", "compile"));
    expect(compileCacheDirectory({ XDG_CACHE_HOME: "/c", TAVI_DATA_DIR: "/d" }, "linux", "/home/p")).toBe(join("/c", "tavi", "compile"));
    // A relative XDG folder is ignored, as the spec says; Node's own variable wins.
    expect(compileCacheDirectory({ XDG_CACHE_HOME: "c" }, "linux", "/home/p")).toBe(join("/home/p", ".cache", "tavi", "compile"));
    expect(compileCacheDirectory({ NODE_COMPILE_CACHE: "/n" }, "linux", "/home/p")).toBe("/n");
  });

  it("is never inside the default data directory, which Node would make as the cache's parent", () => {
    for (const [platform, home, env] of [
      ["linux", "/home/p", {}],
      ["darwin", "/Users/p", {}],
      ["win32", "C:\\p", { LOCALAPPDATA: "C:\\L" }],
      ["win32", "C:\\p", {}],
    ] as const) {
      const inside = relative(defaultDataDirectory(env, platform, home), compileCacheDirectory(env, platform, home));
      expect(inside.startsWith(".."), `${platform} ${JSON.stringify(env)}`).toBe(true);
    }
  });
});
