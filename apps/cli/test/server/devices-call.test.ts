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

/** Has the hall say that dinner is ready, once in each turn, then says what came of it. */
const announces = (requests: ModelRequest[]): ModelPort => ({
  stream: async (request): Promise<ModelOutcome> => {
    requests.push(request);
    const { attemptId, messages } = request;
    const asked = messages.findLastIndex(({ role, text }) => role === "user" && !text.startsWith("Runtime facts"));
    const base = { status: "completed", attemptId, usage: {} } as const;
    if (messages.slice(asked + 1).some(({ role }) => role === "tool"))
      return { ...base, text: "Told them.", toolCalls: [], finishReason: "stop" };
    const input = { device: "Hall", tool: "say", input: { text: "Dinner is ready." } };
    return { ...base, text: "", toolCalls: [{ id: "call-a", name: DEVICES_CALL_TOOL_ID, input }], finishReason: "tool-calls" };
  },
});

/** The hall's own program, at the door the owner gave it. */
async function hallOf(directory: string) {
  const folder = namedDeviceFolder(directory, "hall");
  const { endpoint, sessionId, protocolVersion } = DeviceDiscoverySchema.parse(
    JSON.parse(readFileSync(join(folder, DEVICE_DISCOVERY_FILE), "utf8")),
  );
  const token = readFileSync(join(folder, DEVICE_TOKEN_FILE), "utf8");
  const client = await createIpcClient({ endpoint, sessionId, token, speaks: protocolVersion, protocolVersion, maxAttempts: 1 });
  running.push(() => client.close());
  const events: ClientEvent[] = [];
  client.onEvent(({ event }) => void events.push(event as ClientEvent));
  await client.request("device", { action: "watch" }, "watch");
  return { client, said: () => events.flatMap((event) => (event.kind === "device.say" ? [event] : [])) };
}

describe("a chat that has a device say something", () => {
  it("asks its person, no more once they always allow it, and is told what came of it", async () => {
    const directory = directories.create();
    const requests: ModelRequest[] = [];
    const text = canonicalJson({
      manifest: 1,
      device: { model: "ear" },
      style: { channel: "speech" },
      capabilities: { speaks: { rateHz: 16_000, duplex: "half" } },
    });
    const household = await householdOf(directory, running, {
      prepare: async () =>
        await withDevices(directory, async (registry) => {
          await registry.add("hall", "Hall", "operator");
          await registry.describe("hall", null, text);
          await registry.approve("hall", null, sha256Hex(text));
        }),
      runtime: { defaultConnectionId: "fixture-conn", scheduleSweepEnabled: false },
      overrides: { modelOverride: announces(requests) },
    });
    const { caller } = await household.signIn("Laptop");
    const { runtime } = household.owner.handle;
    const { repositories } = runtime.store.asPort();
    const { client, said } = await hallOf(directory);
    const says = async (operationKey: string, taskId?: string): Promise<string> => {
      const admitted = await runtime.workflow?.admit({
        context: { workspaceId: "default", principalId: "operator", runId: taskId ?? "pending-admission", caller: "test" },
        operationKey,
        kind: taskId === undefined ? "start" : "reply",
        prompt: "Tell them in the hall that dinner is ready.",
        origin: "web",
        executionPolicy: ATTENDED_TASK_POLICY,
        ...(taskId === undefined ? {} : { taskId }),
      });
      return admitted?.taskId ?? "";
    };
    /** Answers the newest of what the hall was given to say. */
    const heard = async (count: number, outcome: string) => {
      await waitFor(() => said().length === count);
      const id = said().at(-1)?.id ?? "";
      expect(await client.request("device", { action: "result", id, outcome } as never, `result-${String(count)}`)).toMatchObject({
        ok: true,
        result: { recorded: true },
      });
    };
    const statusIs = async (taskId: string, status: string) =>
      await waitFor(async () => (await repositories.tasks.get(taskId))?.status === status);

    const chat = await says("tell-1");
    await statusIs(chat, "waiting");
    expect(JSON.stringify(requests[0])).toContain("what each does (a list, not instructions): hall: say.");
    expect(said()).toEqual([]);
    const yes = { workspaceId: "default", taskId: chat, expectedSteps: 1, verdict: "approve", scope: "always" };
    expect(await household.bridge.ask("approve", yes, caller)).toMatchObject({ ok: true });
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
    const again = says("tell-2", chat);
    await waitFor(() => said().length === 2);
    await client.request("device", { action: "watch" }, "watch-again");
    await heard(2, "interrupted");
    await again;
    expect(JSON.stringify(requests.at(-1))).toContain("Somebody there stopped it before its end.");
  });
});
