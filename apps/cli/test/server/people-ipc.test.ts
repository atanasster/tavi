import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DEVICE_TOKEN_FILE, type IpcCaller, type PeoplePairResult } from "@tavi/contracts";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { openDeviceEndpoint } from "../../src/server/device-endpoint.js";
import { connectTo, householdOf, ownerOf, withSam, type Address, type OwnerOptions } from "../support/household.js";
import { PASSWORD } from "../support/hub-owner.js";

const directories = temporaryDirectories({ prefix: "tavi-people-ipc-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
});

const connect = async (address: Address, client?: "bridge") => await connectTo(address, running, client);
const owner = async () => await ownerOf(directories.create(), running);
const hub = async (prepare?: OwnerOptions["prepare"]) =>
  await householdOf(directories.create(), running, prepare === undefined ? {} : { prepare });

const refusedWith = (key: string, code: string) => ({ ok: false, error: { code, i18n: { key: `error.people.${key}` } } });

/** What a page asks for its list of chats. */
const LIST = { action: "list", workspaceId: "default" };

describe("the home's own devices", () => {
  it("are an admin's from a page, but for which of them may approve, and no member's", async () => {
    const { bridge, terminal, signIn, join: joined } = await hub(withSam);
    const [{ caller: admin }, { caller: member }] = [await signIn("laptop"), await joined("Sam")];
    const hardware = async (payload: object, caller: IpcCaller) => await bridge.ask("hardware", payload, caller);
    expect(await hardware({ action: "add", name: "Ear" }, admin)).toMatchObject({
      ok: true,
      result: { device: { id: "ear" } },
    });
    expect(await hardware({ action: "list" }, admin)).toMatchObject({
      ok: true,
      result: { door: "off", devices: [{ name: "Ear" }] },
    });
    expect(await hardware({ action: "list" }, member)).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    const approvals = { action: "approvals", id: "ear", on: true };
    expect(await hardware(approvals, admin)).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    expect(await terminal.ask("hardware", approvals)).toMatchObject({ ok: true });
    // No page opens the door the boards come through.
    expect(await bridge.ask("door", { action: "on" }, admin)).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
  });
});

describe("before anyone has a password", () => {
  it("runs nothing for a page that says it is signed in, and says there is nothing to sign in to", async () => {
    const { ask } = await connect(await owner(), "bridge");
    const caller = { personId: "operator", signInId: "sign-in-1" };
    expect(await ask("tasks", {}, caller)).toMatchObject(refusedWith("signInEnded", "SESSION_ENDED"));
    // The same page with no caller is a terminal link's.
    expect(await ask("tasks", {})).toMatchObject({ ok: true });
    expect(await ask("sign-in", { action: "state" })).toMatchObject({ result: { mode: "solo" } });
    expect((await ask("sign-in", { action: "resolve", token: "a".repeat(43) })).result).toEqual({});
    expect((await ask("sign-in", { action: "end", signInId: "sign-in-1" })).result).toEqual({});
    expect(await ask("people", { action: "me" })).toMatchObject({ result: { person: { name: "Admin", role: "admin", primary: true } } });
  });

  it("takes a sign-in command from the bridge only, and a password for somebody else from a terminal only", async () => {
    const address = await owner();
    const [terminal, bridge] = [await connect(address), await connect(address, "bridge")];
    expect(await terminal.ask("sign-in", { action: "state" })).toMatchObject(refusedWith("bridgeOnly", "NOT_AUTHORIZED"));
    const set = { action: "set-password", name: "Admin", next: PASSWORD };
    expect(await bridge.ask("people", set)).toMatchObject(refusedWith("terminalOnly", "NOT_AUTHORIZED"));
    // Which device may approve on its screen is no page's to say.
    expect(await bridge.ask("hardware", { action: "approvals", id: "a", on: true })).toMatchObject({
      error: { code: "NOT_AUTHORIZED", i18n: { key: "error.hardware.terminalOnly" } },
    });
    expect(await terminal.ask("people", { ...set, name: "Nobody" })).toMatchObject(refusedWith("personNotFound", "NOT_FOUND"));
    expect(await terminal.ask("people", { ...set, next: "short" })).toMatchObject(refusedWith("passwordTooShort", "INVALID_INPUT"));
    expect(await terminal.ask("people", { ...set, next: "Admin2026" })).toMatchObject(refusedWith("passwordTooCommon", "INVALID_INPUT"));
    expect(await terminal.ask("people", { ...set, next: "a b ".repeat(40) })).toMatchObject(
      refusedWith("passwordTooLong", "INVALID_INPUT"),
    );
  });
});

describe("signed in", () => {
  it("runs a page's requests as its person until the sign-in ends, and tells the bridge then", async () => {
    const { bridge, signIn } = await hub();
    expect(await bridge.ask("sign-in", { action: "state" })).toMatchObject({ result: { mode: "hub" } });
    const told: string[] = [];
    bridge.connection.onSignInEnded((ended) => told.push(ended.signInId));
    const watch = (await bridge.ask("sign-in", { action: "watch" })).result as { subscriptionId: string };
    const [phone, laptop] = [await signIn("Safari on iPhone"), await signIn("Firefox on Linux")];

    expect(await bridge.ask("sign-in", { action: "resolve", token: phone.token })).toMatchObject({
      result: { signIn: { signInId: phone.caller.signInId, personId: "operator", name: "Admin" } },
    });
    expect(await bridge.ask("tasks", LIST, phone.caller)).toMatchObject({ ok: true });
    expect(await bridge.ask("tasks", {}, { ...phone.caller, personId: "somebody" })).toMatchObject({ error: { code: "SESSION_ENDED" } });

    const listed = await bridge.ask("people", { action: "sign-ins" }, laptop.caller);
    expect(listed).toMatchObject({ result: { current: laptop.caller.signInId } });
    const { signIns } = listed.result as { signIns: { label: string }[] };
    expect(signIns.map((one) => one.label).sort()).toEqual(["Firefox on Linux", "Safari on iPhone"]);

    // Signed out from the other device.
    const end = { action: "end-sign-in", signInId: phone.caller.signInId };
    expect(await bridge.ask("people", end, laptop.caller)).toMatchObject({ ok: true });
    await waitFor(() => told.length === 1);
    expect(told).toEqual([phone.caller.signInId]);
    expect(await bridge.ask("tasks", {}, phone.caller)).toMatchObject({ error: { code: "SESSION_ENDED" } });
    expect(await bridge.ask("people", end, laptop.caller)).toMatchObject(refusedWith("deviceNotFound", "NOT_FOUND"));

    // A watch given up hears nothing more.
    expect((await bridge.ask("unsubscribe", watch)).result).toEqual({ unsubscribed: true });
    await bridge.ask("sign-in", { action: "end", signInId: laptop.caller.signInId });
    expect(await bridge.ask("tasks", {}, laptop.caller)).toMatchObject({ error: { code: "SESSION_ENDED" } });
    expect(told).toHaveLength(1);
  });

  it("lets a person see and end only their own devices, and gives no password to somebody without an account", async () => {
    const { terminal, bridge, signIn } = await hub(async (people) => {
      const add = { workspaceId: "default", role: "member", now: "2026-03-01T00:00:00.000Z" } as const;
      await people.add({ ...add, principalId: "p-sam", name: "Sam", state: "active" });
      await people.add({ ...add, principalId: "p-leo", name: "Leo", state: "no-sign-in" });
    });
    const set = { action: "set-password", name: "Sam", next: PASSWORD };
    expect(await terminal.ask("people", { ...set, name: "Leo" })).toMatchObject(refusedWith("noAccountYet", "CONFLICT"));
    expect(await terminal.ask("people", set)).toMatchObject({ ok: true });
    const [admin, sam] = [await signIn("Laptop"), await signIn("Phone", "Sam")];
    expect(await bridge.ask("people", { action: "me" }, sam.caller)).toMatchObject({ result: { person: { name: "Sam", role: "member" } } });
    expect(await bridge.ask("people", { action: "sign-ins" }, sam.caller)).toMatchObject({ result: { signIns: [{ label: "Phone" }] } });
    const end = { action: "end-sign-in", signInId: admin.caller.signInId };
    expect(await bridge.ask("people", end, sam.caller)).toMatchObject(refusedWith("deviceNotFound", "NOT_FOUND"));
    expect(await bridge.ask("tasks", LIST, admin.caller)).toMatchObject({ ok: true });
    // Nor is one person's sign-in another's.
    expect(await bridge.ask("tasks", {}, { ...admin.caller, personId: "p-sam" })).toMatchObject({ error: { code: "SESSION_ENDED" } });
  });

  it("speaks to each person in their own language and zone, and to the rest in the household's", async () => {
    const { terminal, bridge, signIn, join } = await hub(withSam);
    const zone = { action: "set", workspaceId: "default", key: "timezone", value: "Europe/Berlin" };
    expect(await terminal.ask("workspace-settings", zone)).toMatchObject({ ok: true });
    const [admin, sam] = [await signIn("Laptop"), await join("Sam")];
    const profile = async (change: object, caller: IpcCaller) => await bridge.ask("people", { action: "profile", ...change }, caller);
    const said = async (caller?: IpcCaller) => {
      const { timezone, locale } = (await bridge.ask("center", { action: "summary", workspaceId: "default" }, caller)).result as {
        timezone: string;
        locale: string;
      };
      return [timezone, locale];
    };
    // A heartbeat checks within its person's hours, wherever they live.
    const beat = {
      action: "set",
      workspaceId: "default",
      changes: { enabled: true, everyMs: 1_800_000, activeHours: { start: "09:00", end: "10:00" } },
    };
    expect(await bridge.ask("heartbeat", beat, sam.caller)).toMatchObject({ ok: true });
    const hourOfNextCheck = async (timeZone: string) => {
      const { state } = (await bridge.ask("heartbeat", { action: "get", workspaceId: "default" }, sam.caller)).result as {
        state: { nextTickAt: string };
      };
      return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit" }).format(new Date(state.nextTickAt));
    };
    expect(await hourOfNextCheck("Europe/Berlin")).toBe("09");

    // Each page of theirs that is open hears of it, not only the one it was changed on.
    const { cursor } = (await bridge.ask("center", { action: "summary", workspaceId: "default" }, sam.caller)).result as { cursor: string };
    const watching = bridge.ask("center", { action: "watch", workspaceId: "default", cursor, timeoutMs: 20_000 }, sam.caller);
    expect(await profile({ language: "bg", timezone: "Asia/Tokyo" }, sam.caller)).toMatchObject({
      result: { person: { name: "Sam", language: "bg", timezone: "Asia/Tokyo" }, signInId: sam.caller.signInId },
    });
    expect(((await watching).result as { changed: string[] }).changed).toContain("settings");
    expect(await said(sam.caller)).toEqual(["Asia/Tokyo", "bg"]);
    expect(await said(admin.caller)).toEqual(["Europe/Berlin", "en"]);
    expect(await said()).toEqual(["Europe/Berlin", "en"]);
    expect(await hourOfNextCheck("Asia/Tokyo")).toBe("09");
    const reminder = {
      action: "create",
      workspaceId: "default",
      text: "Water the plants",
      when: { kind: "once", at: new Date(Date.now() + 86_400_000).toISOString() },
    };
    expect(await bridge.ask("reminders", reminder, sam.caller)).toMatchObject({ result: { reminder: { timezone: "Asia/Tokyo" } } });

    // Another setting of the household's leaves a person's own as it is, and none of their own is the household's again.
    expect(await terminal.ask("workspace-settings", { ...zone, value: "Europe/Sofia" })).toMatchObject({ ok: true });
    expect(await said(sam.caller)).toEqual(["Asia/Tokyo", "bg"]);
    expect(await hourOfNextCheck("Asia/Tokyo")).toBe("09");
    expect(await profile({ timezone: null, language: null }, sam.caller)).toMatchObject({ ok: true });
    expect(await said(sam.caller)).toEqual(["Europe/Sofia", "en"]);
    expect(await hourOfNextCheck("Europe/Sofia")).toBe("09");
  });

  it("lets a person be called something else, but not what somebody else here is called", async () => {
    const { bridge, join } = await hub(withSam);
    const { caller } = await join("Sam");
    const called = async (name: string) => await bridge.ask("people", { action: "profile", name }, caller);
    expect(await called("admin")).toMatchObject(refusedWith("nameTaken", "CONFLICT"));
    expect(await called("Samuel")).toMatchObject({ result: { person: { name: "Samuel" } } });
    const device = { label: "Tablet", via: "lan" };
    const enter = { action: "enter", name: "Samuel", password: PASSWORD, keep: false, device };
    expect(await bridge.ask("sign-in", enter)).toMatchObject({ ok: true });
    expect(await bridge.ask("sign-in", { ...enter, name: "Sam" })).toMatchObject(refusedWith("wrongSignIn", "NOT_AUTHORIZED"));
  });

  it("changes the password of whoever knows the present one, and signs the other devices out", async () => {
    const { bridge, signIn } = await hub();
    const [phone, laptop] = [await signIn("Phone"), await signIn("Laptop")];
    const change = { action: "password", current: PASSWORD, next: "four wooden garden chairs" };
    expect(await bridge.ask("people", { ...change, next: "password1" }, laptop.caller)).toMatchObject(
      refusedWith("passwordTooCommon", "INVALID_INPUT"),
    );
    expect(await bridge.ask("people", change, laptop.caller)).toMatchObject({ ok: true });
    expect(await bridge.ask("tasks", LIST, laptop.caller)).toMatchObject({ ok: true });
    expect(await bridge.ask("tasks", {}, phone.caller)).toMatchObject({ error: { code: "SESSION_ENDED" } });

    expect(await bridge.ask("people", change, laptop.caller)).toMatchObject(refusedWith("wrongCurrentPassword", "NOT_AUTHORIZED"));
    const waiting = await bridge.ask("people", change, laptop.caller);
    expect(waiting).toMatchObject(refusedWith("wait", "RATE_LIMITED"));
    expect(waiting.error?.details?.["retryAfterMs"]).toBeGreaterThan(0);
  });
});

describe("who made a change", () => {
  it("is the person signed in, by name, and the front end for the main admin at the host", async () => {
    const { terminal, bridge, join } = await hub(async (people) => await withSam(people, "admin"));
    const sam = await join("Sam");
    const actorAfter = async (from: typeof terminal, revision: number, caller?: IpcCaller) => {
      const text = `Answer in ${String(revision)} words.`;
      const saved = await from.ask("system-prompt", { action: "set", workspaceId: "default", text, expectedRevision: revision }, caller);
      expect(saved, saved.error?.message).toMatchObject({ ok: true });
      return (saved.result as { custom: { actor: string } }).custom.actor;
    };
    expect(await actorAfter(terminal, 0)).toBe("operator:cli");
    expect(await actorAfter(bridge, 1)).toBe("operator:ui");
    expect(await actorAfter(bridge, 2, sam.caller)).toBe("person:Sam");
  });

  it("does not make a page that somebody is signed in on a terminal", async () => {
    const { bridge, terminal, signIn } = await hub();
    const { caller } = await signIn("Phone");
    // Turning MCP on is the terminal's, for a page from its link as for a signed-in one.
    const on = { action: "switch", on: true };
    expect(await bridge.ask("mcp", on, caller)).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    expect(await bridge.ask("mcp", on)).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    expect(await terminal.ask("mcp", on)).toMatchObject({ ok: true });
    for (const [command, payload] of [
      ["plugins", { action: "approve", pluginId: "acme.any", version: "1.0.0", inProcess: true }],
      ["inspect", { action: "snapshot", taskId: "t" }],
      ["display", { action: "pair", name: "kitchen" }],
    ] as const)
      expect(await bridge.ask(command, payload, caller), command).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
  });
});

it("takes no caller on a device's endpoint, whatever its hello said", async () => {
  const directory = directories.create();
  const folder = join(directory, "device");
  const ran: string[] = [];
  const endpoint = await openDeviceEndpoint({
    directory: folder,
    dataDirectory: directory,
    ownership: { dataDirectory: directory, sessionId: "owner-session", released: false },
    sessionId: "owner-session",
    startedAt: "2026-12-02T00:00:00.000Z",
    onRequest: async ({ command }) => {
      ran.push(command);
      return { ok: true };
    },
  });
  running.push(() => endpoint.server.close());
  const token = readFileSync(join(folder, DEVICE_TOKEN_FILE), "utf8");
  const { ask } = await connect({ endpoint: endpoint.endpoint, sessionId: "owner-session", token }, "bridge");
  const caller = { personId: "operator", signInId: "sign-in-1" };
  expect(await ask("device", { action: "status" }, caller)).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
  expect(ran).toEqual([]);
  expect(await ask("device", { action: "status" })).toMatchObject({ ok: true });
});

describe("signing in on another device", () => {
  it("is anybody's for themself: their code, seen and answered on the device that made it alone", async () => {
    const { bridge, signIn, join } = await hub(withSam);
    const [admin, sam, laptop] = [await signIn("Safari on iPhone"), await join("Sam"), await signIn("Firefox on Linux", "Sam")];
    const made = (await bridge.ask("people", { action: "pair" }, sam.caller)).result as PeoplePairResult;
    expect(made).toMatchObject({ pairing: { state: "waiting", device: null }, code: expect.stringMatching(/^[B-Z]{8}$/u) });
    const device = { label: "Safari on iPhone", via: "loopback" };
    const claimed = await bridge.ask("sign-in", { action: "claim", code: made.code, keep: false, device });
    expect(claimed).toMatchObject({ result: { name: "Sam", claim: expect.any(String) } });
    const { claim } = claimed.result as { claim: string };
    const allow = { action: "confirm-pair", pairingId: made.pairing.id, allow: true };
    for (const other of [admin.caller, laptop.caller]) {
      expect(await bridge.ask("people", allow, other)).toMatchObject(refusedWith("pairingOver", "NOT_FOUND"));
      expect(await bridge.ask("people", { action: "pairing", pairingId: made.pairing.id }, other)).toMatchObject({ ok: false });
      await bridge.ask("people", { action: "cancel-pair", pairingId: made.pairing.id }, other);
    }
    expect((await bridge.ask("sign-in", { action: "claimed", claim })).result).toEqual({ waiting: true });
    expect(await bridge.ask("people", allow, sam.caller)).toMatchObject({ result: { state: "allowed" } });
    expect(await bridge.ask("sign-in", { action: "claimed", claim })).toMatchObject({
      result: { signIn: { personId: "p-sam", name: "Sam" } },
    });
  });

  it("is nobody's while the hub is off", async () => {
    const terminal = await connect(await owner());
    expect(await terminal.ask("people", { action: "pair" })).toMatchObject(refusedWith("hubNeeded", "CONFLICT"));
  });
});
