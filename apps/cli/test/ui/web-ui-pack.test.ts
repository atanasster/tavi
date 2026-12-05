import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { temporaryDirectories } from "@tavi/test-support";
import { afterAll, describe, expect, it, vi } from "vitest";

import { EXIT, main } from "../../src/main.js";
import { capture } from "../support/attached-owner.js";

type CanvasDirectoryModule = typeof import("../../src/canvas-directory.js");

/** Node's answer for a package that is not installed, as `import.meta.resolve` throws it. */
function notInstalled(specifier: string): never {
  const name = specifier.split("/").slice(0, 2).join("/");
  throw Object.assign(new Error(`Cannot find package '${name}' imported from ${import.meta.url}`), { code: "ERR_MODULE_NOT_FOUND" });
}

const directories = temporaryDirectories({ prefix: "tavi-web-ui-pack-" });
afterAll(() => directories.cleanup());

/**
 * An install without the `web-ui` pack: the canvas's package faked missing (it is really there) and the CLI's own
 * copy absent. `builtCanvasDirectory`, called as the CLI calls it (no arguments), finds neither.
 */
vi.mock("../../src/canvas-directory.js", async (importOriginal) => {
  const actual = await importOriginal<CanvasDirectoryModule>();
  return {
    ...actual,
    builtCanvasDirectory: (...args: Parameters<CanvasDirectoryModule["builtCanvasDirectory"]>) =>
      args.length === 0
        ? actual.builtCanvasDirectory(notInstalled, join(directories.create(), "ui-dist"))
        : actual.builtCanvasDirectory(...args),
  };
});

describe("tavi ui without the web-ui pack", () => {
  it("is refused with how to install the pack, exit 4, before any owner is looked for", async () => {
    // No owner serves this data directory: the refusal is the pack's, not the owner's.
    const out = capture(true);
    const code = await main(["ui", "--data-dir", directories.create()], { io: out.io });
    expect(code).toBe(EXIT.unavailable);
    expect(out.stderr()).toBe("The web UI is not installed. Install it with: tavi plugins install web-ui\n");
    expect(out.stdout()).toBe("");
  });
});

describe("where the canvas is found", () => {
  const actual = async () => (await vi.importActual<CanvasDirectoryModule>("../../src/canvas-directory.js")).builtCanvasDirectory;

  /** A canvas package at `<root>/canvas`, with its `dist/` built or not, and the resolver that finds its manifest. */
  const canvasPackage = (built: boolean) => {
    const root = join(directories.create(), "canvas");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "package.json"), '{"name":"@tavi/canvas"}\n');
    if (built) {
      mkdirSync(join(root, "dist"));
      writeFileSync(join(root, "dist", "index.html"), "<!doctype html>\n");
    }
    const resolver = (specifier: string) =>
      specifier === "@tavi/canvas/package.json" ? pathToFileURL(join(root, "package.json")).href : notInstalled(specifier);
    return { dist: join(root, "dist"), resolver };
  };

  /** The CLI's own copy beside its `dist/`, there or not. */
  const bundledCopy = (present: boolean) => {
    const copy = join(directories.create(), "ui-dist");
    if (present) mkdirSync(copy);
    return copy;
  };

  it("prefers the @tavi/canvas package's dist to the CLI's own copy", async () => {
    const find = await actual();
    const canvas = canvasPackage(true);
    expect(find(canvas.resolver, bundledCopy(true))).toBe(canvas.dist);
  });

  it("falls back to the CLI's ui-dist when the package is not installed, or not built", async () => {
    const find = await actual();
    const copy = bundledCopy(true);
    expect(find(notInstalled, copy)).toBe(copy);
    expect(find(canvasPackage(false).resolver, copy)).toBe(copy);
  });

  it("finds none with neither", async () => {
    const find = await actual();
    expect(find(notInstalled, bundledCopy(false))).toBeUndefined();
    expect(find(canvasPackage(false).resolver, bundledCopy(false))).toBeUndefined();
  });

  it("throws a failure to resolve that is not the package's absence, copy or not", async () => {
    const find = await actual();
    const broken = Object.assign(new Error("Invalid package config /x/node_modules/@tavi/canvas/package.json"), {
      code: "ERR_INVALID_PACKAGE_CONFIG",
    });
    const resolver = () => {
      throw broken;
    };
    expect(() => find(resolver, bundledCopy(true))).toThrow(broken);
    // Another package missing (one the canvas's resolution went through) is not the canvas's absence either.
    expect(() => find(() => notInstalled("@tavi/other/package.json"), bundledCopy(true))).toThrow("Cannot find package '@tavi/other'");
  });

  it("finds the workspace's canvas package in a checkout, once it is built", async (ctx) => {
    const built = resolve(dirname(fileURLToPath(import.meta.url)), "../../../ui/dist");
    if (!existsSync(built)) return ctx.skip();
    expect((await actual())()).toBe(built);
  });
});
