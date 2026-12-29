import { canonicalJson, HOUSEHOLD_PRINCIPAL_ID, type ChatsAnswer, type ChatsPayload } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { capture, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { parseArgs, UsageError } from "../../../src/cli/parse.js";
import { withStore } from "../../../src/cli/store.js";
import { chatsCommand } from "../../../src/features/chats/owner.js";
import { main } from "../../../src/main.js";
import { SAM } from "../../support/household.js";
import { addDevices as addAll, withDevices } from "../../support/named-devices.js";
import { fixturePromptPolicy } from "../../support/prompt-policy.js";
import { twoPeople } from "../../support/two-people.js";

const directories = temporaryDirectories({ prefix: "tavi-chats-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

const AT = "2026-03-01T01:00:00.000Z";
type Begun = Partial<{
  principalId: string;
  chatKind: "home" | "side" | "worker";
  memoryMode: "private";
  origin: "web" | "schedule" | "messaging";
  parentChatId: string;
  originScheduleId: string;
}>;

/** A data directory with a chat for each entry. */
const withChats = async (chats: Readonly<Record<string, Begun>>): Promise<string> => {
  const directory = directories.create();
  await withStore(directory, async (store) => {
    for (const [taskId, { principalId = "operator", origin = "web", ...more }] of Object.entries(chats))
      await store.asPort().repositories.tasks.admit({
        prompt: fixturePromptPolicy,
        workspaceId: "default",
        principalId,
        operationKey: `op-${taskId}`,
        kind: "start",
        intent: { prompt: "hi" },
        checkpointNamespace: "",
        newTaskId: taskId,
        newAdmissionId: `adm-${taskId}`,
        newThreadId: `thread-${taskId}`,
        now: AT,
        origin,
        ...more,
      });
  });
  return directory;
};
/** Devices that the main admin let in. */
const addDevices = async (directory: string, devices: Parameters<typeof addAll>[1]): Promise<void> =>
  await addAll(directory, devices, [], "operator");
/** What the owner answers one of them, or the key of why not. */
const asking = async (
  directory: string,
  payload: ChatsPayload,
  who = "operator",
  /** Whom each device answers as, but for those of the main admin. */
  holders: Readonly<Record<string, string>> = {},
): Promise<ChatsAnswer | string> =>
  await withStore(directory, async (store) => {
    const { repositories } = store.asPort();
    const answer = await chatsCommand(
      { viewer: { principalOf: () => who, ownOnly: true }, repositories, holderOf: ({ id }) => holders[id] ?? "operator", now: () => AT },
      payload,
    );
    return answer.ok ? answer.result : (answer.error.i18n?.key ?? answer.error.code);
  });
const handles = (answer: ChatsAnswer | string) => (typeof answer === "string" ? answer : answer.chats.map(({ handle }) => handle));

describe("the names of a person's chats", () => {
  it("are given to a chat they opened, and Home has its own", async () => {
    const directory = await withChats({
      h: { chatKind: "home" },
      t1: {},
      t2: { chatKind: "side", parentChatId: "t1" },
      quiet: { memoryMode: "private" },
      worker: { chatKind: "worker" },
      nightly: { origin: "schedule", originScheduleId: "schedule-1" },
      sams: { principalId: SAM },
    });
    expect(handles(await asking(directory, { action: "list" }))).toEqual(["home"]);
    expect(handles(await asking(directory, { action: "name", chat: "t1", handle: "garden" }))).toEqual(["home", "garden"]);
    expect(handles(await asking(directory, { action: "name", chat: "t2", handle: "trip" }))).toEqual(["home", "garden", "trip"]);
    // By the name it has, too.
    expect(handles(await asking(directory, { action: "name", chat: "garden", handle: "allotment" }))).toEqual([
      "home",
      "allotment",
      "trip",
    ]);
    for (const chat of ["h", "quiet", "worker", "nightly"])
      expect(await asking(directory, { action: "name", chat, handle: "other" }), chat).toBe("error.chats.cannotBeNamed");
    // Another's is not there, by its id or by its name.
    expect(await asking(directory, { action: "name", chat: "sams", handle: "other" })).toBe("error.chats.nobodyCalled");
    expect(await asking(directory, { action: "name", chat: "allotment", handle: null }, SAM)).toBe("error.chats.nobodyCalled");
    expect(handles(await asking(directory, { action: "list" }, SAM))).toEqual([]);
  });

  it("reach whoever is in a chat, whose own names come first", async () => {
    const directory = await withChats({ t1: {}, t2: {}, sams: { principalId: SAM } });
    await asking(directory, { action: "name", chat: "t1", handle: "garden" });
    await asking(directory, { action: "name", chat: "t2", handle: "trip" });
    await asking(directory, { action: "name", chat: "sams", handle: "garden" }, SAM);
    await withStore(directory, async (store) => {
      const { tasks, people } = store.asPort().repositories;
      await people.add({ workspaceId: "default", principalId: SAM, name: "Sam", role: "member", state: "active", now: AT });
      for (const taskId of ["t1", "t2"]) await tasks.addMember({ taskId, principalId: SAM, addedBy: "operator", addedAt: AT });
    });
    const seen = await asking(directory, { action: "permit", from: "garden", to: "trip", can: ["send"] }, SAM);
    expect(seen).toMatchObject({
      chats: [
        { taskId: "sams", handle: "garden" },
        { taskId: "t2", handle: "trip", of: expect.any(String) },
      ],
      permits: [{ from: { id: "sams" }, fromName: "garden", to: { id: "t2" }, toName: "trip", can: ["send"] }],
    });
    // What Sam's chat may do is Sam's to see.
    expect(await asking(directory, { action: "list" })).toMatchObject({ permits: [] });
  });

  it("are no device's handle, which is made clear of them", async () => {
    const directory = await withChats({ t1: {} });
    await addDevices(directory, ["hall"]);
    expect(await asking(directory, { action: "name", chat: "t1", handle: "hall" })).toBe("error.chats.device");
    await asking(directory, { action: "name", chat: "t1", handle: "attic" });
    expect(await withDevices(directory, async (devices) => (await devices.add("attic", "Attic")).handle)).toBe("attic-2");
    expect(await withDevices(directory, async (devices) => (await devices.add("home", "Hearth")).handle)).toBe("home-2");
  });
});

describe("what one chat may do with another", () => {
  it("is said one way, by its name or its id, and taken back from one that has no name any more", async () => {
    const directory = await withChats({
      h: { chatKind: "home" },
      t1: {},
      t2: {},
      quiet: { memoryMode: "private" },
      group: { origin: "messaging" },
      worker: { chatKind: "worker" },
      nightly: { origin: "schedule", originScheduleId: "schedule-1" },
      sams: { principalId: SAM },
    });
    await asking(directory, { action: "name", chat: "t1", handle: "garden" });
    expect(await asking(directory, { action: "permit", from: "t2", to: "home", can: ["wake"] })).toMatchObject({
      permits: [{ from: { id: "t2" }, fromName: "t2", to: { id: "h" }, toName: "home", can: ["send", "wake"] }],
    });
    await asking(directory, { action: "permit", from: "home", to: "garden", can: ["ask"] });
    // A chat with no name is reached by nobody, whatever its id.
    expect(await asking(directory, { action: "permit", from: "home", to: "t2", can: ["send"] })).toBe("error.chats.nobodyCalled");
    expect(await asking(directory, { action: "permit", from: "garden", to: "garden", can: ["send"] })).toBe("error.chats.itself");
    for (const from of ["quiet", "group", "worker", "nightly"])
      expect(await asking(directory, { action: "permit", from, to: "home", can: ["send"] }), from).toBe("error.chats.mayNotWrite");
    // Another's is not told from one that never was, whatever is said of it.
    for (const to of ["sams", "nobodys"])
      expect(await asking(directory, { action: "permit", from: "home", to, can: [] }), to).toBe("error.chats.nobodyCalled");
    expect(await asking(directory, { action: "name", chat: "garden", handle: null })).toMatchObject({
      permits: [
        { from: { id: "h" }, to: { id: "t1" }, inForce: false },
        { from: { id: "t2" }, to: { id: "h" }, inForce: true },
      ],
    });
    expect(await asking(directory, { action: "permit", from: "home", to: "t1", can: [] })).toMatchObject({
      permits: [{ from: { id: "t2" } }],
    });
  });

  it("is said of a device by its handle, from it and to it, by an admin", async () => {
    const directory = await withChats({ h: { chatKind: "home" }, t1: {}, sams: { principalId: SAM } });
    await addDevices(directory, [
      ["kitchen", "Kitchen speaker"],
      ["hall", "Hall"],
      ["buttons", "Button box"],
    ]);
    const silent = canonicalJson({ manifest: 1, device: { model: "box" }, style: { channel: "none" } });
    await withDevices(directory, async (registry, { people }) => {
      await registry.describe("buttons", null, silent);
      await registry.approve("buttons", null, sha256Hex(silent));
      await people.add({ workspaceId: "default", principalId: SAM, name: "Sam", role: "admin", state: "active", now: AT });
    });
    await asking(directory, { action: "name", chat: "t1", handle: "garden" });
    await asking(directory, { action: "name", chat: "sams", handle: "shed" }, SAM);
    // One that says it answers nobody has no chat to write to.
    const seen = await asking(directory, { action: "permit", from: "garden", to: "kitchen", can: ["ask"] });
    expect(seen).toMatchObject({
      devices: [{ handle: "kitchen", name: "Kitchen speaker" }, { handle: "hall" }],
      permits: [{ fromName: "garden", to: { kind: "device" }, toName: "kitchen", can: ["ask"], inForce: true }],
    });
    expect(await asking(directory, { action: "permit", from: "garden", to: "buttons", can: ["ask"] })).toBe("error.chats.noChat");
    for (const [from, to] of [
      ["kitchen", "hall"],
      ["kitchen", "garden"],
    ] as const)
      await asking(directory, { action: "permit", from, to, can: ["send"] });
    expect(await asking(directory, { action: "permit", from: "hall", to: "hall", can: ["send"] })).toBe("error.chats.itself");
    // A device of the main admin's own: another admin's chats and it write nothing to each other, and what was let is
    // neither told to them nor theirs to take back.
    for (const [from, to, can] of [
      ["kitchen", "shed", ["send"]],
      ["shed", "kitchen", ["ask"]],
      ["hall", "kitchen", ["ask"]],
      ["kitchen", "t1", []],
    ] as const)
      expect(await asking(directory, { action: "permit", from, to, can: [...can] }, SAM)).toBe("error.chats.anothersDevice");
    expect(await asking(directory, { action: "list" }, SAM)).toMatchObject({ devices: [], permits: [] });
  });

  it("is any admin's to say of a device that is everybody's, which writes to others like it and to no chat", async () => {
    const directory = await withChats({ h: { chatKind: "home" }, sams: { principalId: SAM } });
    await addDevices(directory, ["kitchen", "hall", "study", "bedside"]);
    await withDevices(directory, async (_registry, { people }) => {
      await people.add({ workspaceId: "default", principalId: SAM, name: "Sam", role: "admin", state: "active", now: AT });
    });
    await withDevices(directory, async (_registry, { permits }) => {
      for (const device of ["kitchen", "hall", "bedside"])
        await permits.set({ holder: { kind: "person", id: SAM }, device, can: ["see", "read"] }, AT);
    });
    // What the main admin let while the kitchen was theirs.
    await asking(directory, { action: "permit", from: "kitchen", to: "home", can: ["send"] });
    const holders = { kitchen: HOUSEHOLD_PRINCIPAL_ID, hall: HOUSEHOLD_PRINCIPAL_ID, bedside: SAM };
    const says = async (from: string, to: string, who = SAM) =>
      await asking(directory, { action: "permit", from, to, can: ["send"] }, who, holders);
    await asking(directory, { action: "name", chat: "sams", handle: "shed" }, SAM, holders);
    expect(await asking(directory, { action: "list" }, SAM, holders)).toMatchObject({
      devices: [{ id: "kitchen", household: true }, { id: "hall", household: true }, { id: "bedside" }],
      permits: [],
    });
    for (const [from, to] of [
      ["shed", "kitchen"],
      ["shed", "bedside"],
      ["bedside", "shed"],
      ["kitchen", "hall"],
    ] as const)
      expect(await says(from, to), `${from} to ${to}`).not.toBeTypeOf("string");
    for (const [from, to] of [
      ["kitchen", "shed"],
      ["kitchen", "bedside"],
      ["bedside", "kitchen"],
    ] as const)
      expect(await says(from, to), `${from} to ${to}`).toBe("error.chats.notOfTheSame");
    expect(await says("shed", "study")).toBe("error.chats.anothersDevice");
    expect(await says("home", "bedside", "operator")).toBe("error.chats.anothersDevice");
    // He may not use the study's or the hall's yet, and is told so.
    await withDevices(directory, async (_registry, { permits }) => {
      await permits.set({ holder: { kind: "person", id: SAM }, device: "hall", can: [] }, AT);
    });
    expect(await says("shed", "hall")).toBe("error.chats.notYetYours");
    // Another's now: what his chat was let stays his to see and to take back, and does nothing.
    const moved = { ...holders, bedside: "operator" };
    const shed = { from: { kind: "chat", id: "sams" }, to: { kind: "device", id: "bedside" } };
    expect(((await asking(directory, { action: "list" }, SAM, moved)) as ChatsAnswer).permits).toContainEqual(
      expect.objectContaining({ ...shed, toName: "bedside", inForce: false }),
    );
    expect(await asking(directory, { action: "permit", from: "shed", to: "bedside", can: [] }, SAM, moved)).not.toBeTypeOf("string");
    expect(await asking(directory, { action: "permit", from: "bedside", to: "shed", can: [] }, SAM, moved)).not.toBeTypeOf("string");
    expect(await asking(directory, { action: "permit", from: "shed", to: "bedside", can: [] }, SAM, moved)).toBe(
      "error.chats.anothersDevice",
    );
    // Not in force any more, and taken back all the same.
    expect((await asking(directory, { action: "list" }, "operator", holders)) as ChatsAnswer).toMatchObject({
      permits: expect.arrayContaining([
        expect.objectContaining({ inForce: false, from: { kind: "device", id: "kitchen" }, to: { kind: "chat", id: "h" } }),
      ]),
    });
    const after = (await asking(directory, { action: "permit", from: "kitchen", to: "home", can: [] }, "operator", holders)) as ChatsAnswer;
    expect(after.permits.filter(({ to }) => to.id === "h")).toEqual([]);
  });

  it("means the chat with a name that is a device's id too, and that device by its handle", async () => {
    const directory = await withChats({ t1: {}, t2: {} });
    await asking(directory, { action: "name", chat: "t1", handle: "garden" });
    // Its handle is another, since a chat has that name.
    await addDevices(directory, ["garden", "hall"]);
    const speaker = await withDevices(directory, (registry) => registry.get("garden")?.handle ?? "");
    expect(speaker).not.toBe("garden");
    const seen = await asking(directory, { action: "permit", from: "garden", to: speaker, can: ["send"] });
    expect(seen).toMatchObject({ permits: [{ from: { kind: "chat", id: "t1" }, to: { kind: "device", id: "garden" } }] });
    expect(await asking(directory, { action: "permit", from: "t2", to: "garden", can: ["send"] })).toMatchObject({
      permits: [{ to: { kind: "device" } }, { from: { id: "t2" }, to: { kind: "chat", id: "t1" } }],
    });
    // By its id too, while no chat is called so.
    expect(await asking(directory, { action: "permit", from: "t2", to: "hall", can: ["send"] })).not.toBeTypeOf("string");
  });

  it("lists what a device was let that answers nobody any more, as not in force, and takes it back", async () => {
    const directory = await withChats({ t1: {} });
    await addDevices(directory, ["kitchen"]);
    await asking(directory, { action: "permit", from: "t1", to: "kitchen", can: ["ask"] });
    const silent = canonicalJson({ manifest: 1, device: { model: "box" }, style: { channel: "none" } });
    await withDevices(directory, async (registry) => {
      await registry.describe("kitchen", null, silent);
      await registry.approve("kitchen", null, sha256Hex(silent));
    });
    expect(await asking(directory, { action: "list" })).toMatchObject({ devices: [], permits: [{ toName: "kitchen", inForce: false }] });
    expect(await asking(directory, { action: "permit", from: "t1", to: "kitchen", can: [] })).toMatchObject({ permits: [] });
  });

  it("names no device to a member, whose chats use none", async () => {
    const directory = await withChats({ sams: { principalId: SAM } });
    await addDevices(directory, ["hall"]);
    await withStore(directory, async (store) => {
      const { people } = store.asPort().repositories;
      await people.add({ workspaceId: "default", principalId: SAM, name: "Sam", role: "member", state: "active", now: AT });
    });
    await asking(directory, { action: "name", chat: "sams", handle: "shed" }, SAM);
    expect(await asking(directory, { action: "list" }, SAM)).toMatchObject({ devices: [] });
    expect(await asking(directory, { action: "permit", from: "shed", to: "hall", can: ["send"] }, SAM)).toBe("error.chats.nobodyCalled");
    expect(await asking(directory, { action: "permit", from: "hall", to: "shed", can: ["send"] }, SAM)).toBe("error.chats.nobodyCalled");
  });

  it("is a member's own to say on their page, and nobody else's", async () => {
    const { admin, sam, theirs } = await twoPeople(directories.create(), running);
    expect(await admin.ask("chats", { action: "name", chat: theirs.approving, handle: "garden" })).toMatchObject({ ok: true });
    expect(await sam.ask("chats", { action: "name", chat: theirs.approving, handle: "mine" })).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
    expect(await sam.ask("chats", { action: "list" })).toMatchObject({ ok: true, result: { permits: [] } });
  });
});

describe("tavi chats", () => {
  const run = async (directory: string, ...argv: string[]) => {
    const captured = capture();
    const code = await main(["chats", ...argv, "--data-dir", directory], { io: captured.io });
    return { code, out: captured.out(), err: captured.err() };
  };

  it("names chats and says what each may do, with no owner running", async () => {
    const directory = await withChats({ h: { chatKind: "home" }, t1: {} });
    expect((await run(directory, "name", "t1", "garden")).out).toMatch(/^home · .*h\ngarden · .*t1\n$/);
    expect((await run(directory, "permit", "garden", "home", "--can", "send,ask")).out).toContain("garden may write to home: send, ask\n");
    await addDevices(directory, ["hall"]);
    expect((await run(directory, "permit", "hall", "garden", "--can", "ask")).out).toMatch(
      /\nhall · hall · a device · hall\n[\s\S]*hall may write to garden: ask\n/u,
    );
    expect((await run(directory, "name", "nobody", "x")).err).toContain("No chat of yours is called nobody");
    await withStore(directory, async (store) => {
      await store.asPort().repositories.tasks.addMember({ taskId: "t1", principalId: SAM, addedBy: "operator", addedAt: AT });
    });
    expect((await run(directory, "list")).out).toContain("garden was let write to home: send, ask (not in force now)\n");
    expect((await run(directory, "name", "garden", "--none")).out).not.toContain("garden");
  });

  it("refuses what an action does not take", () => {
    for (const argv of [[], ["call"], ["list", "t1"], ["name", "t1"], ["name", "t1", "a", "--none"], ["name", "t1", "Garden 1"]])
      expect(() => parseArgs(["chats", ...argv]), argv.join(" ")).toThrow(UsageError);
    for (const argv of [
      ["a", "b"],
      ["a", "--can", "send"],
      ["a", "b", "--can", "read"],
    ])
      expect(() => parseArgs(["chats", "permit", ...argv]), argv.join(" ")).toThrow(UsageError);
  });
});
