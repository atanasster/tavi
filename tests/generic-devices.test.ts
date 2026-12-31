import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
/**
 * Names of one device that a home of ours has: its sensor, its model, what it measures and what of it can be set. What Tavi
 * knows of any device is in the device's own description, so that the next one needs no line here.
 */
const OF_ONE_DEVICE = /bme680|gasResistance|air-sensor|temperature_offset|measure_now/iu;
/** Any board that measures may say that it can do so at once: the word is Tavi's own there, in its `Sampling` cluster, once. */
const SAMPLING_NOW = 'Now: { id: 0, word: "measure_now"';

describe("no device is known by name", () => {
  it("in Tavi, its page or its parts", () => {
    const sources = globSync(["apps/*/src/**/*.{ts,tsx}", "packages/**/src/**/*.{ts,tsx}"], {
      cwd: ROOT,
      exclude: (path) => /(?:^|\/)(?:node_modules|dist)(?:\/|$)/u.test(String(path)),
    });
    expect(sources.length).toBeGreaterThan(500);
    const naming = sources.filter((path) => OF_ONE_DEVICE.test(readFileSync(resolve(ROOT, path), "utf8").replace(SAMPLING_NOW, "")));
    expect(naming).toEqual([]);
  });
});
