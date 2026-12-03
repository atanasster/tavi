import { afterEach, describe, expect, it, vi } from "vitest";

import { randomId } from "../../src/lib/random-id.js";
import { sha256Hex } from "../../src/lib/sha256.js";

/** A page served over plain HTTP on the network (`tavi device ui --listen`) has no `crypto.subtle` nor `crypto.randomUUID`. */
function plainHttpPage(): void {
  vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a page served over plain HTTP", () => {
  it("still makes random ids", () => {
    plainHttpPage();
    const ids = new Set(Array.from({ length: 50 }, () => randomId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{32}$/);
  });

  it("checks a download's SHA-256 as crypto.subtle does", async () => {
    const samples = [0, 1, 55, 56, 63, 64, 65, 1000].map((length) => Uint8Array.from({ length }, (_, i) => (i * 31 + 7) % 256));
    const expected = await Promise.all(samples.map((bytes) => sha256Hex(bytes)));
    plainHttpPage();
    expect(globalThis.crypto.subtle).toBeUndefined();
    expect(await Promise.all(samples.map((bytes) => sha256Hex(bytes)))).toEqual(expected);
    expect(expected[0]).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});
