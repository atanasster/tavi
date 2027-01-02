import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  ATTENDED_TASK_POLICY,
  canonicalJson,
  DEVICE_DISCOVERY_FILE,
  DEVICE_TOKEN_FILE,
  DeviceDiscoverySchema,
  DEVICES_CALL_TOOL_ID,
  DEVICES_SET_TOOL_ID,
  type ClientEvent,
  type ModelOutcome,
  type ModelPort,
  type ModelRequest,
} from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { createIpcClient } from "@tavi/runtime";
import { manifestOf, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, expect } from "vitest";

import { connectToDevice } from "../../src/features/device/endpoint-client.js";
import { namedDeviceFolder } from "../../src/features/device/named.js";
import type { TaviRuntimeOptions } from "../../src/runtime/types.js";
import { householdOf } from "./household.js";
import { withDevices } from "./named-devices.js";

/** A board with a screen, which measures nothing. */
export const PANEL = manifestOf({
  device: { model: "panel" },
  capabilities: {
    shows: {
      catalog: ["caption"],
      face: "procedural",
      width: 128,
      height: 128,
      shape: "rect",
      color: "rgb565",
      update: "fast",
      pointer: "none",
      buttons: 0,
      text: { scripts: ["latin"], lines: 6, columns: 16 },
    },
  },
});

const directories = temporaryDirectories({ prefix: "tavi-call-" });
export const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

/** Makes the call that `next` names, once in each turn, then says what came of it. */
export const callsTool = (requests: ModelRequest[], next: () => { readonly tool: string; readonly input: object }): ModelPort => ({
  stream: async (request): Promise<ModelOutcome> => {
    requests.push(request);
    const { attemptId, messages } = request;
    const asked = messages.findLastIndex(({ role, text }) => role === "user" && !text.startsWith("Runtime facts"));
    const base = { status: "completed", attemptId, usage: {} } as const;
    if (messages.slice(asked + 1).some(({ role }) => role === "tool"))
      return { ...base, text: "Told them.", toolCalls: [], finishReason: "stop" };
    const { tool, input } = next();
    return { ...base, text: "", toolCalls: [{ id: "call-a", name: tool, input }], finishReason: "tool-calls" };
  },
});

/** The same, of one tool. */
export const usesTool = (requests: ModelRequest[], name: string, next: () => object): ModelPort =>
  callsTool(requests, () => ({ tool: name, input: next() }));

const announces = (requests: ModelRequest[], next: () => object): ModelPort => usesTool(requests, DEVICES_CALL_TOOL_ID, next);
/** The same, of a device's settings. */
export const changesSettings = (requests: ModelRequest[], next: () => object): ModelPort => usesTool(requests, DEVICES_SET_TOOL_ID, next);

/** The device's own program, at the door the owner gave it. With `digest` it says first that its firmware has that manifest. */
export async function programOf(directory: string, id: string, speaks?: number, digest?: string) {
  const folder = namedDeviceFolder(directory, id);
  const { endpoint, sessionId, protocolVersion } = DeviceDiscoverySchema.parse(
    JSON.parse(readFileSync(join(folder, DEVICE_DISCOVERY_FILE), "utf8")),
  );
  const token = readFileSync(join(folder, DEVICE_TOKEN_FILE), "utf8");
  const client = await createIpcClient({
    endpoint,
    sessionId,
    token,
    speaks: speaks ?? protocolVersion,
    protocolVersion: speaks ?? protocolVersion,
    maxAttempts: 1,
  });
  running.push(() => client.close());
  const events: ClientEvent[] = [];
  client.onEvent(({ event }) => void events.push(event as ClientEvent));
  const manifests = digest === undefined ? [] : [{ digest, bytes: 640 }];
  if (digest !== undefined) await client.request("device", { action: "settings", capabilities: { kinds: [], manifests } }, "settings");
  await client.request("device", { action: "watch" }, "watch");
  return {
    client,
    said: () => events.flatMap((event) => (event.kind === "device.say" ? [event] : [])),
    shown: () => events.flatMap((event) => (event.kind === "device.show" ? [event] : [])),
    called: () => events.flatMap((event) => (event.kind === "device.call" ? [event] : [])),
    set: () => events.flatMap((event) => (event.kind === "device.set" ? [event] : [])),
    peers: () => events.flatMap((event) => (event.kind === "device.peers" ? [event.peers] : [])),
    captures: () => events.flatMap((event) => (event.kind === "camera.capture" ? [event] : [])),
  };
}

/** A home with one device whose `manifest` its person approved, and a chat whose model has it do what `next` says. */
export async function homeWith(
  id: string,
  name: string,
  manifest: object,
  next: () => object,
  modelFor: (requests: ModelRequest[], next: () => object) => ModelPort = announces,
  /** The controller that the owner itself holds the line to, in the home's directory. */
  motionController?: (directory: string) => string,
  /** Whose the devices are. Absent, nobody said: with accounts on, the household's. */
  whose?: string,
  more: Partial<TaviRuntimeOptions> = {},
) {
  const directory = directories.create();
  const requests: ModelRequest[] = [];
  const text = canonicalJson(manifest);
  const household = await householdOf(directory, running, {
    prepare: async () =>
      await withDevices(directory, async (registry) => {
        await registry.add(id, name, "operator");
        if (whose !== undefined) await registry.belongs(id, whose);
        await registry.describe(id, null, text);
        await registry.approve(id, null, sha256Hex(text));
      }),
    runtime: { defaultConnectionId: "fixture-conn", scheduleSweepEnabled: false, ...more },
    overrides: {
      modelOverride: modelFor(requests, next),
      ...(motionController === undefined ? {} : { motionController: motionController(directory) }),
    },
  });
  const { caller } = await household.signIn("Laptop");
  const { runtime } = household.owner.handle;
  const { repositories } = runtime.store.asPort();
  const asks = async (
    operationKey: string,
    taskId?: string,
    prompt = `Have the ${name} do it.`,
    principalId = "operator",
  ): Promise<string> => {
    const admitted = await runtime.workflow?.admit({
      context: { workspaceId: "default", principalId, runId: taskId ?? "pending-admission", caller: "test" },
      operationKey,
      kind: taskId === undefined ? "start" : "reply",
      prompt,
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
  /** Another device, let in while the owner runs, with its `manifest` approved: as that of its `board`, if it is made of one. */
  const adds = async (id: string, name: string, manifest: object, board: string | null = null): Promise<void> => {
    const described = canonicalJson(manifest);
    await runtime.devices.add(id, name, "operator");
    if (whose !== undefined) await runtime.devices.belongs(id, whose);
    if (board !== null) await runtime.devices.admit(id, board, sha256Hex(`${id}/${board}`));
    await runtime.devices.describe(id, board, described);
    await runtime.devices.approve(id, board, sha256Hex(described));
    await waitFor(async () => {
      const opened = await connectToDevice(namedDeviceFolder(directory, id)).catch(() => undefined);
      opened?.close();
      return opened !== undefined;
    });
  };
  return { directory, requests, runtime, repositories, asks, statusIs, approves, adds, terminal: household.terminal };
}
