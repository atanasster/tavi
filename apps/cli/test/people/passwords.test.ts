import type * as Crypto from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  hashPassword,
  needsRehash,
  PASSWORD_MAX,
  passwordCheckMs,
  passwordProblem,
  PASSWORDS_AT_ONCE,
  verifyPassword,
} from "../../src/features/people/passwords.js";

/** How many hashes are being worked out, the most there ever were together, what each was asked for, and how many are to fail. */
const load = vi.hoisted(() => ({ now: 0, most: 0, asked: [] as Record<string, unknown>[], failing: 0 }));
vi.mock("node:crypto", async (original) => {
  const crypto = await original<typeof Crypto>();
  const argon2: typeof crypto.argon2 = (algorithm, parameters, done) => {
    load.now += 1;
    load.most = Math.max(load.most, load.now);
    const { memory, passes, parallelism, tagLength, nonce } = parameters;
    load.asked.push({ algorithm, memory, passes, parallelism, tagLength, salt: (nonce as Uint8Array).byteLength });
    const fails = load.failing > 0;
    if (fails) load.failing -= 1;
    crypto.argon2(algorithm, parameters, (error, key) => {
      load.now -= 1;
      done(fails ? new Error("no memory") : error, key);
    });
  };
  return { ...crypto, argon2 };
});
afterEach(() => {
  load.most = 0;
  load.asked.length = 0;
  load.failing = 0;
});

/** `password` with the salt `somesalt`, from the test vectors of Argon2's reference implementation. */
const REFERENCE = "$argon2id$v=19$m=65536,t=2,p=1$c29tZXNhbHQ$CTFhFdXPJO1aFaMaO6Mm5c8y7cJHAph8ArZWb2GRPPc";

describe("a stored password", () => {
  it("is Argon2id as others write it", async () => {
    expect(await verifyPassword("password", REFERENCE)).toBe(true);
    expect(await verifyPassword("Password", REFERENCE)).toBe(false);
  });

  it("says its cost, never repeats, and is checked by what it says", async () => {
    const [first, second] = await Promise.all([hashPassword("three small green boats"), hashPassword("three small green boats")]);
    expect(first).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
    expect(first).not.toBe(second);
    expect(await verifyPassword("three small green boats", first)).toBe(true);
    expect(await verifyPassword("three small green boat", first)).toBe(false);
    expect([needsRehash(first), needsRehash(first.replace("m=19456", "m=9728")), needsRehash("?")]).toEqual([false, true, true]);
  });

  it("is the same password however the keyboard composed its letters", async () => {
    const stored = await hashPassword("caf\u00e9 au lait");
    expect(await verifyPassword("cafe\u0301 au lait", stored)).toBe(true);
  });

  it("matches nothing when it is missing, damaged, or asks for more than a host should give", async () => {
    const stored = await hashPassword("three small green boats");
    for (const bad of [
      undefined,
      "",
      "three small green boats",
      stored.replace("argon2id", "argon2i"),
      stored.slice(0, -8),
      stored.replace("m=19456", "m=65537"),
      stored.replace("p=1", "p=0"),
    ])
      expect(await verifyPassword("three small green boats", bad), String(bad)).toBe(false);
  });

  it("asks for the same work for a name nobody has as for a wrong password", async () => {
    const stored = await hashPassword("three small green boats");
    load.asked.length = 0;
    expect([await verifyPassword("not the password", stored), await verifyPassword("not the password", undefined)]).toEqual([false, false]);
    expect(load.asked).toHaveLength(2);
    expect(load.asked[1]).toEqual(load.asked[0]);
  });
});

describe("many at once", () => {
  it("works a few out together and lets the rest wait their turn", async () => {
    const answers = await Promise.all(Array.from({ length: 20 }, async () => await verifyPassword("x", undefined)));
    expect(answers).toEqual(Array.from({ length: 20 }, () => false));
    expect(load.most).toBe(PASSWORDS_AT_ONCE);
    // The places are given back.
    load.most = 0;
    await Promise.all(Array.from({ length: 6 }, async () => await verifyPassword("x", undefined)));
    expect(load.most).toBe(PASSWORDS_AT_ONCE);
  });

  it("gives a place back when a hash fails", async () => {
    load.failing = 4;
    const asked = await Promise.allSettled(Array.from({ length: 6 }, async () => await hashPassword("three small green boats")));
    expect(asked.filter((one) => one.status === "rejected")).toHaveLength(4);
    load.most = 0;
    await Promise.all(Array.from({ length: 6 }, async () => await verifyPassword("x", undefined)));
    expect(load.most).toBe(PASSWORDS_AT_ONCE);
  });

  it("refuses one more than may wait, and goes on with the others", async () => {
    const asked = await Promise.allSettled(Array.from({ length: 70 }, async () => await verifyPassword("x", undefined)));
    const refused = asked.filter((one) => one.status === "rejected");
    expect(refused).toHaveLength(70 - 64 - PASSWORDS_AT_ONCE);
    expect(refused[0]?.reason).toMatchObject({ code: "BUDGET_EXCEEDED" });
    expect(await verifyPassword("password", REFERENCE)).toBe(true);
  });
});

describe("how long a check takes", () => {
  it("is timed as a real one, once it has its turn", async () => {
    const waited = Promise.all(Array.from({ length: 12 }, async () => await verifyPassword("x", undefined)));
    const from = performance.now();
    const ms = await passwordCheckMs();
    const whole = performance.now() - from;
    await waited;
    expect(ms).toBeGreaterThan(0);
    expect(ms).toBeLessThan(whole);
    expect(load.most).toBe(PASSWORDS_AT_ONCE);
  });

  it("is not said while too many wait to time one, and nobody who waits is turned away for it", async () => {
    const asked = Promise.all(Array.from({ length: 64 + PASSWORDS_AT_ONCE }, async () => await verifyPassword("x", undefined)));
    expect(await passwordCheckMs()).toBeUndefined();
    await asked;
    expect(await passwordCheckMs()).toBeGreaterThan(0);
  });
});

describe("a new password", () => {
  it("is long enough and not too long, counted in characters", () => {
    expect(passwordProblem("seven77")).toBe("too-short");
    expect(passwordProblem("ключалка")).toBeUndefined();
    expect(passwordProblem("🦊🐻🐼🐨🐯🦁🐮")).toBe("too-short");
    expect(passwordProblem("🦊🐻🐼🐨🐯🦁🐮🐷")).toBeUndefined();
    expect(passwordProblem(`${"ab c".repeat(31)}wxyz`)).toBeUndefined();
    expect(passwordProblem("purple tea ".repeat(12))).toBe("too-long");
    expect("purple tea ".repeat(12).length).toBeGreaterThan(PASSWORD_MAX);
  });

  it("is none of the first anyone would try, however it is dressed", () => {
    for (const common of [
      "password",
      "Password1",
      "P@ssw0rd!",
      "passw0rd2024",
      "12345678",
      "123456789",
      "87654321",
      "11111111",
      "qwertyuiop",
      "1q2w3e4r",
      "1qaz2wsx",
      "iloveyou",
      "I love you!",
      "sunshine1",
      "football7",
      "Maverick1",
      "swordfish",
      "Veronica!",
      "159753456",
      "abcabcabc",
      "monkeymonkey",
      "17081985",
      "1985-08-17",
      "парола123",
      "Слънчице!",
      "tavitavi",
      "Tavi2026!",
      "        ",
      "\u00a0".repeat(8),
      "\u200b".repeat(8),
      "!@#$%^&*",
      "11223344",
      "11112222",
      "12344321",
      "147258369",
      "789456123",
      "1234567891",
      "12345678910",
      "zaq12wsx",
      "a1b2c3d4",
      "a1234567",
      "midnight",
      "garfield",
      "helloworld",
      "we1come1",
      "he11o123",
      "i.love.you",
      "pass_word1",
      "17.8.1985",
      "love 17.08.1985",
      "явертъуиоп",
      "йцукенгшщз",
      "qwertyuiopasdfghjkl",
      "ivan1985",
    ])
      expect(passwordProblem(common), common).toBe("too-common");
  });

  it("is not the person's own name", () => {
    expect(passwordProblem("Мария-Елена1", ["мария-елена"])).toBe("too-common");
    expect(passwordProblem("Ivan Petrov 7", ["Ivan Petrov"])).toBe("too-common");
    for (const own of ["petrov12", "petrovivan", "Ivan.Petrov", "ivan-petrov", "P3trov1985"])
      expect(passwordProblem(own, ["Ivan Petrov"]), own).toBe("too-common");
    expect(passwordProblem("Мария Елена", ["мария-елена"])).toBe("too-common");
    expect(passwordProblem("Ivan Petrov 7", ["Sam"])).toBeUndefined();
    // Part of a longer one is no way to guess it.
    expect(passwordProblem("petrov grows tomatoes", ["Ivan Petrov"])).toBeUndefined();
  });

  it("may be anything else: words, no capitals, no digits, spaces", () => {
    for (const fine of [
      "purple monkey dishwasher",
      "three small green boats",
      "correct horse battery staple",
      "tkqzvbnw",
      "7281936450",
      "83749201k",
      "max 73915284",
      "love 8472910365",
      "#9!42$@tiger%81&7",
      "dragonfly soup",
      "mypassword is long",
    ])
      expect(passwordProblem(fine), fine).toBeUndefined();
  });
});
