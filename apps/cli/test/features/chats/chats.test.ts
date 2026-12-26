import type { ChatsAnswer, ChatsPayload } from "@tavi/contracts";
import { capture, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { parseArgs, UsageError } from "../../../src/cli/parse.js";
import { withStore } from "../../../src/cli/store.js";
import { chatsCommand } from "../../../src/features/chats/owner.js";
import { main } from "../../../src/main.js";
import { SAM } from "../../support/household.js";
import { addDevices, withDevices } from "../../support/named-devices.js";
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
/** What the owner answers one of them, or the key of why not. */
const asking = async (directory: string, payload: ChatsPayload, who = "operator"): Promise<ChatsAnswer | string> =>
  await withStore(directory, async (store) => {
    const { repositories } = store.asPort();
    const answer = await chatsCommand({ viewer: { principalOf: () => who, ownOnly: true }, repositories, now: () => AT }, payload);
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
