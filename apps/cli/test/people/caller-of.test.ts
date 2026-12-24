import type { IpcCaller, Person } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { createPeopleOwner, type PeopleOwnerOptions } from "../../src/features/people/owner.js";

const SAM: Person = {
  principalId: "p-sam",
  name: "Sam",
  role: "member",
  primary: false,
  state: "active",
  language: null,
  timezone: null,
  createdAt: "2026-03-01T00:00:00.000Z",
  removedAt: null,
};
const NAMED: IpcCaller = { personId: "p-sam", signInId: "s1" };

/** An owner of accounts with one sign-in, whose person reads as `person`; `reading` runs while they are read. */
function signedIn(person: Person | undefined, reading: (end: () => void) => void = () => undefined) {
  let live = true;
  const options = {
    workspaceId: "default",
    hub: { mode: () => "hub" },
    signIns: { isLive: () => live },
    people: {
      get: async () => {
        reading(() => (live = false));
        return person;
      },
    },
  } as unknown as PeopleOwnerOptions;
  return createPeopleOwner(options);
}

describe("who a signed-in page's request is from", () => {
  it("is the person as the database has them now", async () => {
    expect(await signedIn(SAM).callerOf(NAMED)).toEqual({
      via: "sign-in",
      signInId: "s1",
      principalId: "p-sam",
      name: "Sam",
      role: "member",
      primary: false,
    });
  });

  it.each([
    ["is gone", signedIn(undefined)],
    ["was removed", signedIn({ ...SAM, state: "removed", removedAt: "2026-04-01T00:00:00.000Z" })],
    ["has no account any more", signedIn({ ...SAM, state: "no-sign-in" })],
    ["was signed out while they were read", signedIn(SAM, (end) => end())],
  ])("is nobody once the person %s", async (_what, owner) => {
    expect(await owner.callerOf(NAMED)).toMatchObject({ ok: false, error: { code: "SESSION_ENDED" } });
  });
});
