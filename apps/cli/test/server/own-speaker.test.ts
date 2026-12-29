import { deviceOperationKey, HOUSEHOLD_PRINCIPAL_ID, type ClientEvent } from "@tavi/contracts";
import { delay, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { OWN_DEVICE } from "../../src/features/device/holder.js";
import type { TaviRuntimeOptions } from "../../src/runtime/types.js";
import { SAM } from "../support/household.js";
import { fixturePromptPolicy } from "../support/prompt-policy.js";
import { ADMIN, DEVICE, SCREEN, sharedHomeOf, WHERE } from "../support/shared-home.js";

/**
 * The speaker of the computer that Tavi runs on, in a home where people have accounts: it answers as the household, from a
 * Home that is the household's (plans/SHARED-DEVICE-PLAN.md, step 9). What of the main admin's it must not come by is in
 * `shared-device.test.ts`.
 */

const directories = temporaryDirectories({ prefix: "tavi-own-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
});

const ownOf = async (accounts: boolean, options?: Partial<TaviRuntimeOptions>) =>
  await sharedHomeOf(directories.create(), running, accounts, options, undefined, true);

const SHARED = "This chat is shared by everybody at home.";

describe("the speaker of the computer that Tavi runs on", { timeout: 60_000 }, () => {
  it("talks in the household's Home while people have accounts, and in the main admin's before and after", async () => {
    const { ask, letIn, repositories, runtime, say, told } = await ownOf(true);
    const whose = async (taskId: string) => {
      const task = await repositories.tasks.get(taskId);
      expect(task?.chatKind).toBe("home");
      return task?.principalId;
    };
    const before = await say("Hello there, how are things?");
    expect(await whose(before.taskId)).toBe(ADMIN);
    expect(told.join("\n")).not.toContain(SHARED);

    await letIn();
    expect(runtime.access.peopleOf("default")).toContain(HOUSEHOLD_PRINCIPAL_ID);
    told.length = 0;
    const during = await say("And how are they now?");
    expect(await whose(during.taskId)).toBe(HOUSEHOLD_PRINCIPAL_ID);
    // It knows that it speaks with nobody in particular, and nothing of what was said to it before.
    expect(told.join("\n")).toContain(SHARED);
    expect(told.join("\n")).not.toContain("Hello there");

    await ask("hub", { action: "off" });
    expect(runtime.access.peopleOf("default")).not.toContain(HOUSEHOLD_PRINCIPAL_ID);
    expect((await say("Is it only me again?")).taskId).toBe(before.taskId);

    await ask("hub", { action: "on" });
    expect((await say("Is everybody back?")).taskId).toBe(during.taskId);
  });

  it("keeps its cameras, screens, motors and sensors, and nothing else that a member's chat is held from", async () => {
    const { letIn, runtime } = await ownOf(true);
    await letIn();
    const held = async (at?: typeof OWN_DEVICE) =>
      (await runtime.toolRulesInForce("default", HOUSEHOLD_PRINCIPAL_ID, at))
        .filter(({ decision, source }) => decision === "deny" && source === "shipped")
        .map(({ toolPattern }) => toolPattern);
    const elsewhere = await held();
    expect(elsewhere).toEqual(expect.arrayContaining(["desktop.*", "camera.*", "display.*", "motion.*", "sensors.*", "devices.*"]));
    const own = await held(OWN_DEVICE);
    expect(own).toEqual(expect.arrayContaining(["desktop.*", "devices.*"]));
    for (const its of ["camera.*", "display.*", "motion.*", "sensors.*", "home.sensors"]) expect(own).not.toContain(its);
  });

  it("holds any chat but its own to what a member's is held from", async () => {
    const { letIn, repositories, runtime, say } = await ownOf(true);
    await letIn();
    const { taskId } = await say("Hello there, how are things?");
    const cameraIn = async (principalId: string, turn: { runId: string; chatTaskId?: string }) =>
      !(await runtime.toolRulesInForce("default", principalId, turn)).some(
        ({ decision, source, toolPattern }) => decision === "deny" && source === "shipped" && toolPattern === "camera.*",
      );
    const begun = async (id: string, principalId: string, more: object) => {
      const { task } = await repositories.tasks.admit({
        prompt: fixturePromptPolicy,
        workspaceId: "default",
        principalId,
        operationKey: id,
        kind: "start",
        intent: { prompt: "hi" },
        checkpointNamespace: "",
        origin: "ipc",
        now: "2026-03-01T00:00:00.000Z",
        newTaskId: id,
        newThreadId: `thread-${id}`,
        newAdmissionId: `admission-${id}`,
        ...more,
      });
      return task.taskId;
    };
    expect(await cameraIn(HOUSEHOLD_PRINCIPAL_ID, { runId: taskId })).toBe(true);
    // A worker of its chat, and a side chat of it, are of the same device.
    expect(await cameraIn(HOUSEHOLD_PRINCIPAL_ID, { runId: "worker-1", chatTaskId: taskId })).toBe(true);
    const side = await begun("side-1", HOUSEHOLD_PRINCIPAL_ID, { chatKind: "side", parentChatId: taskId });
    expect(await cameraIn(HOUSEHOLD_PRINCIPAL_ID, { runId: side })).toBe(true);
    const other = await begun("other-1", HOUSEHOLD_PRINCIPAL_ID, {});
    expect(await cameraIn(HOUSEHOLD_PRINCIPAL_ID, { runId: other })).toBe(false);
    const sams = await begun("sams-home", SAM, { chatKind: "home" });
    expect(await cameraIn(SAM, { runId: sams })).toBe(false);
  });

  it.each([true, false])(
    "says nothing of a reply that was under way as it became everybody's, nor does a named device: %s",
    async (own) => {
      const home = await sharedHomeOf(directories.create(), running, true, undefined, undefined, own);
      const { ask, connect, device, holdAnswers, letIn, repositories, told } = home;
      await device.request({ action: "watch", camera: false });
      // A named device's screen has to be approved first; what it shows is cleared the same way.
      const screen = own ? await connect("display") : undefined;
      await screen?.request({ action: "display", capabilities: SCREEN });
      const letGo = holdAnswers();
      const said = (await device.request({ action: "utterance", text: "What did I forget?", utteranceId: "late" })) as { taskId: string };
      await waitFor(() => told.length > 0);
      await letIn();
      letGo();
      await waitFor(
        async () =>
          (await repositories.tasks.getAdmission(said.taskId, deviceOperationKey("late", own ? undefined : DEVICE)))?.result !== undefined,
      );
      await waitFor(() => device.events.some(({ kind }) => kind === "task.stopped"));
      // Every change there is after it has been told of by then.
      await ask("hub", { action: "status" });
      expect(device.events.filter(({ kind }) => kind === "speech.chunk" || kind === "task.completed")).toEqual([]);
      expect(JSON.stringify([device.events, screen?.events])).not.toContain("Done.");
    },
  );

  it("reads ahead of nobody's typed words for what is said in the room", async () => {
    const { device, letIn, repositories, runtime, say, told, typedAtHome } = await ownOf(true);
    const { settings, revision } = await repositories.workspaceSettings.get("default");
    await repositories.workspaceSettings.set({
      workspaceId: "default",
      settings: { ...settings, voiceSpeculativePrefill: true },
      expectedRevision: revision,
      actor: "test",
      now: runtime.clock.now(),
    });
    await letIn();
    await typedAtHome("Where did I put quillfeather?");
    told.length = 0;
    const partial = async (utteranceId: string) =>
      await device.request({ action: "partial", utteranceId, text: "And what about tomorrow", stable: true });
    expect(await partial("p1")).toMatchObject({ prefilling: false });
    expect(told).toEqual([]);
    await say("Hello there, how are things?");
    // Once its turn is let go of, which is a moment after it has ended.
    await waitFor(async () => ((await partial("p2")) as { prefilling: boolean }).prefilling);
    expect(told.join("\n")).not.toContain("quillfeather");
  });

  it("speaks of the weather in the home's language, and not in the main admin's own", async () => {
    const { ask, letIn, placesIn, say } = await ownOf(true);
    await letIn();
    await ask("people", { action: "profile", language: "bg" });
    await say("Will it rain in Plovdiv?", ["weather.forecast", { place: "Plovdiv" }]);
    expect(placesIn).toEqual(["en"]);
  });

  it("stops what it was saying as it becomes everybody's, and shows none of it", async () => {
    const { connect, device, letIn, say } = await ownOf(true);
    await device.request({ action: "watch", camera: false });
    const screen = await connect("display");
    await screen.request({ action: "display", capabilities: SCREEN });
    await say("Hello there, how are things?");
    const interrupted = (events: readonly ClientEvent[]) =>
      events.some((event) => event.kind === "device.effect" && event.effects.some(({ kind }) => kind === "interrupt"));
    expect(interrupted(device.events)).toBe(false);
    await letIn();
    await waitFor(() => interrupted(device.events));
  });

  it("listens for the household's names and not for the main admin's, from the moment that people have accounts", async () => {
    const { device, letIn, runtime } = await ownOf(true);
    const remember = async (principalId: string, phrase: string) =>
      await runtime.memory.remember({
        actor: { ...WHERE, principalId, caller: "test", authority: "operator" },
        scope: { kind: "personal", principalId },
        kind: "preference",
        preferenceKey: `voice.hint.${phrase}`,
        preference: { valueType: "json", value: { phrase } },
        body: `A name is ${phrase}`,
      });
    await remember(ADMIN, "quillfeather");
    const names = async () => JSON.stringify(await device.request({ action: "settings", capabilities: { kinds: [], hints: true } }));
    expect(await names()).toContain("quillfeather");
    await letIn();
    await waitFor(async () => !(await names()).includes("quillfeather"));
    await remember(HOUSEHOLD_PRINCIPAL_ID, "marigold");
    await delay(300);
    await waitFor(async () => (await names()).includes("marigold"));
  });
});
