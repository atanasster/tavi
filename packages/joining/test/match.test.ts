import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { matchVectors } from "../../contracts/test/fixtures/match-vectors.mjs";
import { isCommitted, matchCommit, matchNonce, matchOf } from "../src/match.js";
import { NODE_JOIN } from "../src/node.js";

const { matches } = JSON.parse(
  readFileSync(new URL("../../../docs/schemas/vectors/match-number.json", import.meta.url), "utf8"),
) as ReturnType<typeof matchVectors>;

describe("the number on a unit's screen", () => {
  it.each(matches)("is what both ends agree on: $name", ({ certificate, commit, number, secret, ...said }) => {
    expect(matchCommit(NODE_JOIN, said.unit, said.unitNonce)).toBe(commit);
    expect(matchOf(NODE_JOIN, { ...said, certificate: Buffer.from(certificate, "hex") })).toEqual({ number, secret });
  });

  it("is another, with another secret, where anything of it is", () => {
    expect(new Set(matches.map(({ number }) => number)).size).toBe(matches.length);
    expect(new Set(matches.map(({ secret }) => secret)).size).toBe(matches.length);
  });

  it("binds a unit to one value, as that unit's alone", () => {
    const [nonce, other] = [matchNonce(NODE_JOIN), matchNonce(NODE_JOIN)];
    const [unit, another] = ["0a".repeat(16), "0b".repeat(16)];
    const commit = matchCommit(NODE_JOIN, unit, nonce);
    expect(nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(isCommitted(NODE_JOIN, commit, unit, nonce)).toBe(true);
    expect(isCommitted(NODE_JOIN, commit, unit, other)).toBe(false);
    expect(isCommitted(NODE_JOIN, commit, another, nonce)).toBe(false);
  });
});
