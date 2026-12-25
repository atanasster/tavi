import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { stylesheet } from "../css.js";

/**
 * `public/favicon.svg` is `TaviMark` with its colours written in: the same
 * shapes, painted in the `--mark-*` tokens' colours.
 */
const root = join(import.meta.dirname, "..", "..");
const favicon = readFileSync(join(root, "public", "favicon.svg"), "utf8");
const mark = readFileSync(join(root, "src", "ui", "TaviMark.tsx"), "utf8");

const shapes = (source: string): string[] => [...source.matchAll(/ d="([^"]+)"/g)].map((match) => match[1]!);

/** A token's `H S% L%` triplet as `#rrggbb`. */
function hexOf(token: string, css = stylesheet("tokens.css")): string {
  const value = new RegExp(`--${token}:\\s*([^;]+);`).exec(css)?.[1];
  if (value === undefined) throw new Error(`no --${token} in tokens.css`);
  const [h, s, l] = value.split(/\s+/).map((part) => Number.parseFloat(part)) as [number, number, number];
  const chroma = (1 - Math.abs((2 * l) / 100 - 1)) * (s / 100);
  const channel = (n: number): string => {
    const k = (n + h / 30) % 12;
    const c = l / 100 - (chroma / 2) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

describe("the home screen's icon", () => {
  const publicFile = (name: string): Buffer => readFileSync(join(root, "public", name));
  const icon = publicFile("icon.svg").toString("utf8");
  const manifest = JSON.parse(publicFile("manifest.webmanifest").toString("utf8")) as {
    readonly background_color: string;
    readonly theme_color: string;
    readonly icons: readonly { readonly src: string; readonly sizes: string; readonly type: string; readonly purpose: string }[];
  };
  /** A PNG's width and height, as its header says. */
  const sizeOf = (name: string): string => {
    const png = publicFile(name);
    expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
    return `${String(png.readUInt32BE(16))}x${String(png.readUInt32BE(20))}`;
  };

  it("is the mark on the page's background", () => {
    expect(shapes(icon).slice(1)).toEqual(shapes(mark));
    const background = hexOf("background");
    expect(icon).toContain(`<path fill="${background}" d="M0 0H64V64H0Z"/>`);
    expect([manifest.background_color, manifest.theme_color]).toEqual([background, background]);
  });

  it("is there in each size the manifest and the page name", () => {
    // What Android needs to install it: both sizes, and one it may cut to its own shape.
    const named = manifest.icons.map(({ sizes, purpose }) => `${sizes} ${purpose}`);
    expect(named).toEqual(expect.arrayContaining(["192x192 any", "512x512 any", "512x512 maskable"]));
    const html = readFileSync(join(root, "index.html"), "utf8");
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');
    for (const { src, sizes, type } of manifest.icons) {
      if (type === "image/png") expect(sizeOf(src.slice(1)), src).toBe(sizes);
      else expect([src, sizes]).toEqual(["/icon.svg", "any"]);
    }
    expect(sizeOf("apple-touch-icon.png")).toBe("180x180");
  });

  it("has the bar around it in the background of each theme", () => {
    const css = stylesheet("tokens.css");
    const dark = css.slice(css.indexOf("prefers-color-scheme: dark"));
    const html = readFileSync(join(root, "index.html"), "utf8");
    expect([...html.matchAll(/name="theme-color" content="([^"]+)"/gu)].map((match) => match[1])).toEqual([
      hexOf("background"),
      hexOf("background", dark),
    ]);
  });
});

describe("the favicon", () => {
  it("draws the mark's shapes", () => {
    expect(shapes(favicon)).toEqual(shapes(mark));
  });

  it("paints them in the mark's colours", () => {
    const colours = [...favicon.matchAll(/(?:fill|stroke)="(#[0-9a-f]{6})"/g)].map((match) => match[1]);
    expect(colours).toEqual([hexOf("mark"), hexOf("mark-leaf"), hexOf("mark-leaf"), hexOf("mark-sun")]);
  });
});
