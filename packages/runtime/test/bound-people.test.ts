import type { MessagingIdentityBinding, Person } from "@tavi/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { SqliteStore } from "../src/persistence/store.js";

const stores: SqliteStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const AT = "2026-03-01T08:00:00.000Z";
const LATER = "2026-03-02T08:00:00.000Z";
/** Past any clock this runs by. */
const GOOD = "2999-01-01T00:00:00.000Z";

function home() {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  stores.push(store);
  const { people, messagingIdentityBindings: bindings } = store.asPort().repositories;
  const allow = (
    externalSenderId: string,
    principalId: string,
    over: Partial<MessagingIdentityBinding> = {},
    nameFrom?: "admin" | "sender",
  ): void =>
    void bindings.bind(
      {
        connectionId: "telegram-1",
        externalSenderId,
        workspaceId: "default",
        principalId,
        approvedBy: "operator",
        createdAt: AT,
        ...over,
      },
      nameFrom,
    );
  const known = (): unknown[] =>
    (people.list("default") as unknown as readonly Person[])
      .filter((one) => !one.primary)
      .map((one) => [one.principalId, one.name, one.state]);
  const names = (): unknown[] =>
    (bindings.list("default") as unknown as readonly MessagingIdentityBinding[])
      .map((one) => [one.externalSenderId, one.displayName])
      .toSorted();
  const add = (principalId: string, name: string, state: Person["state"] = "active") =>
    people.add({ workspaceId: "default", principalId, name, role: "member", state, now: AT });
  const invite = (name: string, expiresAt = GOOD, principalId: string | null = null, replaces?: string) =>
    people.addInvite({
      workspaceId: "default",
      tokenSha256: name.padEnd(64, "0"),
      ...(replaces === undefined ? {} : { replaces }),
      invite: { id: `i-${name}`, kind: "invite", principalId, name, role: "member", createdBy: "operator", createdAt: AT, expiresAt },
    });
  const invitedAs = (name: string): unknown =>
    (people.inviteByToken(name.padEnd(64, "0")) as unknown as { readonly principalId: string | null } | undefined)?.principalId;
  return { people, bindings, allow, known, names, add, invite, invitedAs };
}

describe("allowing a sender", () => {
  it("makes its person known, by the name given or their id, told apart from others of that name", () => {
    const { allow, known, names } = home();
    allow("1", "ana", { displayName: "Ana" });
    allow("2", "leo");
    allow("3", "ana-2", { displayName: "ana" });
    expect(known()).toEqual([
      ["ana", "Ana", "no-sign-in"],
      ["ana-2", "ana 2", "no-sign-in"],
      ["leo", "leo", "no-sign-in"],
    ]);
    // The channel keeps the name as it was given.
    expect(names()).toEqual([
      ["1", "Ana"],
      ["2", undefined],
      ["3", "ana"],
    ]);
  });

  it("knows one person on two channels, by the name given last", () => {
    const { allow, known, names } = home();
    allow("1", "ana", { displayName: "Ana" });
    allow("ana@example.com", "ana", { connectionId: "mail-1" });
    expect(names()).toEqual([
      ["1", "Ana"],
      ["ana@example.com", "Ana"],
    ]);
    allow("1", "ana", { displayName: "Ana Maria" });
    expect(known()).toEqual([["ana", "Ana Maria", "no-sign-in"]]);
    expect(names()).toEqual([
      ["1", "Ana Maria"],
      ["ana@example.com", "Ana Maria"],
    ]);
  });

  it("calls somebody with an account as they call themself, there and after they change it", () => {
    const { allow, known, names, add, people } = home();
    add("p-sam", "Sam");
    allow("1", "p-sam", { displayName: "Samuel" });
    expect(known()).toEqual([["p-sam", "Sam", "active"]]);
    expect(names()).toEqual([["1", "Sam"]]);
    people.update({ workspaceId: "default", principalId: "p-sam" }, { name: "Sammy" });
    expect(names()).toEqual([["1", "Sammy"]]);
  });

  it("leaves the main admin's own name alone, and makes nobody of a terminal's chat or an id no person can have", () => {
    const { allow, known, names, people } = home();
    allow("1", "operator", { displayName: "Maya" });
    allow("2", "alice", { connectionId: "local-default" });
    allow("3", "x".repeat(129));
    expect(known()).toEqual([]);
    expect(people.get("default", "operator")).toMatchObject({ name: "Admin" });
    expect(names()).toContainEqual(["1", "Maya"]);
  });

  it("is refused as somebody who was removed, and binds nothing", () => {
    const { allow, names, add, people } = home();
    add("p-sam", "Sam");
    people.update({ workspaceId: "default", principalId: "p-sam" }, { state: "removed", removedAt: LATER });
    expect(() => allow("1", "p-sam")).toThrow(expect.objectContaining({ code: "CONFLICT" }));
    expect(names()).toEqual([]);
  });

  it("takes up the invite that waits for that name, unless it has run out", () => {
    const { allow, invite, invitedAs } = home();
    invite("Ana");
    invite("Leo", "2026-03-01T07:00:00.000Z");
    allow("1", "ana", { displayName: "ana" });
    allow("2", "leo", { displayName: "Leo" });
    expect([invitedAs("Ana"), invitedAs("Leo")]).toEqual(["ana", null]);
  });

  it("takes the invite up when the name comes later, or the invite does", () => {
    const { allow, invite, invitedAs } = home();
    allow("1", "kim");
    invite("Ana");
    allow("1", "kim", { displayName: "Ana" });
    expect(invitedAs("Ana")).toBe("kim");
    // They have theirs: another by a name given to them since stays for whoever it was made for.
    invite("Bo");
    allow("1", "kim", { displayName: "Bo" });
    expect(invitedAs("Bo")).toBeNull();
    allow("2", "leo", { displayName: "Leo" });
    invite("leo");
    expect(invitedAs("leo")).toBe("leo");
  });

  it("goes by a name the sender chose only where nobody gave one, and never into another's invite", () => {
    const { allow, known, names, invite, invitedAs } = home();
    allow("1", "ana", { displayName: "Ana" });
    allow("2", "ana", { displayName: "xX_h4x_Xx" }, "sender");
    invite("Mira");
    allow("3", "guest", { displayName: "Mira" }, "sender");
    allow("4", "kim");
    allow("4", "kim", { displayName: "Kim K" }, "sender");
    expect(known()).toEqual([
      ["ana", "Ana", "no-sign-in"],
      ["guest", "Mira 2", "no-sign-in"],
      ["kim", "Kim K", "no-sign-in"],
    ]);
    expect(names().slice(0, 2)).toEqual([
      ["1", "Ana"],
      ["2", "Ana"],
    ]);
    expect(invitedAs("Mira")).toBeNull();
  });

  it("keeps the name given before when it is allowed again without one", () => {
    const { allow, names } = home();
    allow("1", "ana", { displayName: "Ana" });
    allow("2", "ana-2", { displayName: "ana" });
    allow("2", "ana-2");
    allow("two@example.com", "ana-2", { connectionId: "mail-1" });
    expect(names()).toEqual([
      ["1", "Ana"],
      ["2", "ana"],
      ["two@example.com", "ana"],
    ]);
  });
});

describe("revoking a sender", () => {
  it("forgets whom only it knew, and keeps whoever has an account, an invite or another sender", () => {
    const { allow, known, add, invite, bindings } = home();
    add("p-sam", "Sam");
    for (const [sender, principalId] of [
      ["1", "ana"],
      ["2", "p-sam"],
      ["3", "kim"],
      ["4", "leo"],
    ] as const)
      allow(sender, principalId);
    allow("kim@example.com", "kim", { connectionId: "mail-1" });
    invite("leo", undefined, "leo");
    for (const sender of ["1", "2", "3", "4"]) bindings.unbind("telegram-1", sender);
    expect(known()).toEqual([
      ["kim", "kim", "no-sign-in"],
      ["leo", "leo", "no-sign-in"],
      ["p-sam", "Sam", "active"],
    ]);
  });

  it("forgets them once their invite is cancelled or has run out, and not while another takes its place", () => {
    const { allow, known, invite, people, bindings } = home();
    for (const [sender, name] of [
      ["1", "ana"],
      ["2", "leo"],
      ["3", "kim"],
    ] as const)
      allow(sender, name);
    invite("ana", GOOD, "ana");
    invite("leo", LATER, "leo");
    invite("kim", "2998-01-01T00:00:00.000Z", "kim");
    for (const sender of ["1", "2", "3"]) bindings.unbind("telegram-1", sender);
    // Leo's ran out before the sender was revoked, Kim's after.
    expect(known()).toEqual([
      ["ana", "ana", "no-sign-in"],
      ["kim", "kim", "no-sign-in"],
    ]);
    invite("Ana again", GOOD, "ana", "i-ana");
    expect((people.openInvites("default", AT) as unknown as readonly { id: string }[]).map(({ id }) => id)).not.toContain("i-ana");
    expect(people.cancelInvite("default", "i-ana", AT)).toBe(false);
    expect(known()).toHaveLength(2);
    expect(people.cancelInvite("default", "i-Ana again", AT)).toBe(true);
    expect(known()).toEqual([["kim", "kim", "no-sign-in"]]);
    expect(people.forgetUnknown("default", "2998-01-02T00:00:00.000Z")).toBe(1);
    expect(known()).toEqual([]);
  });
});
