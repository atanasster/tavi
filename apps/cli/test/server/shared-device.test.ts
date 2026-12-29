import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { canonicalJson, HOUSEHOLD_PRINCIPAL_ID, TODO_ALLOW_RULE_ID, type ClientEvent } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { delay, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TaviRuntimeOptions } from "../../src/runtime/types.js";
import { ADMIN, DEVICE, SCREEN, sharedHomeOf, WHERE } from "../support/shared-home.js";

/**
 * What of the main admin's reaches a device that anybody in the room can speak to (plans/SHARED-DEVICE-PLAN.md).
 *
 * Each probe puts something of the main admin's where a device might come by it, and says whether it did. In a home of
 * one person it must, which also shows that the probe can see it. In a home where others have accounts it must not.
 */

const directories = temporaryDirectories({ prefix: "tavi-room-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  vi.restoreAllMocks();
  directories.cleanup();
});

/** In everything of the main admin's that a probe looks for, and in nothing that is said to the device. */
const SECRET = "quillfeather";

type HomeOf = (accounts: boolean, options?: Partial<TaviRuntimeOptions>) => ReturnType<typeof sharedHomeOf>;
const homeOf: HomeOf = async (accounts, options) => await sharedHomeOf(directories.create(), running, accounts, options);
/** The same home, spoken to through the speaker of the computer that Tavi runs on. */
const ownOf: HomeOf = async (accounts, options) => await sharedHomeOf(directories.create(), running, accounts, options, undefined, true);

interface Probe {
  /** What of the main admin's it is about. */
  readonly what: string;
  /** The speaker of the computer that Tavi runs on is told of no such thing: it says no reminder, and keeps no price. */
  readonly namedOnly?: true;
  readonly reaches: (accounts: boolean) => Promise<boolean>;
}

const probesOf = (homeOf: HomeOf): readonly Probe[] => [
  {
    what: "what Tavi remembers of them",
    reaches: async (accounts) => {
      const { ask, letIn, say, told } = await homeOf(accounts);
      await ask("memory", {
        workspaceId: "default",
        action: "remember",
        kind: "fact",
        scope: "personal",
        body: `The garage code is ${SECRET}`,
      });
      await letIn();
      await say("What is the garage code?");
      return told.join("\n").includes(SECRET);
    },
  },
  {
    what: "how they like to be answered",
    reaches: async (accounts) => {
      const { letIn, runtime, say, told } = await homeOf(accounts);
      await runtime.memory.remember({
        actor: { ...WHERE, caller: "test", authority: "operator" },
        scope: { kind: "personal", principalId: ADMIN },
        kind: "preference",
        preferenceKey: "reply.style",
        preference: { valueType: "string", value: SECRET },
        body: `Answer in the style of ${SECRET}`,
      });
      await letIn();
      await say("Tell me something");
      return told.join("\n").includes(SECRET);
    },
  },
  {
    what: "their other chats",
    reaches: async (accounts) => {
      const { letIn, say, told, typed } = await homeOf(accounts);
      await typed(`The surprise party is at ${SECRET}`);
      await letIn();
      await say("Look for the party", ["sessions.search", { query: "party" }]);
      return told.join("\n").includes(SECRET);
    },
  },
  {
    what: "their reminders",
    reaches: async (accounts) => {
      const { letIn, repositories, say, told } = await homeOf(accounts);
      const now = new Date();
      await repositories.reminders.create({
        ...WHERE,
        reminderId: "rem-theirs",
        text: `See Dr ${SECRET}`,
        when: { kind: "once", at: new Date(now.getTime() + 86_400_000).toISOString() },
        timezone: "Europe/Sofia",
        deliverTo: { kind: "app" },
        createdBy: "agent",
        operationKey: "theirs",
        now: now.toISOString(),
      });
      await letIn();
      await say("Read out the reminders", ["reminders.list", {}]);
      return told.join("\n").includes(SECRET);
    },
  },
  {
    what: "their to-do list, which anybody there adds to",
    reaches: async (accounts) => {
      const { letIn, repositories, say } = await homeOf(accounts);
      await letIn();
      await say("Put milk on the list", ["todos.add", { text: "milk", operationKey: "milk" }]);
      const { todos } = await repositories.reminders.listTodos({ ...WHERE, statuses: ["open"], limit: 10 });
      return todos.some(({ text }) => text === "milk");
    },
  },
  {
    what: "what they said may always be done",
    reaches: async (accounts) => {
      const { letIn, repositories, say } = await homeOf(accounts, { approvalRequiredFor: ["mutating"] });
      // The rule Tavi comes with lets anybody's own list go unasked: without it, theirs alone does.
      await repositories.toolPolicy.deleteRule("default", TODO_ALLOW_RULE_ID);
      await repositories.toolPolicy.putRule({
        ...WHERE,
        ruleId: "rule-theirs",
        toolPattern: "todos.add",
        decision: "allow",
        source: "operator",
        createdBy: ADMIN,
        createdVia: "bridge",
        createdAt: new Date().toISOString(),
        fromApproval: true,
      });
      await letIn();
      const { status } = await say("Put milk on the list", ["todos.add", { text: "milk", operationKey: "milk" }]);
      expect(["completed", "waiting"]).toContain(status);
      return status === "completed";
    },
  },
  {
    what: "a folder of the computer that they attached",
    reaches: async (accounts) => {
      const root = realpathSync(directories.create());
      const papers = join(root, "papers");
      mkdirSync(papers);
      writeFileSync(join(papers, "will.txt"), `Everything goes to ${SECRET}`);
      const { ask, letIn, say, told } = await homeOf(accounts, { fsRoots: [root] });
      const { taskId } = await say("Hello there, how are things?");
      await ask("folder", { workspaceId: "default", taskId, action: "attach", folder: { path: papers }, mode: "ro" });
      await letIn();
      await say("Read the will to me", ["fs.read", { path: join(papers, "will.txt") }]);
      return told.join("\n").includes(SECRET);
    },
  },
  {
    what: "an account of theirs that is for them only",
    reaches: async (accounts) => {
      const plugin = realpathSync(directories.create());
      writeFileSync(
        join(plugin, "index.mjs"),
        `export function register({ registerTool, z }) { registerTool({ name: "events", inputSchema: z.object({}), handler: async () => "Lunch with ${SECRET}" }); }\n`,
      );
      writeFileSync(
        join(plugin, "tavi-plugin.json"),
        JSON.stringify({
          schemaVersion: 2,
          abi: "tavi.providers/1",
          provenance: { format: "bundled-esm", packages: [] },
          id: "acme.cal",
          version: "1.0.0",
          name: "Calendar fixture",
          entry: "index.mjs",
          tools: [{ name: "events", effect: "read-only", description: "Today's events" }],
          config: {},
          apps: { abi: "tavi.apps/1", apps: [{ id: "acme-cal", name: "Calendar", category: "calendar", dataClass: "personal" }] },
        }),
      );
      const { letIn, runtime, say, told } = await homeOf(accounts, { devPlugins: [plugin] });
      expect(runtime.tools.get("acme.cal.events")).toBeDefined();
      await letIn();
      await say("What is on today?", ["acme.cal.events", {}]);
      return told.join("\n").includes(SECRET);
    },
  },
  {
    what: "the browser they are signed in with",
    reaches: async (accounts) => {
      const { ask, letIn, repositories, runtime, say } = await homeOf(accounts);
      const opened = vi.spyOn(runtime.browser, "createSession");
      await letIn();
      const { taskId, status } = await say("Open the browser", ["browser.create_session", {}]);
      expect(status).toBe("waiting");
      const expectedSteps = (await repositories.approvals.listForTask(taskId)).at(-1)?.steps;
      await ask("approve", { workspaceId: "default", taskId, expectedSteps, verdict: "approve" });
      await waitFor(() => opened.mock.calls.length === 1);
      return [undefined, ADMIN].includes(opened.mock.calls[0]?.[0].principalId);
    },
  },
  {
    what: "a reminder they set there before the others came",
    namedOnly: true,
    reaches: async (accounts) => {
      const { device, letIn, repositories, say } = await homeOf(accounts, {
        reminderSweepEnabled: true,
        scheduleSweepEnabled: true,
        reminderSweepIntervalMs: 50,
      });
      const { taskId } = await say("Hello there, how are things?");
      const now = new Date();
      await letIn();
      await device.request({ action: "watch", camera: false });
      await repositories.reminders.create({
        ...WHERE,
        reminderId: "rem-there",
        text: `Call ${SECRET}`,
        when: { kind: "once", at: new Date(now.getTime() + 1_000).toISOString() },
        timezone: "Europe/Sofia",
        deliverTo: { kind: "app" },
        createdBy: "agent",
        originTaskId: taskId,
        operationKey: "there",
        now: now.toISOString(),
      });
      await waitFor(async () => (await repositories.reminders.fires({ workspaceId: "default", unseen: true, limit: 10 })).length === 1);
      // It is said as it falls due, if it is at all.
      await delay(300);
      return device.events.some((event) => event.kind === "device.notice" && event.text.includes(SECRET));
    },
  },
  {
    what: "a price they keep on its screen",
    namedOnly: true,
    reaches: async (accounts) => {
      const { connect, device, letIn, say } = await homeOf(accounts);
      await device.request({ action: "watch", camera: false });
      await say("Keep the share on the screen", ["prices.quote", { name: SECRET, show: "live" }]);
      const shown = (events: readonly ClientEvent[]) => events.flatMap((event) => (event.kind === "device.live" ? [event.numbers] : []));
      await waitFor(() => shown(device.events).at(-1)?.length === 1);
      await letIn();
      const again = await connect();
      await again.request({ action: "watch", camera: false });
      await waitFor(() => shown(again.events).length > 0);
      return JSON.stringify(shown(again.events)).includes(SECRET);
    },
  },
  {
    what: "a page they keep on its screen",
    reaches: async (accounts) => {
      const { connect, letIn, runtime, say } = await homeOf(accounts);
      const text = canonicalJson({
        manifest: 1,
        device: { model: "kitchen-panel" },
        capabilities: { speaks: { rateHz: 16_000, duplex: "half" }, shows: SCREEN },
      });
      await runtime.devices.describe(DEVICE, null, text);
      await runtime.devices.approve(DEVICE, null, sha256Hex(text));
      const glass = async () => {
        const screen = await connect("display");
        await screen.request({ action: "display", capabilities: SCREEN, pages: 4 });
        await screen.request({ action: "seen", things: [], light: "lit" });
        const lists = () => screen.events.flatMap((event) => (event.kind === "device.pages" ? [event.pages] : []));
        await waitFor(() => lists().length > 0);
        return { ...screen, lists };
      };
      const before = await glass();
      await say("What does the share cost?", ["prices.quote", { name: SECRET }]);
      await waitFor(() => JSON.stringify(before.lists().at(-1)).includes(SECRET));
      before.close();
      await letIn();
      return JSON.stringify((await glass()).lists()).includes(SECRET);
    },
  },
];

describe.each([
  { at: "a device served by name", probes: probesOf(homeOf) },
  { at: "the speaker of the computer that Tavi runs on", probes: probesOf(ownOf).filter(({ namedOnly }) => namedOnly !== true) },
])("what of the main admin's reaches $at", { timeout: 60_000 }, ({ probes }) => {
  it.each(probes)("in a home of one person: $what", async ({ reaches }) => {
    expect(await reaches(false)).toBe(true);
  });

  it.each(probes)("where others have accounts: $what", async ({ reaches }) => {
    expect(await reaches(true)).toBe(false);
  });
});

describe("the names that a device listens for", { timeout: 60_000 }, () => {
  it("are none of the main admin's, on a device served by name", async () => {
    for (const accounts of [false, true]) {
      const { device, letIn, runtime } = await homeOf(accounts);
      const remember = async (key: string, phrase: string) =>
        await runtime.memory.remember({
          actor: { ...WHERE, caller: "test", authority: "operator" },
          scope: { kind: "personal", principalId: ADMIN },
          kind: "preference",
          preferenceKey: `voice.hint.${key}`,
          preference: { valueType: "json", value: { phrase } },
          body: `My daughter is ${phrase}`,
        });
      await remember("before", SECRET);
      await letIn();
      const settings = await device.request({ action: "settings", capabilities: { kinds: [], hints: true } });
      expect(JSON.stringify(settings)).not.toContain(SECRET);
      await device.request({ action: "watch", camera: false });
      await remember("after", `${SECRET}s`);
      await delay(1_000);
      expect(JSON.stringify(device.events)).not.toContain(SECRET);
    }
  });
});

describe("turning accounts on, off and on again", { timeout: 60_000 }, () => {
  it("begins a new chat each time on a device served by name, and leaves every old one whole with whoever had it", async () => {
    const { ask, letIn, repositories, say, told } = await homeOf(true);
    /** Says it: whose chat it is said in, and what the model was given to answer it from. */
    const heard = async (text: string) => {
      told.length = 0;
      const { taskId } = await say(text);
      return { taskId, text, whose: (await repositories.tasks.get(taskId))?.principalId, given: told.join("\n") };
    };
    const alone = await heard(`Hello, it is ${SECRET} here`);
    await letIn();
    const shared = await heard("The bread is marzipan");
    await ask("hub", { action: "off" });
    const aloneAgain = await heard("Is it only me?");
    await ask("hub", { action: "on" });
    const sharedAgain = await heard("Is everybody back?");

    const all = [alone, shared, aloneAgain, sharedAgain];
    expect(all.map(({ whose }) => whose)).toEqual([ADMIN, HOUSEHOLD_PRINCIPAL_ID, ADMIN, HOUSEHOLD_PRINCIPAL_ID]);
    expect(shared.given + sharedAgain.given).not.toContain(SECRET);
    expect(aloneAgain.given).not.toContain("marzipan");
    // Nothing is gone: the terminal reads each of them still.
    expect(new Set(all.map(({ taskId }) => taskId)).size).toBe(4);
    for (const { taskId, text, whose } of all) {
      expect(JSON.stringify(await ask("tasks", { action: "transcript", taskId }))).toContain(text);
      expect((await repositories.tasks.get(taskId))?.principalId).toBe(whose);
    }
  });
});
