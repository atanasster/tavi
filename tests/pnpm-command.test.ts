import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, describe, expect, it, vi } from "vitest";

import { temporaryDirectories } from "@tavi/test-support";

import { startingPnpm } from "../scripts/pnpm-command.mjs";

const directories = temporaryDirectories();
afterAll(() => directories.cleanup());

/** A file at `name` in a folder of its own: the wrapper checks it exists, and never runs it here. */
function entry(name: string): string {
  const path = join(directories.create("tavi-pnpm-entry-"), name);
  writeFileSync(path, "");
  return path;
}

describe("the pnpm that started a script", () => {
  it("is taken as a native binary, corepack's pnpm-native included", () => {
    for (const name of ["pnpm", "pnpm-native", "pnpm.exe"]) {
      const path = entry(name);
      expect(startingPnpm(path)).toEqual([path, []]);
    }
  });

  it("is run by this Node when it is a JavaScript entry", () => {
    const path = entry("pnpm.cjs");
    expect(startingPnpm(path)).toEqual([process.execPath, [path]]);
  });

  it("is refused when npm started the script, or nothing names it", () => {
    expect(startingPnpm(entry("npm-cli.js"))).toBeUndefined();
    // Nothing names it: no argument, and no `npm_execpath` (the test's own run sets one).
    vi.stubEnv("npm_execpath", undefined);
    try {
      expect(startingPnpm()).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
