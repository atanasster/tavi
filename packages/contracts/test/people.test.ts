import { describe, expect, it } from "vitest";

import {
  PersonNameSchema,
  PersonSchema,
  SIGN_IN_CODE_ALPHABET,
  SignInCodeSchema,
  parseCommandPayload,
  personNameKey,
  personActor,
  actorWords,
  LINK_KINDS,
  linkIn,
  linkPath,
  pairCodeIn,
  pairPath,
  readSignInCode,
} from "../src/index.js";

const person = {
  principalId: "operator",
  name: "Мира",
  role: "admin",
  primary: true,
  state: "active",
  language: "bg",
  timezone: null,
  createdAt: "2026-12-23T08:00:00.000Z",
  removedAt: null,
};

describe("a person", () => {
  it("is read back as written, in any script, and with nothing beside its own fields", () => {
    expect(PersonSchema.parse(person)).toEqual(person);
    expect(PersonSchema.safeParse({ ...person, password: "$argon2id$v=19$…" }).success).toBe(false);
  });

  it("has a name of one line, trimmed, that holds nothing a screen would act on", () => {
    expect(PersonNameSchema.parse("  Sam O'Neill ")).toBe("Sam O'Neill");
    for (const name of ["", "   ", "two\nlines", "red\u001b[31m", "turned\u202eround", "x".repeat(81), "\u200b", "\u3164"])
      expect(PersonNameSchema.safeParse(name).success, JSON.stringify(name)).toBe(false);
  });

  it("is one person however the name is typed", () => {
    expect(personNameKey(" SAM  Lee")).toBe(personNameKey("sam lee"));
    expect(personNameKey("МИРА")).toBe(personNameKey("Мира"));
    // One precomposed letter, or a letter and its accent.
    expect(personNameKey("Zo\u00eb")).toBe(personNameKey("Zoe\u0308"));
    // A character nobody sees makes no second Sam, and an emoji's joiner stays in the name itself.
    expect(personNameKey("S\u200bam")).toBe(personNameKey("Sam"));
    expect(PersonNameSchema.parse("Sam 👩‍💻")).toBe("Sam 👩‍💻");
    expect(personNameKey("Sam")).not.toBe(personNameKey("Sami"));
  });
});

describe("who made a change", () => {
  it("is shown by name for a person, and as it is for the owner's own labels", () => {
    expect(personActor("Ана")).toBe("person:Ана");
    expect(["person:Ана", "person:operator:cli", "operator:cli"].map(actorWords)).toEqual(["Ана", "operator:cli", "operator:cli"]);
  });
});

describe("the people and sign-in commands", () => {
  it("name no person in a page's payload: who asks is the request's caller", () => {
    expect(parseCommandPayload("people", { action: "me" })).toMatchObject({ ok: true });
    expect(parseCommandPayload("people", { action: "me", principalId: "operator" })).toMatchObject({ ok: false });
    expect(parseCommandPayload("people", { action: "password", current: "a", next: "b", name: "Sam" })).toMatchObject({ ok: false });
  });

  it("refuse a password without repeating it", () => {
    const secret = "correct horse battery staple";
    const refused = parseCommandPayload("sign-in", { action: "enter", name: "Sam", password: secret, keep: "yes", device: {} });
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(refused)).not.toContain(secret);
  });

  it("take a token only in the shape one is made in", () => {
    const token = "A".repeat(43);
    expect(parseCommandPayload("sign-in", { action: "resolve", token })).toMatchObject({ ok: true });
    for (const wrong of ["", token.slice(1), `${token}A`, `${token.slice(1)}=`])
      expect(parseCommandPayload("sign-in", { action: "resolve", token: wrong }), wrong).toMatchObject({ ok: false });
  });
});

describe("a household's link", () => {
  const token = `${"aB3_-".repeat(8)}xyz`;

  it("is read back from the address it makes, and from no other", () => {
    for (const kind of LINK_KINDS) expect(linkIn(linkPath({ kind, token }).slice(1))).toEqual({ kind, token });
    for (const hash of ["", "#", `#t=${token}`, `#JOIN=${token}`, `#x&join=${token}`, `#${token}`])
      expect(linkIn(hash), hash).toBeUndefined();
  });

  it("is still one when part of it is missing, or something is stuck to it", () => {
    for (const hash of ["#join=", `#join=${token}.`, `#join=${token.slice(1)}`])
      expect(linkIn(hash), hash).toEqual({ kind: "invite", token: undefined });
  });
});

describe("a pairing's code", () => {
  it("is eight letters of its alphabet, which has no vowel to spell a word with", () => {
    expect(SIGN_IN_CODE_ALPHABET).toMatch(/^[^AEIOUY]{20}$/);
    expect(new Set(SIGN_IN_CODE_ALPHABET).size).toBe(20);
    expect(SignInCodeSchema.safeParse("BCDFGHJK").success).toBe(true);
    for (const code of ["BCDFGHJ", "BCDFGHJKL", "bcdfghjk", "BCDFGHJA", "BCDF-GHJ"])
      expect(SignInCodeSchema.safeParse(code).success, code).toBe(false);
  });
});

describe("the code of a device somebody is signed in on", () => {
  it("is read as people type it, and never as another one", () => {
    for (const typed of ["BCDFGHJK", "bcdf-ghjk", " BCDF GHJK "]) expect(readSignInCode(typed), typed).toBe("BCDFGHJK");
    for (const typed of ["", "BCDF", "BCDFGHJKL", "ABCDFGHJ", "BCDF1234", "x".repeat(10_000)])
      expect(readSignInCode(typed), typed.slice(0, 12)).toBeUndefined();
  });

  it("travels in an address's fragment, and a cut one is still a code's", () => {
    expect(pairCodeIn(pairPath("BCDFGHJK").slice(1))).toBe("BCDFGHJK");
    expect(pairCodeIn("#code=BCD")).toBe("");
    for (const hash of ["", "#tok", "#join=BCDFGHJK"]) expect(pairCodeIn(hash), hash).toBeUndefined();
  });
});
