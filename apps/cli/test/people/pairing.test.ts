import type { Person } from "@tavi/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { createPairings } from "../../src/features/people/pairing.js";
import { openSignIns, type SignIns } from "../../src/features/people/sign-ins.js";
import { SqliteStore } from "../support/database-fixture.js";
import { withSam } from "../support/household.js";

const MINUTE = 60_000;
const phone = { label: "Safari on iPhone", via: "lan" } as const;
const laptop = { label: "Chrome on macOS", via: "loopback" } as const;

const opened: SignIns[] = [];
afterEach(() => {
  for (const signIns of opened.splice(0)) signIns.close();
});

/** Sam, signed in on a laptop, on a clock the test moves. */
async function home() {
  const store = await SqliteStore.open({ databasePath: ":memory:" });
  const { people } = store.repositories;
  await withSam(people);
  let at = Date.parse("2026-03-01T08:00:00.000Z");
  let ids = 0;
  const now = (): number => at;
  const newId = (prefix = "sign-in"): string => `${prefix}-${String((ids += 1))}`;
  const signIns = await openSignIns({ people, workspaceId: "default", now, newId, onError: () => undefined });
  opened.push(signIns);
  const pairings = createPairings({ people, workspaceId: "default", signIns, now, newId });
  const sam = (await people.get("default", "p-sam")) as Person;
  const { signIn } = await signIns.begin(sam, { keep: true, device: laptop });
  const by = { person: sam, signInId: signIn.signInId };
  const made = pairings.make(by);
  const give = (code: string) => pairings.claim({ code, keep: true, device: phone });
  /** The phone gives the code, and its claim is answered. */
  const claimed = (): string => {
    const claim = give(made.code);
    if ("ok" in claim) throw new Error(claim.error.message);
    return claim.claim;
  };
  return { people, signIns, pairings, by, made, give, claimed, id: made.pairing.id, pass: (ms: number) => void (at += ms) };
}

const refusedWith = (key: string, code: string) => ({ ok: false, error: { code, i18n: { key: `error.people.${key}` } } });
/** A code that is none of these. */
const wrongCode = (code: string): string => `${code.slice(0, 7)}${code.endsWith("B") ? "C" : "B"}`;

describe("signing in on another device", () => {
  it("signs the new device in once its person allows it, once", async () => {
    const { signIns, pairings, by, made, give, id } = await home();
    expect(made.pairing).toEqual({ id, state: "waiting", device: null, expiresAt: "2026-03-01T08:05:00.000Z" });
    expect(made.code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{8}$/u);
    const claim = give(made.code);
    if ("ok" in claim) throw new Error(claim.error.message);
    expect(claim.name).toBe("Sam");
    expect(pairings.look(id, by)).toMatchObject({ state: "claimed", device: phone });
    expect(await pairings.claimed(claim.claim)).toBeUndefined();
    expect(await signIns.list("p-sam")).toHaveLength(1);

    expect(pairings.answer(id, true, by)).toMatchObject({ state: "allowed" });
    const both = await Promise.all([pairings.claimed(claim.claim), pairings.claimed(claim.claim)]);
    expect(both[0]).toMatchObject({ signIn: { personId: "p-sam", name: "Sam", keep: true } });
    expect(both[1]).toMatchObject(refusedWith("pairingOver", "CONFLICT"));
    expect((await signIns.list("p-sam")).map((one) => one.label).sort()).toEqual(["Chrome on macOS", "Safari on iPhone"]);
    // Nor does the code work again.
    expect(give(made.code)).toMatchObject(refusedWith("codeUnknown", "NOT_FOUND"));
  });

  it("signs nobody in when the device is not theirs, whatever is said later", async () => {
    const { signIns, pairings, by, claimed, id } = await home();
    const claim = claimed();
    expect(pairings.answer(id, false, by)).toMatchObject({ state: "refused", device: phone });
    expect(pairings.answer(id, true, by)).toMatchObject({ state: "refused" });
    expect(await pairings.claimed(claim)).toMatchObject(refusedWith("pairingRefused", "CONFLICT"));
    expect(await signIns.list("p-sam")).toHaveLength(1);
  });

  it("is void after five wrong codes", async () => {
    const { pairings, by, made, give, id } = await home();
    for (let tries = 1; tries <= 5; tries += 1) {
      expect(pairings.look(id, by)?.state).toBe("waiting");
      expect(give(wrongCode(made.code))).toMatchObject(refusedWith("codeUnknown", "NOT_FOUND"));
    }
    expect(pairings.look(id, by)).toMatchObject({ state: "over", device: null });
    expect(give(made.code)).toMatchObject(refusedWith("codeUnknown", "NOT_FOUND"));
  });

  it("is over after five minutes, claimed or not", async () => {
    const { pairings, by, made, give, claimed, id, pass } = await home();
    const claim = claimed();
    pass(5 * MINUTE);
    expect(pairings.look(id, by)).toMatchObject({ state: "over", device: phone });
    expect(pairings.answer(id, true, by)).toMatchObject({ state: "over" });
    expect(await pairings.claimed(claim)).toMatchObject(refusedWith("pairingOver", "CONFLICT"));
    const next = pairings.make(by);
    pass(5 * MINUTE);
    expect(give(next.code)).toMatchObject(refusedWith("codeUnknown", "NOT_FOUND"));
    expect(give(made.code)).toMatchObject(refusedWith("codeUnknown", "NOT_FOUND"));
  });

  it("keeps an allowed device's sign-in for a minute past the code's time, and no longer", async () => {
    const { signIns, pairings, by, claimed, id, pass } = await home();
    const claim = claimed();
    pairings.answer(id, true, by);
    pass(6 * MINUTE);
    expect(await pairings.claimed(claim)).toMatchObject(refusedWith("pairingOver", "CONFLICT"));
    expect(await signIns.list("p-sam")).toHaveLength(1);
  });

  it("is answered on the device that made it alone, which has one code at a time", async () => {
    const { signIns, pairings, by, made, give, claimed, id } = await home();
    claimed();
    const tablet = await signIns.begin(by.person, { keep: true, device: { label: "Tablet", via: "lan" } });
    for (const other of [
      { ...by, signInId: tablet.signIn.signInId },
      { ...by, signInId: undefined },
    ]) {
      expect(pairings.look(id, other)).toBeUndefined();
      expect(pairings.answer(id, true, other)).toBeUndefined();
      expect(pairings.cancel(id, other)).toBe(false);
    }
    expect(pairings.look(id, by)?.state).toBe("claimed");
    const next = pairings.make(by);
    expect(pairings.look(id, by)).toBeUndefined();
    expect(pairings.cancel(next.pairing.id, by)).toBe(true);
    for (const { code } of [made, next]) expect(give(code)).toMatchObject(refusedWith("codeUnknown", "NOT_FOUND"));
  });

  it("allows nothing once the device that allowed it is signed out, or its person is gone", async () => {
    const { people, signIns, pairings, by, claimed, id } = await home();
    const claim = claimed();
    pairings.answer(id, true, by);
    await signIns.end(by.signInId);
    expect(await pairings.claimed(claim)).toMatchObject(refusedWith("pairingOver", "CONFLICT"));

    // From a terminal link's page, which has no sign-in to end.
    const link = { ...by, signInId: undefined };
    const next = pairings.make(link);
    const second = pairings.claim({ code: next.code, keep: true, device: phone });
    if ("ok" in second) throw new Error(second.error.message);
    pairings.answer(next.pairing.id, true, link);
    await people.update({ workspaceId: "default", principalId: "p-sam" }, { state: "removed", removedAt: "2026-03-01T08:01:00.000Z" });
    expect(await pairings.claimed(second.claim)).toMatchObject(refusedWith("pairingOver", "CONFLICT"));
    expect(await signIns.list("p-sam")).toEqual([]);
  });
});
