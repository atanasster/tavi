import {
  canonicalJson,
  HOUSEHOLD_PRINCIPAL_ID,
  type ClientEvent,
  type IpcCaller,
  type PeopleRepositoryPort,
  type SignInEnterResult,
} from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import type { TaviRuntimeOptions } from "../../src/runtime/types.js";
import { connectTo, SAM, withSam } from "../support/household.js";
import { PASSWORD } from "../support/hub-owner.js";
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
    const { letIn, repositories, runtime, say, told } = await homeOf();
    await letIn();
    await runtime.devices.belongs(DEVICE, SAM);
    const { taskId } = await say("Put milk on the list", MILK);
    expect((await repositories.tasks.get(taskId))?.principalId).toBe(SAM);
    const { todos } = await repositories.reminders.listTodos({ workspaceId: "default", principalId: SAM, statuses: ["open"], limit: 10 });
    expect(todos.map(({ text }) => text)).toEqual(["milk"]);
    expect(told.join("\n")).not.toContain("shared by everybody at home");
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
});
