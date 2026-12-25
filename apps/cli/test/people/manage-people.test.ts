import type { PeopleLinkResult, PeopleListResult, PeoplePayload, Person, SignInEnterResult } from "@tavi/contracts";
import type { IpcConnection } from "@tavi/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { openAccounts, type Accounts } from "../../src/features/people/accounts.js";
import { hostCaller, personCaller, type Caller } from "../../src/features/people/caller.js";
import { SqliteStore } from "../support/database-fixture.js";
import { PASSWORD } from "../support/hub-owner.js";

const MINUTE = 60_000;
const NEXT = "four wooden garden chairs";
const HOST = hostCaller(false);
const TAILNET_URL = "https://study.example-tailnet.ts.net";
const device = { label: "Safari on iPhone", via: "lan" } as const;
const bridge = { connection: { viaBridge: () => true } as unknown as IpcConnection, requestId: "r" };

const opened: Accounts[] = [];
afterEach(() => {
  for (const accounts of opened.splice(0)) accounts.close();
});

/** A home with the hub on, on a clock the test moves. */
async function home() {
  const store = await SqliteStore.open({ databasePath: ":memory:" });
  let at = Date.parse("2026-03-01T08:00:00.000Z");
  let ids = 0;
  const reads: string[] = [];
  const accounts = await openAccounts(store as never, {
    now: () => new Date(at).toISOString(),
    newId: (prefix) => `${prefix}-${String((ids += 1))}`,
    onError: () => undefined,
    onPeople: async () => void reads.push("read"),
    // Never this computer's own.
    tailscale: { serve: async () => ({ url: TAILNET_URL }), stop: async () => undefined },
  });
  opened.push(accounts);
  const on = await accounts.hub.command({ action: "on", name: "Ana", password: PASSWORD, listen: ["10.255.255.254"] }, HOST);
  if (!on.ok) throw new Error(on.error.message);

  const ask = async (payload: PeoplePayload, caller: Caller = HOST) => await accounts.people.people(payload, caller);
  const done = async <T>(payload: PeoplePayload, caller?: Caller): Promise<T> => {
    const answer = await ask(payload, caller);
    if (!answer.ok) throw new Error(answer.error.message);
    return answer.result as T;
  };
  const signIn = async (payload: Parameters<Accounts["people"]["signIn"]>[0]) => await accounts.people.signIn(payload, bridge);
  /** The caller a sign-in's page is, as the owner makes it out. */
  const pageOf = async ({ signIn: { personId, signInId } }: SignInEnterResult): Promise<Caller> => {
    const person = (await store.repositories.people.get("default", personId)) as Person;
    return personCaller({ personId, signInId }, person);
  };
  const joined = async (name: string, role: Person["role"] = "member"): Promise<SignInEnterResult> => {
    const { token } = await done<PeopleLinkResult>({ action: "invite", name, role });
    const answer = await signIn({ action: "join", token, name, password: PASSWORD, keep: true, device });
    if (!answer.ok) throw new Error(answer.error.message);
    return answer.result as SignInEnterResult;
  };
  return { store, accounts, ask, done, signIn, pageOf, joined, reads, pass: (ms: number) => void (at += ms) };
}

const refusedWith = (key: string, code: string) => ({ ok: false, error: { code, i18n: { key: `error.people.${key}` } } });

describe("an admin and the household's people", () => {
  it("lists everyone with their devices, and the invites not answered yet, no secret among them", async () => {
    const { done, joined } = await home();
    const sam = await joined("Sam");
    const { token, urls, ...invite } = await done<PeopleLinkResult>({ action: "invite", name: "Leo", role: "member" });
    expect(invite).toMatchObject({ kind: "invite", name: "Leo", expiresAt: "2026-03-08T08:00:00.000Z" });
    // And the name of the computer the test runs on, when it has one.
    expect(urls[0]).toBe("http://10.255.255.254:8790");
    const list = await done<PeopleListResult>({ action: "list" });
    expect(list.people.map(({ person, signIns }) => [person.name, person.role, signIns.map((one) => one.id)])).toEqual([
      ["Ana", "admin", []],
      ["Sam", "member", [sam.signIn.signInId]],
    ]);
    expect(list.invites).toMatchObject([{ id: invite.id, name: "Leo" }]);
    for (const secret of [token, sam.token, "argon2"]) expect(JSON.stringify(list)).not.toContain(secret);

    await done({ action: "cancel-invite", inviteId: invite.id });
    expect(await done<PeopleListResult>({ action: "list" })).toMatchObject({ invites: [] });
  });

  it("gives another role, which signs the person out everywhere and voids what they had made", async () => {
    const { ask, done, signIn, pageOf, joined, reads, store } = await home();
    const kim = await joined("Kim", "admin");
    const { token } = await done<PeopleLinkResult>({ action: "invite", name: "Leo", role: "admin" }, await pageOf(kim));
    reads.length = 0;

    expect(await ask({ action: "role", personId: kim.signIn.personId, role: "member" })).toEqual({ ok: true, result: {} });
    expect(await store.repositories.people.get("default", kim.signIn.personId)).toMatchObject({ role: "member", state: "active" });
    expect(await signIn({ action: "resolve", token: kim.token })).toEqual({ ok: true, result: {} });
    // An admin's invite does not outlast them as one.
    expect(await signIn({ action: "look", token })).toMatchObject(refusedWith("linkUsed", "CONFLICT"));
    expect(reads).toEqual(["read"]);
    expect(await signIn({ action: "enter", name: "Kim", password: PASSWORD, keep: true, device })).toMatchObject({ ok: true });
    // The role they have changes nothing.
    const sam = await joined("Sam");
    await done({ action: "role", personId: sam.signIn.personId, role: "member" });
    expect(await signIn({ action: "resolve", token: sam.token })).toMatchObject({ result: { signIn: { name: "Sam" } } });
  });

  it("takes a person out: no sign-in, link or channel of theirs works, and their name is free", async () => {
    const { ask, done, signIn, joined, store } = await home();
    const { token, signIn: sam } = await joined("Sam");
    const reset = await done<PeopleLinkResult>({ action: "reset-link", personId: sam.personId });
    const bindings = store.repositories.messagingIdentityBindings;
    await bindings.bind({
      workspaceId: "default",
      connectionId: "tg",
      externalSenderId: "7",
      principalId: sam.personId,
      approvedBy: "operator",
      createdAt: "2026-03-01T08:00:00.000Z",
    } as never);

    await done({ action: "remove", personId: sam.personId });
    expect(await signIn({ action: "resolve", token })).toEqual({ ok: true, result: {} });
    expect(await signIn({ action: "enter", name: "Sam", password: PASSWORD, keep: true, device })).toMatchObject(
      refusedWith("wrongSignIn", "NOT_AUTHORIZED"),
    );
    expect(await signIn({ action: "reset", token: reset.token, password: NEXT, keep: true, device })).toMatchObject(
      refusedWith("linkUsed", "CONFLICT"),
    );
    expect(await bindings.list("default")).toEqual([]);
    const list = await done<PeopleListResult>({ action: "list" });
    expect(list.people.map(({ person }) => person.name)).toEqual(["Ana"]);
    expect(list.removed).toMatchObject([
      { person: { name: "Sam", removedAt: "2026-03-01T08:00:00.000Z" }, erasedAt: "2026-03-31T08:00:00.000Z" },
    ]);
    for (const action of ["role", "remove", "reset-link"] as const)
      expect(await ask({ action, personId: sam.personId, role: "admin" } as PeoplePayload)).toMatchObject(
        refusedWith("notHere", "NOT_FOUND"),
      );
    expect((await joined("Sam")).signIn.personId).not.toBe(sam.personId);
  });

  it("never leaves the home without an admin", async () => {
    const { ask, pageOf, joined, store } = await home();
    const kim = await pageOf(await joined("Kim", "admin"));
    for (const caller of [HOST, kim]) {
      for (const payload of [
        { action: "role", personId: "operator", role: "member" },
        { action: "remove", personId: "operator" },
      ] as const)
        expect(await ask(payload, caller)).toMatchObject(refusedWith("mainAdminStays", "CONFLICT"));
      expect(await ask({ action: "reset-link", personId: "operator" }, caller)).toMatchObject(refusedWith("mainAdminReset", "CONFLICT"));
    }
    expect(await store.repositories.people.get("default", "operator")).toMatchObject({ role: "admin", state: "active" });
  });

  it("asks an admin who signed in a while ago for their password again, and not twice in a row", async () => {
    const { ask, pageOf, joined, pass, store } = await home();
    const kim = await pageOf(await joined("Kim", "admin"));
    const [sam, leo] = [await joined("Sam"), await joined("Leo")];
    const personId = sam.signIn.personId;
    pass(15 * MINUTE);
    const asked: readonly PeoplePayload[] = [
      { action: "remove", personId },
      { action: "role", personId, role: "admin" },
      { action: "reset-link", personId },
      { action: "invite", name: "Eve", role: "admin" },
    ];
    for (const payload of asked) {
      expect(await ask(payload, kim)).toMatchObject(refusedWith("passwordAgain", "PASSWORD_NEEDED"));
      expect(await ask({ ...payload, password: NEXT } as PeoplePayload, kim)).toMatchObject(
        refusedWith("wrongCurrentPassword", "NOT_AUTHORIZED"),
      );
      pass(5 * MINUTE);
    }
    expect(await store.repositories.people.get("default", personId)).toMatchObject({ role: "member", state: "active" });
    expect(await ask({ action: "invite", name: "Eve", role: "member" }, kim)).toMatchObject({ ok: true });

    expect(await ask({ action: "remove", personId, password: PASSWORD }, kim)).toMatchObject({ ok: true });
    expect(await ask({ action: "role", personId: leo.signIn.personId, role: "admin" }, kim)).toMatchObject({ ok: true });
    pass(15 * MINUTE);
    const again = { action: "remove", personId: leo.signIn.personId } as const;
    expect(await ask(again, kim)).toMatchObject(refusedWith("passwordAgain", "PASSWORD_NEEDED"));
    // Typed for a new password, it was given all the same.
    expect(await ask({ action: "password", current: PASSWORD, next: NEXT }, kim)).toMatchObject({ ok: true });
    expect(await ask(again, kim)).toMatchObject({ ok: true });
  });

  it("lets an admin change how Tavi is reached once they prove themself; turning it on is the host's", async () => {
    const { accounts, pageOf, joined, pass } = await home();
    const [kim, sam] = [await pageOf(await joined("Kim", "admin")), await pageOf(await joined("Sam"))];
    const reach = accounts.people.reach;
    // Just signed in: proven.
    expect(await reach({ action: "tailscale", on: true }, kim)).toMatchObject({ ok: true, result: { tailscale: TAILNET_URL } });
    expect(await reach({ action: "tailscale", on: false }, kim)).toMatchObject({ ok: true });
    pass(15 * MINUTE);
    expect(await reach({ action: "status" }, kim)).toMatchObject({ ok: true, result: { mode: "hub" } });
    for (const payload of [{ action: "off" }, { action: "tailscale", on: true }] as const) {
      expect(await reach(payload, kim)).toMatchObject(refusedWith("passwordAgain", "PASSWORD_NEEDED"));
      expect(await reach({ ...payload, password: NEXT }, kim)).toMatchObject(refusedWith("wrongCurrentPassword", "NOT_AUTHORIZED"));
      expect(await reach({ ...payload, password: PASSWORD }, sam)).toMatchObject(refusedWith("terminalOnly", "NOT_AUTHORIZED"));
      pass(5 * MINUTE);
    }
    expect(await reach({ action: "on" }, kim)).toMatchObject(refusedWith("terminalOnly", "NOT_AUTHORIZED"));
    expect(accounts.hub.mode()).toBe("hub");
    expect(accounts.hub.state().reach?.urls).toBeUndefined();
    expect(await reach({ action: "tailscale", on: true, password: PASSWORD }, kim)).toMatchObject({ result: { tailscale: TAILNET_URL } });
    expect(await reach({ action: "off", password: PASSWORD }, kim)).toMatchObject({ ok: true, result: { mode: "solo" } });
  });

  it("lets an admin have a sender speak for another account once they prove themself, and never for the main admin", async () => {
    const { accounts, pageOf, joined, pass, store } = await home();
    const kims = await joined("Kim", "admin");
    const kim = await pageOf(kims);
    const sam = (await joined("Sam")).signIn.personId;
    await store.repositories.people.add({
      workspaceId: "default",
      principalId: "ana",
      name: "Nana",
      role: "member",
      state: "no-sign-in",
      now: "2026-03-01T08:00:00.000Z",
    });
    const refused = async (principalId: string, password?: string, caller = kim) =>
      await accounts.people.refusedToSpeakFor(principalId, caller, password);
    expect(await refused(sam)).toBeUndefined();
    pass(15 * MINUTE);
    expect(await refused(sam)).toMatchObject(refusedWith("passwordAgain", "PASSWORD_NEEDED"));
    expect(await refused(sam, NEXT)).toMatchObject(refusedWith("wrongCurrentPassword", "NOT_AUTHORIZED"));
    // Themself, whoever has no account to read, and anybody at the host.
    for (const principalId of [kims.signIn.personId, "ana", "somebody-new"]) expect(await refused(principalId)).toBeUndefined();
    for (const principalId of [sam, "operator"]) expect(await refused(principalId, undefined, HOST)).toBeUndefined();
    pass(5 * MINUTE);
    expect(await refused(sam, PASSWORD)).toBeUndefined();
    expect(await refused("operator", PASSWORD)).toMatchObject({
      ok: false,
      error: { code: "NOT_AUTHORIZED", i18n: { key: "error.channels.mainAdminOnly" } },
    });
  });

  it.each([
    ["removed", { action: "remove" }],
    ["made a member", { action: "role", role: "member" }],
  ] as const)("does nothing more for an admin who was %s while they asked", async (_, change) => {
    const { ask, done, pageOf, joined, pass, store } = await home();
    const kim = await pageOf(await joined("Kim", "admin"));
    const sam = (await joined("Sam")).signIn;
    if (kim.via !== "sign-in") throw new Error("Kim is not signed in");
    const asked: readonly PeoplePayload[] = [
      { action: "invite", name: "Eve", role: "admin" },
      { action: "invite", name: "Leo", role: "member" },
      { action: "reset-link", personId: sam.personId },
      { action: "role", personId: sam.personId, role: "admin" },
      { action: "remove", personId: sam.personId },
    ];
    // Their page was let in as an admin's; the change lands before what it asked for does.
    await done({ ...change, personId: kim.principalId } as PeoplePayload);
    for (const payload of asked) expect(await ask(payload, kim), payload.action).toMatchObject({ ok: false });
    pass(15 * MINUTE);
    for (const payload of asked) expect(await ask({ ...payload, password: PASSWORD } as PeoplePayload, kim)).toMatchObject({ ok: false });
    expect(await done<PeopleListResult>({ action: "list" })).toMatchObject({ invites: [] });
    expect(await store.repositories.people.get("default", sam.personId)).toMatchObject({ role: "member", state: "active" });
  });

  it("does nothing for an admin who is removed while their password is checked", async () => {
    const { ask, done, pageOf, joined, pass, store } = await home();
    const entered = await joined("Kim", "admin");
    const kim = await pageOf(entered);
    const sam = (await joined("Sam")).signIn;
    pass(15 * MINUTE);
    const [asked] = await Promise.all([
      ask({ action: "role", personId: sam.personId, role: "admin", password: PASSWORD }, kim),
      done({ action: "remove", personId: entered.signIn.personId }),
    ]);
    expect(asked).toMatchObject({ ok: false });
    expect(await store.repositories.people.get("default", sam.personId)).toMatchObject({ role: "member" });
  });

  it("signs anybody's device out for an admin, and only one's own for a member", async () => {
    const { ask, pageOf, joined, signIn } = await home();
    const [kim, sam] = [await joined("Kim", "admin"), await joined("Sam")];
    expect(await ask({ action: "end-sign-in", signInId: kim.signIn.signInId }, await pageOf(sam))).toMatchObject(
      refusedWith("deviceNotFound", "NOT_FOUND"),
    );
    expect(await signIn({ action: "resolve", token: kim.token })).toMatchObject({ result: { signIn: { name: "Kim" } } });
    expect(await ask({ action: "end-sign-in", signInId: sam.signIn.signInId }, await pageOf(kim))).toMatchObject({ ok: true });
    expect(await signIn({ action: "resolve", token: sam.token })).toEqual({ ok: true, result: {} });
  });

  it("gives the addresses that answer now, and all of them while none does", async () => {
    const { accounts, done } = await home();
    const named = accounts.hub.urls();
    const answering = "http://10.255.255.253:8790";
    await accounts.hub.command({ action: "on", listen: ["10.255.255.254", "10.255.255.253"] }, HOST);
    accounts.hub.attach(() => undefined).served(1, [answering]);
    expect(named).not.toContain(answering);
    expect((await done<PeopleLinkResult>({ action: "invite", name: "Leo", role: "member" })).urls).toEqual([answering]);
  });

  it("makes no link while nobody can sign in", async () => {
    const { accounts, ask, joined } = await home();
    const { personId } = (await joined("Sam")).signIn;
    await accounts.hub.command({ action: "off" }, HOST);
    expect(await ask({ action: "invite", name: "Leo", role: "member" })).toMatchObject(refusedWith("hubNeeded", "CONFLICT"));
    expect(await ask({ action: "reset-link", personId })).toMatchObject(refusedWith("hubNeeded", "CONFLICT"));
  });
});

describe("a reset link", () => {
  it("sets a password its person chose, signs them out elsewhere and in here, and works once within the hour", async () => {
    const { done, signIn, joined, pass } = await home();
    const sam = await joined("Sam");
    const link = async () => await done<PeopleLinkResult>({ action: "reset-link", personId: sam.signIn.personId });
    const answered = async (token: string, password = NEXT) => await signIn({ action: "reset", token, password, keep: false, device });

    const [first, second] = [await link(), await link()];
    // One at a time: the newest.
    expect(await answered(first.token)).toMatchObject(refusedWith("linkUsed", "CONFLICT"));
    expect(await signIn({ action: "look", token: second.token })).toMatchObject({
      result: { kind: "reset", name: "Sam", invitedBy: "Ana" },
    });
    expect(await answered(second.token, "short")).toMatchObject(refusedWith("passwordTooShort", "INVALID_INPUT"));
    // It makes no account.
    expect(await signIn({ action: "join", token: second.token, name: "Eve", password: NEXT, keep: true, device })).toMatchObject(
      refusedWith("linkUnknown", "NOT_FOUND"),
    );

    expect(await answered(second.token)).toMatchObject({ ok: true, result: { signIn: { name: "Sam" } } });
    expect(await answered(second.token)).toMatchObject(refusedWith("linkUsed", "CONFLICT"));
    expect(await signIn({ action: "resolve", token: sam.token })).toEqual({ ok: true, result: {} });
    expect(await signIn({ action: "enter", name: "Sam", password: PASSWORD, keep: true, device })).toMatchObject({ ok: false });

    const late = await link();
    pass(60 * MINUTE);
    expect(await answered(late.token)).toMatchObject(refusedWith("linkExpired", "CONFLICT"));
    const invite = await done<PeopleLinkResult>({ action: "invite", name: "Leo", role: "member" });
    expect(await answered(invite.token)).toMatchObject(refusedWith("linkUnknown", "NOT_FOUND"));
  });

  it("changes one password when it is answered twice at once, and is void once the password changed otherwise", async () => {
    const { done, signIn, joined } = await home();
    const { personId } = (await joined("Sam")).signIn;
    const { token } = await done<PeopleLinkResult>({ action: "reset-link", personId });
    const both = await Promise.all(
      [NEXT, `${NEXT} too`].map(async (password) => await signIn({ action: "reset", token, password, keep: true, device })),
    );
    expect(both.map((one) => one.ok).toSorted()).toEqual([false, true]);

    const unused = await done<PeopleLinkResult>({ action: "reset-link", personId });
    await done({ action: "set-password", name: "Sam", next: PASSWORD });
    expect(await signIn({ action: "look", token: unused.token })).toMatchObject(refusedWith("linkUsed", "CONFLICT"));
  });
});
