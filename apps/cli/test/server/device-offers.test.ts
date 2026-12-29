import {
  HOUSEHOLD_PRINCIPAL_ID,
  type HardwareShown,
  type HubStatus,
  type NoticeListResult,
  type ListRemindersResult,
} from "@tavi/contracts";
import { delay, temporaryDirectories, waitFor } from "@tavi/test-support";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { afterEach, describe, expect, it } from "vitest";

import { withStore } from "../../src/cli/store.js";
import { hostCaller } from "../../src/features/people/caller.js";
import { withAccounts } from "../../src/features/people/offline.js";
import type { TaviRuntimeOptions } from "../../src/runtime/types.js";
import { connectTo, ownerOf } from "../support/household.js";
import { PASSWORD } from "../support/hub-owner.js";
import { addDevices } from "../support/named-devices.js";
import { ADMIN, DEVICE, sharedHomeOf, WHERE } from "../support/shared-home.js";

/**
 * What a home that had devices before people had accounts is told and offered: what each device becomes, before and after it
 * does, and to give the household what was set at one.
 */

const directories = temporaryDirectories({ prefix: "tavi-offers-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
});

const homeOf = async (options?: Partial<TaviRuntimeOptions>, own = false) =>
  await sharedHomeOf(directories.create(), running, true, options, undefined, own);
type Home = Awaited<ReturnType<typeof homeOf>>;

/** What Home says to the main admin of devices that answer as the household. */
async function toldOf({ ask, repositories }: Pick<Home, "ask" | "repositories">): Promise<string[]> {
  const home = await repositories.tasks.homeOf("default", ADMIN);
  if (home === undefined) return [];
  const { notices } = (await ask("tasks", { action: "notices", taskId: home })) as NoticeListResult;
  return notices.map(({ title }) => title).filter((title) => title.includes("answers as the household"));
}

describe("what the main admin is told of a device that became the household's", { timeout: 60_000 }, () => {
  it.each([
    [false, ["Kitchen answers as the household"]],
    [true, ["Kitchen answers as the household", "This computer's speaker answers as the household"]],
  ])("is said once of each, and of Tavi's own speaker where it has one: %s", async (own, all) => {
    const home = await homeOf(undefined, own);
    await home.typedAtHome("Hello");
    expect(await toldOf(home)).toEqual([]);
    await home.letIn();
    await waitFor(async () => (await toldOf(home)).length === all.length);
    expect((await toldOf(home)).sort()).toEqual(all);
    await home.ask("hub", { action: "off" });
    await home.ask("hub", { action: "on" });
    await delay(300);
    expect((await toldOf(home)).length).toBe(all.length);
  });

  it("is said in a home that had accounts and devices before this Tavi, once, though its main admin had no Home", async () => {
    const directory = directories.create();
    await addDevices(directory, [[DEVICE, "Kitchen"]]);
    await withStore(directory, async (store) => {
      const turnedOn = await withAccounts(
        store,
        async ({ hub }) => await hub.command({ action: "on", password: PASSWORD }, hostCaller(false)),
      );
      expect(turnedOn.ok).toBe(true);
    });
    const started = async () => {
      const owner = await ownerOf(directory, running, { overrides: { modelOverride: createFixtureModel({ turns: [] }) } });
      const host = await connectTo(owner, running);
      const ask = async (command: string, payload: Record<string, unknown>) => (await host.ask(command, payload)).result;
      return { owner, home: { ask, repositories: owner.handle.runtime.store.asPort().repositories } };
    };
    const first = await started();
    await waitFor(async () => (await toldOf(first.home)).length > 0);
    await first.owner.handle.shutdown("test");
    const again = await started();
    await delay(300);
    expect(await toldOf(again.home)).toEqual(["Kitchen answers as the household"]);
  });

  it("is not said of one that came once people had accounts: it is the household's from the start", async () => {
    const home = await homeOf();
    await home.letIn();
    await home.ask("hardware", { action: "add", id: "study", name: "Study" });
    expect((await home.repositories.devices.get("study"))?.belongsTo).toBe(HOUSEHOLD_PRINCIPAL_ID);
    await waitFor(async () => (await toldOf(home)).length > 0);
    expect(await toldOf(home)).toEqual(["Kitchen answers as the household"]);
  });

  it("is not said of one that somebody chose for", async () => {
    const home = await homeOf();
    await home.typedAtHome("Hello");
    await home.ask("hardware", { action: "belongs", id: DEVICE, to: ADMIN });
    await home.letIn();
    await home.ask("hardware", { action: "belongs", id: DEVICE, to: HOUSEHOLD_PRINCIPAL_ID });
    await delay(300);
    expect(await toldOf(home)).toEqual([]);
  });
});

describe("the reminders that were set at a device before it was the household's", { timeout: 60_000 }, () => {
  it("are named to whoever set them, and once given are said there again", async () => {
    const home = await homeOf({ reminderSweepEnabled: true, scheduleSweepEnabled: true, reminderSweepIntervalMs: 50 });
    const { ask, device, letIn, repositories, say } = home;
    const { taskId } = await say("Hello there, how are things?");
    const remind = async (reminderId: string, text: string, afterMs: number, there = true) => {
      const now = new Date();
      await repositories.reminders.create({
        ...WHERE,
        reminderId,
        text,
        when: { kind: "once", at: new Date(now.getTime() + afterMs).toISOString() },
        timezone: "Europe/Sofia",
        deliverTo: { kind: "app" },
        createdBy: "agent",
        ...(there ? { originTaskId: taskId } : {}),
        operationKey: reminderId,
        now: now.toISOString(),
      });
    };
    await remind("rem-bins", "Take the bins out", 6_000);
    await remind("rem-kept", "Call the doctor", 3_600_000);
    await remind("rem-else", "Somewhere else", 3_600_000, false);
    const left = async () =>
      ((await ask("hardware", { action: "show", id: DEVICE })) as HardwareShown).left?.map(({ text }) => text).sort();
    // It says them itself while it is theirs.
    expect(await left()).toEqual([]);
    await letIn();
    expect(await left()).toEqual(["Call the doctor", "Take the bins out"]);
    await device.request({ action: "watch", camera: false });
    // Only what was named: the page shows what it gives away. Neither is one that was not set there.
    await ask("hardware", { action: "give-reminders", id: DEVICE, reminders: ["rem-bins", "rem-else"] });
    expect(await left()).toEqual(["Call the doctor"]);
    const whose = async (id: string) => (await repositories.reminders.get(id))?.principalId;
    expect([await whose("rem-bins"), await whose("rem-kept"), await whose("rem-else")]).toEqual([HOUSEHOLD_PRINCIPAL_ID, ADMIN, ADMIN]);
    await waitFor(() => device.events.some((event) => event.kind === "device.notice" && event.text.includes("bins")), 15_000);
  });
});

describe("a reminder that has an agent do something", { timeout: 60_000 }, () => {
  it("is offered with what it has it do, not while it is paused, and stays in reach once the device is a person's", async () => {
    const { ask, letIn, repositories, say } = await homeOf();
    const { taskId } = await say("Hello there, how are things?");
    const now = new Date();
    for (const [reminderId, text] of [
      ["rem-bins", "Take the bins out"],
      ["rem-paused", "Water the plants"],
    ] as const)
      await repositories.reminders.create({
        ...WHERE,
        reminderId,
        text,
        prompt: `Look up when to: ${text}`,
        when: { kind: "once", at: new Date(now.getTime() + 3_600_000).toISOString() },
        timezone: "Europe/Sofia",
        deliverTo: { kind: "app" },
        createdBy: "agent",
        originTaskId: taskId,
        operationKey: reminderId,
        now: now.toISOString(),
      });
    await ask("reminders", { action: "pause", reminderId: "rem-paused" });
    await letIn();
    expect(((await ask("hardware", { action: "show", id: DEVICE })) as HardwareShown).left).toEqual([
      { reminderId: "rem-bins", text: "Take the bins out", prompt: "Look up when to: Take the bins out" },
    ]);
    const give = async () => await ask("hardware", { action: "give-reminders", id: DEVICE, reminders: ["rem-bins"] });
    await give();
    await ask("hardware", { action: "belongs", id: DEVICE, to: ADMIN });
    // No device is the household's any more. What it is to be reminded of can still be seen, and so called off.
    const { reminders } = (await ask("reminders", { action: "list", household: true })) as ListRemindersResult;
    expect(reminders.map(({ reminderId }) => reminderId)).toEqual(["rem-bins"]);
    await expect(give()).rejects.toThrow("is one person's now");
  });
});

describe("what the devices become", { timeout: 60_000 }, () => {
  it("is said before people have accounts, and not any more once they do", async () => {
    const { ask, letIn } = await homeOf(undefined, true);
    const status = async () => ((await ask("hub", { action: "status" })) as HubStatus).devices;
    expect(await status()).toEqual([{ name: "Kitchen" }, {}]);
    await ask("hardware", { action: "belongs", id: DEVICE, to: ADMIN });
    expect(await status()).toEqual([{ name: "Kitchen", of: expect.any(String) }, {}]);
    await letIn();
    expect(await status()).toBeUndefined();
  });
});
