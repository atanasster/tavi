import { join } from "node:path";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { HUB_MODE_KEY } from "@tavi/contracts";

import { DatabaseClient } from "../src/persistence/client.js";
import { SqliteStore } from "../src/persistence/store.js";

const directories = temporaryDirectories();
const stores: SqliteStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  directories.cleanup();
});

const people = () => {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  stores.push(store);
  return store.asPort().repositories.people;
};

const at = (hour: number): string => `2026-03-01T${String(hour).padStart(2, "0")}:00:00.000Z`;
const OPERATOR = { workspaceId: "default", principalId: "operator" };
const SAM = { workspaceId: "default", principalId: "p-sam" };
const digest = (letter: string): string => letter.repeat(64);
const signIn = (id: string, principalId: string, seen: number, expires: number) => ({
  id,
  principalId,
  label: "Safari on iPhone",
  via: "lan" as const,
  keep: true,
  createdAt: at(1),
  lastSeenAt: at(seen),
  expiresAt: at(expires),
});
const invite = (id: string, expires: number) => ({
  id,
  kind: "invite" as const,
  principalId: null,
  name: "Leo",
  role: "member" as const,
  createdBy: "operator",
  createdAt: at(1),
  expiresAt: at(expires),
});

describe("people", () => {
  it("has the main admin from the start, and lists them first", () => {
    const repository = people();
    repository.add({ ...SAM, name: "Sam", role: "member", state: "invited", now: "2020-01-01T00:00:00.000Z" });
    expect(repository.list("default").map((person) => [person.name, person.primary, person.state])).toEqual([
      ["Admin", true, "no-sign-in"],
      ["Sam", false, "invited"],
    ]);
    expect(repository.list("elsewhere")).toEqual([]);
  });

  it("takes one person of a name, however it is spelled, until they are removed", () => {
    const repository = people();
    repository.add({ ...SAM, name: "Мария", role: "member", state: "active", now: at(1) });
    expect(repository.byName("default", "  МАРИЯ ")?.principalId).toBe("p-sam");
    const another = { workspaceId: "default", principalId: "p-2", name: "мария", role: "member", state: "active", now: at(2) } as const;
    expect(() => repository.add(another)).toThrow(expect.objectContaining({ code: "CONFLICT" }));
    expect(() => repository.update(OPERATOR, { name: "Мария" })).toThrow(expect.objectContaining({ code: "CONFLICT" }));
    // The same principal again is not a matter of names.
    expect(() => repository.add({ ...another, principalId: "p-sam", name: "Other" })).toThrow(/already a person of workspace/);

    repository.update(SAM, { state: "removed", removedAt: at(3) });
    expect(repository.byName("default", "Мария")).toBeUndefined();
    expect(repository.add(another).name).toBe("мария");
    expect(repository.list("default").map((person) => person.principalId)).toEqual(["operator", "p-2"]);
    expect(repository.list("default", { removed: true }).map((person) => person.principalId)).toEqual(["operator", "p-sam", "p-2"]);
  });

  it("changes only what is given, and refuses what no person may be", () => {
    const repository = people();
    repository.add({ ...SAM, name: "Sam", role: "member", state: "active", now: at(1) });
    expect(repository.update(SAM, { language: "bg" })).toMatchObject({ name: "Sam", language: "bg", timezone: null });
    expect(repository.update(SAM, { language: null, timezone: "Europe/Sofia" })).toMatchObject({
      language: null,
      timezone: "Europe/Sofia",
    });
    expect(() => repository.update(SAM, { name: "\u0007" })).toThrow();
    // The main admin stays one: neither demoted nor removed, whoever asks.
    expect(() => repository.update(OPERATOR, { role: "member" })).toThrow(expect.objectContaining({ code: "CONFLICT" }));
    expect(() => repository.update(OPERATOR, { state: "removed", removedAt: at(2) })).toThrow(
      expect.objectContaining({ code: "CONFLICT" }),
    );
    expect(() => repository.update(SAM, { state: "removed" })).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
    expect(() => repository.update(SAM, { removedAt: at(2) })).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
    expect(() => repository.update({ workspaceId: "default", principalId: "nobody" }, { name: "X" })).toThrow(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
  });

  it("puts a person's own language and zone over the workspace's, only while people sign in here", () => {
    const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
    stores.push(store);
    const { people: repository, workspaceSettings } = store.asPort().repositories;
    repository.add({ ...SAM, name: "Sam", role: "member", state: "active", now: at(1) });
    repository.update(SAM, { language: "bg" });
    const settings = { timezone: "Europe/Berlin", activitySummaries: false };
    workspaceSettings.set({ workspaceId: "default", settings, expectedRevision: 0, actor: "operator:cli", now: at(1) });
    const read = (principalId?: string) => workspaceSettings.get("default", principalId).settings;
    expect(read("p-sam")).toEqual(settings);

    store.setMeta(HUB_MODE_KEY, "hub", at(1));
    expect(read("p-sam")).toEqual({ ...settings, locale: "bg" });
    repository.update(SAM, { language: null, timezone: "Asia/Tokyo" });
    expect(read("p-sam")).toEqual({ ...settings, timezone: "Asia/Tokyo" });
    // Everybody else, somebody it does not know and the household itself read the workspace's.
    for (const other of ["operator", "nobody", undefined]) expect(read(other)).toEqual(settings);
    store.setMeta(HUB_MODE_KEY, "solo", at(2));
    expect(read("p-sam")).toEqual(settings);
  });

  it("answers a password's hash only for someone still here", () => {
    const repository = people();
    expect(repository.passwordOf(OPERATOR)).toBeUndefined();
    repository.changePassword(OPERATOR, { hash: "a-hash", now: at(1) });
    expect(repository.passwordOf(OPERATOR)).toBe("a-hash");
    expect(JSON.stringify(repository.list("default"))).not.toContain("a-hash");
    repository.add({ ...SAM, name: "Sam", role: "member", state: "active", now: at(1) });
    repository.changePassword(SAM, { hash: "another", now: at(1) });
    repository.update(SAM, { state: "removed", removedAt: at(2) });
    expect(repository.passwordOf(SAM)).toBeUndefined();
    expect(() => repository.changePassword(SAM, { hash: "x", now: at(3) })).toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    expect(repository.rehashPassword(SAM, "another", "x")).toBe(false);
  });

  it("changes a password and ends the person's other sign-ins together, or neither", () => {
    const repository = people();
    repository.add({ ...SAM, name: "Sam", role: "member", state: "active", now: at(1) });
    for (const [id, principalId, letter] of [
      ["s1", "operator", "a"],
      ["s2", "operator", "b"],
      ["s3", "p-sam", "c"],
    ] as const)
      repository.addSignIn({ workspaceId: "default", tokenSha256: digest(letter), signIn: signIn(id, principalId, 1, 9) });
    expect(repository.changePassword(OPERATOR, { hash: "first", now: at(2), except: "s2" })).toEqual(["s1"]);
    expect(repository.get("default", "operator")?.state).toBe("active");
    // Somebody else's change came first: this one was made against a password that is gone.
    expect(repository.changePassword(OPERATOR, { hash: "second", now: at(3), instead: "old" })).toBeUndefined();
    expect([
      repository.passwordOf(OPERATOR),
      repository
        .liveSignIns(at(3))
        .map((one) => one.id)
        .sort(),
    ]).toEqual(["first", ["s2", "s3"]]);
    expect(repository.changePassword(OPERATOR, { hash: "second", now: at(3), instead: "first" })).toEqual(["s2"]);
    expect([repository.rehashPassword(OPERATOR, "first", "x"), repository.rehashPassword(OPERATOR, "second", "third")]).toEqual([
      false,
      true,
    ]);
    expect(repository.passwordOf(OPERATOR)).toBe("third");
  });
});

describe("sign-ins", () => {
  it("finds a live one by its token's digest, until it expires or ends", () => {
    const repository = people();
    repository.addSignIn({ workspaceId: "default", tokenSha256: digest("a"), signIn: signIn("s1", "operator", 1, 5) });
    expect(repository.signInByToken(digest("a"), at(4))).toMatchObject({ id: "s1", workspaceId: "default", endedAt: null });
    expect(repository.signInByToken(digest("a"), at(5))).toBeUndefined();
    expect(repository.touchSignIn("s1", { lastSeenAt: at(4), expiresAt: at(9) })).toBe(true);
    expect(repository.signInByToken(digest("a"), at(8))).toMatchObject({ lastSeenAt: at(4) });
    expect([repository.endSignIn("s1", at(8)), repository.endSignIn("s1", at(8))]).toEqual([true, false]);
    expect(repository.signInByToken(digest("a"), at(8))).toBeUndefined();
    // One that ended is not brought back by a use already on its way.
    expect(repository.touchSignIn("s1", { lastSeenAt: at(8), expiresAt: at(20) })).toBe(false);
  });

  it("ends one person's and no other's, keeping the device that asked", () => {
    const repository = people();
    repository.add({ ...SAM, name: "Sam", role: "member", state: "active", now: at(1) });
    for (const [index, id] of ["s1", "s2", "s3"].entries())
      repository.addSignIn({ workspaceId: "default", tokenSha256: digest(String(index)), signIn: signIn(id, "operator", index + 1, 20) });
    repository.addSignIn({ workspaceId: "default", tokenSha256: digest("9"), signIn: signIn("sam", "p-sam", 9, 20) });
    expect([...repository.endSignInsOf(OPERATOR, at(10), "s2")].sort()).toEqual(["s1", "s3"]);
    expect(repository.liveSignIns(at(10)).map((one) => one.id)).toEqual(["sam", "s2"]);
    expect(repository.liveSignIns(at(10), OPERATOR).map((one) => one.id)).toEqual(["s2"]);
    expect(repository.endSignInsOf(OPERATOR, at(10))).toEqual(["s2"]);
  });

  it("belongs to a person who is here", () => {
    expect(() => people().addSignIn({ workspaceId: "default", tokenSha256: digest("a"), signIn: signIn("s1", "nobody", 1, 5) })).toThrow(
      /FOREIGN KEY/,
    );
  });
});

describe("invites", () => {
  it("is used once, and never past its time or after it is withdrawn", () => {
    const repository = people();
    for (const [letter, id, expires] of [
      ["a", "i1", 9],
      ["b", "i2", 3],
      ["c", "i3", 9],
    ] as const)
      repository.addInvite({ workspaceId: "default", tokenSha256: digest(letter), invite: invite(id, expires) });
    expect(repository.openInvites("default", at(4)).map((one) => one.id)).toEqual(["i1", "i3"]);
    expect(repository.consumeInvite(digest("a"), at(4))).toMatchObject({ id: "i1", name: "Leo", usedAt: at(4), workspaceId: "default" });
    expect(repository.consumeInvite(digest("a"), at(4))).toBeUndefined();
    expect(repository.consumeInvite(digest("b"), at(4))).toBeUndefined();
    expect([repository.cancelInvite("elsewhere", "i3", at(4)), repository.cancelInvite("default", "i3", at(4))]).toEqual([false, true]);
    expect(repository.consumeInvite(digest("c"), at(4))).toBeUndefined();
    // What became of it can still be told.
    expect(repository.inviteByToken(digest("a"))).toMatchObject({ usedAt: at(4) });
    expect(repository.inviteByToken(digest("b"))).toMatchObject({ usedAt: null, expiresAt: at(3) });
    expect(repository.inviteByToken(digest("z"))).toBeUndefined();
  });

  it("is made by an admin who is here, and by nobody else", () => {
    const repository = people();
    const kim = { workspaceId: "default", principalId: "p-kim" };
    repository.add({ ...kim, name: "Kim", role: "admin", state: "active", now: at(1) });
    repository.add({ ...SAM, name: "Sam", role: "member", state: "active", now: at(1) });
    const made = (letter: string, createdBy: string, extra: object = {}): boolean =>
      repository.addInvite({
        workspaceId: "default",
        tokenSha256: digest(letter),
        invite: { ...invite(`i-${letter}`, 9), createdBy, ...extra } as never,
      });
    const pair = { kind: "pair", principalId: "p-sam", name: null, role: null };
    expect([made("a", "p-kim"), made("b", "p-sam"), made("c", "p-nobody"), made("d", "p-sam", pair)]).toEqual([true, false, false, true]);
    // Nor does anybody else change who is here.
    expect(repository.changeStanding(kim, { role: "member" }, at(2), "p-sam")).toBeUndefined();
    expect(repository.get("default", "p-kim")).toMatchObject({ role: "admin" });
    expect(repository.changeStanding(kim, { removed: true }, at(2), "operator")).toEqual([]);
    expect(made("e", "p-kim")).toBe(false);
    expect(repository.openInvites("default", at(3)).map((one) => one.id)).toEqual(["i-d"]);
  });

  it("makes its account all or nothing", () => {
    const repository = people();
    const ref = { workspaceId: "default", principalId: "p-mira" };
    repository.add({ ...ref, name: "Mira", role: "member", state: "no-sign-in", now: at(1) });
    const given = { hash: "hash", now: at(4) };
    const link = (letter: string, extra: object = {}) =>
      repository.addInvite({
        workspaceId: "default",
        tokenSha256: digest(letter),
        invite: { ...invite(`i-${letter}`, 9), ...extra } as never,
      });

    link("a");
    // A name somebody has leaves no person, and the link as it was.
    expect(() => repository.acceptInvite(digest("a"), { ...given, name: "mira", principalId: "p-leo" })).toThrow("already a person called");
    expect(repository.inviteByToken(digest("a"))).toMatchObject({ usedAt: null });
    expect(repository.get("default", "p-leo")).toBeUndefined();
    expect(repository.acceptInvite(digest("a"), { ...given, name: "Leo", principalId: "p-leo" })).toMatchObject({
      principalId: "p-leo",
      name: "Leo",
      state: "active",
    });
    expect(repository.passwordOf({ workspaceId: "default", principalId: "p-leo" })).toBe("hash");
    expect(repository.acceptInvite(digest("a"), { ...given, name: "Ana", principalId: "p-ana" })).toBeUndefined();

    // For somebody known, it is their own account it makes, once: not a second time, nor when they were removed since.
    link("b", { principalId: "p-mira", name: "Mira", role: "admin" });
    link("c", { principalId: "p-mira", name: "Mira" });
    link("e", { principalId: "p-mira", name: "Mira" });
    expect(repository.acceptInvite(digest("b"), { ...given, name: "Mira", principalId: "p-other" })).toMatchObject({
      principalId: "p-mira",
      role: "admin",
      state: "active",
    });
    const second = { ...given, hash: "another", name: "Eve", principalId: "p-other" };
    expect(repository.acceptInvite(digest("c"), second)).toBeUndefined();
    expect(repository.get("default", "p-mira")).toMatchObject({ name: "Mira", role: "admin" });
    expect(repository.passwordOf(ref)).toBe("hash");
    repository.update(ref, { state: "removed", removedAt: at(5) });
    expect(repository.acceptInvite(digest("e"), second)).toBeUndefined();

    link("d", { kind: "reset", principalId: "p-leo", name: null, role: null });
    expect(() => repository.acceptInvite(digest("d"), { ...given, name: "Ana", principalId: "p-ana" })).toThrow("makes no account");
    expect(repository.inviteByToken(digest("d"))).toMatchObject({ usedAt: null });
  });

  it("answers one of two who use it at the same moment", async () => {
    const databasePath = join(directories.create("tavi-people-"), "tavi.sqlite");
    // Two connections, as two workers would hold them.
    const clients = [await DatabaseClient.open({ databasePath }), await DatabaseClient.open({ databasePath })];
    try {
      await clients[0]?.repositories.people.addInvite({ workspaceId: "default", tokenSha256: digest("a"), invite: invite("i1", 9) });
      const used = await Promise.all(
        Array.from({ length: 8 }, async (_, index) => await clients[index % 2]?.repositories.people.consumeInvite(digest("a"), at(4))),
      );
      expect(used.filter((one) => one !== undefined)).toHaveLength(1);
      // The refusal of a taken name reaches the caller's side as one.
      await expect(
        clients[1]?.repositories.people.add({ ...SAM, name: "admin", role: "member", state: "active", now: at(1) }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    } finally {
      await Promise.all(clients.map(async (client) => await client.close()));
    }
  });
});
