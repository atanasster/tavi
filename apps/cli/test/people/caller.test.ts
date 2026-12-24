import type { Person } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { actorOf, deciderOf, hostCaller, isPage, personCaller } from "../../src/features/people/caller.js";

const SAM: Person = {
  principalId: "p-sam",
  name: "operator:cli",
  role: "member",
  primary: false,
  state: "active",
  language: null,
  timezone: null,
  createdAt: "2026-03-01T00:00:00.000Z",
  removedAt: null,
};
const [terminal, link] = [hostCaller(false), hostCaller(true)];
const sam = personCaller({ personId: "p-sam", signInId: "s1" }, SAM);

describe("who a request is from", () => {
  it("is the main admin at the host, or the person signed in", () => {
    expect(terminal).toEqual({ via: "terminal", role: "admin", primary: true });
    expect(link).toEqual({ via: "link", role: "admin", primary: true });
    expect(sam).toEqual({ via: "sign-in", signInId: "s1", principalId: "p-sam", name: "operator:cli", role: "member", primary: false });
    expect([terminal, link, sam].map(isPage)).toEqual([false, true, true]);
  });

  it("labels a change so that no name reads as one of the owner's own labels", () => {
    expect([terminal, link, sam].map(actorOf)).toEqual(["operator:cli", "operator:ui", "person:operator:cli"]);
  });

  it("takes the word of a terminal only for who decided", () => {
    expect([terminal, link, sam].map((caller) => deciderOf(caller, "somebody"))).toEqual(["somebody", undefined, "p-sam"]);
    expect(deciderOf(terminal, undefined)).toBeUndefined();
  });
});
