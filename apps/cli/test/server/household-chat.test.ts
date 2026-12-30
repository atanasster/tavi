import {
  ATTENDED_TASK_POLICY,
  canonicalJson,
  TaskSidebarResultSchema,
  HOUSEHOLD_PRINCIPAL_ID,
  type CenterSummaryAnswer,
  type ClientEvent,
  type HardwareShown,
  type IpcCaller,
  type MemoryListAnswer,
  type PeopleRepositoryPort,
  type SignInEnterResult,
  type TodosListAnswer,
} from "@tavi/contracts";
import { nowTimestamp } from "@tavi/contracts/util";
import { sha256Hex } from "@tavi/node-kit";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { TaviRuntimeOptions } from "../../src/runtime/types.js";
import { connectTo, SAM, withSam } from "../support/household.js";
import { PASSWORD } from "../support/hub-owner.js";
import { fixturePromptPolicy } from "../support/prompt-policy.js";
import { ADMIN, DEVICE, SCREEN, sharedHomeOf, WHERE } from "../support/shared-home.js";

/** The chat of a device in a shared room: whose it is, who looks after it, and what becomes of it as the device changes hands. */

const directories = temporaryDirectories({ prefix: "tavi-room-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
});

const ANA = "p-ana";
const withAnaAndSam = async (people: PeopleRepositoryPort): Promise<unknown> => {
  await withSam(people);
  return await people.add({
    workspaceId: "default",
    principalId: ANA,
    name: "Ana",
    role: "admin",
    state: "active",
    now: "2026-03-01T00:00:00.000Z",
  });
};
const homeOf = async (options?: Partial<TaviRuntimeOptions>) =>
  await sharedHomeOf(directories.create(), running, true, options, withAnaAndSam);

/** Ana, an admin beside the main one, and Sam, a member, each signed in on a page of their own. */
async function pagesOf({ owner, ask }: Awaited<ReturnType<typeof homeOf>>) {
  const bridge = await connectTo(owner, running, "bridge");
  const pageOf = async (name: string) => {
    await ask("people", { action: "set-password", name, next: PASSWORD });
    const entered = await bridge.ask("sign-in", {
      action: "enter",
      name,
      password: PASSWORD,
      keep: true,
      device: { label: `${name}'s phone`, via: "lan" },
    });
    if (!entered.ok) throw new Error(JSON.stringify(entered.error));
    const { personId, signInId } = (entered.result as SignInEnterResult).signIn;
    const caller: IpcCaller = { personId, signInId };
    return async (command: string, payload: Record<string, unknown>) =>
      await bridge.ask(command, { workspaceId: "default", ...payload }, caller);
  };
  return { ana: await pageOf("Ana"), sam: await pageOf("Sam") };
}

const MILK = ["todos.add", { text: "milk", operationKey: "milk" }] as const;

describe("the chat of a device in a shared room", { timeout: 60_000 }, () => {
  it("is the household's, and says that it does not know who speaks", async () => {
    const { letIn, repositories, say, told } = await homeOf();
    await letIn();
    const { taskId } = await say("What is on my calendar?");
    expect((await repositories.tasks.get(taskId))?.principalId).toBe(HOUSEHOLD_PRINCIPAL_ID);
    expect(told.join("\n")).toContain("shared by everybody at home");
  });

  it("is read, and answered in, by any admin, and by no member", async () => {
    const home = await homeOf({ approvalRequiredFor: ["mutating"] });
    const { letIn, repositories, say } = home;
    for (const { ruleId } of await repositories.toolPolicy.listRules("default"))
      await repositories.toolPolicy.deleteRule("default", ruleId);
    await letIn();
    const { ana, sam } = await pagesOf(home);
    const { taskId, status } = await say("Put milk on the list", MILK);
    expect(status).toBe("waiting");
    const places = [
      ["tasks", { action: "list" }],
      ["approvals", { action: "list" }],
      ["approvals", { action: "needs" }],
    ] as const;
    for (const [command, payload] of places) {
      expect(JSON.stringify((await ana(command, payload)).result), `${command} ${payload.action}`).toContain(taskId);
      expect(JSON.stringify((await sam(command, payload)).result), `${command} ${payload.action}`).not.toContain(taskId);
    }
    expect(await ana("tasks", { action: "transcript", taskId })).toMatchObject({ ok: true });
    expect(await sam("tasks", { action: "transcript", taskId })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    // A page that asks for its reader's own alone, as for their Home, is not answered with the household's.
    const own = await ana("tasks", { action: "list", principalId: ANA });
    expect(JSON.stringify(own.result)).not.toContain(taskId);
    // It is everybody's already, and one admin does not take it from the others.
    expect(await ana("tasks", { action: "share", taskId, with: [SAM] })).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    expect(await ana("tasks", { action: "delete", taskId })).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    const expectedSteps = (await repositories.approvals.listForTask(taskId)).at(-1)?.steps;
    expect(await sam("approve", { taskId, expectedSteps, verdict: "approve" })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await ana("approve", { taskId, expectedSteps, verdict: "approve" })).toMatchObject({ ok: true });
    const listed = async (principalId: string) =>
      (await repositories.reminders.listTodos({ workspaceId: "default", principalId, statuses: ["open"], limit: 10 })).todos.length;
    await waitFor(async () => (await listed(HOUSEHOLD_PRINCIPAL_ID)) === 1);
    expect([await listed(ADMIN), await listed(ANA)]).toEqual([0, 0]);
  });

  it("is in an admin's sidebar with its device, and a member's has the device alone", async () => {
    const home = await homeOf();
    await home.letIn();
    const { ana, sam } = await pagesOf(home);
    const sidebar = async (page: typeof ana) => TaskSidebarResultSchema.parse((await page("tasks", { action: "sidebar" })).result);
    // Nobody spoke to it: it is there all the same.
    expect((await sidebar(ana)).devices).toMatchObject([{ id: "kitchen", name: "Kitchen" }]);
    const { taskId } = await home.say("What is on my calendar?");
    const [admins, members] = [await sidebar(ana), await sidebar(sam)];
    expect(admins.rows.find((row) => row.taskId === taskId)).toMatchObject({
      deviceId: "kitchen",
      section: "devices",
      place: { kind: "device", id: "kitchen" },
    });
    expect(admins.devices).toHaveLength(1);
    expect(admins.devices[0]).not.toHaveProperty("closed");
    expect(JSON.stringify(members)).not.toContain(taskId);
    expect(members.devices).toMatchObject([{ id: "kitchen", closed: true }]);
    // It has a row in each list, so each may mark it for themselves.
    const pin = { action: "mark", places: [{ kind: "device", id: "kitchen" }], change: { pinned: true } };
    expect(await sam("ui-preferences", pin)).toMatchObject({ ok: true });
    expect((await sidebar(sam)).devices).toMatchObject([{ pinned: true }]);
    expect((await sidebar(ana)).devices[0]).not.toHaveProperty("pinned");
    // Given to Ana it is hers, and in nobody else's sidebar.
    await home.runtime.devices.belongs(DEVICE, ANA);
    expect((await sidebar(ana)).devices).toMatchObject([{ id: "kitchen", mine: true }]);
    expect((await sidebar(sam)).devices).toEqual([]);
  });

  it("begins afresh when an admin asks the device to, and not for a member", async () => {
    const home = await homeOf();
    await home.letIn();
    const { ana, sam } = await pagesOf(home);
    const fresh = { action: "fresh", id: "kitchen", workspaceId: undefined };
    expect(await ana("hardware", fresh)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    const { taskId } = await home.say("The password is heron");
    await home.say("And how are things?");
    expect(home.told.at(-1)).toContain("heron");
    // The chat is not hers to set up, only its device is.
    expect(await ana("chat-context", { action: "afresh", taskId })).toMatchObject({ ok: false });
    expect(await sam("hardware", fresh)).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    expect(await ana("hardware", fresh)).toMatchObject({ ok: true });
    expect((await home.say("And how are they now?")).taskId).toBe(taskId);
    expect(home.told.at(-1)).not.toContain("heron");
    expect(JSON.stringify((await ana("tasks", { action: "transcript", taskId })).result)).toContain("heron");
  });

  it("answers by the device's purpose, which its chat shows and an admin says, and by none in other hands", async () => {
    const home = await homeOf();
    await home.letIn();
    const { ana, sam } = await pagesOf(home);
    const purpose = { action: "purpose", id: "kitchen", workspaceId: undefined };
    const text = "Answer as a ship's cook.";
    expect(await sam("hardware", { ...purpose, text, expectedRevision: 0, expectedHolder: HOUSEHOLD_PRINCIPAL_ID })).toMatchObject({
      ok: false,
      error: { code: "NOT_AUTHORIZED" },
    });
    expect(await ana("hardware", { ...purpose, text, expectedRevision: 0, expectedHolder: HOUSEHOLD_PRINCIPAL_ID })).toMatchObject({
      ok: true,
    });
    const { taskId } = await home.say("What is for dinner?");
    expect(home.told.at(-1)).toContain(text);
    expect(await ana("chat-context", { action: "get", taskId })).toMatchObject({
      result: { taskId, revision: 1, current: { taskId, text, author: "person:Ana" }, place: { kind: "device", id: "kitchen" } },
    });
    expect(await ana("hardware", { ...purpose, history: true })).toMatchObject({ result: { revisions: [{ revision: 1, text }] } });
    // The chat itself is still nobody's to set up.
    expect(await ana("chat-context", { action: "set", taskId, text: "Mine.", expectedRevision: 1 })).toMatchObject({ ok: false });
    expect(await ana("hardware", { action: "belongs", id: "kitchen", to: SAM, workspaceId: undefined })).toMatchObject({ ok: true });
    // Until its new holder says something to it, the household's chat is the newest there. It is no longer the device's.
    const own = await ana("chat-context", { action: "get", taskId });
    expect(own).toMatchObject({ ok: true, result: { revision: 0, current: null } });
    expect((own as { readonly result: object }).result).not.toHaveProperty("place");
    await home.say("What is for lunch?");
    expect(home.told.at(-1)).not.toContain(text);
    expect(await sam("hardware", purpose)).toMatchObject({ ok: true, result: { revision: 0, current: null } });
  });

  it("does not begin afresh while something is still to be answered in it", async () => {
    const home = await homeOf();
    await home.letIn();
    const { taskId } = await home.say("Hello there, how are things?");
    await home.repositories.tasks.admit({
      workspaceId: "default",
      principalId: HOUSEHOLD_PRINCIPAL_ID,
      operationKey: "op-waits",
      kind: "reply",
      taskId,
      intent: { prompt: "And the bins?" },
      checkpointNamespace: "",
      prompt: fixturePromptPolicy,
      newTaskId: "unused",
      newAdmissionId: "adm-waits",
      newThreadId: "unused",
      now: nowTimestamp(),
    });
    const { ana } = await pagesOf(home);
    expect(await ana("hardware", { action: "fresh", id: "kitchen", workspaceId: undefined })).toMatchObject({
      ok: false,
      error: { code: "CONFLICT" },
    });
  });

  it("does not begin afresh for an admin where the device is somebody else's own", async () => {
    const home = await homeOf();
    await home.letIn();
    await home.runtime.devices.belongs(DEVICE, SAM);
    await home.say("The password is heron");
    const { ana } = await pagesOf(home);
    expect(await ana("hardware", { action: "fresh", id: "kitchen", workspaceId: undefined })).toMatchObject({
      ok: false,
      error: { code: "NOT_AUTHORIZED" },
    });
    await home.say("And how are things?");
    expect(home.told.at(-1)).toContain("heron");
  });

  it("is written in by an admin from the app, as the household's still", async () => {
    const home = await homeOf();
    await home.letIn();
    const { ana, sam } = await pagesOf(home);
    const { taskId } = await home.say("Hello there, how are things?");
    expect(await sam("reply", { taskId, text: "And the bins?", clientMessageId: "sam-1" })).toMatchObject({ ok: false });
    expect(await ana("reply", { taskId, text: "And the bins?", clientMessageId: "ana-1" })).toMatchObject({ ok: true });
    await waitFor(() => home.told.some((request) => request.includes("And the bins?")));
    const { principalId, chatPrincipalId } = (await home.repositories.tasks.get(taskId)) ?? {};
    expect(chatPrincipalId ?? principalId).toBe(HOUSEHOLD_PRINCIPAL_ID);
    expect(principalId).toBe(HOUSEHOLD_PRINCIPAL_ID);
  });

  it("is a person's where the device is theirs, and that person's own list is added to", async () => {
    const home = await homeOf();
    const { letIn, repositories, runtime, say, told } = home;
    await letIn();
    await runtime.devices.belongs(DEVICE, SAM);
    const { taskId } = await say("Put milk on the list", MILK);
    expect((await repositories.tasks.get(taskId))?.principalId).toBe(SAM);
    const { todos } = await repositories.reminders.listTodos({ workspaceId: "default", principalId: SAM, statuses: ["open"], limit: 10 });
    expect(todos.map(({ text }) => text)).toEqual(["milk"]);
    expect(told.join("\n")).not.toContain("shared by everybody at home");
    // And it is theirs to begin afresh, as any chat of their own.
    const { sam } = await pagesOf(home);
    expect(await sam("chat-context", { action: "afresh", taskId })).toEqual({ ok: true, result: { taskId, afresh: true } });
    expect((await say("What did I ask for?")).taskId).toBe(taskId);
    expect(told.at(-1)).not.toContain("Put milk on the list");
  });

  it("is another once the device is somebody else's, and the one before stays whose it was", async () => {
    const { letIn, repositories, runtime, say } = await homeOf();
    const { taskId: before } = await say("Hello there, how are things?");
    await letIn();
    const { taskId: shared } = await say("Hello there, how are things now?");
    const { taskId: again } = await say("And how are they after that?");
    await runtime.devices.belongs(DEVICE, ADMIN);
    const { taskId: back } = await say("Is it only me here?");
    expect(shared).not.toBe(before);
    expect(again).toBe(shared);
    expect([before, shared]).not.toContain(back);
    const whose = await Promise.all([before, shared, back].map(async (taskId) => (await repositories.tasks.get(taskId))?.principalId));
    expect(whose).toEqual([ADMIN, HOUSEHOLD_PRINCIPAL_ID, ADMIN]);
  });

  it("puts what it keeps on the screen for whoever has the device, and takes it off as somebody else does", async () => {
    const { device, letIn, runtime, say } = await homeOf();
    const shown = (events: readonly ClientEvent[]) =>
      events.flatMap((event) => (event.kind === "device.live" ? [event.numbers.length] : []));
    await device.request({ action: "watch", camera: false });
    await say("Keep the share on the screen", ["prices.quote", { name: "Acme", show: "live" }]);
    await waitFor(() => shown(device.events).at(-1) === 1);
    await letIn();
    await waitFor(() => shown(device.events).at(-1) === 0);
    await say("Keep the share on the screen for all of us", ["prices.quote", { name: "Acme", show: "live" }]);
    await waitFor(() => shown(device.events).at(-1) === 1);
    await runtime.devices.belongs(DEVICE, SAM);
    await waitFor(() => shown(device.events).at(-1) === 0);
  });

  it("shows nothing on the device's screen of what was up for whoever had it before", async () => {
    const { connect, letIn, runtime, say } = await homeOf();
    const text = canonicalJson({
      manifest: 1,
      device: { model: "kitchen-panel" },
      capabilities: { speaks: { rateHz: 16_000, duplex: "half" }, shows: SCREEN },
    });
    await runtime.devices.describe(DEVICE, null, text);
    await runtime.devices.approve(DEVICE, null, sha256Hex(text));
    const screen = await connect("display");
    await screen.request({ action: "display", capabilities: SCREEN });
    await say("Show me the note", ["display.show", { title: "Surprise party", seconds: 60 }]);
    await waitFor(() => JSON.stringify(screen.events).includes("Surprise party"));
    await letIn();
    const again = await connect("display");
    await again.request({ action: "display", capabilities: SCREEN });
    await waitFor(() => again.events.length > 0);
    expect(JSON.stringify(again.events)).not.toContain("Surprise party");
  });

  it("has what the household is to be reminded of said there", async () => {
    const { device, letIn, repositories, say } = await homeOf({
      reminderSweepEnabled: true,
      scheduleSweepEnabled: true,
      reminderSweepIntervalMs: 50,
    });
    await letIn();
    const { taskId } = await say("Hello there, how are things?");
    await device.request({ action: "watch", camera: false });
    const now = new Date();
    await repositories.reminders.create({
      ...WHERE,
      principalId: HOUSEHOLD_PRINCIPAL_ID,
      reminderId: "rem-ours",
      text: "Take the bins out",
      when: { kind: "once", at: new Date(now.getTime() + 1_000).toISOString() },
      timezone: "Europe/Sofia",
      deliverTo: { kind: "app" },
      createdBy: "agent",
      originTaskId: taskId,
      operationKey: "ours",
      now: now.toISOString(),
    });
    await waitFor(() => device.events.some((event) => event.kind === "device.notice" && event.text === "Take the bins out"));
  });

  it("is asked by any admin's chat that may, answers there and aloud, and by no member's", async () => {
    const home = await homeOf();
    await home.letIn();
    const { repositories, runtime, ask, say, told } = home;
    await say("Hello there, how are things?");
    const asks = async (principalId: string, key: string) => {
      const admitted = await runtime.workflow?.admit({
        context: { workspaceId: "default", principalId, runId: "pending-admission", caller: "test" },
        operationKey: key,
        kind: "start",
        prompt: `Ask the kitchen (${key})`,
        origin: "web",
        executionPolicy: ATTENDED_TASK_POLICY,
      });
      const taskId = admitted?.taskId ?? "";
      await waitFor(async () => (await repositories.tasks.get(taskId))?.status === "completed");
      const tool = runtime.tools.get("chats.ask");
      return async () => {
        return await tool?.handler({
          input: { to: DEVICE, question: "Is the oven on?" },
          context: { workspaceId: "default", principalId, runId: taskId, caller: "test" },
          signal: new AbortController().signal,
          callId: `call-${key}`,
          // As the ledger has it for a call that its person approved.
          effectKey: `effect-${key}`,
        });
      };
    };
    const [anas, sams] = [await asks(ANA, "ana"), await asks(SAM, "sam")];
    // She may use none of the home's devices before she is let.
    await expect(anas()).rejects.toThrow("no chat");
    const can = ["see", "read", "operate"] as const;
    await ask("hardware", { action: "permit", id: DEVICE, who: "Ana", can });
    expect(await anas()).toMatchObject({ from: DEVICE, answer: "Done." });
    expect(told.at(-1)).toContain("shared by everybody at home");
    // Kept since he was an admin, say: a member's chats reach none, whatever was given.
    await repositories.permits.set({ holder: { kind: "person", id: SAM }, device: DEVICE, can: [...can] }, runtime.clock.now());
    await expect(sams()).rejects.toThrow("no chat");
    // Somebody's own is theirs alone, whatever others were let do with it before.
    await runtime.devices.belongs(DEVICE, ADMIN);
    await expect(anas()).rejects.toThrow("no chat");
  });

  it("goes by the device's own permits, and is as far from Tavi's computer as a member's chat", async () => {
    const { letIn, runtime, say, told } = await homeOf();
    await letIn();
    const HELD = "are for its admins to use";
    // Neither is here without a screen to act on, or sensors with names: the rule is asked before the tool is.
    for (const id of ["desktop.act", "home.sensors"])
      runtime.tools.register({
        id,
        sink: "none",
        version: "1.0.0",
        description: "A stand-in",
        effect: "read-only",
        requiredPermissions: ["tools.invoke"],
        inputSchema: z.object({}),
        handler: async () => ({ done: true }),
      });
    const refused = async (tool: string, words: string): Promise<boolean> => {
      const before = told.length;
      await say(words, [tool, {}]);
      return told.slice(before).join("\n").includes(HELD);
    };
    const asked = async (whose: string) => [
      await refused("devices.call", `Have ${whose} hall do it`),
      await refused("home.sensors", `How warm is it, ${whose}?`),
      await refused("desktop.act", `Open the mail for ${whose}`),
    ];
    expect(await asked("us")).toEqual([false, false, true]);
    // A member's own device hears and moves itself, and tells nothing of the home.
    await runtime.devices.belongs(DEVICE, SAM);
    expect(await asked("me")).toEqual([false, true, true]);
  });

  it("is given to somebody by an admin, by name, and by no member", async () => {
    const home = await homeOf();
    await home.letIn();
    const { ana, sam } = await pagesOf(home);
    // Devices are the whole home's: the request names no workspace.
    const give = { action: "belongs", id: DEVICE, to: "sam", workspaceId: undefined };
    const whose = async () => ((await home.ask("hardware", { action: "show", id: DEVICE })) as HardwareShown).whose;
    expect(await whose()).toMatchObject({ accountsOn: true, answersAs: HOUSEHOLD_PRINCIPAL_ID });
    expect((await whose()).people.map(({ id }) => id).sort()).toEqual([ADMIN, ANA, SAM].sort());
    expect(await sam("hardware", give)).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    expect(await ana("hardware", { ...give, to: "Nobody" })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await ana("hardware", give)).toMatchObject({ ok: true });
    expect((await whose()).answersAs).toBe(SAM);
    await home.ask("hardware", { ...give, to: null });
    expect((await whose()).answersAs).toBe(HOUSEHOLD_PRINCIPAL_ID);
  });

  it("is not given away while a turn there waits for somebody", async () => {
    const home = await homeOf();
    await home.letIn();
    const { taskId } = await home.say("Hello there, how are things?");
    const { tasks } = home.repositories;
    const { get } = tasks;
    const read = vi.spyOn(tasks, "get").mockImplementation(async (id) => {
      const task = await get.call(tasks, id);
      return id === taskId && task !== undefined ? { ...task, status: "waiting" } : task;
    });
    running.push(() => read.mockRestore());
    await expect(home.ask("hardware", { action: "belongs", id: DEVICE, to: SAM })).rejects.toThrow("CONFLICT");
  });

  it("is not given away while it answers", async () => {
    const home = await homeOf({ approvalRequiredFor: [] });
    await home.letIn();
    const { taskId } = await home.say("Hello there, how are things?");
    const { executions } = home.repositories;
    const current = vi
      .spyOn(executions, "current")
      .mockImplementation(async (id) => (id === taskId ? ({ state: "active" } as never) : undefined));
    running.push(() => current.mockRestore());
    await expect(home.ask("hardware", { action: "belongs", id: DEVICE, to: SAM })).rejects.toThrow("CONFLICT");
  });

  it("has what it is to remember agreed to by any admin, and read by everybody once it is", async () => {
    const home = await homeOf();
    await home.letIn();
    const { ana, sam } = await pagesOf(home);
    await home.runtime.memory.remember({
      actor: { principalId: HOUSEHOLD_PRINCIPAL_ID, workspaceId: "default", caller: "test", authority: "operator" },
      scope: { kind: "personal", principalId: HOUSEHOLD_PRINCIPAL_ID },
      kind: "fact",
      body: "The bins go out on Tuesday",
      reason: "said",
    });
    const ofHousehold = { household: true, action: "list" };
    const approved = { ...ofHousehold, statuses: ["approved"] };
    for (const page of [ana, sam]) {
      expect(JSON.stringify((await page("memory", approved)).result)).toContain("bins go out");
      expect(JSON.stringify((await page("memory", { action: "list" })).result)).not.toContain("bins go out");
    }
    expect(await sam("memory", { ...ofHousehold, statuses: ["proposed"] })).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    expect(await sam("memory", ofHousehold)).toMatchObject({ ok: false });
    const [{ recordId } = { recordId: "" }] = ((await ana("memory", approved)).result as MemoryListAnswer).records;
    const forget = { household: true, action: "forget", recordId };
    expect(await sam("memory", { action: "forget", recordId })).toMatchObject({ ok: false });
    expect(await sam("memory", forget)).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    expect(await ana("memory", forget)).toMatchObject({ ok: true });
  });

  it("has its to-dos seen and ticked off by everybody, and taken away by an admin", async () => {
    const home = await homeOf();
    await home.letIn();
    const { ana, sam } = await pagesOf(home);
    await home.say("Put milk on the list", MILK);
    const todos = async (page: typeof sam, more = {}) =>
      ((await page("reminders", { action: "todos", ...more })).result as TodosListAnswer).todos;
    expect(await todos(sam)).toEqual([]);
    const [milk] = await todos(sam, { household: true });
    expect(milk?.text).toBe("milk");
    const change = { household: true, action: "todo-update", todoId: milk?.todoId };
    expect(await sam("reminders", { ...change, text: "beer" })).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    expect(await sam("reminders", { ...change, household: undefined, status: "done" })).toMatchObject({ ok: false });
    expect(await sam("reminders", { ...change, status: "done" })).toMatchObject({ ok: true });
    expect(await ana("reminders", { household: true, action: "todo-remove", todoId: milk?.todoId })).toMatchObject({ ok: true });
    const seen = async (page: typeof sam) => ((await page("center", { action: "summary" })).result as CenterSummaryAnswer).household;
    expect([await seen(ana), await seen(sam)]).toEqual([{ memoryProposals: 0 }, { memoryProposals: 0 }]);
  });
});
