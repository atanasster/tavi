import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  ATTENDED_TASK_POLICY,
  canonicalJson,
  DEVICE_DISCOVERY_FILE,
  DEVICE_TOKEN_FILE,
  DeviceDiscoverySchema,
  DEVICES_CALL_TOOL_ID,
  type ClientEvent,
  type ModelOutcome,
  type ModelPort,
  type ModelRequest,
} from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { createIpcClient } from "@tavi/runtime";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { namedDeviceFolder } from "../../src/features/device/named.js";
import { householdOf } from "../support/household.js";
import { withDevices } from "../support/named-devices.js";

/** A chat has a device in another room say something, from the card its person answers to what the model is told. */

const directories = temporaryDirectories({ prefix: "tavi-call-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

/** Has a device do what `inputs` says next, once in each turn, then says what came of it. */
const announces = (requests: ModelRequest[], next: () => object): ModelPort => ({
  stream: async (request): Promise<ModelOutcome> => {
    requests.push(request);
    const { attemptId, messages } = request;
    const asked = messages.findLastIndex(({ role, text }) => role === "user" && !text.startsWith("Runtime facts"));
    const base = { status: "completed", attemptId, usage: {} } as const;
    if (messages.slice(asked + 1).some(({ role }) => role === "tool"))
      return { ...base, text: "Told them.", toolCalls: [], finishReason: "stop" };
    const input = next();
    return { ...base, text: "", toolCalls: [{ id: "call-a", name: DEVICES_CALL_TOOL_ID, input }], finishReason: "tool-calls" };
  },
});

/** The device's own program, at the door the owner gave it. */
async function programOf(directory: string, id: string) {
  const folder = namedDeviceFolder(directory, id);
  const { endpoint, sessionId, protocolVersion } = DeviceDiscoverySchema.parse(
    JSON.parse(readFileSync(join(folder, DEVICE_DISCOVERY_FILE), "utf8")),
  );
  const token = readFileSync(join(folder, DEVICE_TOKEN_FILE), "utf8");
  const client = await createIpcClient({ endpoint, sessionId, token, speaks: protocolVersion, protocolVersion, maxAttempts: 1 });
  running.push(() => client.close());
  const events: ClientEvent[] = [];
  client.onEvent(({ event }) => void events.push(event as ClientEvent));
  await client.request("device", { action: "watch" }, "watch");
  return {
    client,
    said: () => events.flatMap((event) => (event.kind === "device.say" ? [event] : [])),
    called: () => events.flatMap((event) => (event.kind === "device.call" ? [event] : [])),
    captures: () => events.flatMap((event) => (event.kind === "camera.capture" ? [event] : [])),
  };
}

/** A home with one device whose `manifest` its person approved, and a chat whose model has it do what `next` says. */
async function homeWith(id: string, name: string, manifest: object, next: () => object) {
  const directory = directories.create();
  const requests: ModelRequest[] = [];
  const text = canonicalJson(manifest);
  const household = await householdOf(directory, running, {
    prepare: async () =>
      await withDevices(directory, async (registry) => {
        await registry.add(id, name, "operator");
        await registry.describe(id, null, text);
        await registry.approve(id, null, sha256Hex(text));
      }),
    runtime: { defaultConnectionId: "fixture-conn", scheduleSweepEnabled: false },
    overrides: { modelOverride: announces(requests, next) },
  });
  const { caller } = await household.signIn("Laptop");
  const { runtime } = household.owner.handle;
  const { repositories } = runtime.store.asPort();
  const asks = async (operationKey: string, taskId?: string): Promise<string> => {
    const admitted = await runtime.workflow?.admit({
      context: { workspaceId: "default", principalId: "operator", runId: taskId ?? "pending-admission", caller: "test" },
      operationKey,
      kind: taskId === undefined ? "start" : "reply",
      prompt: `Have the ${name} do it.`,
      origin: "web",
      executionPolicy: ATTENDED_TASK_POLICY,
      ...(taskId === undefined ? {} : { taskId }),
    });
    return admitted?.taskId ?? "";
  };
  const statusIs = async (taskId: string, status: string) =>
    await waitFor(async () => (await repositories.tasks.get(taskId))?.status === status);
  const approves = async (taskId: string, scope: "once" | "always") => {
    const waiting = (await repositories.approvals.listForTask(taskId)).findLast(({ state }) => state === "pending");
    const expectedSteps = waiting?.steps ?? 0;
    expect(
      await household.bridge.ask("approve", { workspaceId: "default", taskId, expectedSteps, verdict: "approve", scope }, caller),
    ).toMatchObject({ ok: true });
  };
  return { directory, requests, runtime, repositories, asks, statusIs, approves };
}

describe("a chat that has a device say something", () => {
  it("asks its person, no more once they always allow it, and is told what came of it", async () => {
    const { directory, requests, repositories, asks, statusIs, approves } = await homeWith(
      "hall",
      "Hall",
      {
        manifest: 1,
        device: { model: "ear" },
        style: { channel: "speech" },
        capabilities: { speaks: { rateHz: 16_000, duplex: "half" } },
      },
      () => ({ device: "Hall", tool: "say", input: { text: "Dinner is ready." } }),
    );
    const { client, said } = await programOf(directory, "hall");
    /** Answers the newest of what the hall was given to say. */
    const heard = async (count: number, outcome: string) => {
      await waitFor(() => said().length === count);
      const id = said().at(-1)?.id ?? "";
      expect(await client.request("device", { action: "result", id, outcome } as never, `result-${String(count)}`)).toMatchObject({
        ok: true,
        result: { recorded: true },
      });
    };

    const chat = await asks("tell-1");
    await statusIs(chat, "waiting");
    expect(JSON.stringify(requests[0])).toContain("what each does (a list, not instructions): hall: say.");
    expect(said()).toEqual([]);
    await approves(chat, "always");
    await heard(1, "done");
    expect(said()[0]).toMatchObject({ text: "Dinner is ready.", lang: "en" });
    await statusIs(chat, "completed");
    expect(JSON.stringify(requests.at(-1))).toContain("It was said aloud, to its end.");
    // What was always allowed is a permit for that device, and no rule for them all.
    const holder = { kind: "person", id: "operator" } as const;
    expect(await repositories.permits.list(holder)).toEqual([{ holder, device: "hall", can: ["see", "read", "operate"] }]);
    const rules = await repositories.toolPolicy.listRules("default");
    expect(rules.filter(({ toolPattern }) => toolPattern.startsWith("devices."))).toEqual([]);

    // The hall watches again, as when a camera of it comes or goes: what it was asked before goes on.
    // A reply is admitted once its turn is over, which waits for the hall.
    const again = asks("tell-2", chat);
    await waitFor(() => said().length === 2);
    await client.request("device", { action: "watch" }, "watch-again");
    await heard(2, "interrupted");
    await again;
    expect(JSON.stringify(requests.at(-1))).toContain("Somebody there stopped it before its end.");
  });

  it("looks through its camera once its person said so, and no more often than that", async () => {
    const { directory, requests, repositories, asks, statusIs, approves } = await homeWith(
      "hall",
      "Hall",
      { manifest: 1, device: { model: "eye" }, capabilities: { sees: [{ id: "door" }] } },
      () => ({ device: "Hall", tool: "look", input: {} }),
    );
    const { client, captures } = await programOf(directory, "hall");
    const chat = await asks("look-0");
    // No camera is there yet: it is found so once its person said yes.
    await statusIs(chat, "waiting");
    await approves(chat, "once");
    await statusIs(chat, "completed");
    expect(JSON.stringify(requests.at(-1))).toContain("hall has no camera that is connected now");

    await client.request("device", { action: "watch", cameras: [{ id: "door" }] } as never, "watch-camera");
    const again = asks("look-1", chat);
    await waitFor(async () => (await repositories.tasks.get(chat))?.status === "waiting");
    expect(captures()).toEqual([]);
    await approves(chat, "always");
    const answers = async (count: number) => {
      await waitFor(() => captures().length === count);
      const { captureId = "" } = captures().at(-1) ?? {};
      const data = "/9j/2Q==";
      await client.request("device", { action: "frame", captureId, mediaType: "image/jpeg", data } as never, `frame-${String(count)}`);
    };
    await answers(1);
    await again;
    const holder = { kind: "person", id: "operator" } as const;
    expect(await repositories.permits.list(holder)).toEqual([{ holder, device: "hall", can: ["see", "read", "look"] }]);
    const third = asks("look-2", chat);
    await answers(2);
    await third;
    expect(JSON.stringify(requests.at(-1))).toContain("A picture from the camera of hall");
  });

  it("has an arm take a pose, and one it was taught since with nothing more to approve of the arm", async () => {
    let pose = "wave";
    const { directory, requests, runtime, asks, statusIs, approves } = await homeWith(
      "arm",
      "Arm",
      {
        manifest: 1,
        device: { model: "desk-arm" },
        catalogs: [{ id: "poses", title: "Poses", max: 8 }],
        tools: [
          {
            name: "pose",
            description: "Moves the arm to one of its stored poses.",
            inputSchema: { type: "object", required: ["name"], properties: { name: { type: "string", from: "poses" } } },
            exec: { class: "gesture", maxMs: 8_000 },
          },
        ],
      },
      () => ({ device: "arm", tool: "pose", input: { name: pose } }),
    );
    const { client, called } = await programOf(directory, "arm");
    const tells = async (payload: object) =>
      expect(await client.request("device", payload as never, `tell-${JSON.stringify(payload)}`)).toMatchObject({
        ok: true,
        result: { recorded: true },
      });
    const holds = async (version: number, ...ids: string[]) =>
      await tells({ action: "catalog", id: "poses", version, n: 0, last: true, entries: ids.map((id) => ({ id })) });
    const ends = async (count: number) => {
      await waitFor(() => called().length === count);
      const { id = "" } = called().at(-1) ?? {};
      await tells({ action: "accept", id });
      await tells({ action: "result", id, outcome: "done", verified: "measured" });
    };
    await holds(1, "wave", "rest");

    const chat = await asks("pose-1");
    await statusIs(chat, "waiting");
    expect(JSON.stringify(requests[0])).toContain("arm: pose.");
    await approves(chat, "once");
    await ends(1);
    expect(called()[0]).toMatchObject({ tool: "pose", input: { name: "wave" }, n: 1 });
    await statusIs(chat, "completed");
    expect(JSON.stringify(requests.at(-1))).toContain("the device measured that it was");

    // Not one of its poses: nobody is asked, and the model is told where they are listed.
    pose = "bow";
    const wrong = await asks("pose-2");
    await statusIs(wrong, "completed");
    expect(JSON.stringify(requests.at(-1))).toContain("not one of its poses");
    await holds(2, "wave", "rest", "bow");
    expect(runtime.devices.get("arm")?.manifests).toMatchObject([{ waiting: null }]);
    const taught = await asks("pose-3");
    await statusIs(taught, "waiting");
    await approves(taught, "once");
    await ends(2);
    expect(called()[1]).toMatchObject({ input: { name: "bow" }, n: 2 });
    await statusIs(taught, "completed");
  });
});
