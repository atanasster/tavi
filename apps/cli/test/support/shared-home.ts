import {
  ATTENDED_TASK_POLICY,
  deviceOperationKey,
  type ClientEvent,
  type DeviceUtteranceResult,
  type DisplayCapabilities,
  type ModelOutcome,
  type ModelPort,
} from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { waitFor } from "@tavi/test-support";
import { expect } from "vitest";

import { createFixtureBrowser } from "../../../../packages/builtin/browser/test/support/fixture.js";
import { connectToDevice } from "../../src/features/device/endpoint-client.js";
import { deviceDirectoryOf } from "../../src/features/device/folder.js";
import { namedDeviceFolder } from "../../src/features/device/named.js";
import type { TaviRuntimeOptions } from "../../src/runtime/types.js";
import { connectTo, ownerOf, type OwnerOptions, withSam } from "./household.js";
import { PASSWORD } from "./hub-owner.js";
import { addDevices } from "./named-devices.js";
import { quotedPrices } from "./quoted-prices.js";

/** A home with one device in a room anybody walks into, on a real owner. */

export const DEVICE = "kitchen";
export const ADMIN = "operator";
export const WHERE = { workspaceId: "default", principalId: ADMIN } as const;

export const SCREEN = {
  catalog: ["face", "caption", "card.message", "status"],
  face: "procedural",
  width: 1280,
  height: 720,
  shape: "rect",
  color: "rgb888",
  update: "fast",
  pointer: "coarse",
  buttons: 0,
  text: { scripts: ["latin"], lines: 3, columns: 60 },
} satisfies DisplayCapabilities;

type Call = readonly [tool: string, input: Record<string, unknown>];

/** Makes the call that the words of a turn stand for, once, and then says that it is done. */
const callsWhatIsAsked = (told: string[], calls: ReadonlyMap<string, Call>, answers: { held?: Promise<void> }): ModelPort => ({
  stream: async (request): Promise<ModelOutcome> => {
    told.push(JSON.stringify(request));
    await answers.held;
    const { attemptId } = request;
    const asked = request.messages.findLastIndex((message) => message.role === "user" && message.id.startsWith("input-"));
    const answered = request.messages.slice(asked + 1).some((message) => message.role === "tool");
    const call = answered ? undefined : [...calls].find(([words]) => request.messages[asked]?.text.includes(words))?.[1];
    if (call === undefined) return { status: "completed", attemptId, text: "Done.", toolCalls: [], finishReason: "stop", usage: {} };
    const [name, input] = call;
    return { status: "completed", attemptId, text: "", toolCalls: [{ id: "call-a", name, input }], finishReason: "tool-calls", usage: {} };
  },
});

/** A home with one device, before anybody but the main admin can sign in. */
export async function sharedHomeOf(
  directory: string,
  running: (() => unknown)[],
  accounts: boolean,
  options: Partial<TaviRuntimeOptions> = {},
  prepare: OwnerOptions["prepare"] = withSam,
  /** Through the speaker of the computer that Tavi runs on, not the device served by name. */
  own = false,
) {
  await addDevices(directory, [[DEVICE, "Kitchen"]]);
  const told: string[] = [];
  const calls = new Map<string, Call>();
  const answers: { held?: Promise<void> } = {};
  /** The languages that places were looked up in. */
  const placesIn: Locale[] = [];
  const owner = await ownerOf(directory, running, {
    ...(accounts && prepare !== undefined ? { prepare } : {}),
    // A board's own speaker is offered few tools: the probes need them all.
    runtime: { scheduleSweepEnabled: false, ...(own ? { deviceProfile: true, toolProfile: "full" } : {}), ...options },
    overrides: {
      modelOverride: callsWhatIsAsked(told, calls, answers),
      pricesOverride: quotedPrices().reader,
      browserOverride: createFixtureBrowser(),
      weatherOverride: {
        find: async (_name, locale) => void placesIn.push(locale),
        forecast: async () => await Promise.reject(new Error("no place is known")),
        names: () => [],
      },
    },
  });
  const host = await connectTo(owner, running);
  const { runtime } = owner.handle;
  const { repositories } = runtime.store.asPort();
  const folder = own ? deviceDirectoryOf({ dataDirectory: directory }) : namedDeviceFolder(directory, DEVICE);
  const ask = async (command: string, payload: Record<string, unknown>): Promise<unknown> => {
    const answer = await host.ask(command, payload);
    if (!answer.ok) throw new Error(JSON.stringify(answer.error));
    return answer.result;
  };
  /** How the turn begun by `operationKey` ended: a chat says of itself how the one before it did, until this one runs. */
  const over = async (taskId: string, operationKey: string): Promise<string> => {
    const ended = async () => (await repositories.tasks.getAdmission(taskId, operationKey))?.result?.status;
    await waitFor(async () => (await ended()) !== undefined);
    return (await ended()) ?? "";
  };
  let connections = 0;
  /** The device's program, or its screen, with everything that it was sent. */
  const connect = async (as?: "display") => {
    const client = await connectToDevice(folder, as);
    running.push(() => client.close());
    const events: ClientEvent[] = [];
    client.onEvent(({ event }) => void events.push(event as ClientEvent));
    const own = (connections += 1);
    let asked = 0;
    const request = async (payload: Record<string, unknown>): Promise<unknown> => {
      const answer = await client.request("device", payload as never, `device-${String(own)}-${String((asked += 1))}`);
      if (!answer.ok) throw new Error(JSON.stringify(answer.error));
      return answer.result;
    };
    return { events, request, close: () => client.close() };
  };
  const device = await connect();
  let said = 0;
  return {
    owner,
    directory,
    runtime,
    repositories,
    ask,
    connect,
    device,
    told,
    placesIn,
    /** Has the model answer nothing until it is let go. */
    holdAnswers: (): (() => void) => {
      const held = Promise.withResolvers<void>();
      answers.held = held.promise;
      return held.resolve;
    },
    /** Whoever is in the room says something: the chat it is said in, and how its turn ended. */
    say: async (text: string, call?: Call) => {
      if (call !== undefined) calls.set(text, call);
      const utteranceId = `u${String((said += 1))}`;
      const result = (await device.request({ action: "utterance", text, utteranceId })) as DeviceUtteranceResult;
      if (result.kind !== "turn") throw new Error(`not a turn: ${JSON.stringify(result)}`);
      return { taskId: result.taskId, status: await over(result.taskId, deviceOperationKey(utteranceId, own ? undefined : DEVICE)) };
    },
    /** The main admin says something in a chat of their own. */
    typed: async (prompt: string): Promise<void> => {
      const operationKey = `typed-${prompt}`;
      const started = await runtime.workflow?.admit({
        context: { ...WHERE, runId: "pending-admission", caller: "test" },
        operationKey,
        kind: "start",
        prompt,
        origin: "web",
        executionPolicy: ATTENDED_TASK_POLICY,
      });
      expect(await over(started?.taskId ?? "", operationKey)).toBe("completed");
      // What was asked of a model for the main admin is no leak.
      told.length = 0;
    },
    /** The main admin says something in their own Home. */
    typedAtHome: async (prompt: string): Promise<void> => {
      const operationKey = `home-${prompt}`;
      const payload = { target: "home", approval: "client", prompt, principal: ADMIN, operationKey, workspaceId: "default" };
      const { taskId } = (await ask("run", payload)) as { taskId: string };
      expect(await over(taskId, operationKey)).toBe("completed");
    },
    /** Lets the others in, in a home that has them. */
    letIn: async (): Promise<void> => {
      if (accounts) await ask("hub", { action: "on", password: PASSWORD });
    },
  };
}
