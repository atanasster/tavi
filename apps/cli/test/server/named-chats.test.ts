import { deviceOfChat } from "@tavi/contracts";
import { sleep } from "@tavi/node-kit";
import { delay, manifestOf, waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { firstChatOf } from "../../src/features/device/device-chats.js";
import { homeWith } from "../support/device-calls.js";
import { SAM, withSam } from "../support/household.js";
import { deviceEnd as device, homeOfTwo as home, SPEAKER } from "../support/passing-chats.js";

/** It neither speaks nor shows anything, and says how warm it is. */
const SENSOR = manifestOf({
  device: { model: "sensor" },
  channel: "none",
  readings: [{ id: "air", quantity: "temperatureC", unit: "Cel" }],
});

/** Devices served by name among the chats: written to by their handles, and writing where they were let. */

describe("the chat of a device served by name", () => {
  it("is asked by its handle, says its answer aloud, and gives it back to the chat that asked", async () => {
    const { requests, runtime, repositories, programs, asks, statusIs, approves } = await home();
    const chat = await asks("one", undefined, "query:kitchen");
    // Nothing was said to the kitchen before, nor is until its person said yes.
    await statusIs(chat, "waiting");
    expect(programs.kitchen.said()).toEqual([]);
    const context = { workspaceId: "default", principalId: "operator", runId: chat, caller: "test" };
    const card = runtime.tools.get("chats.ask")?.assess?.({ to: "kitchen", question: "how many beans?" }, context);
    expect(card?.reasons).toEqual(["the device reads it as said to it, and says or shows its answer where it stands"]);
    expect(card?.sink).toBe("message");
    await approves(chat, "always");
    await statusIs(chat, "completed");
    expect((await repositories.tasks.get(chat))?.finalText).toContain("Forty beans.");
    await waitFor(() => programs.kitchen.said().length === 1);
    expect(programs.kitchen.said()[0]).toMatchObject({ text: "Forty beans.", lang: "en" });
    expect(programs.hall.said()).toEqual([]);
    // Anybody in that room, or a television, may have had a part in it.
    const thread = (await repositories.tasks.get(chat))?.threadId ?? "";
    expect((await runtime.workflow?.checkpoints?.contextLabel?.(thread))?.integrity).toBe("untrusted");
    const kitchens = requests.find(({ runId }) => runId !== chat)?.runId ?? "";
    const own = await repositories.tasks.get(kitchens);
    expect([own !== undefined && deviceOfChat(own) === "kitchen", own?.title]).toEqual([true, "Kitchen"]);
    // Always is this chat's, and the device's whatever chat it speaks in later.
    expect(await repositories.chatReach.permits({ kind: "chat", id: chat })).toEqual([
      { from: { kind: "chat", id: chat }, to: device("kitchen"), can: ["ask"] },
    ]);
  });

  it("is there for one that only measures, and answers in writing", async () => {
    const { adds, asks, lets, repositories, requests, runtime, statusIs, terminal } = await home();
    await adds("greenhouse", "Greenhouse", SENSOR);
    const chats = async () => (await repositories.tasks.list(20)).filter((task) => deviceOfChat(task) === "greenhouse");
    await waitFor(async () => (await chats()).length === 1);
    const [own] = await chats();
    const taskId = own?.taskId ?? "";
    await waitFor(async () => (await repositories.tasks.get(taskId))?.title === "Greenhouse");
    expect(requests, "nothing was asked of a model").toEqual([]);

    await asks("typed", taskId, "How are you?");
    await statusIs(taskId, "completed");
    expect(requests.at(-1)?.runId).toBe(taskId);
    expect(JSON.stringify(requests.at(-1))).toContain('This is the chat of the device \\"Greenhouse\\"');

    // Another chat asks it by its handle, and nobody is said to hear the answer.
    const chat = await asks("one", undefined, "hello");
    await statusIs(chat, "completed");
    expect((await runtime.writableChats(chat)).find(({ handle }) => handle === "greenhouse")).toMatchObject({
      device: { answersThere: false },
    });
    await lets({ kind: "chat", id: chat }, device("greenhouse"), ["ask"]);
    await asks("two", chat, "query:greenhouse");
    await waitFor(async () => (await repositories.tasks.get(chat))?.finalText?.includes("Forty beans.") === true);
    const context = { workspaceId: "default", principalId: "operator", runId: chat, caller: "test" } as const;
    const card = runtime.tools.get("chats.ask")?.assess?.({ to: "greenhouse", question: "how many beans?" }, context);
    expect(card?.reasons).not.toContain("the device reads it as said to it, and says or shows its answer where it stands");
    expect(card?.sink).toBeUndefined();

    // A rule asks only a device whose answer somebody there would get.
    const rules = await terminal.ask("hardware", { action: "rules", id: "greenhouse" });
    expect(rules).toMatchObject({ ok: true, result: { offers: { asks: false } } });

    await runtime.devices.rename("greenhouse", "Glasshouse");
    await waitFor(async () => (await repositories.tasks.get(taskId))?.title === "Glasshouse");
    // Erased, it comes back with the next thing asked, and not by itself.
    await repositories.tasks.updateStatus(taskId, "cancelled", null);
    await runtime.devices.rename("greenhouse", "Greenhouse");
    await delay(200);
    expect(await chats()).toHaveLength(1);
    await asks("three", chat, "query:greenhouse");
    await waitFor(async () => (await chats()).length === 2);
    // Deleted, the same.
    const second = (await chats()).find((task) => task.taskId !== taskId)?.taskId ?? "";
    await statusIs(chat, "completed");
    expect(await terminal.ask("tasks", { action: "delete", taskId: second })).toMatchObject({ ok: true });
    await runtime.devices.rename("greenhouse", "Glasshouse");
    await delay(200);
    expect((await chats()).map((task) => task.taskId)).toEqual([taskId]);
    await asks("four", chat, "query:greenhouse");
    await waitFor(async () => (await chats()).length === 2);
  });

  it("is there for one approved before the owner started, and begun once", async () => {
    const { repositories, requests, runtime } = await homeWith("greenhouse", "Greenhouse", SENSOR, () => ({}));
    const chats = async () => (await repositories.tasks.list(20)).filter((task) => deviceOfChat(task) === "greenhouse");
    await waitFor(async () => (await chats())[0]?.title === "Greenhouse");
    const [own] = await chats();
    // Begun, and the owner stopped before it was kept as the device's: the next start finds it.
    const first = firstChatOf(runtime.devices.get("greenhouse") ?? { addedAt: "" });
    const again = { workspaceId: "default", principalId: "operator", deviceId: "greenhouse", first };
    expect(await runtime.workflow?.openDeviceChat?.(again)).toBe(own?.taskId);
    expect(await chats()).toHaveLength(1);
    expect(requests).toEqual([]);
  });

  it.each([
    ["senses who is there", { events: [{ id: "here", kind: "presence.entered" }] }],
    ["only says what it is told to", { capabilities: { speaks: { rateHz: 16_000, duplex: "half" } } }],
  ])("is there for one that %s", async (_does, says) => {
    const { adds, repositories } = await home();
    await adds("porch", "Porch", manifestOf({ device: { model: "porch" }, channel: "none", ...says }));
    await waitFor(async () => (await repositories.tasks.list(20)).some((task) => deviceOfChat(task) === "porch"));
  });

  it("is not there for one that has nothing to be asked", async () => {
    const { adds, asks, repositories, runtime, statusIs } = await home();
    await adds("buttons", "Buttons", manifestOf({ device: { model: "box" }, channel: "none" }));
    const chat = await asks("one", undefined, "hello");
    await statusIs(chat, "completed");
    expect((await runtime.writableChats(chat)).map(({ handle }) => handle)).not.toContain("buttons");
    const keys = (await repositories.tasks.list(20)).map(({ creationOperationKey }) => creationOperationKey);
    expect(keys.filter((key) => key?.startsWith("device:buttons:"))).toEqual([]);
  });

  it("reads a message at once, since nobody may speak to it for days, and says what it makes of it", async () => {
    const { runtime, repositories, programs, tells, lets, asks, sentTo } = await home();
    const kitchens = await tells("kitchen", "hello");
    const chat = await asks("one", undefined, "hello");
    await lets({ kind: "chat", id: chat }, device("kitchen"), ["send"]);
    // The chat has read nothing from outside, so nobody is asked again.
    await asks("two", chat, "route:kitchen");
    await waitFor(() => programs.kitchen.said().length === 1);
    expect(programs.kitchen.said()[0]?.text).toBe("Noted.");
    const [message] = await repositories.agentMailbox.listSent({
      senderTaskId: chat,
      recipientTaskId: kitchens,
      kind: "message",
      since: "2026-01-01T00:00:00.000Z",
    });
    expect(message?.chat).toMatchObject({ wakes: true, hops: 1, origin: { kind: "chat", id: chat } });
    // What a person says to it is answered as ever, and is no answer to a chat.
    await tells("kitchen", "hello again");
    await sleep(200);
    expect(programs.kitchen.said()).toHaveLength(1);
    // With its chat cancelled it speaks in another, where the next message goes.
    await repositories.tasks.updateStatus(kitchens, "cancelled", null);
    const next = await runtime.writableChats(chat);
    expect(next.find(({ handle }) => handle === "kitchen")).toMatchObject({ task: undefined, can: ["send"] });
    await asks("three", chat, "route:kitchen");
    await waitFor(() => programs.kitchen.said().length === 2);
    expect(await sentTo(kitchens, chat)).toHaveLength(1);
    const another = (await runtime.writableChats(chat)).find(({ handle }) => handle === "kitchen")?.task?.taskId ?? "";
    expect(await sentTo(another, chat)).toHaveLength(1);
  });

  it("names no other device or chat until it is let, and then that one alone", async () => {
    const { requests, runtime, repositories, programs, tells, lets, toolsOf } = await home();
    const homes = (await runtime.workflow?.openHome?.({ workspaceId: "default", principalId: "operator" })) ?? "";
    const kitchens = await tells("kitchen", "hello");
    const reached = async () => (await runtime.writableChats(kitchens)).map(({ handle }) => handle);
    expect(await reached()).toEqual([]);
    expect(toolsOf(kitchens).filter((name) => /^(chats|devices)_/u.test(name))).toEqual([]);
    await lets(device("kitchen"), device("hall"), ["ask"]);
    expect(await reached()).toEqual(["hall"]);
    await tells("kitchen", "query:hall");
    expect(toolsOf(kitchens)).toContain("chats_ask");
    expect((await repositories.tasks.get(kitchens))?.finalText).toContain("Forty beans.");
    await waitFor(() => programs.hall.said().length === 1);
    // The person's own Home is another matter.
    await tells("kitchen", "route:home");
    expect(await repositories.agentMailbox.listPending(homes, 10)).toEqual([]);
    const refused = requests.findLast(({ runId }) => runId === kitchens)?.messages.findLast(({ role }) => role === "tool");
    expect(JSON.stringify(refused)).toContain("can be written to from this one; these can: hall");
    expect(await reached()).toEqual(["hall"]);
  });

  it("stops where two could ask each other for ever", async () => {
    const { requests, repositories, programs, tells, lets } = await home();
    await lets(device("kitchen"), device("hall"), ["ask", "send"]);
    await lets(device("hall"), device("kitchen"), ["ask", "send"]);
    const kitchens = await tells("kitchen", "query:hall,kitchen,hall");
    await waitFor(() => programs.hall.said().length === 1);
    expect((await repositories.tasks.get(kitchens))?.finalText).toContain("what this turn answers began in kitchen");
    // One turn each: nobody was begun again.
    expect(new Set(requests.map(({ runId }) => runId)).size).toBe(2);
    expect(programs.kitchen.said()).toEqual([]);
  });

  it("has what it tells a chat of its person's marked as from outside, whatever it had read", async () => {
    const { repositories, runtime, asks, tells, lets } = await home();
    const garden = await asks("one", undefined, "hello");
    await repositories.chatReach.name({ taskId: garden, handle: "garden" }, runtime.clock.now());
    await lets(device("kitchen"), { kind: "chat", id: garden }, ["send"]);
    const kitchens = await tells("kitchen", "route:garden");
    const [message] = await repositories.agentMailbox.listSent({
      senderTaskId: kitchens,
      recipientTaskId: garden,
      kind: "message",
      since: "2026-01-01T00:00:00.000Z",
    });
    expect(message).toMatchObject({ label: { integrity: "untrusted", sources: ["device"] }, chat: { handle: "kitchen", name: "kitchen" } });
    expect(message?.chat?.wakes).toBeUndefined();
  });

  it("is reached by the chats of the one it belongs to alone, whose memory it answers with", async () => {
    const { runtime, repositories, asks } = await home();
    await withSam(repositories.people, "admin");
    await repositories.permits.set({ holder: { kind: "person", id: SAM }, device: "kitchen", can: ["see", "read"] }, runtime.clock.now());
    const sams = await asks("sams", undefined, "hello", SAM);
    expect(await runtime.writableChats(sams)).toEqual([]);
    const own = await asks("own", undefined, "hello");
    expect((await runtime.writableChats(own)).map(({ handle }) => handle)).toEqual(["kitchen", "hall"]);
    // Who hears of its faults and of nothing else writes nothing to it.
    await repositories.permits.set({ holder: { kind: "person", id: "operator" }, device: "hall", can: ["faults"] }, runtime.clock.now());
    expect((await runtime.writableChats(own)).map(({ handle }) => handle)).toEqual(["kitchen"]);
  });

  it("says its answer to a chat whatever is said to it meanwhile, and no other", async () => {
    let answer = (): void => undefined;
    const until = new Promise<void>((resolve) => (answer = resolve));
    const { programs, repositories, asks, says, lets, statusIs } = await home(until);
    const chat = await asks("one", undefined, "hello");
    await lets({ kind: "chat", id: chat }, device("kitchen"), ["ask"]);
    void asks("two", chat, "query:kitchen");
    await waitFor(async () => (await repositories.agentMailbox.listAsks((await kitchenOf(repositories)) ?? "")).length === 1);
    await waitFor(async () => (await repositories.tasks.latestAdmission((await kitchenOf(repositories)) ?? "")) !== undefined);
    const kitchens = await says("kitchen", "hello again");
    answer();
    await statusIs(chat, "completed");
    await waitFor(async () => (await repositories.tasks.get(kitchens))?.finalText === "Noted.");
    await waitFor(() => programs.kitchen.said().length > 0);
    await sleep(200);
    expect(programs.kitchen.said().map(({ text }) => text)).toEqual(["Forty beans."]);
  });

  it("goes on asking a device it was let ask, though what that answered came from outside", async () => {
    const { repositories, programs, tells, lets } = await home();
    await lets(device("kitchen"), device("hall"), ["ask"]);
    const kitchens = await tells("kitchen", "query:hall");
    await tells("kitchen", "query:hall");
    expect((await repositories.tasks.get(kitchens))?.finalText).toContain("Forty beans.");
    expect(await repositories.approvals.listForTask(kitchens)).toEqual([]);
    await waitFor(() => programs.hall.said().length === 2);
  });

  it("is begun once, whoever writes there and speaks there at the same moment", async () => {
    const { repositories, asks, says, lets } = await home();
    const chats = [await asks("one", undefined, "hello"), await asks("other", undefined, "hello")];
    for (const id of chats) await lets({ kind: "chat", id }, device("kitchen"), ["ask"]);
    const [kitchens] = await Promise.all([
      says("kitchen", "hello"),
      ...chats.map(async (id, at) => await asks(`ask-${String(at)}`, id, "query:kitchen")),
    ]);
    for (const id of chats) await waitFor(async () => (await repositories.tasks.get(id))?.finalText?.includes("Forty beans.") === true);
    const all = await repositories.tasks.list(50);
    expect(all.filter((task) => deviceOfChat(task) === "kitchen").map(({ taskId }) => taskId)).toEqual([kitchens]);
  });

  it("begins afresh for a message too, in the chat it has, once it was quiet for long enough", async () => {
    const { requests, runtime, repositories, asks, tells, lets, sentTo } = await home();
    const { revision } = await repositories.workspaceSettings.get("default");
    await repositories.workspaceSettings.set({
      workspaceId: "default",
      settings: { voiceSessionIdleMs: 1_000 },
      expectedRevision: revision,
      actor: "operator",
      now: runtime.clock.now(),
    });
    const kitchens = await tells("kitchen", "about lighthouses");
    const chat = await asks("one", undefined, "hello");
    await lets({ kind: "chat", id: chat }, device("kitchen"), ["send"]);
    await sleep(1_100);
    await asks("two", chat, "route:kitchen");
    await waitFor(() => requests.filter(({ runId }) => runId === kitchens).length === 2);
    const heard = JSON.stringify(requests.findLast(({ runId }) => runId === kitchens)?.messages);
    expect(heard).toContain("the beans want water");
    expect(heard).not.toContain("lighthouses");
    expect(await sentTo(kitchens, chat)).toMatchObject([{ kind: "message" }]);
    expect((await repositories.tasks.list(50)).filter((task) => deviceOfChat(task) === "kitchen")).toMatchObject([
      { taskId: kitchens, title: "Kitchen" },
    ]);
  });

  it("is asked about again where another device was put in its place since", async () => {
    const { requests, runtime, programs, asks, statusIs, approves, adds } = await home();
    const chat = await asks("one", undefined, "query:kitchen");
    await statusIs(chat, "waiting");
    await runtime.devices.remove("kitchen");
    await adds("kitchen", "Kitchen", SPEAKER);
    await approves(chat, "once");
    await statusIs(chat, "completed");
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain("who reads kitchen changed since this was approved");
    expect(programs.kitchen.said()).toEqual([]);
  });

  it("shows the start of its answer where it has a screen and no voice", async () => {
    const { programs, asks, lets, adds, joins } = await home();
    await adds(
      "panel",
      "Panel",
      manifestOf({
        device: { model: "panel" },
        channel: "screen",
        capabilities: {
          shows: {
            catalog: ["caption", "card.message"],
            face: "none",
            width: 240,
            height: 240,
            shape: "rect",
            color: "rgb565",
            update: "fast",
            pointer: "none",
            buttons: 0,
            text: { scripts: ["latin"], lines: 4, columns: 20 },
          },
        },
      }),
    );
    const panel = await joins("panel");
    const chat = await asks("one", undefined, "hello");
    await lets({ kind: "chat", id: chat }, device("panel"), ["ask"]);
    await asks("two", chat, "query:panel");
    await waitFor(() => panel.shown().length === 1);
    expect(panel.shown()[0]).toMatchObject({ text: "Forty beans." });
    expect(programs.kitchen.said()).toEqual([]);
  });
});

/** The chat the kitchen speaker speaks in, once it has one. */
async function kitchenOf(repositories: Awaited<ReturnType<typeof home>>["repositories"]): Promise<string | undefined> {
  return (await repositories.tasks.list(50)).find((task) => deviceOfChat(task) === "kitchen")?.taskId;
}
