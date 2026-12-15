import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * `@anthropic-ai/sandbox-runtime` (and the zod 3 it brings) loads at its first
 * use, through `srt-module.ts`, never when the owner imports this package:
 * only that module and the host process, a child of its own, may load its
 * entry. Type imports, and its zod-free `dist/sandbox/*` helpers, are fine.
 */
const SRT = "@anthropic-ai/sandbox-runtime";
const src = join(import.meta.dirname, "..", "src");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sourceFiles(join(directory, entry.name)) : entry.name.endsWith(".ts") ? [join(directory, entry.name)] : [],
  );
}

/** Every specifier of srt a module loads at import: value imports, re-exports and bare imports (type-only ones aside). */
function srtSpecifiers(text: string): string[] {
  const loads = /^\s*(?:import|export)\s+(?!type\b)(?:[^;'"]*?\bfrom\s+)?["'](@anthropic-ai\/sandbox-runtime(?:\/[^"']*)?)["']/gm;
  return [...text.matchAll(loads)].map((match) => match[1] ?? "");
}

describe("sandbox-runtime loads lazily", () => {
  it("is loaded at import only for its zod-free dist/sandbox helpers, outside srt-module.ts and the host process", () => {
    const eager = sourceFiles(src)
      .filter((file) => !/[/\\](srt-module|host-process|mxc-child)\.ts$/.test(file))
      .flatMap((file) => srtSpecifiers(readFileSync(file, "utf8")).map((specifier) => `${file}: ${specifier}`))
      .filter((load) => !new RegExp(`${SRT}/dist/sandbox/[\\w-]+\\.js$`).test(load));
    expect(eager).toEqual([]);
    expect(readFileSync(join(src, "srt-module.ts"), "utf8")).toContain(`createRequire(import.meta.url)("${SRT}")`);
  });

  it("finds the forms that would load it eagerly", () => {
    expect(srtSpecifiers(`export * from "${SRT}";\nimport "${SRT}/dist/index.js";\nexport { a } from "${SRT}";`)).toHaveLength(3);
    expect(srtSpecifiers(`import type { A } from "${SRT}";\nexport type { B } from "${SRT}";`)).toEqual([]);
  });

  it("keeps the dist/sandbox helpers it loads at import clear of zod and srt's entry", () => {
    const require = createRequire(join(src, "egress.ts"));
    const root = dirname(require.resolve(`${SRT}/package.json`));
    const helpers = sourceFiles(src)
      .flatMap((file) => srtSpecifiers(readFileSync(file, "utf8")))
      .filter((specifier) => specifier.includes("/dist/sandbox/"))
      .map((specifier) => join(root, specifier.slice(SRT.length + 1)));
    expect(helpers.length).toBeGreaterThan(0);
    const seen = new Set<string>();
    const reached: string[] = [];
    for (const pending = [...helpers]; pending.length > 0; ) {
      const file = pending.pop() ?? "";
      if (seen.has(file)) continue;
      seen.add(file);
      for (const [, specifier = ""] of readFileSync(file, "utf8").matchAll(
        /^\s*(?:import|export)\s+(?:[^;'"]*?\bfrom\s+)?["']([^"']+)["']/gm,
      )) {
        if (specifier.startsWith(".")) pending.push(resolve(dirname(file), specifier));
        else if (!specifier.startsWith("node:")) reached.push(specifier);
      }
    }
    expect(reached.filter((specifier) => /zod/.test(specifier))).toEqual([]);
    expect([...seen].filter((file) => file === join(root, "dist", "index.js"))).toEqual([]);
  });
});
