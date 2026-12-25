import { PAIRING_CODE_MS } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { createPairingCodes } from "../../src/shared/pairing-codes.js";

function pairing() {
  let ms = Date.parse("2027-01-01T00:00:00Z");
  return { codes: createPairingCodes(() => ms), later: (by: number) => (ms += by) };
}
/** A code that is not `code`. */
const not = (code: string): string => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

describe("a pairing code", () => {
  it("is six digits, lets one board in, and is spent", () => {
    const { codes } = pairing();
    const { code, expiresAt } = codes.begin("greenhouse");
    expect(code).toMatch(/^\d{6}$/);
    expect(expiresAt).toEqual(Date.parse("2027-01-01T00:10:00Z"));
    expect(codes.take(code)?.name).toBe("greenhouse");
    expect(codes.take(code)).toBeUndefined();
  });

  it("is good for ten minutes, and until another is given for the same device", () => {
    const { codes, later } = pairing();
    const first = codes.begin("greenhouse");
    const second = codes.begin("greenhouse");
    if (first.code !== second.code) expect(codes.take(first.code)).toBeUndefined();
    later(PAIRING_CODE_MS - 1);
    expect(codes.take(second.code)?.name).toBe("greenhouse");
    const third = codes.begin("greenhouse");
    later(PAIRING_CODE_MS);
    expect(codes.take(third.code)).toBeUndefined();
  });

  it("is void with every other one after five wrong tries in a row, and not after four", () => {
    const { codes } = pairing();
    const { code } = codes.begin("greenhouse");
    for (let n = 0; n < 4; n += 1) expect(codes.take(not(code))).toBeUndefined();
    expect(codes.take(code)?.name).toBe("greenhouse");
    const [one, two] = [codes.begin("greenhouse"), codes.begin("hall")];
    const wrong = [not(one.code), not(not(one.code)), not(not(not(one.code)))].find((guess) => guess !== two.code) ?? "";
    for (let n = 0; n < 5; n += 1) codes.take(wrong);
    expect([codes.take(one.code), codes.take(two.code)]).toEqual([undefined, undefined]);
  });

  it("takes nothing that is not a code, and none of a device that was removed", () => {
    const { codes } = pairing();
    const { code } = codes.begin("greenhouse");
    expect([codes.take(""), codes.take(`${code}0`)]).toEqual([undefined, undefined]);
    codes.forget("greenhouse");
    expect(codes.take(code)).toBeUndefined();
  });

  it("may be put back when it let nobody in, unless there is another by then", () => {
    const { codes } = pairing();
    codes.begin("greenhouse");
    const taken = codes.take(codes.waiting()[0]?.code ?? "");
    if (taken === undefined) throw new Error("it was not taken");
    codes.restore(taken);
    expect(codes.take(taken.code)?.name).toBe("greenhouse");
    const next = codes.begin("greenhouse");
    codes.restore(taken);
    expect(codes.waiting()).toEqual([next]);
  });
});
