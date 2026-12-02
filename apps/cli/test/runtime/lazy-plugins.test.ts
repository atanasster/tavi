import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * A plugin the owner loads only while it is on is never in the owner's static import graph: it is reached only by
 * an `await import()` inside the branch that checks the plugin is enabled. This walks the static imports from the
 * binary's entry, the CLI's `main.ts` (which the entry reaches only by `await import()`, and which the owner process
 * loads too) and the owner's (type-only imports aside), and holds the lazy plugins out of them.
 */

const src = resolve(dirname(fileURLToPath(import.meta.url)), "../../src");
/** Loaded only when enabled: `runtime/tools.ts` imports their hosts inside the plugin's own branch. */
const LAZY_PACKAGES = ["@tavi/plugin-flights", "@tavi/plugin-desktop"];
const STATIC_IMPORT = /^\s*(?:import|export)\s+(?!type\b)(?:[^;'"]*?\sfrom\s+)?["']([^"']+)["']/gmu;

function staticGraph(entries: readonly string[]): Map<string, readonly string[]> {
  const graph = new Map<string, readonly string[]>();
  const pending = [...entries];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (graph.has(file)) continue;
    const specifiers = [...readFileSync(file, "utf8").matchAll(STATIC_IMPORT)].map((match) => match[1]!);
    graph.set(file, specifiers);
    for (const specifier of specifiers) {
      if (!specifier.startsWith(".")) continue;
      const target = join(dirname(file), specifier.replace(/\.js$/u, ".ts"));
      if (existsSync(target)) pending.push(target);
      else if (existsSync(target.replace(/\.ts$/u, ".tsx"))) pending.push(target.replace(/\.ts$/u, ".tsx"));
    }
  }
  return graph;
}

describe("the owner's lazy plugins", () => {
  it("are out of the binary's static import graph", () => {
    // The binary loads each command lazily; `tavi serve` is the owner, its composition is the rest.
    const graph = staticGraph([join(src, "bin/executable.ts"), join(src, "main.ts"), join(src, "server/serve.ts")]);
    // The walk reaches the owner: the test is not passing by reading nothing.
    expect([...graph.keys()].some((file) => file.endsWith("runtime/tools.ts"))).toBe(true);
    const reached = [...graph].flatMap(([file, specifiers]) =>
      specifiers
        .filter((specifier) => LAZY_PACKAGES.some((name) => specifier === name || specifier.startsWith(`${name}/`)))
        .map((specifier) => `${file.slice(src.length + 1)} → ${specifier}`),
    );
    expect(reached).toEqual([]);
  });
});
