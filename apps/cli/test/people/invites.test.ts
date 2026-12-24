import type { PeopleRepositoryPort, Person } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import type { DatabaseClient, IpcConnection } from "@tavi/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { openAccounts } from "../../src/features/people/accounts.js";
import { hostCaller } from "../../src/features/people/caller.js";
import { createInvites, type Invites } from "../../src/features/people/invites.js";
import { verifyPassword } from "../../src/features/people/passwords.js";
import { openSignIns, type SignIns } from "../../src/features/people/sign-ins.js";
import { SqliteStore } from "../support/database-fixture.js";
import { PASSWORD } from "../support/hub-owner.js";

const DAY = 24 * 60 * 60_000;
const device = { label: "Safari on iPhone", via: "lan" } as const;

const opened: SignIns[] = [];
afterEach(() => {
  for (const signIns of opened.splice(0)) signIns.close();
});

/** A home of one, the main admin, on a clock the test moves. */
async function home() {
  const store = await SqliteStore.open({ databasePath: ":memory:" });
  const people: PeopleRepositoryPort = store.repositories.people;
  let at = Date.parse("2026-03-01T08:00:00.000Z");
  let ids = 0;
  const now = (): number => at;
  const newId = (prefix = "sign-in"): string => `${prefix}-${String((ids += 1))}`;
  const signIns = await openSignIns({ people, workspaceId: "default", now, newId, onError: () => undefined });
  opened.push(signIns);
  const invites = createInvites({ people, workspaceId: "default", signIns, now, newId });
  const admin = (await people.get("default", "operator")) as Person;
  return { store, people, signIns, invites, admin, pass: (ms: number) => void (at += ms) };
}

const refusedWith = (key: string, code: string) => ({ ok: false, error: { code, i18n: { key: `error.people.${key}` } } });
async function invited(invites: Invites, by: Person, name = "Sam", role: Person["role"] = "member") {
  const made = await invites.make({ name, role }, by);
  if ("ok" in made) throw new Error(made.error.message);
  return made;
}
const answer = (token: string, given: Partial<{ name: string; password: string }> = {}) => ({
  token,
  name: "Sam",
  password: PASSWORD,
  keep: true,
  device,
  ...given,
});

describe("joining while the hub is turned off", () => {
  it("signs nobody in, and leaves the account it made for once it is on again", async () => {
    const store = await SqliteStore.open({ databasePath: ":memory:" });
    let ids = 0;
    const { hub, invites, people, close } = await openAccounts(store as unknown as DatabaseClient, {
      now: () => new Date().toISOString(),
      newId: (prefix) => `${prefix}-${String((ids += 1))}`,
      onError: () => undefined,
    });
    try {
      const turn = async (on: boolean) => {
        const payload = on ? ({ action: "on", password: PASSWORD, listen: ["10.255.255.254"] } as const) : ({ action: "off" } as const);
        expect((await hub.command(payload, hostCaller(false))).ok).toBe(true);
      };
      await turn(true);
      const { token } = await invited(invites, (await store.repositories.people.get("default", "operator")) as Person);
      const from = { connection: { viaBridge: () => true } as unknown as IpcConnection, requestId: "r" };
      // The hub is on when they answer, and off by the time their password is hashed.
      const joining = people.signIn({ action: "join", ...answer(token) }, from);
      await turn(false);
      expect(await joining).toMatchObject(refusedWith("hubOff", "CONFLICT"));
      expect(await store.repositories.people.liveSignIns(new Date().toISOString())).toEqual([]);
      await hub.command({ action: "on" }, hostCaller(false));
      const { token: _token, ...again } = answer(token);
      expect(await people.signIn({ action: "enter", ...again }, from)).toMatchObject({ ok: true });
    } finally {
      close();
    }
  });
});

describe("an invite", () => {
  it("makes an account with the password its person chose, signs them in, and works once", async () => {
    const { invites, people, signIns, store, admin } = await home();
    const { token, invite } = await invited(invites, admin);
    expect(token).toMatch(/^[\w-]{43}$/);
    // Only its digest is kept.
    expect(store.handle.prepare("SELECT token_sha256 FROM tavi_invites").all()).toEqual([{ token_sha256: sha256Hex(token) }]);
    expect(await invites.list()).toEqual([invite]);
    // Looking does not use it up.
    for (let look = 0; look < 2; look += 1)
      expect(await invites.look(token)).toEqual({ kind: "invite", name: "Sam", invitedBy: "Admin", expiresAt: "2026-03-08T08:00:00.000Z" });

    const joined = await invites.join(answer(token, { name: "Samuel" }));
    if ("ok" in joined) throw new Error(joined.error.message);
    const { personId, signInId } = joined.signIn;
    expect(await people.get("default", personId)).toMatchObject({ name: "Samuel", role: "member", state: "active", primary: false });
    expect(signIns.isLive({ personId, signInId })).toBe(true);
    const stored = await people.passwordOf({ workspaceId: "default", principalId: personId });
    expect(await verifyPassword(PASSWORD, stored ?? "")).toBe(true);

    expect(await invites.list()).toEqual([]);
    expect(await invites.look(token)).toMatchObject(refusedWith("linkUsed", "CONFLICT"));
    expect(await invites.join(answer(token, { name: "Leo" }))).toMatchObject(refusedWith("linkUsed", "CONFLICT"));
    expect((await people.list("default")).map((person) => person.name)).toEqual(["Admin", "Samuel"]);
  });

  it("makes one account when its link is answered twice at once", async () => {
    const { invites, people, admin } = await home();
    const { token } = await invited(invites, admin);
    const both = await Promise.all(["Sam", "Leo"].map(async (name) => await invites.join(answer(token, { name }))));
    expect(both.filter((one) => !("ok" in one))).toHaveLength(1);
    expect(both.find((one) => "ok" in one)).toMatchObject(refusedWith("linkUsed", "CONFLICT"));
    expect(await people.list("default")).toHaveLength(2);
  });

  it("runs out after seven days, and says so", async () => {
    const { invites, admin, pass } = await home();
    const { token } = await invited(invites, admin);
    pass(7 * DAY - 1);
    expect(await invites.look(token)).toMatchObject({ name: "Sam" });
    pass(1);
    expect(await invites.list()).toEqual([]);
    expect(await invites.look(token)).toMatchObject(refusedWith("linkExpired", "CONFLICT"));
    expect(await invites.join(answer(token))).toMatchObject(refusedWith("linkExpired", "CONFLICT"));
    // The name is free again.
    await invited(invites, admin);
  });

  it("is no link once cancelled, and another kind of link makes no account", async () => {
    const { invites, people, admin } = await home();
    const { token, invite } = await invited(invites, admin);
    expect(await invites.cancel("invite-none")).toBe(false);
    expect(await invites.cancel(invite.id)).toBe(true);
    expect(await invites.cancel(invite.id)).toBe(false);
    expect(await invites.join(answer(token))).toMatchObject(refusedWith("linkUsed", "CONFLICT"));

    const reset = "r".repeat(43);
    await people.addInvite({
      workspaceId: "default",
      tokenSha256: sha256Hex(reset),
      invite: {
        kind: "reset",
        id: "reset-1",
        principalId: "operator",
        name: null,
        role: null,
        createdBy: "operator",
        createdAt: "2026-03-01T08:00:00.000Z",
        expiresAt: "2026-03-01T09:00:00.000Z",
      },
    });
    expect(await invites.list()).toEqual([]);
    expect(await invites.cancel("reset-1")).toBe(false);
    expect(await invites.look("x".repeat(43))).toMatchObject(refusedWith("linkUnknown", "NOT_FOUND"));
    for (const token of [reset, "x".repeat(43)])
      expect(await invites.join(answer(token))).toMatchObject(refusedWith("linkUnknown", "NOT_FOUND"));
  });

  it("is still good after an answer that would not do", async () => {
    const { invites, admin } = await home();
    const { token } = await invited(invites, admin);
    expect(await invites.join(answer(token, { password: "short" }))).toMatchObject(refusedWith("passwordTooShort", "INVALID_INPUT"));
    expect(await invites.join(answer(token, { password: "samsam2026", name: "Samsam" }))).toMatchObject(
      refusedWith("passwordTooCommon", "INVALID_INPUT"),
    );
    expect(await invites.join(answer(token, { name: " ADMIN " }))).toMatchObject(refusedWith("nameTaken", "CONFLICT"));
    expect(await invites.join(answer(token))).toMatchObject({ signIn: { name: "Sam" } });
  });

  it("is not made for a name that is somebody's, or that waits for one already", async () => {
    const { invites, admin } = await home();
    expect(await invites.make({ name: "admin", role: "member" }, admin)).toMatchObject(refusedWith("nameTaken", "CONFLICT"));
    await invited(invites, admin);
    expect(await invites.make({ name: "sam ", role: "admin" }, admin)).toMatchObject(refusedWith("invitePending", "CONFLICT"));
  });

  it("gives somebody a channel already knows an account of their own, and keeps what is theirs", async () => {
    const { invites, people, admin } = await home();
    const ref = { workspaceId: "default", principalId: "p-mira" };
    await people.add({ ...ref, name: "Mira", role: "member", state: "no-sign-in", now: "2026-02-01T00:00:00.000Z" });
    const { token, invite } = await invited(invites, admin, "mira", "admin");
    expect(invite.principalId).toBe("p-mira");
    expect(await invites.join(answer(token, { name: "Mira" }))).toMatchObject({ signIn: { personId: "p-mira", name: "Mira" } });
    expect(await people.get("default", "p-mira")).toMatchObject({ role: "admin", state: "active" });
  });

  it("is for the person meant, whatever name it is made under", async () => {
    const { invites, people, admin } = await home();
    const ref = { workspaceId: "default", principalId: "p-mira" };
    await people.add({ ...ref, name: "Mira", role: "member", state: "no-sign-in", now: "2026-02-01T00:00:00.000Z" });
    const make = async (name: string, personId: string) => await invites.make({ name, role: "member", personId }, admin);
    expect(await make("Mira", "p-nobody")).toMatchObject(refusedWith("notHere", "NOT_FOUND"));
    expect(await make("Admin", "p-mira")).toMatchObject(refusedWith("nameTaken", "CONFLICT"));
    expect(await make("Mira", "operator")).toMatchObject(refusedWith("nameTaken", "CONFLICT"));
    const made = await make("Miroslava", "p-mira");
    if ("ok" in made) throw new Error(made.error.message);
    // One at a time for a person too, whichever name the second gives them.
    expect(await make("Mira", "p-mira")).toMatchObject(refusedWith("invitePending", "CONFLICT"));
    expect(await invites.join(answer(made.token, { name: "Miroslava" }))).toMatchObject({ signIn: { personId: "p-mira" } });
    expect((await people.list("default")).map((person) => person.name)).toEqual(["Admin", "Miroslava"]);
  });

  it("is one for a name, also when two are made at once, and over once its person has an account or was removed", async () => {
    const { invites, people, admin } = await home();
    const ref = { workspaceId: "default", principalId: "p-mira" };
    await people.add({ ...ref, name: "Mira", role: "member", state: "no-sign-in", now: "2026-02-01T00:00:00.000Z" });
    const both = await Promise.all([1, 2].map(async () => await invites.make({ name: "Mira", role: "member" }, admin)));
    const made = both.flatMap((one) => ("ok" in one ? [] : [one]));
    expect(made).toHaveLength(1);
    const token = made[0]?.token ?? "";
    for (const change of [{ state: "active" }, { state: "removed", removedAt: "2026-03-01T08:00:00.000Z" }] as const) {
      await people.update(ref, change);
      expect(await invites.look(token)).toMatchObject(refusedWith("linkUsed", "CONFLICT"));
      expect(await invites.join(answer(token, { name: "Mira" }))).toMatchObject(refusedWith("linkUsed", "CONFLICT"));
    }
  });

  it("is still good when somebody takes the name first, and does not name an admin who is gone", async () => {
    const { invites, people } = await home();
    const kim = await people.add({
      workspaceId: "default",
      principalId: "p-kim",
      name: "Kim",
      role: "admin",
      state: "active",
      now: "2026-02-01T00:00:00.000Z",
    });
    const tokens = [(await invited(invites, kim)).token, (await invited(invites, kim, "Leo")).token];
    // Both names are free when they are looked at; the passwords are hashed meanwhile.
    const both = await Promise.all(tokens.map(async (token) => await invites.join(answer(token, { name: "Ana" }))));
    expect(both.find((one) => "ok" in one)).toMatchObject(refusedWith("nameTaken", "CONFLICT"));
    const left = await invites.list();
    expect(left).toHaveLength(1);
    await people.update({ workspaceId: "default", principalId: "p-kim" }, { state: "removed", removedAt: "2026-03-01T08:00:00.000Z" });
    const token = tokens[left[0]?.name === "Sam" ? 0 : 1] ?? "";
    expect(await invites.look(token)).toEqual({ kind: "invite", name: left[0]?.name, expiresAt: left[0]?.expiresAt });
  });
});
