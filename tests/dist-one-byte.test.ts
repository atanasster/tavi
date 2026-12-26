import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { shiftMappings, unescapedSpans } from "../scripts/tsdown-preset.mjs";

/**
 * The packages built with `scripts/tsdown-preset.mjs` emit JavaScript V8 can keep one byte a character: no code
 * point above 255 in any built `.mjs`, except the chunks a package names as UTF-8 (its Bulgarian catalogues, where
 * an escaped letter would cost six characters against two bytes).
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Each package on the preset, with the chunk names (before the hash) it keeps in UTF-8. */
const PACKAGES: readonly { readonly dir: string; readonly utf8Chunks: readonly string[] }[] = [
  { dir: "packages/contracts", utf8Chunks: ["core-bg", "core-canvas-bg"] },
  { dir: "packages/runtime", utf8Chunks: [] },
  { dir: "packages/agent-host", utf8Chunks: [] },
  { dir: "packages/client", utf8Chunks: [] },
  { dir: "packages/joining", utf8Chunks: [] },
  { dir: "packages/node-kit", utf8Chunks: [] },
  { dir: "packages/child-kit", utf8Chunks: [] },
  { dir: "packages/channel-kit", utf8Chunks: [] },
  // A catalogue of ideas, a quarter of it Cyrillic: escaped it would cost more than two bytes a character.
  { dir: "packages/plugin-kit", utf8Chunks: ["ideas"] },
  { dir: "packages/sensors", utf8Chunks: [] },
  { dir: "apps/cli", utf8Chunks: [] },
  { dir: "packages/builtin/browser", utf8Chunks: [] },
  { dir: "packages/builtin/browser-view", utf8Chunks: [] },
  { dir: "packages/builtin/collectors", utf8Chunks: [] },
  { dir: "packages/builtin/defaults", utf8Chunks: [] },
  { dir: "packages/builtin/desktop", utf8Chunks: [] },
  { dir: "packages/builtin/device", utf8Chunks: [] },
  { dir: "packages/builtin/flights", utf8Chunks: [] },
  { dir: "packages/builtin/gmail", utf8Chunks: [] },
  { dir: "packages/builtin/guard", utf8Chunks: [] },
  { dir: "packages/builtin/limits", utf8Chunks: [] },
  { dir: "packages/builtin/local", utf8Chunks: [] },
  { dir: "packages/builtin/mailgun", utf8Chunks: [] },
  { dir: "packages/builtin/pdf", utf8Chunks: [] },
  { dir: "packages/builtin/router", utf8Chunks: [] },
  { dir: "packages/builtin/sandbox", utf8Chunks: [] },
  { dir: "packages/builtin/sensors", utf8Chunks: [] },
  { dir: "packages/builtin/site-skills", utf8Chunks: [] },
  { dir: "packages/builtin/telegram", utf8Chunks: [] },
  { dir: "packages/builtin/video", utf8Chunks: [] },
  { dir: "packages/builtin/worker", utf8Chunks: [] },
];

/** Whether `file` (relative to dist) is a chunk named in `utf8Chunks`: `core-bg-<hash>.mjs`, or an entry `locales/core-bg.mjs`. */
function isUtf8Chunk(file: string, utf8Chunks: readonly string[]): boolean {
  const base = file.split("/").at(-1) ?? "";
  return utf8Chunks.some((name) => new RegExp(`^${name}(-[A-Za-z0-9_-]{8})?\\.mjs$`).test(base));
}

/** The generated columns of a v3 source map, per line, decoded from base64 VLQ. */
function generatedColumns(mappings: string): number[][] {
  const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  return mappings.split(";").map((line) => {
    let column = 0;
    return line === ""
      ? []
      : line.split(",").map((segment) => {
          let value = 0;
          let shift = 0;
          for (const character of segment) {
            const digit = BASE64.indexOf(character);
            value += (digit & 31) << shift;
            if (digit & 32) shift += 5;
            else break;
          }
          column += value & 1 ? -(value >>> 1) : value >>> 1;
          return column;
        });
  });
}

function builtModules(dist: string): string[] {
  return readdirSync(dist, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".mjs"));
}

describe("one-byte build output", () => {
  for (const { dir, utf8Chunks } of PACKAGES) {
    const dist = join(root, dir, "dist");
    const built = existsSync(dist);
    if (!built && process.env["CI"]) throw new Error(`${dist} has no build in CI; build the workspace before this suite`);
    it.skipIf(!built)(`${dir}: no code point above 255 outside its UTF-8 chunks`, () => {
      const wide: string[] = [];
      for (const file of builtModules(dist)) {
        if (isUtf8Chunk(file, utf8Chunks)) continue;
        const text = readFileSync(join(dist, file), "utf8");
        const first = [...text].find((character) => (character.codePointAt(0) ?? 0) > 255);
        if (first !== undefined) wide.push(`${file} (${JSON.stringify(first)})`);
      }
      expect(wide).toEqual([]);
    });
    if (utf8Chunks.length === 0) continue;
    it.skipIf(!built)(`${dir}: each of its UTF-8 chunks is written in UTF-8`, () => {
      for (const name of utf8Chunks) {
        // The chunk itself, and an entry of the same name that only re-exports it, if there is one.
        const chunks = builtModules(dist).filter((file) => isUtf8Chunk(file, [name]));
        const written = chunks.filter((file) => /[^\x00-\xff]/u.test(readFileSync(join(dist, file), "utf8")));
        expect(written.length, `${name}: ${chunks.join(", ")}`).toBeGreaterThan(0);
      }
    });
    it.skipIf(!built)(`${dir}: its UTF-8 chunks' source maps stay within each line`, () => {
      const mapped = builtModules(dist).filter((name) => isUtf8Chunk(name, utf8Chunks) && existsSync(join(dist, `${name}.map`)));
      expect(mapped.length).toBeGreaterThan(0);
      for (const file of mapped) {
        const lines = readFileSync(join(dist, file), "utf8").split("\n");
        const map = JSON.parse(readFileSync(join(dist, `${file}.map`), "utf8")) as { mappings: string };
        const past = generatedColumns(map.mappings).flatMap((columns, line) =>
          columns.filter((column) => column > (lines[line]?.length ?? 0)).map((column) => `${line + 1}:${column}`),
        );
        expect(past, file).toEqual([]);
      }
    });
  }
});

describe("the preset's escapes", () => {
  it("writes back only escapes that are not themselves escaped and stand anywhere as a character", () => {
    // Built from parts: a linter would write the escapes of a literal as their characters.
    const u = (hex: string, slashes = 1) => `${"\\".repeat(slashes)}u${hex}`;
    const code = [`"${u("0430")}"`, `"${u("0431", 2)}"`, `/[${u("D800")}-${u("DBFF")}]/`, `"${u("2028")}"`, `"${u("0432", 3)}"`].join(" ");
    expect(unescapedSpans(code).map((span) => span.text)).toEqual([String.fromCharCode(0x430), String.fromCharCode(0x432)]);
  });

  it("moves the source map's generated columns left past each shortened escape", () => {
    // One line, segments at columns 0, 10 and 20; an escape at 2..8 becomes one character (5 fewer).
    const code = `ab\\u0430cdefghijklmnopqrstuvw`;
    const spans = unescapedSpans(code);
    expect(spans).toHaveLength(1);
    // "AAAA" is column 0; "UAAA" adds 10; "UAAA" adds 10 again.
    expect(shiftMappings("AAAA,UAAA,UAAA", code, spans)).toBe("AAAA,KAAA,UAAA");
  });

  it("moves columns past several escapes on a line, on later lines too, whatever a segment's field count", () => {
    const e = "\\u0430";
    // Line 1: escapes at 0..6 and 7..13; segments at 0 (1 field), 6 (4 fields), 13 (5 fields), 14.
    // Line 2: an escape at 1..7; a segment at 7.
    const code = `${e}x${e}yz\nq${e}w`;
    const spans = unescapedSpans(code);
    expect(spans).toHaveLength(3);
    // Columns 0, 6, 13, 14 become 0, 1, 3, 4; line 2's column 7 becomes 2.
    expect(shiftMappings("A,MAAA,OAAAA,C;O", code, spans)).toBe("A,CAAA,EAAAA,C;E");
  });

  it("moves a segment inside an escape to the escape's start", () => {
    const code = `ab\\u0430c`;
    // A segment at column 4, inside the escape at 2..8, lands on 2; one at 8 lands on 3.
    expect(shiftMappings("I,I", code, unescapedSpans(code))).toBe("E,C");
  });
});
