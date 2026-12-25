import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { basename, join } from "node:path";

import {
  CLIENT_PROTOCOL_VERSION,
  DEVICE_ANSWER_SCHEMAS,
  DEVICE_DISCOVERY_FILE,
  DEVICE_PROTOCOL_MIN_VERSION,
  DEVICE_PROTOCOL_VERSION,
  DEVICE_SOCKET_FILE,
  DEVICE_TOKEN_FILE,
  DeviceClientEventSchema,
  DeviceDiscoverySchema,
  DISPLAY_LIVENESS_MS,
  DISPLAY_MAX_SINKS,
  type DeviceUtteranceResult,
  encodeMotionFrame,
  INSPECT_EVENT_KINDS,
  motionLineReader,
  defaultHeartbeatConfig,
} from "@tavi/contracts";
import type {
  ApprovalRecord,
  ClientEvent,
  DeviceDecider,
  InspectEvent,
  DisplayCapabilities,
  ModelEvent,
  ModelOutcome,
  ModelPort,
  SpeechTrack,
  ToolEffect,
} from "@tavi/contracts";
import { isPipeEndpoint, privacyProblem } from "@tavi/node-kit";
import { createIpcClient, readToken, type IpcClient } from "@tavi/runtime";
import { capture, delay, needsPosix, socketEndpoint, temporaryDirectories, waitFor } from "@tavi/test-support";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { deviceNow, OWNER_TIME, readSimulatedClock } from "../../src/features/device/device-time.js";
import { VOICE_SYSTEM_PROMPT } from "@tavi/agent-host/system-prompt";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { EXIT } from "../../src/cli/exit.js";
import { main } from "../../src/main.js";
import { samplesOf, wavOf } from "../../src/features/device/audio.js";
import { deviceCliCommand } from "../../src/features/device/client.js";
import { connectToDevice } from "../../src/features/device/endpoint-client.js";
import { SIMULATED_SCREEN_CAPABILITIES } from "../../src/features/device/display-sim.js";
import { fakeSpeechEngines, simulateDevice, type SimulatedRun } from "../../src/features/device/simulator.js";
import { cameraFrameOf } from "../../src/features/device/camera.js";
import { displayHubOf } from "../../src/features/device/display-hub.js";
import { recordVisionBench } from "../../src/features/models/vision-bench.js";
import { nowTimestamp } from "@tavi/contracts/util";
import { startSimulatedController } from "../../src/features/device/motion-sim.js";
import { embodimentOf } from "../../src/features/device/embodiment.js";
import { speechChunkId } from "../../src/features/device/speech-track.js";
import { modelStateOf } from "../../src/features/device/models.js";
import { loadedSensorHub, sensorHubOf } from "../../src/features/device/sensors.js";
import { DEVICE_DECISIONS_FILE, decisionWords, readDeviceDecisions } from "../../src/features/device/decisions.js";
import { deviceStateDirectoryOf } from "../../src/features/device/state.js";
import { sensorCliCommand } from "../../src/features/sensor/client.js";
import { MOTION_TOOL_IDS } from "../../src/features/device/motion-tools.js";
import { openDeviceEndpoint } from "../../src/server/device-endpoint.js";
import { buildDoctorDocument } from "../../src/features/doctor/reports.js";
import {
  deviceCameraOf,
  deviceDirectoryOf,
  deviceQosOf,
  findLiveOwner,
  playbackOf,
  recheckQuietHours,
  rescoreHeldNotices,
  serve,
  type ServeHandle,
} from "../../src/server/serve.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";
import { ended, requestWithSubscription } from "../support/ipc-run.js";

/**
 * A device's owner opens a second endpoint for its sidecar: a socket and a
 * cookie of its own, in a folder the sidecar's group may read, that takes
 * `device` and `unsubscribe` and refuses everything else.
 */

/** A touch panel on the board, as a screen attaches. */
const SCREEN: DisplayCapabilities = {
  catalog: ["face", "caption", "card.approval", "card.choice", "card.message", "status"],
  face: "procedural",
  width: 480,
  height: 480,
  shape: "rect",
  color: "rgb888",
  update: "fast",
  pointer: "coarse",
  buttons: 0,
  text: { scripts: ["latin", "cyrillic"], lines: 3, columns: 30 },
};

const directories = temporaryDirectories({ prefix: "tavi-device-" });
/** What each test leaves running, undone last first: clients closed before their owner stops. */
const running: (() => unknown)[] = [];

/** Events a device was sent that its published schema refuses (`DeviceClientEventSchema`): each test ends with none. */
const unpublished: string[] = [];

afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
  expect(unpublished.splice(0)).toEqual([]);
});

const SUNNY = "Sure. It is sunny today, about 21 °C.";

/** A device's owner on `directory` (`deviceProfile: false`: an ordinary one), serving `model`; `gated` effects wait for a person. */
async function startDevice(
  directory: string,
  model: ModelPort = createFixtureModel({ turns: [{ text: SUNNY }] }),
  deviceProfile = true,
  gated: readonly ToolEffect[] = [],
  motionController?: string,
  overrides: Parameters<typeof fixtureRuntimeOptions>[1] = {},
  displayController?: string,
): Promise<ServeHandle> {
  const runtimeOptions = fixtureRuntimeOptions(directory, { deviceProfile, approvalRequiredFor: [...gated], ...overrides });
  const silent = { stdout: () => {}, stderr: () => {}, isTty: false };
  const handle = await serve(
    runtimeOptions,
    {
      dataDirectory: directory,
      drainDeadlineMs: 2_000,
      ...(motionController === undefined ? {} : { motionController }),
      ...(displayController === undefined ? {} : { displayController }),
    },
    silent,
    { modelOverride: model },
  );
  running.push(() => handle.shutdown("test cleanup"));
  return handle;
}

/** A sidecar on `directory`'s device endpoint, saying hello in `speaks` (the newest the endpoint takes by default). */
async function attachDevice(directory: string, token?: string, speaks?: number, role?: "display"): Promise<IpcClient> {
  const folder = deviceDirectoryOf({ dataDirectory: directory });
  const discovery = DeviceDiscoverySchema.parse(JSON.parse(readFileSync(join(folder, DEVICE_DISCOVERY_FILE), "utf8")));
  const client = await createIpcClient({
    endpoint: discovery.endpoint,
    sessionId: discovery.sessionId,
    token: token ?? readFileSync(join(folder, DEVICE_TOKEN_FILE), "utf8"),
    speaks: speaks ?? discovery.protocolVersion,
    protocolVersion: speaks ?? discovery.protocolVersion,
    ...(role === undefined ? {} : { client: role }),
    maxAttempts: 1,
  });
  running.push(() => client.close());
  // Every answer the owner gives a device, and every event it sends one, parses under its published schema: what a
  // sidecar in another language is checked against.
  client.onEvent(({ event }) => {
    if (!DeviceClientEventSchema.safeParse(event).success) unpublished.push(event.kind);
  });
  const request = client.request.bind(client);
  return Object.assign(client, {
    request: async (...args: Parameters<IpcClient["request"]>) => {
      const response = await request(...args);
      const [command, payload] = args;
      const action = (payload as { readonly action?: unknown } | undefined)?.action;
      if (command === "device" && response.ok && typeof action === "string" && action in DEVICE_ANSWER_SCHEMAS)
        DEVICE_ANSWER_SCHEMAS[action as keyof typeof DEVICE_ANSWER_SCHEMAS].parse(response.result);
      return response;
    },
  });
}

/** The events of `kinds` an inspector watching `directory`'s owner is sent, as they come. */
async function watchInspect<K extends InspectEvent["kind"]>(
  directory: string,
  ...kinds: readonly K[]
): Promise<Extract<InspectEvent, { kind: K }>[]> {
  const owner = await findLiveOwner(directory);
  if (owner === undefined) throw new Error("no owner");
  const watcher = await createIpcClient({ ...owner, maxAttempts: 1 });
  running.push(() => watcher.close());
  const seen: Extract<InspectEvent, { kind: K }>[] = [];
  watcher.onInspect((frame) => {
    if ((kinds as readonly string[]).includes(frame.event.kind)) seen.push(frame.event as Extract<InspectEvent, { kind: K }>);
  });
  expect((await watcher.request("inspect", { action: "watch", kinds: [...kinds] }, `watch-${String(kinds.length)}`)).ok).toBe(true);
  return seen;
}

type Repositories = ReturnType<ServeHandle["runtime"]["store"]["asPort"]>["repositories"];

/** The default workspace's `settings`, set as the operator. */
async function setSettings(
  repositories: Repositories,
  settings: Parameters<Repositories["workspaceSettings"]["set"]>[0]["settings"],
): Promise<void> {
  await repositories.workspaceSettings.set({
    workspaceId: "default",
    // The tests run at any hour: sensor quiet hours are off unless a test sets its own.
    settings: { sensorQuietHours: "off", ...settings },
    expectedRevision: (await repositories.workspaceSettings.get("default")).revision,
    actor: "operator",
    now: "2026-12-02T00:00:00.000Z",
  });
}

/** A model that says `first` and then runs until its call is aborted. */
/** Quiet hours from an hour ago to an hour from now on the workspace's wall clock, whenever the test runs, with an arrival prompt: the hours set. */
async function quietAroundNow(handle: ServeHandle): Promise<{ readonly start: string; readonly end: string }> {
  const hour = new Date().getUTCHours();
  const at = (offset: number): string => `${String((hour + offset + 24) % 24).padStart(2, "0")}:00`;
  const quiet = { start: at(-1), end: at(1) };
  await setSettings(handle.runtime.store.asPort().repositories, {
    timezone: "UTC",
    sensorOnArrive: "Greet them.",
    sensorQuietHours: quiet,
  });
  return quiet;
}

/** The owner's board at ease, whatever the machine running the test says (two readings settle it); `press` throttles it. */
async function boardAtEase(
  handle: ServeHandle,
): Promise<{ readonly qos: ReturnType<typeof deviceQosOf>; readonly press: () => Promise<void> }> {
  const qos = deviceQosOf(handle.runtime);
  let reading = { availableRatio: 0.5, throttled: false };
  qos.readWith(async () => reading);
  await qos.check();
  await qos.check();
  return {
    qos,
    press: async () => {
      reading = { availableRatio: 0.5, throttled: true };
      await qos.check();
    },
  };
}

/** Watches with `sidecar`, and a look that answers the capture it asks for: each look's maximum edge. */
async function glances(handle: ServeHandle, sidecar: IpcClient): Promise<() => Promise<number>> {
  const asked: { readonly captureId: string; readonly maxEdge: number }[] = [];
  sidecar.onEvent(({ event }) => {
    if (event.kind === "camera.capture") asked.push({ captureId: event.captureId, maxEdge: event.maxEdge });
  });
  await sidecar.request("device", { action: "watch" }, "w");
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
  return async () => {
    const look = handle.runtime.tools.get("camera.look")?.handler({ input: {} } as never);
    const before = asked.length;
    await waitFor(() => asked.length === before + 1);
    const { captureId, maxEdge } = asked[before] ?? { captureId: "", maxEdge: 0 };
    await sidecar.request("device", { action: "frame", captureId, mediaType: "image/jpeg", data: jpeg }, `f-${captureId}`);
    await look;
    return maxEdge;
  };
}

function speaksThenWaits(first: string): ModelPort {
  const fixture = createFixtureModel({ turns: [{ text: first }] });
  return {
    ...fixture,
    stream: async (request, options): Promise<ModelOutcome> => await saysUntilAborted(request.attemptId, options, first),
  };
}

/** Answers its first call as a fixture does, then says `then` on each after until it is stopped. */
function answersOnceThenWaits(first: string, then: string): ModelPort {
  const fixture = createFixtureModel({ turns: [{ text: first }] });
  let calls = 0;
  return {
    ...fixture,
    stream: async (request, options): Promise<ModelOutcome> =>
      calls++ === 0 ? await fixture.stream(request, options) : await saysUntilAborted(request.attemptId, options, then),
  };
}

/** Says `text` and runs until the call is aborted, then answers as the aborted call that wrote it. */
async function saysUntilAborted(
  attemptId: string,
  options: { readonly signal: AbortSignal; readonly onEvent: (event: ModelEvent) => void },
  text: string,
): Promise<ModelOutcome> {
  options.onEvent({ type: "text.delta", attemptId, blockId: "block-1", text });
  await new Promise<void>((resolve) => {
    if (options.signal.aborted) resolve();
    else options.signal.addEventListener("abort", () => resolve(), { once: true });
  });
  return {
    status: "aborted",
    attemptId,
    text,
    toolCalls: [],
    usage: {},
    error: { code: "aborted", message: "Generation was aborted", retryable: false },
  };
}

/** A model that calls `tools` in turn (several at once where an entry lists them), each followed by `said` once its results are in. */
function callsInTurn(tools: readonly (string | readonly string[])[], said: string, input: unknown = { room: "hall" }): ModelPort {
  let calls = 0;
  return {
    ...createFixtureModel({ turns: [{ text: said }] }),
    stream: async (request, options): Promise<ModelOutcome> => {
      const tool = calls % 2 === 0 ? tools[calls / 2] : undefined;
      calls += 1;
      if (tool === undefined) {
        options.onEvent({ type: "text.delta", attemptId: request.attemptId, blockId: "block-1", text: said });
        return { status: "completed", attemptId: request.attemptId, text: said, toolCalls: [], usage: {} };
      }
      return {
        status: "completed",
        attemptId: request.attemptId,
        text: "",
        toolCalls: (typeof tool === "string" ? [tool] : tool).map((name, index) => ({
          id: `call-${calls}-${index}`,
          name,
          input,
        })),
        finishReason: "tool-calls",
        usage: {},
      };
    },
  };
}

/** A gated built-in, `voiceApprovable` or not: a lamp may be switched by a "yes", a door needs the button. */
function registerHouseTool(handle: ServeHandle, id: string, voiceApprovable: boolean): void {
  handle.runtime.tools.register({
    id,
    version: "1.0.0",
    description: `Switch the ${id}`,
    effect: "mutating",
    sink: "none",
    requiredPermissions: ["tools.invoke"],
    ...(voiceApprovable ? { voiceApprovable } : {}),
    inputSchema: z.object({ room: z.string() }),
    handler: async () => ({ done: true }),
  });
}

const approvalIn = (events: readonly ClientEvent[]) =>
  events.find((event): event is Extract<ClientEvent, { kind: "approval.required" }> => event.kind === "approval.required");

const utterance = (text: string, utteranceId: string) => ({ action: "utterance", text, utteranceId });
const chunksOf = (events: readonly { kind: string; text?: string }[]): string[] =>
  events.flatMap((event) => (event.kind === "speech.chunk" && event.text !== undefined ? [event.text] : []));

/**
 * A version 4 board with a screen and no motors, on a socket in `directory`: it answers hello and beats, keeps each
 * line the owner sent, says what it is told to, and can be unplugged.
 */
async function screenBoard(directory: string, name = "board.sock") {
  const path = socketEndpoint(directory, name);
  const lines: string[] = [];
  let board: Socket | undefined;
  let seq = 0;
  const say = (frame: Parameters<typeof encodeMotionFrame>[1], version: number) => {
    seq += 1;
    board?.write(`${encodeMotionFrame(seq, frame, version)}\n`);
  };
  const server = createServer((socket) => {
    board = socket;
    socket.setEncoding("utf8");
    socket.on("error", () => {});
    socket.on(
      "data",
      motionLineReader((line) => {
        lines.push(line);
        if (line.includes(" hello ")) say({ type: "hello", version: 4, display: SCREEN }, 1);
        const beat = /^4 \d+ beat \{"n":(\d+)\}/.exec(line);
        if (beat !== null) say({ type: "beat", n: Number(beat[1]) }, 4);
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  running.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { path, lines, say, unplug: () => board?.destroy() };
}

/** A simulated motion controller in `directory`, closed after the test; each line it says is kept in `said`. */
async function motionController(directory: string, msPer?: number, version?: number) {
  const said: string[] = [];
  const controller = await startSimulatedController({
    socketPath: socketEndpoint(directory, "motion.sock"),
    ...(msPer === undefined ? {} : { msPer }),
    ...(version === undefined ? {} : { version }),
    log: (line) => said.push(line),
  });
  running.push(() => controller.close());
  return { controller, said };
}

/** A device whose "Open the door" turn waits on the button, its first connection gone as a sidecar's that reconnects. */
async function doorAwaitingApproval() {
  const directory = directories.create();
  const handle = await startDevice(directory, callsInTurn(["house.door"], "Door open."), true, ["mutating"]);
  registerHouseTool(handle, "house.door", false);
  await setSettings(handle.runtime.store.asPort().repositories, { voiceCore: ["house.door"] });
  const first = await attachDevice(directory);
  const door = await requestWithSubscription(first, "device", utterance("Open the door", "d1"), "d1");
  await waitFor(() => approvalIn(door.events) !== undefined);
  door.off();
  await first.close();
  return { directory, handle, door };
}

/** The device endpoint alone, in `folder`, for the owner of `directory`: no owner behind it. */
const openEndpoint = (directory: string, folder: string) =>
  openDeviceEndpoint({
    directory: folder,
    dataDirectory: directory,
    ownership: { dataDirectory: directory, sessionId: "owner-session", released: false },
    sessionId: "owner-session",
    startedAt: "2026-12-02T00:00:00.000Z",
    onRequest: async () => ({ ok: true }),
  });

const mode = (path: string): string => (statSync(path).mode & 0o777).toString(8);

describe("the device endpoint", () => {
  it("is published beside the owner's own, group-readable on a board, and gone once the owner stops", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const folder = deviceDirectoryOf({ dataDirectory: directory });
    const { endpoint } = DeviceDiscoverySchema.parse(JSON.parse(readFileSync(join(folder, DEVICE_DISCOVERY_FILE), "utf8")));
    if (isPipeEndpoint(endpoint)) {
      // A Windows sidecar is the owner's own account: a pipe of its own name, and a folder and files private to it.
      expect(endpoint).not.toBe((await findLiveOwner(directory))?.endpoint);
      for (const path of [folder, join(folder, DEVICE_TOKEN_FILE), join(folder, DEVICE_DISCOVERY_FILE)])
        expect(privacyProblem(path, statSync(path)), path).toBeUndefined();
    } else {
      expect(mode(folder)).toBe("750");
      expect(mode(join(folder, DEVICE_SOCKET_FILE))).toBe("660");
      expect(mode(join(folder, DEVICE_TOKEN_FILE))).toBe("640");
      expect(mode(join(folder, DEVICE_DISCOVERY_FILE))).toBe("640");
    }
    // Its own cookie: not the owner's.
    expect(readFileSync(join(folder, DEVICE_TOKEN_FILE), "utf8")).not.toBe(readToken(directory));
    // The versions a sidecar may say hello in, newest and oldest.
    expect(DeviceDiscoverySchema.parse(JSON.parse(readFileSync(join(folder, DEVICE_DISCOVERY_FILE), "utf8")))).toMatchObject({
      protocolVersion: DEVICE_PROTOCOL_VERSION,
      minProtocolVersion: DEVICE_PROTOCOL_MIN_VERSION,
    });
    await handle.shutdown("test");
    await handle.stopped;
    for (const file of [DEVICE_SOCKET_FILE, DEVICE_TOKEN_FILE, DEVICE_DISCOVERY_FILE]) expect(existsSync(join(folder, file))).toBe(false);
  });

  it("is not opened by an owner without the device profile", async () => {
    const directory = directories.create();
    await startDevice(directory, undefined, false);
    expect(existsSync(deviceDirectoryOf({ dataDirectory: directory }))).toBe(false);
  });

  it("takes device and unsubscribe only: settings, approvals, other chats and runs are refused", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const device = await attachDevice(directory);
    expect([...device.features].sort()).toEqual(["device", "unsubscribe"]);
    const refused: [string, unknown][] = [
      ["workspace-settings", { action: "get", workspaceId: "default" }],
      ["approvals", { action: "list" }],
      ["approve", { taskId: "task-probe", workspaceId: "default", verdict: "approve" }],
      ["tasks", {}],
      ["subscribe", { taskId: "task-probe" }],
      ["run", { prompt: "hi", workspaceId: "default", principal: "operator", operationKey: "k", approval: "approve" }],
      ["reply", { workspaceId: "default", conversationId: "c", text: "hi", clientMessageId: "m" }],
      ["credentials", { action: "list" }],
      ["shutdown", { reason: "device" }],
      // The inspector feed is the owner's own socket's.
      ["inspect", { action: "watch" }],
    ];
    for (const [command, payload] of refused) {
      const answer = await device.request(command, payload, `refused-${command}`);
      expect({ command, ok: answer.ok, code: answer.error?.code }).toEqual({ command, ok: false, code: "NOT_AUTHORIZED" });
    }
    // Still serving: the refusals shut nothing down.
    expect(await findLiveOwner(directory)).toBeDefined();
  });

  it("takes the sidecar, a reconnect overlapping it and the device's screen, and refuses a fourth connection", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const held = [await attachDevice(directory), await attachDevice(directory), await attachDevice(directory)];
    for (const [index, client] of held.entries())
      expect((await client.request("device", { action: "settings" }, `s${String(index)}`)).ok).toBe(true);
    const fourth = await attachDevice(directory).then(
      async (client) => (await client.request("device", { action: "settings" }, "s4")).ok,
      () => false,
    );
    expect(fourth).toBe(false);
  });

  it("takes a sidecar in each version from the oldest to the newest, refuses a newer one, and stamps every event alike", async () => {
    const directory = directories.create();
    await startDevice(directory);
    expect(DEVICE_PROTOCOL_VERSION).toBeGreaterThan(DEVICE_PROTOCOL_MIN_VERSION);
    const stamped: number[] = [];
    for (const speaks of [DEVICE_PROTOCOL_MIN_VERSION, DEVICE_PROTOCOL_VERSION]) {
      const client = await attachDevice(directory, undefined, speaks);
      client.onEvent(({ event }) => stamped.push(event.protocolVersion));
      const watch = await client.request("device", { action: "watch" }, `w${String(speaks)}`);
      expect(watch.ok).toBe(true);
      expect((await client.request("device", { action: "settings" }, `s${String(speaks)}`)).ok).toBe(true);
    }
    await expect(attachDevice(directory, undefined, DEVICE_PROTOCOL_VERSION + 1)).rejects.toThrow();
    await waitFor(() => stamped.length >= 2);
    expect(new Set(stamped)).toEqual(new Set([CLIENT_PROTOCOL_VERSION]));
  });

  it("refuses the owner's cookie, and the owner's endpoint refuses the device's", async () => {
    const directory = directories.create();
    await startDevice(directory);
    await expect(attachDevice(directory, readToken(directory))).rejects.toThrow();
    const owner = await findLiveOwner(directory);
    if (owner === undefined) throw new Error("no owner");
    const deviceToken = readFileSync(join(deviceDirectoryOf({ dataDirectory: directory }), DEVICE_TOKEN_FILE), "utf8");
    await expect(createIpcClient({ ...owner, token: deviceToken, maxAttempts: 1 })).rejects.toThrow();
  });

  it("tells the device how to take turns, from the workspace's settings", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const device = await attachDevice(directory);
    expect((await device.request("device", { action: "settings" }, "s1")).result).toEqual({
      language: "en",
      followUpMs: 6_000,
      endpointMs: 600,
      questionEndpointMs: 360,
      phrases: {
        startingUp: "Starting up.",
        back: "I'm back.",
        confirmOnDevice: "Press the button on the device to confirm.",
        muted: "Microphone off.",
        unmuted: "I'm listening.",
        timerDone: "Your timer is done.",
        turnFailed: "Sorry, something went wrong.",
        modelUnavailable: "Sorry, I can't think right now.",
        didNotCatch: "Sorry, I didn't catch that.",
        stillWorking: "Still working on it.",
      },
      fillers: {
        en: expect.objectContaining({ lookingItUp: "Let me look that up.", oneMoment: "One moment." }),
        bg: expect.objectContaining({ oneMoment: "Един момент." }),
      },
      resumeWithinMs: 2_000,
      scheduler: { idleMs: 30_000, maxDeferMs: 21_600_000, waiting: 0, preempted: 0, forced: 0 },
      // No heartbeat is on and the workspace set none: ten at night to eight.
      sensors: { sources: [], quietHours: { start: "22:00", end: "08:00" } },
      // For the sidecar's own body, with no motion controller too.
      reflexes: { faceVoice: false, stopOnPickup: true, expressive: true },
      // The board's load, read and not forced (SER8 DEV-10).
      qos: { level: "normal" },
    });
    const repositories = handle.runtime.store.asPort().repositories;
    await setSettings(repositories, { voiceFollowUpMs: 0, voiceEndpointMs: 1_000, locale: "bg" });
    // Its phrases follow the workspace's language.
    expect((await device.request("device", { action: "settings" }, "s2")).result).toMatchObject({
      language: "bg",
      followUpMs: 0,
      endpointMs: 1_000,
      phrases: { confirmOnDevice: "Натиснете бутона на устройството, за да потвърдите.", timerDone: "Таймерът изтече." },
    });
    // `tavi device status` asks the same, with the device's own cookie.
    const status = capture();
    expect(await deviceCliCommand({ action: "status", dataDirectory: directory }, status.io)).toBe(EXIT.ok);
    expect(status.out()).toContain("owner: answers on the device endpoint");
    expect(status.out()).toContain("listens 0 ms after speaking");
    expect(status.out()).toContain("spoken turns: none logged yet");
    expect(status.out()).toContain("model scheduler: background calls wait 30 s after a chat; 0 waiting");
    expect(status.out()).toContain("board's load: normal");
  });

  it("answers a fast intent at once, and says it again on request after a turn", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const device = await attachDevice(directory);
    const time = await device.request("device", { action: "utterance", text: "Tavi, what time is it?", utteranceId: "u1" }, "u1");
    expect(time.ok).toBe(true);
    const intent = time.result as DeviceUtteranceResult;
    expect(intent).toMatchObject({ kind: "intent", intent: "time", effects: [] });
    expect(intent.kind === "intent" && intent.text.startsWith("It's ")).toBe(true);

    const stop = await device.request("device", { action: "utterance", text: "stop", utteranceId: "u2" }, "u2");
    expect(stop.result).toEqual({ kind: "intent", intent: "stop", text: "", lang: "en", effects: [{ kind: "interrupt" }] });

    // Nothing made of what was heard: said so, with no turn.
    const nothing = await device.request("device", { action: "utterance", text: "…?", utteranceId: "u3" }, "u3");
    expect(nothing.result).toEqual({ kind: "intent", intent: "didNotCatch", text: "Sorry, I didn't catch that.", lang: "en", effects: [] });
    // Nothing saved: no Home was made for it.
    expect(await handle.runtime.store.asPort().repositories.tasks.homeOf("default", "operator")).toBeUndefined();
  });

  it("answers “is anyone there?” from what the sensors say, with no model, and what the camera sees reaches the world", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const device = await attachDevice(directory);
    await device.request("device", { action: "sensor", kind: "presence.entered", data: { count: 1 }, eventId: "p1" }, "p1");
    const seen = await device.request(
      "device",
      { action: "sensor", kind: "visual.objects", data: { cup: 2, cupZone: "left" }, eventId: "v1" },
      "v1",
    );
    expect(seen.ok).toBe(true);
    const asked = await device.request("device", { action: "utterance", text: "is anybody there", utteranceId: "q1" }, "q1");
    expect(asked.result).toEqual({ kind: "intent", intent: "world.presence", text: "Someone is here.", lang: "en", effects: [] });
  });

  it("admits anything else as a turn in Home, spoken back in chunks with no raw text or tool events", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const device = await attachDevice(directory);
    const { response, events, off } = await requestWithSubscription(
      device,
      "device",
      { action: "utterance", text: "What is the weather like?", utteranceId: "w1" },
      "w1",
    );
    expect(response.ok).toBe(true);
    const turn = response.result as DeviceUtteranceResult;
    expect(turn).toMatchObject({ kind: "turn", created: true, replay: false });
    await waitFor(() => ended(events));
    off();
    const kinds = new Set(events.map((event) => event.kind));
    expect(kinds.has("text.delta")).toBe(false);
    expect([...kinds].some((kind) => kind.startsWith("tool."))).toBe(false);
    expect(events.filter((event) => event.kind === "speech.chunk").map((event) => event.text)).toEqual([
      "Sure.",
      "It is sunny today, about twenty-one degrees Celsius.",
    ]);
    expect(events.at(-1)?.kind).toBe("task.completed");
    // Its stages are logged for `tavi device status`: timings only.
    const stagesPath = join(deviceStateDirectoryOf({ dataDirectory: directory }), "stages.jsonl");
    // The turn's line, once it is whole: a line is appended, so the file may be read part-written.
    await waitFor(() => existsSync(stagesPath) && readFileSync(stagesPath, "utf8").endsWith("\n"));
    const stages = JSON.parse(readFileSync(stagesPath, "utf8").split("\n")[0] ?? "") as Record<string, unknown>;
    expect(Object.keys(stages).sort()).toEqual(["at", "doneMs", "end", "firstSpeechMs", "key"]);
    expect(stages["key"]).toBe("device:w1");
    expect(stages["end"]).toBe("task.completed");
    // The turn is Home's.
    const repositories = handle.runtime.store.asPort().repositories;
    const home = await repositories.tasks.homeOf("default", "operator");
    expect(turn.kind === "turn" && turn.taskId).toBe(home);

    // "Say that again" reads Home's last reply.
    await waitFor(async () => (await repositories.transcripts.page(home ?? "", { limit: 1 })).entries.length > 0);
    const again = await device.request("device", { action: "utterance", text: "say that again", utteranceId: "w2" }, "w2");
    expect(again.result).toMatchObject({ kind: "intent", intent: "repeat", text: "Sure. It is sunny today, about 21 °C." });
    // The intent turn is saved in Home, after the model's.
    const page = await repositories.transcripts.page(home ?? "", { limit: 5 });
    expect(page.entries.at(-1)?.turn).toMatchObject({ purpose: "intent", prompt: "say that again" });
  });

  it.skipIf(needsPosix(import.meta.url))("tells a model this user cannot read from one that is missing", async () => {
    // The sidecar's models folder is its account's, 0750: another user not in its group cannot look in.
    const models = join(directories.create(), "models");
    mkdirSync(models);
    writeFileSync(join(models, "asr.onnx"), "weights");
    const model = { name: "asr", url: "https://models.example/asr", sha256: "a".repeat(64), file: "asr.onnx" };
    chmodSync(models, 0o000);
    try {
      expect(await modelStateOf(models, model)).toBe("unreadable");
    } finally {
      chmodSync(models, 0o750);
    }
    expect(await modelStateOf(models, { ...model, file: "kws.onnx" })).toBe("missing");
    expect(await modelStateOf(models, model)).toBe("mismatch");
  });

  it.skipIf(needsPosix(import.meta.url))(
    "refuses a folder that is a link, open to others or writable by its group, and leaves no cookie after a failed start",
    async () => {
      const directory = directories.create();
      const open = (folder: string) => openEndpoint(directory, folder);
      for (const folderMode of [0o770, 0o755]) {
        const folder = join(directory, `folder-${folderMode.toString(8)}`);
        mkdirSync(folder);
        chmodSync(folder, folderMode);
        await expect(open(folder)).rejects.toThrow(/open to other users or writable by its group/);
      }
      const target = join(directory, "target");
      mkdirSync(target, { mode: 0o750 });
      symlinkSync(target, join(directory, "linked"));
      await expect(open(join(directory, "linked"))).rejects.toThrow(/not a folder/);
      // Something other than a socket where the socket goes: refused, and the fresh cookie is not left behind.
      const blocked = join(directory, "blocked");
      mkdirSync(blocked, { mode: 0o750 });
      writeFileSync(join(blocked, DEVICE_SOCKET_FILE), "not a socket");
      await expect(open(blocked)).rejects.toThrow(/not a socket/);
      expect(readdirSync(blocked)).toEqual([DEVICE_SOCKET_FILE]);
    },
  );

  it.runIf(process.platform === "win32")(
    "on Windows, refuses a folder others can reach or that is a link, and one whose owner still answers",
    async () => {
      const directory = directories.create();
      const shared = join(directory, "shared");
      mkdirSync(shared);
      // Everyone may read it.
      execFileSync("icacls", [shared, "/grant", "*S-1-1-0:(OI)(CI)R"]);
      await expect(openEndpoint(directory, shared)).rejects.toThrow(/open to other users/);
      expect(readdirSync(shared)).toEqual([]);

      const folder = join(directory, "device");
      const first = await openEndpoint(directory, folder);
      running.push(() => first.server.close());
      const linked = join(directory, "linked");
      symlinkSync(folder, linked, "junction");
      await expect(openEndpoint(directory, linked)).rejects.toThrow(/not a folder/);
      const token = readFileSync(join(folder, DEVICE_TOKEN_FILE), "utf8");
      await expect(openEndpoint(directory, folder)).rejects.toThrow(/another owner is serving a device there/);
      expect(readFileSync(join(folder, DEVICE_TOKEN_FILE), "utf8")).toBe(token);

      // Of two started at once, one has the folder and its files are a pair.
      const contested = join(directory, "contested");
      const both = await Promise.allSettled([openEndpoint(directory, contested), openEndpoint(directory, contested)]);
      const opened = both.flatMap((one) => (one.status === "fulfilled" ? [one.value] : []));
      expect(opened).toHaveLength(1);
      expect(DeviceDiscoverySchema.parse(JSON.parse(readFileSync(join(contested, DEVICE_DISCOVERY_FILE), "utf8"))).endpoint).toBe(
        opened[0]?.endpoint,
      );
      await opened[0]?.server.close();
      opened[0]?.clear();

      // What a crashed owner left is taken over, and an owner that stopped leaves the next one's alone.
      await first.server.close();
      first.clear();
      writeFileSync(join(folder, DEVICE_TOKEN_FILE), "a crashed owner's");
      const second = await openEndpoint(directory, folder);
      running.push(() => second.server.close());
      expect(second.endpoint).not.toBe(first.endpoint);
      first.clear();
      expect(readdirSync(folder).sort()).toEqual([DEVICE_DISCOVERY_FILE, DEVICE_TOKEN_FILE].sort());
      second.clear();
      expect(readdirSync(folder)).toEqual([]);
    },
  );

  it.runIf(process.platform === "win32")("on Windows, connections that say nothing keep no sidecar out, up to a limit", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const folder = deviceDirectoryOf({ dataDirectory: directory });
    const { endpoint } = DeviceDiscoverySchema.parse(JSON.parse(readFileSync(join(folder, DEVICE_DISCOVERY_FILE), "utf8")));
    // As a client's check of who owns the pipe does: opened, and nothing said.
    const open = new Set<Socket>();
    const silent = async (): Promise<void> => {
      const socket = connect(endpoint);
      running.push(() => socket.destroy());
      socket.on("error", () => {});
      socket.on("close", () => open.delete(socket));
      await new Promise((resolve) => socket.once("connect", resolve));
      open.add(socket);
      socket.resume();
    };
    for (let count = 0; count < 5; count += 1) await silent();
    const device = await attachDevice(directory);
    expect((await device.request("device", { action: "settings" }, "s1")).ok).toBe(true);
    // Many more are turned away, and the sidecar keeps its line.
    for (let count = 0; count < 10; count += 1) await silent();
    await waitFor(() => open.size <= 10);
    expect((await device.request("device", { action: "settings" }, "s2")).ok).toBe(true);
  });

  it("speaks each turn once on its own subscription, which ends with the turn, and answers a retry of an ended one with none", async () => {
    const directory = directories.create();
    await startDevice(directory, createFixtureModel({ turns: [{ text: "First answer." }, { text: "Second answer." }] }));
    const device = await attachDevice(directory);
    const first = await requestWithSubscription(device, "device", utterance("Tell me one thing", "t1"), "t1");
    await waitFor(() => ended(first.events));
    const second = await requestWithSubscription(device, "device", utterance("Tell me another", "t2"), "t2");
    await waitFor(() => ended(second.events));
    first.off();
    second.off();
    expect(chunksOf(first.events)).toEqual(["First answer."]);
    expect(chunksOf(second.events)).toEqual(["Second answer."]);
    // The first subscription ended with its turn: the second turn was not said on it.
    expect(first.events.filter((event) => event.kind === "run.started")).toHaveLength(1);
    // A retry of an utterance whose turn is over finds it, with nothing more to say.
    const retry = await device.request("device", utterance("Tell me one thing", "t1"), "t1-retry");
    expect(retry.ok).toBe(true);
    expect(retry.result).toEqual({
      kind: "turn",
      taskId: (second.response.result as { taskId: string }).taskId,
      created: false,
      replay: true,
    });
  });

  it("says the first turn into a Home an earlier owner made, which this owner never saw start", async () => {
    // Home's earlier turns ran under another owner process: this one remembers no attempt of Home, so the new turn's
    // claim publishes no boundary (`run.started`, `attempt.replaced`) for the device's speech to start on.
    const directory = directories.create();
    const first = await startDevice(directory, createFixtureModel({ turns: [{ text: "First answer." }] }));
    const before = await attachDevice(directory);
    const earlier = await requestWithSubscription(before, "device", utterance("Tell me one thing", "r1"), "r1");
    await waitFor(() => ended(earlier.events));
    earlier.off();
    await before.close();
    await first.shutdown("restart");

    const handle = await startDevice(directory, createFixtureModel({ turns: [{ text: "Second answer." }] }));
    const device = await attachDevice(directory);
    const turn = await requestWithSubscription(device, "device", utterance("Tell me another", "r2"), "r2");
    // Home's next turn, not a new Home.
    const homeId = (earlier.response.result as { taskId: string }).taskId;
    expect(turn.response.result).toMatchObject({ kind: "turn", taskId: homeId, replay: false });
    // The turn ran to its end in Home either way; what matters is that the device was told it.
    const repositories = handle.runtime.store.asPort().repositories;
    await waitFor(async () => (await repositories.transcripts.page(homeId, { limit: 5 })).entries.length === 2);
    await waitFor(() => ended(turn.events), 5_000);
    turn.off();
    expect(chunksOf(turn.events)).toEqual(["Second answer."]);
    expect(turn.events.at(-1)?.kind).toBe("task.completed");
  });

  it('follows a running turn on a retry, and stops it on "stop"', async () => {
    const directory = directories.create();
    await startDevice(directory, speaksThenWaits("Let me think about that. "));
    const device = await attachDevice(directory);
    const turn = await requestWithSubscription(device, "device", utterance("Think hard", "long"), "long");
    await waitFor(() => chunksOf(turn.events).length > 0);
    // The connection dropped and the sidecar sent it again: the same turn, followed from here.
    const retry = await requestWithSubscription(device, "device", utterance("Think hard", "long"), "long-retry");
    expect(retry.response.result).toMatchObject({ kind: "turn", created: false, replay: true, subscriptionId: expect.any(String) });
    const stop = await device.request("device", utterance("stop", "halt"), "halt");
    expect(stop.result).toEqual({ kind: "intent", intent: "stop", text: "", lang: "en", effects: [{ kind: "interrupt" }] });
    await waitFor(() => ended(turn.events) && ended(retry.events));
    turn.off();
    retry.off();
    expect(turn.events.at(-1)?.kind).toBe("task.stopped");
    expect(retry.events.at(-1)?.kind).toBe("task.stopped");
  });

  it("stops the running turn on barge-in, not on a backchannel, and keeps what it said so far", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, speaksThenWaits("Let me think about that. "));
    const device = await attachDevice(directory);
    const turn = await requestWithSubscription(device, "device", utterance("Think hard", "slow"), "slow");
    await waitFor(() => chunksOf(turn.events).length > 0);
    const listening = await device.request("device", { action: "interrupt", speechMs: 2_000, transcript: "mm-hm" }, "i1");
    expect(listening.result).toEqual({ interrupted: false, reason: "backchannel" });
    const before = turn.events.length;
    const interrupt = await device.request("device", { action: "interrupt", speechMs: 900 }, "i2");
    expect(interrupt.result).toEqual({ interrupted: true });
    await waitFor(() => ended(turn.events));
    turn.off();
    // The turn ends at once: nothing but its stop follows the interrupt.
    expect(turn.events.slice(before).map((event) => event.kind)).toEqual(["task.stopped"]);
    // What it had said is kept in Home, the turn marked stopped.
    const repositories = handle.runtime.store.asPort().repositories;
    const home = (turn.response.result as { taskId: string }).taskId;
    await waitFor(async () => (await repositories.transcripts.page(home, { limit: 1 })).entries.length > 0);
    const saved = (await repositories.transcripts.page(home, { limit: 1 })).entries.at(-1)?.turn;
    expect(saved?.outcome.status).toBe("stopped");
    expect(saved?.items).toContainEqual({ kind: "text", text: "Let me think about that. " });
    // Nothing is running now.
    expect((await device.request("device", { action: "interrupt", speechMs: 900 }, "i3")).result).toEqual({
      interrupted: false,
      reason: "idle",
    });
  });

  it("hears and answers in the utterance's language, and says a reply in the language it is written in", async () => {
    const directory = directories.create();
    await startDevice(directory, createFixtureModel({ turns: [{ text: "Утре ще е 21 °C. Have fun!" }] }));
    const device = await attachDevice(directory);
    // An English workspace, a Bulgarian question: the intent is matched and answered in Bulgarian.
    const time = await device.request("device", { ...utterance("колко е часът", "l1"), lang: "bg" }, "l1");
    expect(time.result).toMatchObject({ kind: "intent", intent: "time" });
    expect((time.result as { text: string }).text.startsWith("Часът е")).toBe(true);
    expect(time.result).toMatchObject({ lang: "bg" });
    // Heard as Bulgarian but said in English: the workspace's language matches it, and answers in English.
    const english = await device.request("device", { ...utterance("what time is it", "l0"), lang: "bg" }, "l0");
    expect(english.result).toMatchObject({ kind: "intent", intent: "time", lang: "en" });
    // A backchannel in the workspace's language, though heard as Bulgarian.
    expect((await device.request("device", { action: "interrupt", speechMs: 900, transcript: "yeah", lang: "bg" }, "l4")).result).toEqual({
      interrupted: false,
      reason: "backchannel",
    });
    // A backchannel in the language it was heard in.
    expect((await device.request("device", { action: "interrupt", speechMs: 900, transcript: "аха", lang: "bg" }, "l2")).result).toEqual({
      interrupted: false,
      reason: "backchannel",
    });
    const turn = await requestWithSubscription(device, "device", { ...utterance("Какво е времето утре?", "l3"), lang: "bg" }, "l3");
    await waitFor(() => ended(turn.events));
    turn.off();
    const chunks = turn.events.flatMap((event) => (event.kind === "speech.chunk" ? [[event.lang, event.text]] : []));
    expect(chunks).toEqual([
      ["bg", "Утре ще е двадесет и един градус по Целзий."],
      ["en", "Have fun!"],
    ]);
  });

  it("answers a partial transcript's backchannel at once, and reads ahead on a stable one only when the workspace allows it", async () => {
    const directory = directories.create();
    const model = createFixtureModel({ turns: [{ text: SUNNY }] });
    const calls: { readonly site: string | undefined; readonly messages: readonly { readonly role: string; readonly text: string }[] }[] =
      [];
    const recording: ModelPort = {
      ...model,
      stream: (request, options) => {
        calls.push({ site: options.site, messages: request.messages.map(({ role, text }) => ({ role, text })) });
        return model.stream(request, options);
      },
    };
    const handle = await startDevice(directory, recording);
    const device = await attachDevice(directory);
    const partial = (text: string, stable: boolean, utteranceId = "p1") => ({ action: "partial", utteranceId, text, stable });
    // A backchannel says so before the interruption asks, in the language heard or the workspace's.
    expect((await device.request("device", partial("mm-hm", false), "b1")).result).toEqual({ backchannel: true, prefilling: false });
    expect((await device.request("device", { ...partial("аха", true), lang: "bg" }, "b2")).result).toEqual({
      backchannel: true,
      prefilling: false,
    });
    // Nothing to read ahead of before a spoken reply, nor while the workspace keeps it off (the default).
    const repositories = handle.runtime.store.asPort().repositories;
    await setSettings(repositories, { voiceSpeculativePrefill: true });
    expect((await device.request("device", partial("Tell me the weather", true, "p0"), "n1")).result).toEqual({
      backchannel: false,
      prefilling: false,
    });
    await setSettings(repositories, { voiceSpeculativePrefill: false });
    const turn = await requestWithSubscription(device, "device", utterance("What is the weather like?", "w1"), "w1");
    await waitFor(() => ended(turn.events));
    turn.off();
    const repeated = partial("And what about tomorrow", true, "p2");
    expect((await device.request("device", repeated, "r1")).result).toEqual({ backchannel: false, prefilling: false });
    await setSettings(repositories, { voiceSpeculativePrefill: true });
    // Words still changing, and a fast intent, never reach the model.
    expect((await device.request("device", partial("And what about tomorrow", false, "p2"), "r2")).result).toEqual({
      backchannel: false,
      prefilling: false,
    });
    expect((await device.request("device", partial("what time is it", true, "p3"), "r3")).result).toEqual({
      backchannel: false,
      prefilling: false,
    });
    // A stable one: the last reply's call, the reply, and the words so far.
    const before = calls.length;
    expect((await device.request("device", repeated, "r4")).result).toEqual({ backchannel: false, prefilling: true });
    await waitFor(() => calls.length === before + 1);
    const prefill = calls.at(-1);
    expect(prefill?.site).toBe("prefill");
    expect(prefill?.messages.slice(-3)).toEqual([
      { role: "user", text: expect.stringContaining("What is the weather like?") },
      { role: "assistant", text: SUNNY },
      { role: "user", text: "And what about tomorrow" },
    ]);
  });

  it("logs the device's own timings beside the owner's, fast intents too, and tavi device status sums them up", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const device = await attachDevice(directory);
    await device.request("device", utterance("what time is it", "t1"), "t1");
    const turn = await requestWithSubscription(device, "device", utterance("What is the weather like?", "t2"), "t2");
    await waitFor(() => ended(turn.events));
    turn.off();
    for (const [utteranceId, firstAudioMs] of [
      ["t1", 250],
      ["t2", 1_400],
    ] as const) {
      const timing = await device.request(
        "device",
        { action: "timing", utteranceId, endpointMs: 600, sttMs: 90, firstAudioMs },
        `m-${utteranceId}`,
      );
      expect(timing.result).toEqual({ recorded: true });
    }
    await device.request("device", { action: "timing", utteranceId: "t2", flushMs: 120 }, "m-flush");
    // One that measured nothing writes no line.
    expect((await device.request("device", { action: "timing", utteranceId: "t3" }, "m-empty")).result).toEqual({ recorded: true });
    const status = capture();
    await waitFor(async () => {
      expect(await deviceCliCommand({ action: "status", dataDirectory: directory }, status.io)).toBe(EXIT.ok);
      return (
        status.out().includes("end of speech to first audio (device): p50 250 ms, p95 1400 ms") &&
        status.out().includes("silent after being talked over (device): p50 120 ms, p95 120 ms")
      );
    });
    expect(status.out()).toContain("spoken turns (the last 2):");
    expect(status.out()).toContain("transcript after end of speech (device): p50 90 ms, p95 90 ms");
    expect(status.out()).toContain("silence that ended the utterance (device): p50 600 ms, p95 600 ms");
    expect(status.out()).toContain("silent after being talked over (device): p50 120 ms, p95 120 ms");
    // The fast intent's few milliseconds stay out of a turn's end.
    const lines = readFileSync(join(deviceStateDirectoryOf({ dataDirectory: directory }), "stages.jsonl"), "utf8")
      .trim()
      .split("\n");
    const turnLine = lines.find((line) => line.includes('"device:t2"') && line.includes("doneMs")) ?? "{}";
    const turnEnd = (JSON.parse(turnLine) as { doneMs: number }).doneMs;
    expect(status.out()).toContain(`to the end: p50 ${String(turnEnd)} ms, p95 ${String(turnEnd)} ms`);
    expect(lines.some((line) => line.includes('"device:t3"'))).toBe(false);
  });

  it("says a filler while a tool runs long, before the reply, and times it apart", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, callsInTurn(["house.weather"], "It is sunny."));
    handle.runtime.tools.register({
      id: "house.weather",
      version: "1.0.0",
      description: "The weather outside",
      effect: "read-only",
      sink: "none",
      requiredPermissions: ["tools.invoke"],
      inputSchema: z.object({ room: z.string() }),
      handler: async () => {
        await delay(1_200);
        return { sky: "clear" };
      },
    });
    await setSettings(handle.runtime.store.asPort().repositories, { voiceCore: ["house.weather"] });
    const device = await attachDevice(directory);
    const turn = await requestWithSubscription(device, "device", utterance("Is it nice out?", "f1"), "f1");
    await waitFor(() => ended(turn.events));
    turn.off();
    const chunks = turn.events.filter((event) => event.kind === "speech.chunk");
    expect(chunks.map((event) => (event.kind === "speech.chunk" ? [event.text, event.filler, event.chunkIndex] : []))).toEqual([
      ["One moment.", "oneMoment", 0],
      ["It is sunny.", undefined, 0],
    ]);
    const stagesPath = join(deviceStateDirectoryOf({ dataDirectory: directory }), "stages.jsonl");
    // The turn's line, once it is whole: a line is appended, so the file may be read part-written.
    await waitFor(() => existsSync(stagesPath) && readFileSync(stagesPath, "utf8").endsWith("\n"));
    const stages = JSON.parse(readFileSync(stagesPath, "utf8").split("\n")[0] ?? "") as Record<string, number>;
    expect(stages["firstFillerMs"]).toBeLessThan(stages["firstSpeechMs"] ?? 0);
  });

  it("says the filler a built-in tool declares, rather than the generic one", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, callsInTurn(["house.lookup"], "Found it."));
    handle.runtime.tools.register({
      id: "house.lookup",
      version: "1.0.0",
      description: "Looks a thing up",
      effect: "read-only",
      sink: "none",
      requiredPermissions: ["tools.invoke"],
      voiceFiller: "lookingItUp",
      inputSchema: z.object({ room: z.string() }),
      handler: async () => {
        await delay(1_200);
        return { found: true };
      },
    });
    await setSettings(handle.runtime.store.asPort().repositories, { voiceCore: ["house.lookup"] });
    const device = await attachDevice(directory);
    const turn = await requestWithSubscription(device, "device", utterance("Look it up", "f2"), "f2");
    await waitFor(() => ended(turn.events));
    turn.off();
    const fillers = turn.events.flatMap((event) =>
      event.kind === "speech.chunk" && event.filler !== undefined ? [[event.text, event.filler]] : [],
    );
    expect(fillers).toEqual([["Let me look that up.", "lookingItUp"]]);
  });

  it("cuts a spoken reply's first chunk at a short clause once the workspace turns voice.shortFirstChunk on", async () => {
    const directory = directories.create();
    const reply = "Sure thing, the weather today is sunny, with a light breeze in the afternoon and clear skies tonight.";
    const handle = await startDevice(directory, createFixtureModel({ turns: [{ text: reply }, { text: reply }] }));
    const device = await attachDevice(directory);
    const chunksOf = async (utteranceId: string): Promise<string[]> => {
      const turn = await requestWithSubscription(device, "device", utterance("How is the weather?", utteranceId), utteranceId);
      await waitFor(() => ended(turn.events));
      turn.off();
      return turn.events.flatMap((event) => (event.kind === "speech.chunk" ? [event.text] : []));
    };
    expect(await chunksOf("s1")).toEqual([reply]);
    await setSettings(handle.runtime.store.asPort().repositories, { voiceShortFirstChunk: true });
    expect(await chunksOf("s2")).toEqual([
      "Sure thing, the weather today is sunny,",
      "with a light breeze in the afternoon and clear skies tonight.",
    ]);
  });

  it("takes a spoken reply's mood tag off its speech and shows its mood once the workspace turns voice.moodTag on", async () => {
    const directory = directories.create();
    const reply = "[sad] I'm so sorry to hear that. Take all the time you need.";
    const handle = await startDevice(directory, createFixtureModel({ turns: [{ text: reply }, { text: reply }] }));
    const device = await attachDevice(directory);
    const moods: string[] = [];
    embodimentOf(handle.runtime).attach((output) => {
      if (output.kind === "cue") moods.push(output.cue.affect.expression);
    });
    const chunksOf = async (utteranceId: string): Promise<string[]> => {
      const turn = await requestWithSubscription(device, "device", utterance("My dog died this morning.", utteranceId), utteranceId);
      await waitFor(() => ended(turn.events));
      turn.off();
      return turn.events.flatMap((event) => (event.kind === "speech.chunk" ? [event.text] : []));
    };
    // Off, the reply is said as the model wrote it, and nothing it says moves the face.
    expect((await chunksOf("m1")).join(" ")).toContain("[sad]");
    expect(moods).not.toContain("sad");
    await setSettings(handle.runtime.store.asPort().repositories, { voiceMoodTag: true });
    expect(await chunksOf("m2")).toEqual(["I'm so sorry to hear that.", "Take all the time you need."]);
    expect(moods).toContain("sad");
  });

  it("reads nothing ahead while Home's turn is running", async () => {
    const directory = directories.create();
    const waits = speaksThenWaits("Let me think about that. ");
    let calls = 0;
    const model: ModelPort = {
      ...waits,
      stream: async (request, options): Promise<ModelOutcome> => {
        calls += 1;
        if (calls > 1) return await waits.stream(request, options);
        options.onEvent({ type: "text.delta", attemptId: request.attemptId, blockId: "block-1", text: SUNNY });
        return { status: "completed", attemptId: request.attemptId, text: SUNNY, toolCalls: [], usage: {} };
      },
    };
    const handle = await startDevice(directory, model);
    await setSettings(handle.runtime.store.asPort().repositories, { voiceSpeculativePrefill: true });
    const device = await attachDevice(directory);
    const first = await requestWithSubscription(device, "device", utterance("What is the weather like?", "w1"), "w1");
    await waitFor(() => ended(first.events));
    first.off();
    const second = await requestWithSubscription(device, "device", utterance("And what should I wear?", "w2"), "w2");
    await waitFor(() => chunksOf(second.events).length > 0);
    const partial = { action: "partial", utteranceId: "p1", text: "Actually never mind", stable: true };
    expect((await device.request("device", partial, "r1")).result).toEqual({ backchannel: false, prefilling: false });
    expect(calls).toBe(2);
    second.off();
  });

  it("times each chunk from when it began to sound: as the device says, else estimated from when it was sent", async () => {
    const directory = directories.create();
    const handle = await startDevice(
      directory,
      createFixtureModel({ turns: [{ text: SUNNY }, { text: "Rain later, take an umbrella." }, { text: "Fine." }] }),
    );
    const tracks: SpeechTrack[] = [];
    embodimentOf(handle.runtime).attach((output) => {
      if (output.kind === "speech") tracks.push(output.track);
    });
    const device = await attachDevice(directory);
    const turn = await requestWithSubscription(device, "device", utterance("What is the weather like?", "t1"), "t1");
    await waitFor(() => ended(turn.events));
    turn.off();
    const home = (turn.response.result as { taskId: string }).taskId;
    const clock = playbackOf(handle.runtime);
    // Sent, and not said to have started: estimated a little after it was sent.
    expect(clock.startOf(home, 0)).toMatchObject({ reported: false });
    const chunks = turn.events.flatMap((event) => (event.kind === "speech.chunk" ? [event] : []));
    expect(clock.textOf(home, 0)).toBe(chunks[0]?.text);
    // Each chunk's derived track went to the bodies as it was sent, timed to sound a little later.
    expect(tracks.map((track) => track.chunkId)).toEqual([speechChunkId(home, 0), speechChunkId(home, 1)]);
    expect(tracks.every((track) => track.ageMs < 0 && track.levels.length > 0)).toBe(true);
    const started = { action: "spoken", taskId: home, chunkIndex: 1, chars: 0, done: false, started: true };
    expect((await device.request("device", started, "s1")).result).toEqual({ recorded: true });
    expect(clock.startOf(home, 1)).toMatchObject({ reported: true });
    // Said to have started: the track again, sounding from now.
    expect(tracks.at(-1)?.chunkId).toBe(speechChunkId(home, 1));
    expect(tracks.at(-1)?.ageMs).toBeGreaterThanOrEqual(0);
    expect(tracks.at(-1)?.ageMs).toBeLessThan(50);
    // Measured by the device, with its start: one frame, the measured levels in place of the derived.
    const before = tracks.length;
    const measured = { ...started, chunkIndex: 0, track: { frameMs: 40, levels: "1357531" } };
    expect((await device.request("device", measured, "s3")).result).toEqual({ recorded: true });
    expect(tracks.slice(before)).toEqual([{ chunkId: speechChunkId(home, 0), frameMs: 40, levels: "1357531", ageMs: expect.any(Number) }]);
    expect(tracks.at(-1)?.ageMs).toBeLessThan(50);
    expect(clock.measuredOf(home, 0)).toEqual({ frameMs: 40, levels: "1357531" });
    // Measured alone, with no start said: sent at once, timed from the start the clock holds.
    const alone = { action: "spoken", taskId: home, chunkIndex: 1, chars: 0, done: false, track: { frameMs: 50, levels: "2468" } };
    expect((await device.request("device", alone, "s4")).result).toEqual({ recorded: true });
    expect(tracks.at(-1)).toMatchObject({ chunkId: speechChunkId(home, 1), frameMs: 50, levels: "2468" });
    // A chunk still queued as the turn's stream ended is no new reply: the agent stays idle.
    expect(embodimentOf(handle.runtime).state.lifecycle).toBe("idle");
    // Nor is a chunk of a turn not being said: not recorded, and not timed.
    const stale = { ...started, taskId: "elsewhere" };
    expect((await device.request("device", stale, "s2")).result).toEqual({ recorded: false });
    expect(clock.startOf("elsewhere", 1)).toBeUndefined();
    // The next turn in Home numbers its chunks from 0 again: timed and tracked from its own words, not the last reply's.
    const next = await requestWithSubscription(device, "device", utterance("And tomorrow?", "t2"), "t2");
    await waitFor(() => ended(next.events));
    next.off();
    expect(clock.textOf(home, 0)).toBe("Rain later, take an umbrella.");
    expect(clock.startOf(home, 0)).toMatchObject({ reported: false });
    expect(clock.measuredOf(home, 0)).toBeUndefined();
    // Its chunks are this turn's on the wire: a late track of the last reply's chunk 0 is not taken for this one's (SER8 DEV-4).
    expect(tracks.at(-1)?.chunkId).toBe(speechChunkId(home, 0, 1));
    expect(speechChunkId(home, 0, 1)).not.toBe(speechChunkId(home, 0));
    // This device says when its words sound: the turn's end waits for its last chunk to be said, and the face speaks on.
    const lastOf = (events: readonly ClientEvent[]) =>
      events.flatMap((event) => (event.kind === "speech.chunk" && event.filler === undefined ? [event.chunkIndex] : [])).at(-1) ?? 0;
    expect(embodimentOf(handle.runtime).state.lifecycle).toBe("speaking");
    // Asked again before it was said: the held end comes first, then the new turn, which it never overwrites.
    const lifecycles: string[] = [];
    embodimentOf(handle.runtime).attach((output) => {
      if (output.kind === "cue") lifecycles.push(output.cue.lifecycle);
    });
    const third = await requestWithSubscription(device, "device", utterance("Thanks", "t3"), "t3");
    await waitFor(() => ended(third.events));
    third.off();
    // As it attaches, the body is told where it stands: still speaking the last reply.
    expect(lifecycles.slice(0, 3)).toEqual(["speaking", "idle", "thinking"]);
    expect(lifecycles.at(-1)).toBe("speaking");
    await device.request("device", { action: "spoken", taskId: home, chunkIndex: lastOf(third.events), done: true }, "s5");
    expect(embodimentOf(handle.runtime).state.lifecycle).toBe("idle");
  });

  it("keeps in the reply's context only what the person heard before talking over it, and repeats only that", async () => {
    const directory = directories.create();
    const model = createFixtureModel({ turns: [{ text: SUNNY }, { text: "Fine." }] });
    const handle = await startDevice(directory, model);
    const device = await attachDevice(directory);
    const turn = await requestWithSubscription(device, "device", utterance("What is the weather like?", "h1"), "h1");
    await waitFor(() => ended(turn.events));
    turn.off();
    const chunks = turn.events.flatMap((event) => (event.kind === "speech.chunk" ? [event] : []));
    expect(chunks.map((chunk) => chunk.chunkIndex)).toEqual([0, 1]);
    const home = (turn.response.result as { taskId: string }).taskId;
    const repositories = handle.runtime.store.asPort().repositories;
    await waitFor(async () => (await repositories.transcripts.page(home, { limit: 1 })).entries.length > 0);
    // The device said "Sure." and had begun the next sentence when the person spoke over it.
    expect((await device.request("device", { action: "spoken", taskId: home, chunkIndex: 0, done: true }, "p1")).result).toEqual({
      recorded: true,
    });
    expect((await device.request("device", { action: "spoken", taskId: "elsewhere", chunkIndex: 0, done: true }, "p2")).result).toEqual({
      recorded: false,
    });
    const interrupt = await device.request(
      "device",
      { action: "interrupt", speechMs: 900, heard: { taskId: home, chunkIndex: 1, chars: 6 } },
      "p3",
    );
    expect(interrupt.result).toEqual({ interrupted: false, reason: "idle" });
    // The history keeps the whole reply, marked where it was cut, and "repeat" says only what was heard.
    const saved = (await repositories.transcripts.page(home, { limit: 1 })).entries.at(-1)?.turn;
    expect(saved?.items).toContainEqual({ kind: "text", text: SUNNY });
    expect(saved?.heard?.chars).toBe("Sure. It".length);
    const again = await device.request("device", utterance("say that again", "h2"), "h2");
    expect(again.result).toMatchObject({ kind: "intent", intent: "repeat", text: "Sure. It" });
    // The next turn's model reads the reply as it was heard.
    const next = await requestWithSubscription(device, "device", utterance("And tomorrow?", "h3"), "h3");
    await waitFor(() => ended(next.events));
    next.off();
    const assistant = model.calls
      .at(-1)
      ?.messages.filter((message) => message.role === "assistant")
      .map((message) => message.text);
    expect(assistant).toEqual(["Sure. It…"]);
  });

  it("cuts a reply still being written where the person talked over it, in the history and in the next turn's context", async () => {
    const directory = directories.create();
    const first = "Sure. It is sunny today. ";
    const read: string[][] = [];
    const fixture = createFixtureModel({ turns: [{ text: "Fine." }] });
    const model: ModelPort = {
      ...fixture,
      stream: async (request, options): Promise<ModelOutcome> => {
        read.push(request.messages.filter((message) => message.role === "assistant").map((message) => message.text));
        if (read.length > 1) {
          options.onEvent({ type: "text.delta", attemptId: request.attemptId, blockId: "block-1", text: "Fine." });
          return { status: "completed", attemptId: request.attemptId, text: "Fine.", toolCalls: [], usage: {} };
        }
        // Says two sentences, then goes on writing until the turn is stopped.
        return await saysUntilAborted(request.attemptId, options, first);
      },
    };
    const handle = await startDevice(directory, model);
    const device = await attachDevice(directory);
    const turn = await requestWithSubscription(device, "device", utterance("What is the weather like?", "r1"), "r1");
    await waitFor(() => turn.events.filter((event) => event.kind === "speech.chunk").length === 2);
    const home = (turn.response.result as { taskId: string }).taskId;
    const interrupt = await device.request(
      "device",
      { action: "interrupt", speechMs: 900, transcript: "Wait", heard: { taskId: home, chunkIndex: 1, chars: 6 } },
      "r2",
    );
    expect(interrupt.result).toEqual({ interrupted: true });
    await waitFor(() => ended(turn.events));
    turn.off();
    const repositories = handle.runtime.store.asPort().repositories;
    await waitFor(async () => (await repositories.transcripts.page(home, { limit: 1 })).entries.at(-1)?.turn.heard !== undefined);
    expect((await repositories.transcripts.page(home, { limit: 1 })).entries.at(-1)?.turn.heard?.chars).toBe("Sure. It is".length);
    const next = await requestWithSubscription(device, "device", utterance("And tomorrow?", "r3"), "r3");
    await waitFor(() => ended(next.events));
    next.off();
    expect(read.at(-1)).toEqual(["Sure. It is…"]);
  });

  it("approves by voice only what is voiceApprovable, and by the button exactly the request it lit up for", async () => {
    const directory = directories.create();
    const handle = await startDevice(
      directory,
      callsInTurn(["house.door", "house.lamp", "house.door", ["house.lamp", "house.door"]], "Done."),
      true,
      ["mutating"],
    );
    registerHouseTool(handle, "house.door", false);
    registerHouseTool(handle, "house.lamp", true);
    const device = await attachDevice(directory);
    const repositories = handle.runtime.store.asPort().repositories;
    // A spoken chat is offered its voice tools only.
    await setSettings(repositories, { voiceCore: ["house.door", "house.lamp"] });
    const decide = async (approvalId: string, approved: boolean, by: DeviceDecider, id: string) =>
      await device.request("device", { action: "decide", approvalId, approved, by }, id);

    const door = await requestWithSubscription(device, "device", utterance("Open the door", "d1"), "d1");
    await waitFor(() => approvalIn(door.events) !== undefined);
    const asked = approvalIn(door.events);
    // What to say and which request the button answers; not the call's input, and no "yes" for a door.
    expect(asked).toMatchObject({ toolName: "house.door", input: null });
    expect(asked?.voiceApprovable).toBeUndefined();
    const approvalId = asked?.approvalId ?? "";
    const pending = async (): Promise<ApprovalRecord | undefined> => await repositories.approvals.get(approvalId);

    const spoken = await decide(approvalId, true, "voice", "v1");
    expect(spoken.error?.code).toBe("NOT_AUTHORIZED");
    // Another request than the one it lit up for: not Home's pending one, so nothing is decided.
    const other = await decide(`${approvalId}x`, true, "button", "b0");
    expect(other.error?.code).toBe("NOT_PENDING");
    expect((await pending())?.state).toBe("pending");

    const pressed = await decide(approvalId, true, "button", "b1");
    expect(pressed.ok, JSON.stringify(pressed.error)).toBe(true);
    expect(pressed.result).toEqual({ decided: true, approved: true });
    await waitFor(() => ended(door.events));
    door.off();
    expect(chunksOf(door.events)).toEqual(["Done."]);
    expect(await pending()).toMatchObject({ state: "granted", decidedBy: "device:button" });
    // Pressed again, once decided: nothing is waiting.
    expect((await decide(approvalId, true, "button", "b2")).error?.code).toBe("NOT_PENDING");

    const lamp = await requestWithSubscription(device, "device", utterance("Turn on the lamp", "l1"), "l1");
    await waitFor(() => approvalIn(lamp.events) !== undefined);
    const lampAsked = approvalIn(lamp.events);
    expect(lampAsked).toMatchObject({ toolName: "house.lamp", voiceApprovable: true });
    const yes = await decide(lampAsked?.approvalId ?? "", true, "voice", "v2");
    expect(yes.ok, JSON.stringify(yes.error)).toBe(true);
    await waitFor(() => ended(lamp.events));
    lamp.off();
    expect(await repositories.approvals.get(lampAsked?.approvalId ?? "")).toMatchObject({ state: "granted", decidedBy: "device:voice" });

    // A spoken "no" always counts, the door's too.
    const again = await requestWithSubscription(device, "device", utterance("Open the door again", "d2"), "d2");
    await waitFor(() => approvalIn(again.events) !== undefined);
    const doorAgain = approvalIn(again.events)?.approvalId ?? "";
    const no = await decide(doorAgain, false, "voice", "v3");
    expect(no.result).toEqual({ decided: true, approved: false });
    await waitFor(() => ended(again.events));
    again.off();
    expect(await repositories.approvals.get(doorAgain)).toMatchObject({ state: "denied", decidedBy: "device:voice" });

    // A round of two calls is decided on the web UI, where each is shown.
    const both = await requestWithSubscription(device, "device", utterance("Lamp and door", "b1"), "b1");
    await waitFor(() => both.events.filter((event) => event.kind === "approval.required").length === 2);
    both.off();
    const pair = both.events.filter((event) => event.kind === "approval.required");
    const first = pair[0]?.kind === "approval.required" ? pair[0].approvalId : "";
    expect((await decide(first, true, "button", "b3")).error?.code).toBe("INVALID_INPUT");
    expect((await repositories.approvals.get(first))?.state).toBe("pending");
  });

  it("approves by a touch on the device's own screen what voice may not, recorded as a touch", async () => {
    const { directory, handle, door } = await doorAwaitingApproval();
    const approvalId = approvalIn(door.events)?.approvalId ?? "";
    expect(approvalIn(door.events)?.voiceApprovable).toBeUndefined();
    const device = await attachDevice(directory);
    const touched = await device.request("device", { action: "decide", approvalId, approved: true, by: "touch" }, "t1");
    expect(touched.ok, JSON.stringify(touched.error)).toBe(true);
    expect(await handle.runtime.store.asPort().repositories.approvals.get(approvalId)).toMatchObject({ decidedBy: "device:touch" });
  });

  it("asks again on a retry while the turn waits on an approval, and says the reply once it is pressed", async () => {
    const { directory, door } = await doorAwaitingApproval();
    const approvalId = approvalIn(door.events)?.approvalId ?? "";
    // The sidecar reconnected and sent the utterance again: it is asked the same request, on this connection.
    const device = await attachDevice(directory);
    const retry = await requestWithSubscription(device, "device", utterance("Open the door", "d1"), "d1-retry");
    expect(retry.response.result).toMatchObject({ kind: "turn", created: false, replay: true, subscriptionId: expect.any(String) });
    await waitFor(() => approvalIn(retry.events) !== undefined);
    expect(approvalIn(retry.events)).toMatchObject({ approvalId, toolName: "house.door", input: null });
    // Nothing said before the request: the earlier events are not said again.
    expect(chunksOf(retry.events)).toEqual([]);
    const pressed = await device.request("device", { action: "decide", approvalId, approved: true, by: "button" }, "b1");
    expect(pressed.ok, JSON.stringify(pressed.error)).toBe(true);
    await waitFor(() => ended(retry.events));
    retry.off();
    expect(chunksOf(retry.events)).toEqual(["Door open."]);
  });

  it("answers a retry with no subscription when Home's events no longer hold the request it waits on", async () => {
    const { directory, handle, door } = await doorAwaitingApproval();
    // What Home's ring held is let go: the request can no longer be replayed to the device.
    handle.runtime.runEventBus.dropRetained((door.response.result as { taskId: string }).taskId);
    const device = await attachDevice(directory);
    const retry = await device.request("device", utterance("Open the door", "d1"), "d1-retry");
    expect(retry.result).toEqual({
      kind: "turn",
      taskId: (door.response.result as { taskId: string }).taskId,
      created: false,
      replay: true,
    });
  });

  it("speaks under the voice preset unless the workspace has a base of its own", async () => {
    const directory = directories.create();
    const systems: string[] = [];
    const fixture = createFixtureModel({ turns: [{ text: "One." }, { text: "Two." }] });
    const handle = await startDevice(directory, {
      ...fixture,
      stream: async (request, options) => {
        systems.push(request.messages.find((message) => message.role === "system")?.text ?? "");
        return await fixture.stream(request, options);
      },
    });
    const device = await attachDevice(directory);
    const first = await requestWithSubscription(device, "device", utterance("Hello", "h1"), "h1");
    await waitFor(() => ended(first.events));
    first.off();
    expect(systems[0]).toContain(VOICE_SYSTEM_PROMPT);
    const repositories = handle.runtime.store.asPort().repositories;
    await repositories.systemPrompts.set({
      workspaceId: "default",
      text: "You are the house's own voice.",
      expectedRevision: 0,
      actor: "operator",
      now: "2026-12-02T00:00:00.000Z",
    });
    const second = await requestWithSubscription(device, "device", utterance("Hello again", "h2"), "h2");
    await waitFor(() => ended(second.events));
    second.off();
    expect(systems.at(-1)).toContain("You are the house's own voice.");
    expect(systems.at(-1)).not.toContain(VOICE_SYSTEM_PROMPT);
  });

  it("runs the simulated sidecar: WAVs heard, replies written as WAVs, a fast intent, and approvals by voice and phrase", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, callsInTurn(["house.door", "house.lamp"], "Done."), true, ["mutating"]);
    registerHouseTool(handle, "house.door", false);
    registerHouseTool(handle, "house.lamp", true);
    const repositories = handle.runtime.store.asPort().repositories;
    await setSettings(repositories, { voiceCore: ["house.door", "house.lamp"] });
    const said = spokenWavs(directory, ["What time is it", "Open the door", "Turn on the lamp"]);
    const out = join(directory, "out");
    const io = capture();
    const options = {
      action: "simulate",
      utterances: said,
      outDirectory: out,
      approve: "voice",
      format: "json",
      dataDirectory: directory,
    } as const;
    expect(await deviceCliCommand(options, io.io), io.err()).toBe(EXIT.ok);
    const run = JSON.parse(io.out()) as SimulatedRun;
    expect(run.turns.map((turn) => [turn.kind, turn.intent ?? turn.ended])).toEqual([
      ["intent", "time"],
      ["turn", "completed"],
      ["turn", "completed"],
    ]);
    // A door is not approved by a spoken yes: the device asks for its button, which nobody pressed.
    expect(run.turns[1]?.approvals).toEqual([{ tool: "house.door", approved: false, by: "voice" }]);
    expect(run.turns[2]?.approvals).toEqual([{ tool: "house.lamp", approved: true, by: "voice" }]);
    expect(readdirSync(out).sort()).toEqual(["00-start.wav", "01-reply.wav", "02-reply.wav", "03-reply.wav", "transcript.txt"]);
    const transcript = readFileSync(join(out, "transcript.txt"), "utf8");
    expect(transcript).toContain("< Starting up.\n> What time is it\n< It's ");
    expect(transcript).toContain("> Open the door\n< Press the button on the device to confirm.\n< Done.");
    expect(samplesOf(readFileSync(join(out, "03-reply.wav")))?.length).toBeGreaterThan(0);
  });

  it("prints the cues a simulated device is sent, and says when each chunk begins, with its measured loudness", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, createFixtureModel({ turns: [{ text: SUNNY }] }));
    // The tests run at any hour: out of quiet hours, so the agent may move on its own.
    await setSettings(handle.runtime.store.asPort().repositories, {});
    await recheckQuietHours(handle.runtime);
    const tracks: SpeechTrack[] = [];
    embodimentOf(handle.runtime).attach((output) => {
      if (output.kind === "speech") tracks.push(output.track);
    });
    const device = await attachDevice(directory);
    const out = join(directory, "out");
    await simulateDevice(device, {
      utterances: spokenWavs(directory, ["What is the weather like?"]),
      outDirectory: out,
      cues: true,
      measuredTrack: true,
    });
    const transcript = readFileSync(join(out, "transcript.txt"), "utf8");
    // The cue in force as the watch opened comes first, before anything was heard.
    expect(transcript.split("\n").find((line) => line.startsWith("* cue"))).toBe("* cue: idle, neutral");
    expect(transcript).toContain("* cue: thinking, neutral, acknowledge");
    // Each chunk is said to begin, with the loudness of its audio: the fake voice's steady tone, at its loudest
    // (a track guessed from the words never reaches 9).
    const measured = () => tracks.filter((track) => track.levels.includes("9"));
    await waitFor(() => measured().length === 2);
    expect(measured().every((track) => track.levels.startsWith("999") && track.frameMs === 50 && track.ageMs >= 0)).toBe(true);
  });

  it("shows a simulated screen a turn's states, its captions and an approval it answers by a stale tap, then a hold", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, callsInTurn(["house.door"], "Door open."), true, ["mutating"]);
    registerHouseTool(handle, "house.door", false);
    await setSettings(handle.runtime.store.asPort().repositories, { voiceCore: ["house.door"] });
    // The tests run at any hour: out of quiet hours, so the face at rest is neutral.
    await recheckQuietHours(handle.runtime);
    const device = await attachDevice(directory);
    const screen = await attachDevice(directory);
    const out = join(directory, "out");
    const run = await simulateDevice(device, {
      utterances: spokenWavs(directory, ["Open the door"]),
      outDirectory: out,
      approve: "stale-tap",
      screen: { client: screen, capabilities: SIMULATED_SCREEN_CAPABILITIES.panel },
    });
    expect(run.turns[0]?.approvals).toEqual([
      {
        tool: "house.door",
        approved: true,
        by: "touch",
        touches: ["tapped a card already replaced: refused (stale)", "held accept 800 ms: accepted"],
      },
    ]);
    expect(run.turns[0]).toMatchObject({ ended: "completed", spoken: ["Door open."] });
    const transcript = readFileSync(join(out, "transcript.txt"), "utf8");
    expect(transcript).toMatch(/^\[screen\] scene \d+: idle, neutral$/m);
    expect(transcript).toContain('[screen] person: "Open the door"');
    expect(transcript).toContain("[screen] thinking, neutral");
    expect(transcript).toMatch(/\[screen\] approval card ".+" \(tap to confirm\)/);
    expect(transcript).toContain("[touch] held accept 800 ms: accepted");
    expect(transcript).toContain("[screen] cleared card");
    expect(transcript).toContain('[screen] agent: "Door open."');
    // The panel draws the face: the numbers it heads for, as the agent's state changes, once each.
    expect(transcript).toMatch(/^\[face\] thinking, neutral: eyeOpen \d+, .*, energy \d+$/m);
    expect(transcript.match(/^\[face\] thinking, neutral/gm)).toHaveLength(1);
    expect(transcript).toContain("[face] idle, neutral:");
  });

  it("answers a simulated screen's approval with a tap, stops with a touch, and declines with the button what a screen cannot show", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, callsInTurn(["house.door", "house.door"], "Door open."), true, ["mutating"]);
    registerHouseTool(handle, "house.door", false);
    await setSettings(handle.runtime.store.asPort().repositories, { voiceCore: ["house.door"] });
    const device = await attachDevice(directory);
    const screen = await attachDevice(directory);
    const [door] = spokenWavs(directory, ["Open the door"]) as [string];
    const run = await simulateDevice(device, {
      utterances: [door, "touch:stop"],
      outDirectory: join(directory, "out"),
      approve: "tap",
      screen: { client: screen, capabilities: SIMULATED_SCREEN_CAPABILITIES.panel },
    });
    expect(run.turns[0]?.approvals).toEqual([{ tool: "house.door", approved: true, by: "touch", touches: ["tapped accept: accepted"] }]);
    expect(run.turns[1]).toMatchObject({ kind: "touch", heard: "stop", touched: { accepted: true } });
    // A character display shows no approval card: the simulator declines it with the button rather than wait for ever.
    const mono = await simulateDevice(device, {
      utterances: [door],
      outDirectory: join(directory, "mono"),
      approve: "hold",
      screen: { client: screen, capabilities: SIMULATED_SCREEN_CAPABILITIES.mono },
    });
    expect(mono.turns[0]?.approvals).toEqual([{ tool: "house.door", approved: false, by: "button", touches: ["no approval card"] }]);
    expect(mono.turns[0]?.ended).toBe("completed");
  }, 30_000);

  it("wakes a simulated device with a tap on its screen, and gives a character display its captions in Latin", async () => {
    const directory = directories.create();
    await startDevice(directory, createFixtureModel({ turns: [{ text: "Добър ден." }] }));
    const device = await attachDevice(directory);
    const screen = await attachDevice(directory);
    const out = join(directory, "out");
    const run = await simulateDevice(device, {
      utterances: ["touch:wake", ...spokenWavs(directory, ["Hello"])],
      outDirectory: out,
      screen: { client: screen, capabilities: SIMULATED_SCREEN_CAPABILITIES.mono },
    });
    expect(run.turns[0]).toEqual({
      heard: "wake",
      from: "touch:wake",
      kind: "touch",
      touched: { accepted: true },
      spoken: [],
      approvals: [],
    });
    const transcript = readFileSync(join(out, "transcript.txt"), "utf8");
    expect(transcript).toContain("* a touch on the screen woke the device: it listens");
    // A character display draws no face.
    expect(transcript).not.toContain("[face]");
    expect(transcript).toContain('[screen] agent: "Dobar den."');
    // A character display has no face: it is sent no attention and no voice.
    expect(transcript).not.toMatch(/\[screen\] (looks|mouth)/);
  });

  it("barges in on a simulated reply, which says nothing more once the turn stops", async () => {
    const directory = directories.create();
    await startDevice(directory, speaksThenWaits("Let me think about that. "));
    const device = await attachDevice(directory);
    const out = join(directory, "out");
    const run = await simulateDevice(device, {
      utterances: spokenWavs(directory, ["Think hard", "Wait, never mind"]),
      outDirectory: out,
      interruptAfter: 1,
    });
    expect(run.turns).toHaveLength(1);
    expect(run.turns[0]).toMatchObject({
      spoken: ["Let me think about that."],
      ended: "stopped",
      bargeIn: { heard: "Wait, never mind", interrupted: true },
    });
  });

  it("is talked over mid-chunk, by a script: falls silent there, and reports how far it got", async () => {
    const directory = directories.create();
    await startDevice(directory, speaksThenWaits("Let me think about that for a while. "));
    const device = await attachDevice(directory);
    const [think, stop] = spokenWavs(directory, ["Think hard", "Wait, never mind"]) as [string, string];
    const run = await simulateDevice(device, {
      utterances: [{ say: think, over: { say: stop, chunk: 0, chars: 9 } }],
      outDirectory: join(directory, "out"),
    });
    expect(run.turns[0]).toMatchObject({
      spoken: ["Let me th"],
      ended: "stopped",
      bargeIn: { heard: "Wait, never mind", at: { chunkIndex: 0, chars: 9 }, interrupted: true },
      reports: [{ chunkIndex: 0, chars: 9, done: false, recorded: true }],
    });
    expect(readFileSync(join(directory, "out", "transcript.txt"), "utf8")).toContain(
      "< Let me th\n~ paused at chunk 0, character 9\n> (over the reply) Wait, never mind\n",
    );
  });

  it("pauses at a backchannel mid-chunk and resumes from the very character, by a script", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const device = await attachDevice(directory);
    const [ask, mmhm] = spokenWavs(directory, ["Tell me about today", "mm-hm"]) as [string, string];
    const run = await simulateDevice(device, {
      utterances: [{ say: ask, over: { say: mmhm, chunk: 1, chars: 6, speechMs: 300 } }],
      outDirectory: join(directory, "out"),
    });
    expect(run.turns[0]).toMatchObject({
      spoken: ["Sure.", "It is sunny today, about twenty-one degrees Celsius."],
      ended: "completed",
      bargeIn: { heard: "mm-hm", at: { chunkIndex: 1, chars: 6 }, interrupted: false },
      reports: [
        { chunkIndex: 0, done: true, recorded: true },
        { chunkIndex: 1, done: true, recorded: true },
      ],
    });
    expect(readFileSync(join(directory, "out", "transcript.txt"), "utf8")).toContain(
      "< It is\n~ paused at chunk 1, character 6\n> (over the reply) mm-hm\n~ resumed\n< sunny today, about twenty-one degrees Celsius.\n",
    );
  });

  it("reports what it said after the turn ended, last first, and the owner still records it; then switches language", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const device = await attachDevice(directory);
    const [ask, time, chas] = spokenWavs(directory, ["Tell me about today", "What time is it", "Колко е часът"]) as [
      string,
      string,
      string,
    ];
    const run = await simulateDevice(device, {
      utterances: [
        { say: ask, spoken: "late", timing: { endpointMs: 400, sttMs: 120, firstAudioMs: 900 } },
        { say: time, timing: { endpointMs: 350 } },
        { say: chas, lang: "bg" },
      ],
      outDirectory: join(directory, "out"),
    });
    expect(run.turns[0]).toMatchObject({
      ended: "completed",
      reportedLate: true,
      reports: [
        { chunkIndex: 1, done: true, recorded: true },
        { chunkIndex: 0, done: true, recorded: true },
      ],
      timed: true,
    });
    expect(run.turns[1]).toMatchObject({ kind: "intent", intent: "time", languages: ["en"], timed: true });
    expect(run.turns[2]).toMatchObject({ kind: "intent", intent: "time", languages: ["bg"] });
    expect(run.turns[2]?.timed).toBeUndefined();
  });

  it("says when a scripted overlap was never reached, sends no reports when told not to, and times each utterance under its own id", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const device = await attachDevice(directory);
    const [ask, mmhm, stop, time] = spokenWavs(directory, ["Tell me about today", "mm-hm", "Wait, stop", "What time is it"]) as [
      string,
      string,
      string,
      string,
    ];
    const run = await simulateDevice(device, {
      utterances: [
        { say: ask, over: { say: mmhm, chunk: 5 }, spoken: "none" },
        { say: time, over: { say: mmhm, chunk: 0 } },
      ],
      outDirectory: join(directory, "out"),
    });
    expect(run.turns[0]).toMatchObject({ ended: "completed", overMissed: true });
    expect(run.turns[0]?.reports).toBeUndefined();
    expect(run.turns[1]).toMatchObject({ kind: "intent", overMissed: true });
    // --interrupt-after takes the second step over the first reply: the third step is the second utterance sent.
    const interrupted = await simulateDevice(device, {
      utterances: [{ say: ask }, { say: stop }, { say: time, timing: { endpointMs: 410 } }],
      outDirectory: join(directory, "out2"),
      interruptAfter: 1,
    });
    expect(interrupted.turns[0]?.bargeIn).toMatchObject({ heard: "Wait, stop" });
    expect(interrupted.turns[1]).toMatchObject({ kind: "intent", timed: true });
    // The timing is filed under the utterance the owner was sent: its line is appended once the report is in.
    const stagesPath = join(deviceStateDirectoryOf({ dataDirectory: directory }), "stages.jsonl");
    const engineLines = (): string[] =>
      existsSync(stagesPath)
        ? readFileSync(stagesPath, "utf8")
            .split("\n")
            .filter((line) => line.includes('"engine":true') && line.includes('"endpointMs":410'))
        : [];
    await waitFor(() => engineLines().length > 0);
    expect(engineLines()[0]).toMatch(/-u2"/);
  });

  it("runs a script from the command line, its WAVs beside it, and refuses one that does not parse", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const [ask, mmhm] = spokenWavs(directory, ["Tell me about today", "mm-hm"]) as [string, string];
    const script = join(directory, "script.json");
    writeFileSync(script, JSON.stringify([{ say: basename(ask), over: { say: basename(mmhm), chunk: 1, chars: 6 }, spoken: "late" }]));
    const io = capture();
    const options = { action: "simulate", script, outDirectory: join(directory, "out"), dataDirectory: directory } as const;
    expect(await deviceCliCommand(options, io.io), io.err()).toBe(EXIT.ok);
    expect(io.out()).toContain(
      [
        '01 heard "Tell me about today": a turn that completed',
        '   said "Sure."',
        '   said "It is sunny today, about twenty-one degrees Celsius."',
        '   "mm-hm" over the reply (paused at chunk 1, character 6): resumed (backchannel)',
        "   reported after the turn chunk 1, chunk 0",
      ].join("\n"),
    );
    for (const bad of [
      "not json",
      "[]",
      JSON.stringify([{ say: "x.mp3" }]),
      JSON.stringify([{ say: "sensor:person.appeared", lang: "bg" }]),
      JSON.stringify([{ say: basename(ask), over: { say: "sensor:mute.on", chunk: 0 } }]),
      JSON.stringify([{ say: basename(ask), spoken: "never" }]),
    ]) {
      writeFileSync(script, bad);
      const refused = capture();
      expect(await deviceCliCommand(options, refused.io), bad).not.toBe(EXIT.ok);
      expect(refused.err(), bad).toContain("script.json");
    }
  });

  it("approves with the simulated button, and keeps talking over a backchannel, as its text output says", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, callsInTurn(["house.door"], "Done. The door is open now."), true, ["mutating"]);
    registerHouseTool(handle, "house.door", false);
    const repositories = handle.runtime.store.asPort().repositories;
    await setSettings(repositories, { voiceCore: ["house.door"] });
    const io = capture();
    const options = {
      action: "simulate",
      utterances: spokenWavs(directory, ["Open the door", "mm-hm"]),
      outDirectory: join(directory, "out"),
      approve: "button",
      interruptAfter: 1,
      dataDirectory: directory,
    } as const;
    expect(await deviceCliCommand(options, io.io), io.err()).toBe(EXIT.ok);
    expect(io.out()).toContain(
      [
        '01 heard "Open the door": a turn that completed',
        '   said "Done."',
        '   said "The door is open now."',
        '   "mm-hm" over the reply: kept talking (backchannel)',
        "   house.door: approved by the button",
      ].join("\n"),
    );
  });

  it("answers a sensor event with the workspace's rule for it, once a minute, never while muted or busy", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const repositories = handle.runtime.store.asPort().repositories;
    await setSettings(repositories, { sensorOnArrive: "Greet whoever came in, briefly." });
    const io = capture();
    const sensed = [
      "sensor:person.appeared",
      "sensor:person.appeared",
      "sensor:gesture.wave",
      "sensor:mute.on",
      "sensor:person.left",
      ...spokenWavs(directory, ["What time is it"]),
      "sensor:mute.off",
    ];
    const options = { action: "simulate", utterances: sensed, outDirectory: join(directory, "out"), dataDirectory: directory } as const;
    expect(await deviceCliCommand(options, io.io), io.err()).toBe(EXIT.ok);
    expect(io.out()).toContain(
      [
        "01 sensed person.appeared: a turn that completed",
        '   said "Sure."',
        '   said "It is sunny today, about twenty-one degrees Celsius."',
        "02 sensed person.appeared: started nothing (debounced)",
        "03 sensed gesture.wave: started nothing (no-rule)",
        "04 sensed mute.on: noted, muted",
        "05 sensed person.left: started nothing (muted)",
        '06 heard "What time is it": refused: the microphone is off',
        '   said "Microphone off."',
        "07 sensed mute.off: noted, listening",
      ].join("\n"),
    );
    // Home was asked what the rule says, after what the camera saw.
    const principal = handle.runtime.access.resolveWorkspace("default")?.principalId ?? "";
    const home = (await repositories.tasks.homeOf("default", principal)) ?? "";
    const saved = (await repositories.transcripts.page(home, { limit: 1 })).entries.at(-1)?.turn;
    expect(JSON.stringify(saved)).toContain("(The device's sensors noticed someone arrive.) Greet whoever came in, briefly.");
  });

  it("hears nothing while muted, not even a fast intent, and stays muted across a restart until the switch is off", async () => {
    const directory = directories.create();
    const first = await startDevice(directory);
    const device = await attachDevice(directory);
    await device.request("device", { action: "sensor", event: "mute.on", eventId: "m1" }, "m1");
    expect((await device.request("device", utterance("what time is it", "u1"), "u1")).result).toEqual({ kind: "muted" });
    expect((await device.request("device", utterance("What is the weather like?", "u2"), "u2")).result).toEqual({ kind: "muted" });
    const partial = { action: "partial", utteranceId: "u3", text: "Tell me a story", stable: true };
    expect((await device.request("device", partial, "p1")).result).toEqual({ backchannel: false, prefilling: false });
    const kept = join(deviceStateDirectoryOf({ dataDirectory: directory }), "mute.json");
    await waitFor(() => existsSync(kept));
    if (process.platform !== "win32") expect(mode(kept)).toBe("600");
    // Nothing was started or saved in Home.
    const repositories = first.runtime.store.asPort().repositories;
    expect(await repositories.tasks.homeOf("default", "operator")).toBeUndefined();
    await device.close();
    await first.shutdown("restart");
    // A reboot empties a device folder in /run: the switch is under the data directory, and survives it.
    rmSync(deviceDirectoryOf({ dataDirectory: directory }), { recursive: true, force: true });

    await startDevice(directory);
    const again = await attachDevice(directory);
    expect((await again.request("device", utterance("what time is it", "u4"), "u4")).result).toEqual({ kind: "muted" });
    await again.request("device", { action: "sensor", event: "mute.off", eventId: "m2" }, "m2");
    expect((await again.request("device", utterance("what time is it", "u5"), "u5")).result).toMatchObject({
      kind: "intent",
      intent: "time",
    });
  });

  it("mutes itself on 'mute yourself', and says the microphone is already on for 'unmute yourself' (SER8 DEV-3)", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const device = await attachDevice(directory);
    expect((await device.request("device", utterance("unmute yourself", "v0"), "v0")).result).toMatchObject({
      kind: "intent",
      intent: "unmute",
      text: "My microphone is already on.",
      effects: [],
    });
    expect((await device.request("device", utterance("mute yourself", "v1"), "v1")).result).toMatchObject({
      kind: "intent",
      intent: "mute",
      text: "Microphone off.",
      effects: [{ kind: "mute", on: true }],
    });
    // With no `mute.on` from the sidecar, the next utterance is refused all the same.
    expect((await device.request("device", utterance("what time is it", "v2"), "v2")).result).toEqual({ kind: "muted" });
    await device.request("device", { action: "sensor", event: "mute.off", eventId: "m1" }, "m1");
    expect((await device.request("device", utterance("what time is it", "v3"), "v3")).result).toMatchObject({ intent: "time" });
  });

  it("takes sensor kinds as the five events' aliases, notes the ones that only inform, and counts the unknown", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    await setSettings(handle.runtime.store.asPort().repositories, { sensorOnArrive: "Greet whoever came in, briefly." });
    const script = join(directory, "sensed.json");
    writeFileSync(
      script,
      JSON.stringify([
        { sensor: "presence.entered", data: { count: 1 }, confidence: 0.9, source: "cam0" },
        { sensor: "audio.direction", data: { azimuthDeg: 45 }, confidence: 0.8, source: "array", ageMs: 30 },
        { sensor: "audio.direction", data: { azimuthDeg: "left" } },
      ]),
    );
    const io = capture();
    const options = { action: "simulate", script, outDirectory: join(directory, "out"), dataDirectory: directory } as const;
    expect(await deviceCliCommand(options, io.io), io.err()).toBe(EXIT.ok);
    expect(io.out()).toContain(
      [
        "01 sensed presence.entered: a turn that completed",
        '   said "Sure."',
        '   said "It is sunny today, about twenty-one degrees Celsius."',
        "02 sensed audio.direction: noted",
        "03 sensed audio.direction: started nothing (bad-data)",
      ].join("\n"),
    );
    // A kind the owner does not know starts nothing, whatever the sidecar meant by it.
    const device = await attachDevice(directory);
    const blip = await device.request("device", { action: "sensor", kind: "radar.blip", eventId: "b1" }, "b1");
    expect(blip.result).toEqual({ kind: "ignored", reason: "unknown-kind" });
    // A sensor's details belong to a sensor step, not to speech.
    writeFileSync(script, JSON.stringify([{ say: "hello.wav", confidence: 0.5 }]));
    const refused = capture();
    expect(await deviceCliCommand(options, refused.io)).not.toBe(EXIT.ok);
    expect(refused.err()).toContain("a sensor's");
  });

  it("starts a turn for a tap only with sensor.onTap, and notes ranging, tilt, radar and the board's battery", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const repositories = handle.runtime.store.asPort().repositories;
    const script = join(directory, "sensed.json");
    const steps = [
      { sensor: "motion.tap", data: { count: 2 }, source: "imu" },
      { sensor: "range.distance", data: { distanceMm: 420, sensor: "tof" }, source: "tof0" },
      { sensor: "motion.tilt", data: { upright: false, rollDeg: 88 }, source: "imu" },
      { sensor: "presence.targets", data: { count: 1, t1Mm: 1800, t1Deg: -20, t1Moving: true }, source: "radar" },
      { sensor: "power.battery", data: { pct: 64, charging: true }, source: "gauge" },
    ];
    writeFileSync(script, JSON.stringify(steps));
    const options = { action: "simulate", script, outDirectory: join(directory, "out"), dataDirectory: directory } as const;
    const before = capture();
    expect(await deviceCliCommand(options, before.io), before.err()).toBe(EXIT.ok);
    expect(before.out()).toContain(
      [
        "01 sensed motion.tap: started nothing (no-rule)",
        "02 sensed range.distance: noted",
        "03 sensed motion.tilt: noted",
        "04 sensed presence.targets: noted",
        "05 sensed power.battery: noted",
      ].join("\n"),
    );
    await setSettings(repositories, { sensorOnTap: "Say what time it is." });
    writeFileSync(script, JSON.stringify(steps.slice(0, 1)));
    const after = capture();
    expect(await deviceCliCommand(options, after.io), after.err()).toBe(EXIT.ok);
    expect(after.out()).toContain("01 sensed motion.tap: a turn that completed");
    const principal = handle.runtime.access.resolveWorkspace("default")?.principalId ?? "";
    const home = (await repositories.tasks.homeOf("default", principal)) ?? "";
    const saved = (await repositories.transcripts.page(home, { limit: 1 })).entries.at(-1)?.turn;
    expect(JSON.stringify(saved)).toContain("(Someone tapped the device.) Say what time it is.");
  });

  it("does not act on speech from a marked sector, not even a stop, and acts on speech from elsewhere or unsure", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const repositories = handle.runtime.store.asPort().repositories;
    await setSettings(repositories, { voiceIgnoreDirections: [{ fromDeg: 130, toDeg: 160, label: "tv" }], voiceIgnoreBeams: [5] });
    const timings = await watchInspect(directory, "stage.timing");
    const states = await watchInspect(directory, "device.state");
    const device = await attachDevice(directory);
    const tv = { azimuthDeg: 145, confidence: 0.9 };
    expect((await device.request("device", { action: "wake", source: tv }, "w1")).result).toEqual({
      listening: false,
      ignored: "direction",
    });
    const partial = { action: "partial", utteranceId: "t1", text: "Tell me a story", stable: true, source: tv };
    expect((await device.request("device", partial, "p1")).result).toEqual({ backchannel: false, prefilling: false, ignored: "direction" });
    expect((await device.request("device", { ...utterance("Stop", "t1"), source: tv }, "t1")).result).toEqual({
      kind: "ignored",
      reason: "direction",
    });
    // A retry is answered alike, and counted once.
    expect((await device.request("device", { ...utterance("Stop", "t1"), source: tv }, "t1b")).result).toEqual({
      kind: "ignored",
      reason: "direction",
    });
    const beam = { ...utterance("What is the weather like?", "t2"), source: { beam: 5 } };
    expect((await device.request("device", beam, "t2")).result).toEqual({ kind: "ignored", reason: "direction" });
    expect(
      (await device.request("device", { action: "interrupt", speechMs: 900, transcript: "and now the news", source: tv }, "i1")).result,
    ).toEqual({
      interrupted: false,
      reason: "direction",
    });
    // Nothing was started or kept in Home.
    expect(await repositories.tasks.homeOf("default", "operator")).toBeUndefined();
    // Under the floor, from the same direction: acted on, as from no direction at all.
    const unsure = { ...utterance("what time is it", "t3"), source: { azimuthDeg: 145, confidence: 0.3 } };
    expect((await device.request("device", unsure, "t3")).result).toMatchObject({ kind: "intent", intent: "time" });
    // The person, ahead of the device: a turn, and the agent's world knows where the voice came from.
    const person = await device.request(
      "device",
      { ...utterance("What is the weather like?", "t4"), source: { azimuthDeg: -20, confidence: 0.95 } },
      "t4",
    );
    expect(person.result).toMatchObject({ kind: "turn", created: true });
    expect((await sensorHubOf(handle.runtime)).world.ambient().azimuthDeg).toBe(-20);
    // Muted wins: the switch answers first, wherever the words came from.
    await device.request("device", { action: "sensor", event: "mute.on", eventId: "m1" }, "m1");
    expect((await device.request("device", { ...utterance("Stop", "t5"), source: tv }, "t5")).result).toEqual({ kind: "muted" });
    const settings = (await device.request("device", { action: "settings" }, "s1")).result;
    expect(settings).toMatchObject({
      // One for each thing said: the wake before "Stop" is logged, not counted again (SER8 DEV-14).
      sensors: { ignoredSpeech: { total: 3, sectors: [{ fromDeg: 130, toDeg: 160, label: "tv", count: 2 }], beams: 1 } },
    });
    const status = capture();
    expect(await deviceCliCommand({ action: "status", dataDirectory: directory }, status.io)).toBe(EXIT.ok);
    expect(status.out()).toContain(
      "speech ignored for its direction: 3 since the owner started (2 from 130°..160° (tv), 1 on ignored beams)",
    );
    // The log keeps numbers, never the words.
    const stages = join(deviceStateDirectoryOf({ dataDirectory: directory }), "stages.jsonl");
    await waitFor(() => existsSync(stages) && readFileSync(stages, "utf8").includes('"ignored"'));
    const log = readFileSync(stages, "utf8");
    expect(log).toContain('"speech":"utterance","azimuthDeg":145,"sector":"130..160:tv"');
    expect(log).not.toContain("the news");
    // The inspector feed is told each line, numbers only, and the count as the switch moved.
    const ignored = () => timings.filter((timing) => timing.line["ignored"] === "direction");
    await waitFor(() => ignored().length === 4);
    expect(ignored().map((timing) => [timing.line["speech"], timing.line["azimuthDeg"] ?? timing.line["beam"]])).toEqual([
      ["wake", 145],
      ["utterance", 145],
      ["utterance", 5],
      ["interrupt", 145],
    ]);
    expect(JSON.stringify(timings)).not.toContain("the news");
    await waitFor(() => states.some((state) => state.world?.["muted"] === true));
    expect(states.find((state) => state.world?.["muted"] === true)?.world).toMatchObject({ ignoredSpeech: 3 });
  });

  it("refuses a speech source from a sidecar that agreed device protocol 9", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const older = await attachDevice(directory, undefined, DEVICE_PROTOCOL_MIN_VERSION);
    const sent = await older.request("device", { ...utterance("Stop", "o1"), source: { azimuthDeg: 145 } }, "o1");
    expect(sent).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", message: "source is device protocol 10; this connection agreed 9" },
    });
    // A sensor's own source is a name, as it always was.
    const sensed = await older.request("device", { action: "sensor", event: "person.appeared", eventId: "o2", source: "cam0" }, "o2");
    expect(sensed.ok).toBe(true);
  });

  it("simulates a television in a marked sector: its words start nothing, the person's one turn", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    await setSettings(handle.runtime.store.asPort().repositories, { voiceIgnoreDirections: [{ fromDeg: 130, toDeg: 160, label: "tv" }] });
    const [news, me] = spokenWavs(directory, ["Tell me about today", "What is the weather like?"]) as [string, string];
    const script = join(directory, "tv.json");
    writeFileSync(
      script,
      JSON.stringify([
        { say: basename(news), from: { azimuthDeg: 145, confidence: 0.9 } },
        { say: basename(me), from: { azimuthDeg: -10, confidence: 0.9 } },
      ]),
    );
    const out = capture();
    const options = { action: "simulate", script, outDirectory: join(directory, "out"), dataDirectory: directory } as const;
    expect(await deviceCliCommand(options, out.io), out.err()).toBe(EXIT.ok);
    expect(out.out()).toContain('01 heard "Tell me about today": not acted on (direction: it came from a direction the workspace ignores)');
    expect(out.out()).toContain('02 heard "What is the weather like?": a turn that completed');
    const transcript = readFileSync(join(directory, "out", "transcript.txt"), "utf8");
    expect(transcript).toContain("* ignored: it came from a direction the owner ignores");
    const principal = handle.runtime.access.resolveWorkspace("default")?.principalId ?? "";
    const home = (await handle.runtime.store.asPort().repositories.tasks.homeOf("default", principal)) ?? "";
    const turns = (await handle.runtime.store.asPort().repositories.transcripts.page(home, { limit: 10 })).entries;
    expect(turns).toHaveLength(1);
  });

  it("sends the workspace's hints and its approved voice.hint memories, none pending, sensitive or forgotten, and pushes a change at 10 only", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    await setSettings(handle.runtime.store.asPort().repositories, { voiceHints: [{ phrase: "Tavi", soundsLike: ["Davy"] }] });
    const principalId = handle.runtime.access.resolveWorkspace("default")?.principalId ?? "";
    const operator = { workspaceId: "default", principalId, caller: "cli", authority: "operator" } as const;
    const model = { ...operator, caller: "agent", authority: "model" } as const;
    const personal = { kind: "personal", principalId } as const;
    const CANARY = "canary-7d1f-never-on-the-device-socket";
    const hint = (key: string, value: unknown, extra: Record<string, unknown> = {}) => ({
      scope: personal,
      kind: "preference" as const,
      preferenceKey: `voice.hint.${key}`,
      preference: { valueType: typeof value === "string" ? ("string" as const) : ("json" as const), value },
      title: `How ${key} is said ${CANARY}`,
      body: `My daughter is ${key}; ${CANARY}`,
      ...extra,
    });
    const kept = await handle.runtime.memory.remember({
      actor: operator,
      ...hint("zlatina", { phrase: "Zlatina", soundsLike: ["Slatina"], lang: "bg" }),
    });
    await handle.runtime.memory.propose({ actor: model, ...hint("pending", "Pendingname") });
    await handle.runtime.memory.remember({ actor: operator, ...hint("secret", "Secretname", { sensitivity: "sensitive" }) });
    // A preference under another key is not a hint.
    await handle.runtime.memory.remember({
      actor: operator,
      scope: personal,
      kind: "preference",
      preferenceKey: "reply.language",
      preference: { valueType: "string", value: "Bulgarian" },
      body: "Reply in Bulgarian",
    });
    const wire: string[] = [];
    const feed = await watchInspect(directory, ...INSPECT_EVENT_KINDS);
    const newer = await attachDevice(directory);
    const older = await attachDevice(directory, undefined, DEVICE_PROTOCOL_MIN_VERSION);
    const pushed: { revision: number; phrases: readonly { phrase: string }[] }[] = [];
    newer.onEvent(({ event }) => {
      wire.push(JSON.stringify(event));
      if (event.kind === "device.hints") pushed.push(event.hints);
    });
    older.onEvent(({ event }) => {
      wire.push(JSON.stringify(event));
      if (event.kind === "device.hints") throw new Error("a device at protocol 9 was sent device.hints");
    });
    const first = await newer.request("device", { action: "settings", capabilities: { kinds: [], hints: true } }, "s1");
    wire.push(JSON.stringify(first));
    expect(first.result).toMatchObject({
      hintsTaken: true,
      hints: {
        phrases: [
          { phrase: "Tavi", soundsLike: ["Davy"] },
          { phrase: "Zlatina", soundsLike: ["Slatina"], lang: "bg" },
        ],
      },
    });
    const revision = (first.result as { hints: { revision: number } }).hints.revision;
    // A device at 9 may not say it takes hints, and is sent them only in the settings answer.
    const refused = await older.request("device", { action: "settings", capabilities: { kinds: [], hints: true } }, "s2");
    expect(refused).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", message: "capabilities.hints is device protocol 10; this connection agreed 9" },
    });
    await newer.request("device", { action: "watch", camera: false }, "w1");
    await older.request("device", { action: "watch", camera: false }, "w2");
    // Approving the pending one pushes the list within a second.
    const pending = (await handle.runtime.memory.list({ actor: operator, scope: personal })).find(
      (record) => record.preferenceKey === "voice.hint.pending",
    );
    await handle.runtime.memory.approve({ actor: operator, recordId: pending?.recordId ?? "" });
    await waitFor(() => pushed.length === 1, 1_000);
    expect(pushed[0]?.revision).toBeGreaterThan(revision);
    expect(pushed[0]?.phrases.map((one) => one.phrase)).toEqual(["Tavi", "Pendingname", "Zlatina"]);
    // Forgetting one takes it off at the next push.
    await handle.runtime.memory.forget({ actor: operator, recordId: kept.recordId, reason: "test" });
    await waitFor(() => pushed.length === 2, 1_000);
    expect(pushed[1]?.phrases.map((one) => one.phrase)).toEqual(["Tavi", "Pendingname"]);
    const status = capture();
    expect(await deviceCliCommand({ action: "status", dataDirectory: directory }, status.io)).toBe(EXIT.ok);
    expect(status.out()).toContain("hints: 2 sent, the sidecar takes them");
    // Only phrases leave the owner: never a memory's title, body or id.
    const sent = wire.join("\n");
    expect(sent).not.toContain(CANARY);
    expect(sent).not.toContain(kept.recordId);
    expect(sent).not.toContain("Secretname");
    expect(sent).not.toContain("Bulgarian");
    // Nor does the inspector feed, watching every kind while the hints went out, carry a hint or its memory's words.
    const shown = JSON.stringify(feed);
    for (const secret of [CANARY, "Zlatina", "Slatina", "Davy", "Pendingname", "Secretname"]) expect(shown).not.toContain(secret);
  });

  it("learns a sector from dismissed requests, proposes it once, and ignores speech from it once approved, until a hand-set wins", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, createFixtureModel({ turns: Array.from({ length: 8 }, () => ({ text: SUNNY })) }));
    const device = await attachDevice(directory);
    const principalId = handle.runtime.access.resolveWorkspace("default")?.principalId ?? "";
    const operator = { workspaceId: "default", principalId, caller: "cli", authority: "operator" } as const;
    const personal = { kind: "personal", principalId } as const;
    const tv = { azimuthDeg: 143, confidence: 0.9 };
    const proposedSeen = await watchInspect(directory, "memory.proposed");
    const learned = async () =>
      (await handle.runtime.memory.list({ actor: operator, scope: personal, kinds: ["preference"] })).filter((record) =>
        record.preferenceKey?.startsWith("voice.ignoreDirection."),
      );
    // Each time the television asks the time, the person says it was not them.
    for (let n = 1; n <= 5; n += 1) {
      const heard = await device.request("device", { ...utterance("what time is it", `tv${String(n)}`), source: tv }, `tv${String(n)}`);
      expect(heard.result).toMatchObject({ kind: "intent", intent: "time" });
      const dismissed = await device.request(
        "device",
        { ...utterance("I wasn't talking to you", `me${String(n)}`), source: { azimuthDeg: -10 } },
        `me${String(n)}`,
      );
      expect(dismissed.result).toMatchObject({ kind: "intent", intent: "notYou", text: "" });
      expect(await learned()).toHaveLength(n < 5 ? 0 : 1);
    }
    // A sixth does not propose it again while it waits.
    await device.request("device", { ...utterance("what time is it", "tv6"), source: tv }, "tv6");
    await device.request("device", { ...utterance("not you", "me6") }, "me6");
    const [proposal] = await learned();
    expect(await learned()).toHaveLength(1);
    expect(proposal).toMatchObject({
      status: "proposed",
      preferenceKey: "voice.ignoreDirection.130..160",
    });
    // The inspector feed is told of it, as the device's own.
    await waitFor(() => proposedSeen.length === 1);
    expect(proposedSeen[0]).toMatchObject({ origin: "device", author: "model", memoryKind: "preference", recordId: proposal?.recordId });
    // The log keeps numbers only.
    const log = readFileSync(join(deviceStateDirectoryOf({ dataDirectory: directory }), "directions.jsonl"), "utf8");
    expect(log).toContain('"azimuthDeg":145,"outcome":"dismissed"');
    expect(log).not.toContain("time");
    // Approved, speech from there is not acted on.
    await handle.runtime.memory.approve({ actor: operator, recordId: proposal?.recordId ?? "" });
    expect((await device.request("device", { ...utterance("what time is it", "tv7"), source: tv }, "tv7")).result).toEqual({
      kind: "ignored",
      reason: "direction",
    });
    // The person sets the sectors by hand: theirs win, and the memory is revoked.
    await setSettings(handle.runtime.store.asPort().repositories, {});
    const out = capture();
    expect(
      await main(["config", "set", "voice.ignoreDirections", "-90..-60:radio", "--data-dir", directory], { io: out.io }),
      out.err(),
    ).toBe(EXIT.ok);
    expect((await learned())[0]?.status).toBe("revoked");
    expect((await device.request("device", { ...utterance("what time is it", "tv8"), source: tv }, "tv8")).result).toMatchObject({
      kind: "intent",
    });
  });
  it("starts no sensor turn in quiet hours, counts it, and shows the counts in tavi device status", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const quiet = await quietAroundNow(handle);
    const device = await attachDevice(directory);
    const arrived = await device.request("device", { action: "sensor", event: "person.appeared", eventId: "q1", source: "cam0" }, "q1");
    expect(arrived.result).toEqual({ kind: "ignored", reason: "quiet-hours" });
    const settings = (await device.request("device", { action: "settings", capabilities: { kinds: ["presence.entered"] } }, "s1")).result;
    expect(settings).toMatchObject({
      sensors: {
        quietHours: quiet,
        capabilities: ["presence.entered"],
        sources: [{ source: "device:cam0", received: 1, started: 0, quiet: 1 }],
      },
    });
  });

  it("takes its quiet hours from the heartbeat's active hours when the heartbeat is on", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const repositories = handle.runtime.store.asPort().repositories;
    // No setting of its own: the workspace's quiet hours come from its heartbeat.
    const now = new Date(handle.runtime.clock.now()).toISOString();
    const save = async (enabled: boolean, expectedRevision: number) =>
      await repositories.heartbeats.save({
        workspaceId: "default",
        principalId: "operator",
        expectedRevision,
        author: "test",
        now,
        nextTickAt: now,
        config: { ...defaultHeartbeatConfig(), enabled, activeHours: { start: "09:00", end: "18:30" } },
      });
    await save(false, 0);
    const device = await attachDevice(directory);
    // Off, it gives no hours: the default stands.
    expect((await device.request("device", { action: "settings" }, "s1")).result).toMatchObject({
      sensors: { quietHours: { start: "22:00", end: "08:00" } },
    });
    await save(true, 1);
    expect((await device.request("device", { action: "settings" }, "s2")).result).toMatchObject({
      sensors: { quietHours: { start: "18:30", end: "09:00" } },
    });
  });

  it("tells the heartbeat when who is here or a call changes, and for nothing else", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, undefined, true, [], undefined, { heartbeatEnabled: true });
    const host = handle.runtime.heartbeat.host();
    if (host === undefined) throw new Error("the owner runs no heartbeat");
    const changed = vi.spyOn(host, "presenceChanged");
    const device = await attachDevice(directory);
    const sensor = async (kind: string, data?: Record<string, unknown>) =>
      await device.request(
        "device",
        { action: "sensor", kind, eventId: `e-${kind.replace(".", "-")}`, ...(data === undefined ? {} : { data }) },
        kind,
      );
    await sensor("presence.entered");
    await sensor("os.mic", { inUse: true });
    await sensor("env.reading", { quantity: "temperatureC", value: 21 });
    expect(changed.mock.calls).toEqual([["default"], ["default"]]);
  });

  it("never drops the mute switch for a flood, so a muted device stays muted", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const device = await attachDevice(directory);
    for (let index = 0; index < 60; index += 1)
      await device.request(
        "device",
        { action: "sensor", kind: "audio.direction", data: { azimuthDeg: 0 }, eventId: `d${String(index)}` },
        `d${String(index)}`,
      );
    const flooded = await device.request(
      "device",
      { action: "sensor", kind: "attention.facing", data: { facing: true }, eventId: "f1" },
      "f1",
    );
    expect(flooded.result).toEqual({ kind: "ignored", reason: "flooded" });
    const muted = await device.request("device", { action: "sensor", event: "mute.on", eventId: "m1" }, "m1");
    expect(muted.result).toEqual({ kind: "noted", muted: true });
  });

  it("tells an inspector watching device.state each switch as it moves, not at the next change of the load", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const states = await watchInspect(directory, "device.state");
    const device = await attachDevice(directory);
    // A sensor event first, so the sensors' counts are there to be told.
    await device.request("device", { action: "sensor", event: "person.appeared", eventId: "a1" }, "a1");
    expect((await device.request("device", utterance("pause the sensors", "p1"), "p1")).result).toMatchObject({ intent: "sensors.pause" });
    await waitFor(() => states.length === 1);
    expect(states[0]?.world).toMatchObject({ muted: false, paused: true });
    await device.request("device", { action: "sensor", event: "mute.on", eventId: "m1" }, "m1");
    await waitFor(() => states.length === 2);
    expect(states[1]?.world).toMatchObject({ muted: true, paused: true });
  });

  it("tells the world state what it hears: someone speaking, when they last spoke, a barge-in, and presence", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, speaksThenWaits("Let me think about that. "));
    const device = await attachDevice(directory);
    const world = () => loadedSensorHub(handle.runtime)?.world;
    // The device profile loads the hub at start, knowing the switch is off.
    expect(world()?.snapshot()).toMatchObject({ presence: { state: "unknown" }, attention: {}, device: { muted: false } });
    await device.request("device", { action: "partial", utteranceId: "u1", text: "Think", stable: false }, "p1");
    expect(world()?.attention()).toMatchObject({ speaking: true });
    const turn = await requestWithSubscription(device, "device", utterance("Think hard", "u1"), "u1");
    expect(world()?.attention()).toMatchObject({ speaking: false, lastSpokeMs: expect.any(Number) });
    await waitFor(() => chunksOf(turn.events).length > 0);
    await device.request("device", { action: "interrupt", speechMs: 900, transcript: "wait, stop" }, "i1");
    expect(world()?.attention()).toMatchObject({ speaking: true, lastBargeInMs: expect.any(Number) });
    turn.off();
    await device.request("device", { action: "sensor", event: "person.appeared", eventId: "a1", data: { count: 2 } }, "a1");
    expect(world()?.presence()).toMatchObject({ state: "present", count: 2 });
    // Muted, nothing heard is noted.
    await device.request("device", { action: "sensor", event: "mute.on", eventId: "m1" }, "m1");
    const before = world()?.attention().lastBargeInMs;
    await device.request("device", { action: "interrupt", speechMs: 900, transcript: "hello" }, "i2");
    expect(world()?.attention().lastBargeInMs).toBe(before);
    expect(world()?.device()).toMatchObject({ muted: true });
  });

  it("backs a kind off when the person talks over what it started, and logs the dismissal for learning", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, speaksThenWaits("Hello there. "));
    await setSettings(handle.runtime.store.asPort().repositories, { sensorOnArrive: "Greet them." });
    const device = await attachDevice(directory);
    const greeting = await requestWithSubscription(device, "device", { action: "sensor", event: "person.appeared", eventId: "a1" }, "a1");
    await waitFor(() => chunksOf(greeting.events).length > 0);
    expect((await device.request("device", { action: "interrupt", speechMs: 900, transcript: "not now" }, "i1")).result).toEqual({
      interrupted: true,
    });
    greeting.off();
    expect(loadedSensorHub(handle.runtime)?.limiter.backoff("presence.entered")).toBe(2);
    // The next arrival is told it was dismissed a moment ago.
    await device.request("device", { action: "sensor", event: "person.appeared", eventId: "a2" }, "a2");
    const folder = deviceStateDirectoryOf({ dataDirectory: directory });
    await waitFor(
      () =>
        existsSync(join(folder, DEVICE_DECISIONS_FILE)) && readFileSync(join(folder, DEVICE_DECISIONS_FILE), "utf8").split("\n").length > 3,
    );
    const decisions = await readDeviceDecisions(folder, 10);
    expect(decisions.map((line) => decisionWords(line).slice(6))).toEqual([
      "someone arrived: greeted (the model would act now)",
      "someone arrived: you stopped it, so it waits longer before the next",
      "someone arrived: too soon after the last one",
    ]);
    expect(decisions.at(-1)?.features).toMatchObject({ dismissedRecently: 1 });
  });

  it("backs off for a spoken stop, not for silencing an alarm, and decides with what it learned once sensor.learn is on", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, speaksThenWaits("Hello there. "));
    const repositories = handle.runtime.store.asPort().repositories;
    await setSettings(repositories, { sensorOnArrive: "Greet them.", sensorOnWave: "Wave back." });
    const device = await attachDevice(directory);
    const limiter = () => loadedSensorHub(handle.runtime)?.limiter;
    const greeting = await requestWithSubscription(device, "device", { action: "sensor", event: "person.appeared", eventId: "a1" }, "a1");
    await waitFor(() => chunksOf(greeting.events).length > 0);
    await device.request("device", utterance("stop", "u1"), "u1");
    greeting.off();
    expect(limiter()?.backoff("presence.entered")).toBe(2);
    // An alarm, then the mute switch to silence it: nothing backs off.
    await device.request("device", { action: "sensor", kind: "safety.smoke", eventId: "s1" }, "s1");
    await device.request("device", { action: "sensor", event: "mute.on", eventId: "m1" }, "m1");
    expect(limiter()?.backoff("safety.smoke")).toBe(1);
    expect(limiter()?.backoff("presence.entered")).toBe(2);
    await device.request("device", { action: "sensor", event: "mute.off", eventId: "m2" }, "m2");
    // A wave decided on the prior, then, with a lesson against waves, on what was learned.
    const folder = deviceStateDirectoryOf({ dataDirectory: directory });
    const wave = (id: string) => device.request("device", { action: "sensor", event: "gesture.wave", eventId: id }, id);
    const waved = await requestWithSubscription(device, "device", { action: "sensor", event: "gesture.wave", eventId: "w1" }, "w1");
    waved.off();
    const lesson = ["early", "day", "evening"].map((period) => ({ kind: "gesture.wave", period, shift: -3, samples: 10, acceptRate: 0 }));
    writeFileSync(join(folder, "learned.json"), JSON.stringify({ version: 1, shifts: lesson, accepted: [], resets: {} }));
    await setSettings(repositories, { sensorOnArrive: "Greet them.", sensorOnWave: "Wave back.", sensorLearn: "on" });
    await wave("w2");
    await waitFor(async () => (await readDeviceDecisions(folder, 20)).filter((line) => line.kind === "gesture.wave").length >= 2);
    const waves = (await readDeviceDecisions(folder, 20)).filter((line) => line.kind === "gesture.wave");
    expect(waves.map((line) => line.outcome)).toEqual(["started", "ignored"]);
    expect(waves[1]?.p).toBeLessThan(waves[0]?.p ?? 0);
    // Nothing a person said, and no alarm, is logged as dismissed.
    const dismissed = (await readDeviceDecisions(folder, 20)).filter((line) => line.outcome === "dismissed");
    expect(dismissed.map((line) => line.kind)).toEqual(["presence.entered"]);
  });

  it("decides with what it learned under sensor.learn frozen, and learns nothing in the background", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, speaksThenWaits("Hello there. "));
    const repositories = handle.runtime.store.asPort().repositories;
    const folder = deviceStateDirectoryOf({ dataDirectory: directory });
    const lesson = (["early", "day", "evening"] as const).map((period) => ({
      kind: "gesture.wave",
      period,
      shift: -3,
      samples: 10,
      acceptRate: 0,
    }));
    const learned = JSON.stringify({ version: 1, shifts: lesson, accepted: [], resets: {} });
    writeFileSync(join(folder, "learned.json"), learned);
    await setSettings(repositories, { sensorOnWave: "Wave back.", sensorDecide: "on", sensorLearn: "frozen" });
    const device = await attachDevice(directory);
    await device.request("device", { action: "sensor", event: "gesture.wave", eventId: "w1" }, "w1");
    await waitFor(async () => (await readDeviceDecisions(folder, 20)).some((line) => line.kind === "gesture.wave"));
    const waves = (await readDeviceDecisions(folder, 20)).filter((line) => line.kind === "gesture.wave");
    // The lesson lets the wave pass, unless it is one of the one in four acted on anyway, chosen by its time, so the
    // lesson can still hear an answer: which, the logged line itself says.
    const { PRIOR_WEIGHTS, explores, weightsWithShifts } = await import("@tavi/sensors");
    const [wave] = waves;
    const weights = weightsWithShifts(PRIOR_WEIGHTS, lesson, Number(wave?.local.slice(0, 2)));
    const chosen = wave === undefined ? undefined : explores("gesture.wave", wave.features, wave.rule, weights, wave.at);
    expect(waves.map((line) => line.outcome)).toEqual([chosen === undefined ? "ignored" : "started"]);
    expect(wave?.explored).toBe(chosen === undefined ? undefined : true);
    // On, the first decision would learn again from the log, which holds no answers, and drop the lesson.
    await delay(50);
    expect(readFileSync(join(folder, "learned.json"), "utf8")).toBe(learned);
  });

  it("takes a person's own report on an ordinary owner, as this computer's, busy until it is reported off", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, undefined, false);
    const report = capture();
    const reported = await sensorCliCommand(
      { action: "report", kind: "os.focus", on: true, dataDirectory: directory },
      report.io,
      () => new Date("2026-12-03T12:00:00.000Z"),
    );
    expect(reported, report.err()).toBe(EXIT.ok);
    expect(report.out()).toBe("Noted: os.focus on\n");
    const hub = loadedSensorHub(handle.runtime);
    expect(hub?.world.attention()).toMatchObject({ busy: true });
    expect(hub?.ingress.sources()).toEqual([expect.objectContaining({ source: "report", received: 1 })]);
    expect(hub?.digest()).toBe("They asked not to be disturbed.");
    const off = capture();
    await sensorCliCommand(
      { action: "report", kind: "os.focus", on: false, dataDirectory: directory },
      off.io,
      () => new Date("2026-12-03T12:05:00.000Z"),
    );
    expect(off.out()).toBe("Noted: os.focus off\n");
    expect(hub?.world.attention()).not.toMatchObject({ busy: true });
  });

  it("starts no sensor turn while Home is in one", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, speaksThenWaits("Let me think about that. "));
    const repositories = handle.runtime.store.asPort().repositories;
    await setSettings(repositories, { sensorOnWave: "Wave back." });
    const device = await attachDevice(directory);
    const turn = await requestWithSubscription(device, "device", utterance("Think hard", "slow"), "slow");
    await waitFor(() => chunksOf(turn.events).length > 0);
    const waved = await device.request("device", { action: "sensor", event: "gesture.wave", eventId: "w1" }, "w1");
    expect(waved.result).toEqual({ kind: "ignored", reason: "busy" });
    turn.off();
  });

  it("answers an alarm with a chime and words even in quiet hours, not again within half a minute, and logs it", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    await quietAroundNow(handle);
    const script = join(directory, "alarm.json");
    writeFileSync(
      script,
      JSON.stringify([
        { sensor: "safety.smoke", source: "smoke" },
        { sensor: "safety.smoke", source: "smoke" },
        { sensor: "presence.entered" },
        { sensor: "audio.event", data: { label: "doorbell" } },
      ]),
    );
    const io = capture();
    const options = { action: "simulate", script, outDirectory: join(directory, "out"), dataDirectory: directory } as const;
    expect(await deviceCliCommand(options, io.io), io.err()).toBe(EXIT.ok);
    expect(io.out()).toContain(
      [
        "01 sensed safety.smoke: answered with no turn (chime)",
        '   said "The smoke alarm is going off."',
        "02 sensed safety.smoke: started nothing (debounced)",
        "03 sensed presence.entered: started nothing (quiet-hours)",
        "04 sensed audio.event: started nothing (quiet-hours)",
      ].join("\n"),
    );
    // What was decided, in words, and nothing a source said beyond its kind.
    const folder = deviceStateDirectoryOf({ dataDirectory: directory });
    await waitFor(
      () =>
        existsSync(join(folder, DEVICE_DECISIONS_FILE)) && readFileSync(join(folder, DEVICE_DECISIONS_FILE), "utf8").split("\n").length > 4,
    );
    expect((await readDeviceDecisions(folder, 10)).map((line) => decisionWords(line).slice(6))).toEqual([
      "the smoke alarm: said so at once (the model would act now)",
      "the smoke alarm: too soon after the last one",
      "someone arrived: quiet hours",
      "a sound: quiet hours",
    ]);
    expect(readFileSync(join(folder, DEVICE_DECISIONS_FILE), "utf8")).not.toContain("doorbell");
    if (process.platform !== "win32") expect(statSync(join(folder, DEVICE_DECISIONS_FILE)).mode & 0o777).toBe(0o600);
    const status = capture();
    expect(await deviceCliCommand({ action: "status", dataDirectory: directory, decisions: true }, status.io)).toBe(EXIT.ok);
    expect(status.out()).toContain("sensor decisions (the last 4):");
    expect(status.out()).toMatch(/ {2}\d\d:\d\d the smoke alarm: too soon after the last one/);
  });

  it("says a retried alarm again, though it is too soon for a new one", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const device = await attachDevice(directory);
    const smoke = { action: "sensor", kind: "safety.smoke", eventId: "smoke1" } as const;
    const first = (await device.request("device", smoke, "r1")).result;
    expect(first).toMatchObject({ kind: "effect", effects: [{ kind: "chime", name: "alarm" }] });
    expect((await device.request("device", smoke, "r2")).result).toEqual(first);
    expect((await device.request("device", { ...smoke, eventId: "smoke2" }, "r3")).result).toEqual({
      kind: "ignored",
      reason: "debounced",
    });
  });

  it("with the model on, holds a doorbell while the person is on a call and says it once they are free", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    await setSettings(handle.runtime.store.asPort().repositories, { sensorDecide: "on", sensorOnArrive: "Greet them." });
    const device = await attachDevice(directory);
    const sense = async (kind: string, eventId: string, data?: Record<string, string | number | boolean>) =>
      (await device.request("device", { action: "sensor", kind, eventId, ...(data === undefined ? {} : { data }) }, eventId)).result;
    expect(await sense("os.mic", "m1", { inUse: true })).toEqual({ kind: "noted", muted: false });
    expect(await sense("audio.event", "d1", { label: "doorbell" })).toEqual({ kind: "ignored", reason: "deferred" });
    // Off the call: the doorbell is said now.
    expect(await sense("os.mic", "m2", { inUse: false })).toEqual({
      kind: "effect",
      text: "Someone is at the door.",
      lang: "en",
      effects: [{ kind: "chime", name: "doorbell" }],
    });
    // Said once: nothing is left to release.
    expect(await sense("os.mic", "m3", { inUse: false })).toEqual({ kind: "noted", muted: false });
  });

  it("says a held doorbell through the watch once the call ends with no word from the sidecar", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    await setSettings(handle.runtime.store.asPort().repositories, { sensorDecide: "on" });
    const device = await attachDevice(directory);
    const released: unknown[] = [];
    device.onEvent(({ event }) => {
      if (event.kind === "device.effect") released.push({ text: event.text, effects: event.effects });
    });
    await device.request("device", { action: "watch", camera: false }, "w");
    // The call ends on its own: what said it holds only a moment.
    await device.request("device", { action: "sensor", kind: "os.mic", eventId: "m1", data: { inUse: true }, ttlMs: 300 }, "m1");
    const rang = await device.request(
      "device",
      { action: "sensor", kind: "audio.event", eventId: "d1", data: { label: "doorbell" } },
      "d1",
    );
    expect(rang.result).toEqual({ kind: "ignored", reason: "deferred" });
    await rescoreHeldNotices(handle.runtime);
    expect(released).toEqual([]);
    await waitFor(() => loadedSensorHub(handle.runtime)?.world.attention().micInUse !== true);
    await rescoreHeldNotices(handle.runtime);
    await waitFor(() => released.length === 1);
    expect(released).toEqual([{ text: "Someone is at the door.", effects: [{ kind: "chime", name: "doorbell" }] }]);
  });

  it("forgets who the device's sensors saw once its sidecar's connection closes, and keeps that the camera is attached", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const device = await attachDevice(directory);
    const world = () => loadedSensorHub(handle.runtime)?.world;
    await device.request("device", { action: "watch" }, "w");
    expect(world()?.device()).toMatchObject({ cameraAttached: true });
    await device.request("device", { action: "sensor", kind: "presence.entered", eventId: "p1" }, "p1");
    expect(world()?.presence().state).toBe("present");
    await device.close();
    await waitFor(() => world()?.presence().state === "unknown");
    expect(world()?.device()).toMatchObject({ cameraAttached: false });
  });

  it("tells a sensor's turn when more than one person is there, so it asks for nothing personal", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    await setSettings(handle.runtime.store.asPort().repositories, { sensorOnArrive: "Greet them." });
    const device = await attachDevice(directory);
    const arrived = await device.request("device", { action: "sensor", event: "person.appeared", eventId: "a1", data: { count: 3 } }, "a1");
    expect(arrived.result).toMatchObject({ kind: "turn" });
    const home = (arrived.result as { taskId: string }).taskId;
    await waitFor(async () => (await handle.runtime.store.asPort().repositories.transcripts.page(home, { limit: 10 })).entries.length > 0);
    const page = await handle.runtime.store.asPort().repositories.transcripts.page(home, { limit: 10 });
    expect(JSON.stringify(page)).toContain("More than one person is here");
  });

  it("runs a sensor's turns in their own side chat when sensor.chat names one, and tells Home as it settles", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const repositories = handle.runtime.store.asPort().repositories;
    await setSettings(repositories, {
      sensorOnArrive: "Greet them.",
      sensorChat: "Garage",
      sensorDebounceMs: { "presence.entered": 0 },
      sensorTurnsPerHour: { "presence.entered": 60 },
    });
    const device = await attachDevice(directory);
    const principal = handle.runtime.access.resolveWorkspace("default")?.principalId ?? "";
    // Over, and no longer the device's voice: the next sensor turn is not held behind it.
    const settled = async (taskId: string) =>
      await waitFor(
        async () =>
          !["queued", "running"].includes((await repositories.tasks.get(taskId))?.status ?? "queued") &&
          !handle.runtime.abortRegistry.has(taskId),
      );
    const arrive = async (eventId: string) => {
      const arrived = await device.request("device", { action: "sensor", event: "person.appeared", eventId }, eventId);
      expect(arrived.result).toMatchObject({ kind: "turn" });
      const taskId = (arrived.result as { taskId: string }).taskId;
      await settled(taskId);
      return taskId;
    };
    // No Home yet: the first begins it, and the side chat opens from it.
    const first = await arrive("a1");
    const home = await repositories.tasks.homeOf("default", principal);
    expect(first).toBe(home);
    const side = await arrive("a2");
    expect(side).not.toBe(home);
    expect(await repositories.tasks.get(side)).toMatchObject({ chatKind: "side", parentChatId: home });
    const listed = await handle.runtime.store.listTaskSessions({ workspaceId: "default", chatKinds: ["side"], parentChatId: home });
    expect(listed.rows.find((row) => row.taskId === side)).toMatchObject({ title: "Garage", titleSource: "reader" });
    // The next is the same side chat's next turn, and Home is told of it, not given it.
    expect(await arrive("a3")).toBe(side);
    const turns = await repositories.transcripts.page(home ?? "", { limit: 50 });
    expect(JSON.stringify(turns).match(/Greet them\./g)).toHaveLength(1);
    await waitFor(async () => (await repositories.transcripts.notices(home ?? "", { limit: 10 })).some((n) => n.sourceTaskId === side));
    expect(await repositories.transcripts.notices(home ?? "", { limit: 10 })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "side-chat-settled", sourceTaskId: side, title: expect.stringContaining("Garage") }),
      ]),
    );
  });

  it("holds the next sensor event while the sensor's side chat is in a turn, and a spoken stop stops it", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, answersOnceThenWaits("Hello. ", "Hello again. "));
    const repositories = handle.runtime.store.asPort().repositories;
    await setSettings(repositories, {
      sensorOnArrive: "Greet them.",
      sensorChat: "Garage",
      sensorDebounceMs: { "presence.entered": 0 },
      sensorTurnsPerHour: { "presence.entered": 60 },
    });
    const device = await attachDevice(directory);
    // The first begins Home; the side chat opens from it on the next.
    const home = (await device.request("device", { action: "sensor", event: "person.appeared", eventId: "a1" }, "a1")).result as {
      taskId: string;
    };
    await waitFor(
      async () => (await repositories.tasks.get(home.taskId))?.status === "completed" && !handle.runtime.abortRegistry.has(home.taskId),
    );
    const side = await requestWithSubscription(device, "device", { action: "sensor", event: "person.appeared", eventId: "a2" }, "a2");
    expect(side.response.result).toMatchObject({ kind: "turn" });
    expect((side.response.result as { taskId: string }).taskId).not.toBe(home.taskId);
    await waitFor(() => chunksOf(side.events).length > 0);
    expect((await device.request("device", { action: "sensor", event: "person.appeared", eventId: "a3" }, "a3")).result).toMatchObject({
      kind: "ignored",
      reason: "busy",
    });
    await device.request("device", utterance("stop", "halt"), "halt");
    await waitFor(() => ended(side.events));
    expect(side.events.at(-1)?.kind).toBe("task.stopped");
    side.off();
  });

  it("stops a sensor's turn when a person speaks, so they never wait behind it", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, speaksThenWaits("Hello there. "));
    const repositories = handle.runtime.store.asPort().repositories;
    await setSettings(repositories, { sensorOnArrive: "Greet them." });
    const device = await attachDevice(directory);
    const greeting = await requestWithSubscription(device, "device", { action: "sensor", event: "person.appeared", eventId: "a1" }, "a1");
    await waitFor(() => chunksOf(greeting.events).length > 0);
    const asked = await requestWithSubscription(device, "device", utterance("What is on today", "ask"), "ask");
    await waitFor(() => ended(greeting.events));
    expect(greeting.events.at(-1)?.kind).toBe("task.stopped");
    expect(asked.response.result).toMatchObject({ kind: "turn" });
    await waitFor(() => chunksOf(asked.events).length > 0);
    greeting.off();
    asked.off();
  });

  it("never stops a person's own turn for a sensor's turn that has ended", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, speaksThenWaits("Hello there. "));
    await setSettings(handle.runtime.store.asPort().repositories, { sensorOnArrive: "Greet them." });
    const device = await attachDevice(directory);
    const greeting = await requestWithSubscription(device, "device", { action: "sensor", event: "person.appeared", eventId: "a1" }, "a1");
    await waitFor(() => chunksOf(greeting.events).length > 0);
    await device.request("device", utterance("stop", "halt"), "halt");
    await waitFor(() => ended(greeting.events));
    // The greeting is over: the person's turn runs, and their next words wait for it rather than stopping it.
    const asked = await requestWithSubscription(device, "device", utterance("Think hard", "first"), "first");
    await waitFor(() => chunksOf(asked.events).length > 0);
    const again = await device.request("device", utterance("And another thing", "second"), "second");
    expect(again.result).toMatchObject({ kind: "turn" });
    await delay(300);
    expect(ended(asked.events)).toBe(false);
    greeting.off();
    asked.off();
  });

  it("follows the turn a retried sensor event started, even once muted", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory, speaksThenWaits("Hello there. "));
    const repositories = handle.runtime.store.asPort().repositories;
    await setSettings(repositories, { sensorOnArrive: "Greet them." });
    const device = await attachDevice(directory);
    const arrive = { action: "sensor", event: "person.appeared", eventId: "a1" };
    const first = await requestWithSubscription(device, "device", arrive, "a1");
    expect(first.response.result).toMatchObject({ kind: "turn", created: true, replay: false });
    await waitFor(() => chunksOf(first.events).length > 0);
    first.off();
    await device.request("device", { action: "sensor", event: "mute.on", eventId: "m1" }, "m1");
    const again = await device.request("device", arrive, "a1-again");
    expect(again.result).toMatchObject({ kind: "turn", replay: true, taskId: (first.response.result as { taskId: string }).taskId });
    expect((again.result as { subscriptionId?: string }).subscriptionId).toBeDefined();
  });

  it("looks through the simulated camera: the frame is shown by reference, kept in memory, never in the database", async () => {
    const directory = directories.create();
    const said = "I can see a cup on the table.";
    let calls = 0;
    let seen = "";
    const fixture = createFixtureModel({ turns: [{ text: said }] });
    const looks: ModelPort = {
      ...fixture,
      stream: async (request, options): Promise<ModelOutcome> => {
        calls += 1;
        if (calls === 1)
          return {
            status: "completed",
            attemptId: request.attemptId,
            text: "",
            toolCalls: [{ id: "call-look", name: "camera.look", input: {} }],
            finishReason: "tool-calls",
            usage: {},
          };
        seen = JSON.stringify(request);
        options.onEvent({ type: "text.delta", attemptId: request.attemptId, blockId: "block-1", text: said });
        return { status: "completed", attemptId: request.attemptId, text: said, toolCalls: [], usage: {} };
      },
    };
    const handle = await startDevice(directory, looks);
    const repositories = handle.runtime.store.asPort().repositories;
    await setSettings(repositories, { voiceCore: ["camera.look"] });
    // A JPEG with a marker the database must never hold.
    const marker = "TAVI-CAMERA-FRAME-MARKER";
    const picture = join(directory, "table.jpg");
    writeFileSync(picture, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xfe]), Buffer.from(marker), Buffer.from([0xff, 0xd9])]));
    const io = capture();
    const options = {
      action: "simulate",
      utterances: spokenWavs(directory, ["What do you see"]),
      outDirectory: join(directory, "out"),
      camera: picture,
      format: "json",
      dataDirectory: directory,
    } as const;
    expect(await deviceCliCommand(options, io.io), io.err()).toBe(EXIT.ok);
    const run = JSON.parse(io.out()) as SimulatedRun;
    expect(run.looks).toBe(1);
    expect(run.turns[0]).toMatchObject({ ended: "completed", spoken: [said] });
    // The model is shown the frame by reference; the frame itself is in memory.
    const reference = /camera-frame:[0-9a-f-]{36}/.exec(seen)?.[0] ?? "";
    expect(Buffer.from(cameraFrameOf(reference)?.data ?? []).toString("latin1")).toContain(marker);
    await handle.shutdown("test");
    for (const file of readdirSync(directory).filter((name) => name.startsWith("tavi.sqlite")))
      expect(readFileSync(join(directory, file)).includes(marker), file).toBe(false);
  });

  /**
   * A model that answers what it sees once a picture is in its request, and otherwise calls `camera.look`: the
   * requests it was sent.
   */
  const lookingModel = (said: string): { readonly model: ModelPort; readonly requests: string[] } => {
    const requests: string[] = [];
    const fixture = createFixtureModel({ turns: [{ text: said }] });
    return {
      requests,
      model: {
        ...fixture,
        stream: async (request, options): Promise<ModelOutcome> => {
          requests.push(JSON.stringify(request));
          if (!request.messages.some((message) => message.role === "tool"))
            return {
              status: "completed",
              attemptId: request.attemptId,
              text: "",
              toolCalls: [{ id: "call-look", name: "camera.look", input: {} }],
              finishReason: "tool-calls",
              usage: {},
            };
          options.onEvent({ type: "text.delta", attemptId: request.attemptId, blockId: "block-1", text: said });
          return { status: "completed", attemptId: request.attemptId, text: said, toolCalls: [], usage: {} };
        },
      },
    };
  };
  /** A local `llama-server` running a model that reads images: what Home's model must be for a look ahead of it. */
  const localVision = {
    providers: [
      { connectionId: "fixture", kind: "openai-compatible" as const, baseUrl: "http://127.0.0.1:1/v1", credentialRef: "fixture" },
    ],
    defaultModel: "qwen3.5-2b",
  };
  /** "What do you see" spoken to a simulated sidecar whose camera shows `picture`; the run it reports. */
  const simulateLook = async (
    directory: string,
    withCamera = true,
    cameraAgeMs?: number,
    cameraDelayMs?: number,
  ): Promise<SimulatedRun> => {
    const picture = join(directory, "table.jpg");
    writeFileSync(picture, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const io = capture();
    const options = {
      action: "simulate",
      utterances: spokenWavs(directory, ["What do you see"]),
      outDirectory: join(directory, "out"),
      ...(withCamera ? { camera: picture } : {}),
      ...(cameraAgeMs === undefined ? {} : { cameraAgeMs }),
      ...(cameraDelayMs === undefined ? {} : { cameraDelayMs }),
      format: "json",
      dataDirectory: directory,
    } as const;
    expect(await deviceCliCommand(options, io.io), io.err()).toBe(EXIT.ok);
    return JSON.parse(io.out()) as SimulatedRun;
  };

  it("saves sensor.os on a device's owner, saying it reads no desktop signals there (SER8 DEV-18)", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const owner = await findLiveOwner(directory);
    if (owner === undefined) throw new Error("no owner");
    const operator = await createIpcClient({ ...owner, maxAttempts: 1 });
    running.push(() => operator.close());
    const set = await operator.request("workspace-settings", { action: "set", key: "sensorOs", value: "idle,mic" }, "os");
    expect(set.ok).toBe(true);
    expect((set.result as { notice?: string }).notice).toContain("this owner runs the device profile and reads no desktop signals");
    const cleared = await operator.request("workspace-settings", { action: "set", key: "sensorOs", value: "none" }, "none");
    expect((cleared.result as { notice?: string }).notice).toBeUndefined();
  });

  it("tells the device how long a reply may take to begin when Home's model is local (SER8 DEV-1)", async () => {
    const directory = directories.create();
    const { model } = lookingModel("Hello.");
    await startDevice(directory, model, true, [], undefined, localVision);
    const device = await attachDevice(directory);
    const settings = (await device.request("device", { action: "settings" }, "s1")).result as { readonly replyWithinMs?: number };
    // The local connection's first-byte wait, which may include loading the model: longer than the simulator's 60 s.
    expect(settings.replyWithinMs).toBeGreaterThan(60_000);
  });

  it("tells the model the language an utterance was heard in, so a Bulgarian question is answered in Bulgarian (SER8 DEV-18)", async () => {
    const directory = directories.create();
    const requests: string[] = [];
    const fixture = createFixtureModel({ turns: [{ text: "Слънчево е." }, { text: SUNNY }] });
    await startDevice(directory, {
      ...fixture,
      stream: async (request, options) => {
        requests.push(JSON.stringify(request));
        return await fixture.stream(request, options);
      },
    });
    const device = await attachDevice(directory);
    expect((await device.request("device", { ...utterance("какво е времето навън", "bg1"), lang: "bg" }, "bg1")).ok).toBe(true);
    await waitFor(() => requests.length === 1);
    expect(requests[0]).toContain("The person said this message in Bulgarian: reply in Bulgarian.");
    // No language heard, none said: the workspace's own language stands.
    expect((await device.request("device", utterance("what is the weather outside", "en1"), "en1")).ok).toBe(true);
    await waitFor(() => requests.length === 2);
    expect(requests[1]).not.toContain("said this message in");
  });

  it("looks before the first model step when Home's model is local and reads images: one model call, with the picture", async () => {
    const directory = directories.create();
    const said = "A cup on the table.";
    const { model, requests } = lookingModel(said);
    const handle = await startDevice(directory, model, true, [], undefined, localVision);
    await setSettings(handle.runtime.store.asPort().repositories, { voiceCore: ["camera.look"] });
    const run = await simulateLook(directory);
    expect(run.looks).toBe(1);
    expect(run.turns[0]).toMatchObject({ ended: "completed", spoken: [said] });
    // The look ran first: the model was asked once, and its one request already held the frame.
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatch(/camera-frame:[0-9a-f-]{36}/);
    // Timed: the camera's answer is in the turn's stages, which the log writes after the turn ends.
    const stagesPath = join(deviceStateDirectoryOf({ dataDirectory: directory }), "stages.jsonl");
    await waitFor(() => existsSync(stagesPath) && readFileSync(stagesPath, "utf8").includes("\n"));
    const stages = JSON.parse(readFileSync(stagesPath, "utf8").split("\n")[0] ?? "");
    expect(stages).toHaveProperty("captureMs");
  });

  it("leaves the look to the model on a model that is not local, and when camera.look is not offered", async () => {
    const remote = directories.create();
    const first = lookingModel("A cup.");
    const handle = await startDevice(remote, first.model, true, [], undefined, { defaultModel: "qwen3.5-2b" });
    await setSettings(handle.runtime.store.asPort().repositories, { voiceCore: ["camera.look"] });
    await simulateLook(remote);
    // Two calls, as before: the model asks for the look itself (and a remote one is told the picture was not shown).
    expect(first.requests).toHaveLength(2);
    await handle.shutdown("test");

    const unoffered = directories.create();
    const second = lookingModel("I cannot look.");
    const offering = await startDevice(unoffered, second.model, true, [], undefined, localVision);
    // A voice core that leaves camera.look out: no first call runs, and the model is asked as before.
    await setSettings(offering.runtime.store.asPort().repositories, { voiceCore: ["memory.search"] });
    await simulateLook(unoffered);
    expect(second.requests[0]).not.toMatch(/camera-frame:/);
  });

  it("looks ahead of no model with no camera watching (a muted device hears no utterance at all)", async () => {
    const directory = directories.create();
    const { model, requests } = lookingModel("A cup.");
    const handle = await startDevice(directory, model, true, [], undefined, localVision);
    await setSettings(handle.runtime.store.asPort().repositories, { voiceCore: ["camera.look"] });
    // No camera: the model's own look fails as the tool does today, and it answers from that.
    await simulateLook(directory, false);
    expect(requests[0]).not.toMatch(/camera-frame:/);
  });

  it("does not show a stale picture: the model is told the camera was slow", async () => {
    const directory = directories.create();
    const { model, requests } = lookingModel("The camera was slow.");
    const handle = await startDevice(directory, model, true, [], undefined, localVision);
    await setSettings(handle.runtime.store.asPort().repositories, { voiceCore: ["camera.look"] });
    const run = await simulateLook(directory, true, 3_000);
    expect(run.looks).toBe(1);
    expect(requests[0]).not.toMatch(/camera-frame:/);
    expect(requests[0]).toContain("the camera was slow: its picture was 3000 ms old");
  });

  it("waits for a camera that answers late, within its time, and shows the picture", async () => {
    const directory = directories.create();
    const { model, requests } = lookingModel("A cup.");
    const handle = await startDevice(directory, model, true, [], undefined, localVision);
    await setSettings(handle.runtime.store.asPort().repositories, { voiceCore: ["camera.look"] });
    const run = await simulateLook(directory, true, undefined, 50);
    expect(run.looks).toBe(1);
    expect(requests[0]).toMatch(/camera-frame:[0-9a-f-]{36}/);
    expect(readFileSync(join(directory, "out", "transcript.txt"), "utf8")).toContain("50 ms late");
  });

  it("shows a look the camera never answered as the failed result it is, and the turn goes on with one model call", async () => {
    const directory = directories.create();
    const { model, requests } = lookingModel("I could not see just now.");
    const handle = await startDevice(directory, model, true, [], undefined, localVision);
    await setSettings(handle.runtime.store.asPort().repositories, { voiceCore: ["camera.look"] });
    // Later than the owner waits for a picture (5 s): the first call fails, and the model is told so.
    const run = await simulateLook(directory, true, undefined, 5_500);
    // The filler while the camera is waited for, then the answer.
    expect(run.turns[0]).toMatchObject({ ended: "completed", spoken: ["Let me look.", "I could not see just now."] });
    expect(requests).toHaveLength(1);
    expect(requests[0]).not.toMatch(/camera-frame:/);
    expect(requests[0]).toContain("the camera did not answer within 5000 ms");
  }, 30_000);

  it("refuses firstCalls from a client", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const live = await findLiveOwner(directory);
    if (live === undefined) throw new Error("no owner");
    const owner = await createIpcClient({ ...live, maxAttempts: 1 });
    running.push(() => owner.close());
    const answer = await owner.request(
      "run",
      {
        prompt: "what do you see",
        workspaceId: "default",
        principal: "operator",
        operationKey: "outside-first-calls",
        approval: "client",
        firstCalls: [{ tool: "camera.look", input: {} }],
      },
      "r1",
    );
    expect(answer.error?.code).toBe("INVALID_INPUT");
    expect(answer.error?.message).toContain("firstCalls");
  });

  it("refuses a look while the mute switch is on, and with no camera watching", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const device = await attachDevice(directory);
    const look = async () => await handle.runtime.tools.get("camera.look")?.handler({ input: {} } as never);
    await expect(look()).rejects.toThrow("no camera is attached");
    await device.request("device", { action: "watch" }, "watch");
    await device.request("device", { action: "sensor", event: "mute.on", eventId: "m1" }, "m1");
    await expect(look()).rejects.toThrow("mute switch is on");
    // A frame no look waits for is not taken, and one that is not the image it says is refused.
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
    const stray = await device.request("device", { action: "frame", captureId: "nobody", mediaType: "image/jpeg", data: jpeg }, "f1");
    expect(stray.result).toEqual({ accepted: false });
    const png = await device.request("device", { action: "frame", captureId: "nobody", mediaType: "image/png", data: jpeg }, "f2");
    expect(png.error?.code).toBe("INVALID_INPUT");
  });

  it("answers a code read with the codes the sidecar decoded, and no frame", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const device = await attachDevice(directory);
    device.onEvent(({ event }) => {
      if (event.kind !== "camera.capture" || event.read !== "code") return;
      void device.request(
        "device",
        { action: "codes", captureId: event.captureId, cameraId: "cam0", codes: [{ format: "qr_code", text: "https://example.com/menu" }] },
        `c-${event.captureId}`,
      );
    });
    await device.request("device", { action: "watch" }, "watch");
    const read = await handle.runtime.tools.get("camera.look")?.handler({ input: { read: "code" } } as never);
    expect(read).toMatchObject({ codes: [{ format: "qr_code", text: "https://example.com/menu" }] });
    const stray = await device.request("device", { action: "codes", captureId: "nobody", codes: [] }, "c1");
    expect(stray.result).toEqual({ accepted: false });
  });

  it("gives the camera to the latest watch, and takes it back when that connection closes", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const first = await attachDevice(directory);
    const second = await attachDevice(directory);
    const asked: string[] = [];
    second.onEvent(({ event }) => {
      if (event.kind === "camera.capture") asked.push(event.captureId);
    });
    await first.request("device", { action: "watch" }, "w1");
    // A repeated watch on one connection replaces its subscription.
    await first.request("device", { action: "watch" }, "w2");
    await second.request("device", { action: "watch" }, "w3");
    const look = handle.runtime.tools.get("camera.look")?.handler({ input: {} } as never);
    await waitFor(() => asked.length === 1);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
    const frame = await second.request("device", { action: "frame", captureId: asked[0] ?? "", mediaType: "image/jpeg", data: jpeg }, "f");
    expect(frame.result).toEqual({ accepted: true });
    await expect(look).resolves.toMatchObject({ taviMedia: { mediaType: "image/jpeg" } });
    await second.close();
    await waitFor(() => !deviceCameraOf(handle.runtime).attached);
    await expect(handle.runtime.tools.get("camera.look")?.handler({ input: {} } as never)).rejects.toThrow("no camera is attached");
  });

  it("asks for a glance sized to the board: 448 with no bench, one size smaller while the board conserves", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const board = await boardAtEase(handle);
    const sidecar = await attachDevice(directory);
    const lookOnce = await glances(handle, sidecar);
    expect(await lookOnce()).toBe(448);
    await board.press();
    expect(await lookOnce()).toBe(336);
  });

  it("sizes the glance from Home's model's bench, within the workspace's camera.glanceBudgetMs", async () => {
    const directory = directories.create();
    // Home's model reads an image token in 5 ms, a token per thousand pixels: 768 (≈442 tokens) reads in about 2.2 s.
    recordVisionBench(directory, {
      connectionId: "fixture",
      model: "qwen3.5-2b",
      measuredAt: "2026-12-03T00:00:00.000Z",
      samples: [224, 448, 768].map((edge) => {
        const imageTokens = Math.round((edge * Math.round(edge * 0.75)) / 1000);
        return { edge, imageTokens, promptMs: imageTokens * 5 };
      }),
    });
    const handle = await startDevice(directory, undefined, true, [], undefined, localVision);
    await boardAtEase(handle);
    const sidecar = await attachDevice(directory);
    const lookOnce = await glances(handle, sidecar);
    expect(await lookOnce()).toBe(768);
    // A budget of one second fits 336 (≈85 tokens, 0.4 s) and 448 (≈150 tokens, 0.75 s), not 560 (≈235, 1.2 s).
    const settings = handle.runtime.store.asPort().repositories.workspaceSettings;
    await settings.set({
      workspaceId: "default",
      settings: { cameraGlanceBudgetMs: 1000 },
      expectedRevision: (await settings.get("default")).revision,
      actor: "operator",
      now: nowTimestamp(),
    });
    expect(await lookOnce()).toBe(448);
  });

  it("tells a watching sidecar the board's load, and a watch with no camera does not take the camera", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const { qos, press } = await boardAtEase(handle);
    expect(qos.current.level).toBe("normal");
    const sidecar = await attachDevice(directory);
    const told: { subscriptionId: string | undefined; level: string; reasons: readonly string[] }[] = [];
    sidecar.onEvent(({ subscriptionId, event }) => {
      if (event.kind === "device.qos") told.push({ subscriptionId, level: event.level, reasons: event.reasons });
    });
    await sidecar.request("device", { action: "watch", camera: false }, "w1");
    // A repeated watch replaces the subscription the load is told on.
    const second = (await sidecar.request("device", { action: "watch", camera: false }, "w2")).result as { subscriptionId: string };
    expect(deviceCameraOf(handle.runtime).attached).toBe(false);
    expect(told).toEqual([]);
    await press();
    await waitFor(() => told.length === 1);
    expect(told).toEqual([{ subscriptionId: second.subscriptionId, level: "conserve", reasons: ["throttled"] }]);
    // A closed connection is told nothing more.
    await sidecar.close();
    await waitFor(() => !qos.attached);
  });

  it("lets a test force the board's load on an owner started with --simulate, from its own endpoint only", async () => {
    const directory = directories.create();
    vi.stubEnv("TAVI_SIMULATE", "1");
    let handle: ServeHandle;
    try {
      handle = await startDevice(directory);
    } finally {
      vi.unstubAllEnvs();
    }
    const sidecar = await attachDevice(directory);
    const told: { level: string; reasons: readonly string[] }[] = [];
    sidecar.onEvent(({ event }) => {
      if (event.kind === "device.qos") told.push({ level: event.level, reasons: event.reasons });
    });
    await sidecar.request("device", { action: "watch", camera: false }, "w1");
    // The device's own endpoint refuses it: a sidecar may not force what it is told.
    const fromDevice = await sidecar.request("device", { action: "simulate", qos: "minimal" }, "s0");
    expect(fromDevice).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    const live = await findLiveOwner(directory);
    if (live === undefined) throw new Error("no owner");
    const owner = await createIpcClient({ ...live, maxAttempts: 1 });
    running.push(() => owner.close());
    // Forced: told at once, with the reasons a board that pressed gives.
    expect((await owner.request("device", { action: "simulate", qos: "minimal" }, "s1")).result).toEqual({ qos: "minimal", forced: true });
    await waitFor(() => told.length === 1);
    expect(told).toEqual([{ level: "minimal", reasons: ["throttled", "memory"] }]);
    // The settings say it is forced, which tavi device status reads (SER8 DEV-10).
    expect(((await sidecar.request("device", { action: "settings" }, "g0")).result as { qos?: unknown }).qos).toEqual({
      level: "minimal",
      forced: true,
    });
    // Back to the board's own reading, at once rather than after it eases.
    const back = (await owner.request("device", { action: "simulate", qos: null }, "s2")).result as { qos: string; forced: boolean };
    expect(back.forced).toBe(false);
    await waitFor(() => told.length === 2);
    expect(told[1]?.level).toBe(back.qos);
    // Said where a person looks: tavi device status (the settings) and tavi doctor.
    expect(((await sidecar.request("device", { action: "settings" }, "g1")).result as { simulated?: boolean }).simulated).toBe(true);
    const doctor = await buildDoctorDocument(handle.runtime, { integrity: "skip" });
    expect(doctor.runtime.simulate).toBe(true);
  });

  it("lets a test step the clock of an owner started with --simulate: quiet hours, the prompt and the folder follow", async () => {
    const directory = directories.create();
    const requests: string[] = [];
    const fixture = createFixtureModel({ turns: [{ text: SUNNY }] });
    const model: ModelPort = {
      ...fixture,
      stream: async (request, options) => {
        requests.push(JSON.stringify(request));
        return await fixture.stream(request, options);
      },
    };
    vi.stubEnv("TAVI_SIMULATE", "1");
    let handle: ServeHandle;
    try {
      handle = await startDevice(directory, model);
    } finally {
      vi.unstubAllEnvs();
    }
    await setSettings(handle.runtime.store.asPort().repositories, {
      timezone: "UTC",
      sensorOnArrive: "Greet them.",
      sensorQuietHours: { start: "22:00", end: "08:00" },
    });
    const sidecar = await attachDevice(directory);
    // The device's own endpoint refuses it: a sidecar may not step the owner's clock.
    expect(await sidecar.request("device", { action: "clock", set: "2026-03-02T02:10:00Z" }, "c0")).toMatchObject({
      ok: false,
      error: { code: "NOT_AUTHORIZED" },
    });
    const live = await findLiveOwner(directory);
    if (live === undefined) throw new Error("no owner");
    const owner = await createIpcClient({ ...live, maxAttempts: 1 });
    running.push(() => owner.close());
    expect(await owner.request("device", { action: "clock", set: "2026-03-02T02:10:00Z", advanceMs: 1 }, "c1")).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT" },
    });
    const set = (await owner.request("device", { action: "clock", set: "2026-03-02T02:10:00Z" }, "c2")).result as { now: string };
    expect(set.now).toMatch(/^2026-03-02T02:10:/u);
    // 02:10 is in the quiet hours: an arrival starts no greeting.
    const arrived = await sidecar.request("device", { action: "sensor", event: "person.appeared", eventId: "q1", source: "cam0" }, "q1");
    expect(arrived.result).toEqual({ kind: "ignored", reason: "quiet-hours" });
    // The prompt's local time is the stepped one.
    await sidecar.request("device", utterance("What is the weather like?", "u1"), "u1");
    await waitFor(() => requests.length > 0);
    expect(requests[0]).toMatch(/02:1[01]/u);
    // Moved on past the quiet hours, it greets.
    const later = (await owner.request("device", { action: "clock", advanceMs: 6 * 60 * 60 * 1000 }, "c3")).result as { now: string };
    expect(later.now).toMatch(/^2026-03-02T08:1/u);
    // The owner's state folder keeps the step, for `sensor review` and for the owner started again; the device folder
    // holds nothing of it (SER8 DEV-9).
    const stateFolder = deviceStateDirectoryOf({ dataDirectory: directory });
    expect(readSimulatedClock(stateFolder)).toBeTypeOf("number");
    expect(readSimulatedClock(deviceDirectoryOf({ dataDirectory: directory }))).toBeUndefined();
    expect(deviceNow(stateFolder).toISOString()).toMatch(/^2026-03-02T08:1/u);
    // Stopped, the process reads real time again; started again under --simulate, it goes on from the step.
    await handle.shutdown("test restart");
    expect(OWNER_TIME.offsetMs()).toBe(0);
    vi.stubEnv("TAVI_SIMULATE", "1");
    let again: ServeHandle;
    try {
      again = await startDevice(directory, model);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(again.runtime.clock.now()).toMatch(/^2026-03-02T08:1/u);
    // --reset goes back to real time and forgets the step.
    const reattached = await createIpcClient({ ...((await findLiveOwner(directory)) ?? live), maxAttempts: 1 });
    running.push(() => reattached.close());
    const reset = (await reattached.request("device", { action: "clock", reset: true }, "c4")).result as { offsetMs: number };
    expect(reset.offsetMs).toBe(0);
    expect(readSimulatedClock(stateFolder)).toBeUndefined();
    // Started without the flag, it reads real time and forgets the step.
    await again.shutdown("test restart");
    const plain = await startDevice(directory, model);
    expect(Math.abs(Date.parse(plain.runtime.clock.now()) - Date.now())).toBeLessThan(60_000);
    expect(readSimulatedClock(stateFolder)).toBeUndefined();
  });

  it("refuses a forced load on an owner not started with --simulate", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const live = await findLiveOwner(directory);
    if (live === undefined) throw new Error("no owner");
    const owner = await createIpcClient({ ...live, maxAttempts: 1 });
    running.push(() => owner.close());
    expect(await owner.request("device", { action: "simulate", qos: "conserve" }, "s1")).toMatchObject({
      ok: false,
      error: { code: "NOT_AUTHORIZED", message: expect.stringContaining("--simulate") },
    });
    expect(await owner.request("device", { action: "clock", advanceMs: 1_000 }, "c1")).toMatchObject({
      ok: false,
      error: { code: "NOT_AUTHORIZED", message: expect.stringContaining("--simulate") },
    });
    expect(deviceQosOf(handle.runtime).current.level).toBe("normal");
    expect((await buildDoctorDocument(handle.runtime, { integrity: "skip" })).runtime.simulate).toBeUndefined();
  });

  it("attaches a screen beside a watching sidecar, leaving the sidecar its camera and its load, and lets the screen speak only as a screen", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const { press } = await boardAtEase(handle);
    const sidecar = await attachDevice(directory);
    const told: string[] = [];
    sidecar.onEvent(({ event }) => told.push(event.kind));
    await sidecar.request("device", { action: "watch" }, "w1");
    expect(deviceCameraOf(handle.runtime).attached).toBe(true);

    const screen = await attachDevice(directory);
    const shown: { kind: string; subscriptionId: string | undefined; event: unknown }[] = [];
    screen.onEvent(({ subscriptionId, event }) => shown.push({ kind: event.kind, subscriptionId, event }));
    const attached = await screen.request("device", { action: "display", capabilities: SCREEN }, "d1");
    expect(attached.ok, JSON.stringify(attached.error)).toBe(true);
    const { subscriptionId } = attached.result as { subscriptionId: string };
    await waitFor(() => shown.some((frame) => frame.kind === "display.scene"));
    expect(shown[0]).toMatchObject({ kind: "display.scene", subscriptionId, event: { scene: { cue: { lifecycle: "idle" }, cards: [] } } });

    // The sidecar keeps its camera and is still told the board's load; the screen is not.
    expect(deviceCameraOf(handle.runtime).attached).toBe(true);
    await press();
    await waitFor(() => told.includes("device.qos"));
    expect(shown.map((frame) => frame.kind)).not.toContain("device.qos");

    // A cue reaches the screen, with the scene's rev.
    await sidecar.request("device", { action: "partial", text: "what time", utteranceId: "p1", stable: false }, "p1");
    await waitFor(() => shown.some((frame) => frame.kind === "device.cue"));
    expect(shown.find((frame) => frame.kind === "device.cue")?.event).toMatchObject({
      cue: { lifecycle: "listening" },
      rev: expect.any(Number),
    });

    // A screen's connection cannot speak as the sidecar.
    for (const payload of [{ action: "watch", camera: false }, utterance("open the door", "u1"), { action: "settings" }]) {
      expect((await screen.request("device", payload, `x-${String(payload.action)}`)).error?.code).toBe("NOT_AUTHORIZED");
    }
    expect(deviceCameraOf(handle.runtime).attached).toBe(true);
    // Nor can the sidecar's connection become a screen.
    expect((await sidecar.request("device", { action: "display", capabilities: SCREEN }, "d-side")).error?.code).toBe("NOT_AUTHORIZED");
  });

  it("holds a renderer that says display in its hello to a screen's actions from its first request", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const renderer = await attachDevice(directory, undefined, undefined, "display");
    // Before it attaches as a screen, it still cannot speak as the sidecar, nor ask the owner's own commands.
    for (const payload of [{ action: "watch", camera: false }, utterance("open the door", "u1"), { action: "settings" }]) {
      const refused = await renderer.request("device", payload, `r-${String(payload.action)}`);
      expect(refused.error).toMatchObject({ code: "NOT_AUTHORIZED", message: expect.stringContaining("screen renderer") });
    }
    expect((await renderer.request("status", {}, "r-status")).error?.code).toBe("NOT_AUTHORIZED");
    expect(deviceCameraOf(handle.runtime).attached).toBe(false);
    // A screen's own actions it may send.
    const attached = await renderer.request("device", { action: "display", capabilities: SCREEN }, "r-display");
    expect(attached.ok, JSON.stringify(attached.error)).toBe(true);
    const { subscriptionId } = attached.result as { subscriptionId: string };
    expect((await renderer.request("unsubscribe", { subscriptionId }, "r-unsub")).ok).toBe(true);
  });

  it("connects tavi's own screen with the display role where the owner takes it, and without it at protocol 9", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const folder = deviceDirectoryOf({ dataDirectory: directory });
    const asScreen = await connectToDevice(folder, "display");
    running.push(() => asScreen.close());
    expect((await asScreen.request("device", { action: "watch", camera: false }, "s-watch")).error?.message).toContain("screen renderer");
    // An owner whose discovery names 9 would refuse the role's hello: none is said, and the connection is the sidecar's.
    const discoveryPath = join(folder, DEVICE_DISCOVERY_FILE);
    const discovery = JSON.parse(readFileSync(discoveryPath, "utf8")) as Record<string, unknown>;
    writeFileSync(discoveryPath, JSON.stringify({ ...discovery, protocolVersion: 9 }));
    const atNine = await connectToDevice(folder, "display");
    running.push(() => atNine.close());
    expect((await atNine.request("device", { action: "watch", camera: false }, "n-watch")).ok).toBe(true);
  });

  it("shows a screen the reply's captions as each chunk sounds, and the person's words as they are heard", async () => {
    const directory = directories.create();
    await startDevice(directory, createFixtureModel({ turns: [{ text: SUNNY }] }));
    const screen = await attachDevice(directory);
    const captions: unknown[] = [];
    screen.onEvent(({ event }) => {
      if (event.kind === "display.caption") captions.push(event.caption);
    });
    await screen.request("device", { action: "display", capabilities: SCREEN }, "d1");
    const device = await attachDevice(directory);
    const turn = await requestWithSubscription(device, "device", utterance("What is the weather like?", "t1"), "t1");
    await waitFor(() => ended(turn.events));
    turn.off();
    const home = (turn.response.result as { taskId: string }).taskId;
    // The person's words, as said; the reply's not yet, since nothing of it has sounded.
    await waitFor(() => captions.length === 1);
    expect(captions[0]).toMatchObject({ speaker: "person", text: "What is the weather like?", final: true });
    const first = turn.events.find((event) => event.kind === "speech.chunk");
    const started = { action: "spoken", taskId: home, chunkIndex: 0, chars: 0, done: false, started: true };
    expect((await device.request("device", started, "s1")).result).toEqual({ recorded: true });
    await waitFor(() => captions.length === 2);
    expect(captions[1]).toMatchObject({
      speaker: "agent",
      text: first?.kind === "speech.chunk" ? first.text : "",
      chunkId: speechChunkId(home, 0),
      final: true,
    });
    await device.request("device", { action: "partial", text: "and tomorrow", utteranceId: "p1", stable: false }, "p1");
    await waitFor(() => captions.length === 3);
    expect(captions[2]).toMatchObject({ speaker: "person", text: "and tomorrow", final: false });
  });

  it("shows a screen only what the person heard of the reply they talked over, and nothing of an interruption that stopped nothing", async () => {
    const directory = directories.create();
    const fixture = createFixtureModel({ turns: [] });
    const model: ModelPort = {
      ...fixture,
      stream: async (request, options): Promise<ModelOutcome> =>
        await saysUntilAborted(request.attemptId, options, "Sure. It is sunny today. "),
    };
    await startDevice(directory, model);
    const screen = await attachDevice(directory);
    const captions: { text: string; speaker: string }[] = [];
    screen.onEvent(({ event }) => {
      if (event.kind === "display.caption") captions.push(event.caption);
    });
    await screen.request("device", { action: "display", capabilities: SCREEN }, "d1");
    const device = await attachDevice(directory);
    const turn = await requestWithSubscription(device, "device", utterance("What is the weather like?", "r1"), "r1");
    await waitFor(() => turn.events.filter((event) => event.kind === "speech.chunk").length === 2);
    const home = (turn.response.result as { taskId: string }).taskId;
    await device.request("device", { action: "spoken", taskId: home, chunkIndex: 1, chars: 0, done: false, started: true }, "s1");
    await waitFor(() => captions.at(-1)?.text === "It is sunny today.");
    // Only a backchannel: nothing stopped, and the caption stands.
    const shown = captions.length;
    const backchannel = { action: "interrupt", speechMs: 300, transcript: "mm-hm", heard: { taskId: home, chunkIndex: 1, chars: 3 } };
    expect((await device.request("device", backchannel, "r2")).result).toMatchObject({ interrupted: false });
    await delay(50);
    expect(captions).toHaveLength(shown);
    const interrupt = { action: "interrupt", speechMs: 900, transcript: "Wait", heard: { taskId: home, chunkIndex: 1, chars: 6 } };
    expect((await device.request("device", interrupt, "r3")).result).toEqual({ interrupted: true });
    await waitFor(() => captions.at(-1)?.text === "It is…");
    expect(captions.at(-1)).toMatchObject({ speaker: "agent" });
    await waitFor(() => ended(turn.events));
    turn.off();
  });

  it("sends a stopped turn's flushed words to the device but neither captions nor tracks them (SER8 DEV-4)", async () => {
    const directory = directories.create();
    const fixture = createFixtureModel({ turns: [] });
    const model: ModelPort = {
      ...fixture,
      stream: async (request, options): Promise<ModelOutcome> =>
        await saysUntilAborted(request.attemptId, options, "Sure. It is sunny today. And it stays"),
    };
    const handle = await startDevice(directory, model);
    const screen = await attachDevice(directory);
    const captions: { text: string; speaker: string }[] = [];
    screen.onEvent(({ event }) => {
      if (event.kind === "display.caption") captions.push(event.caption);
    });
    await screen.request("device", { action: "display", capabilities: SCREEN }, "d1");
    const tracks: string[] = [];
    embodimentOf(handle.runtime).attach((output) => {
      if (output.kind === "speech") tracks.push(output.track.chunkId);
    });
    const device = await attachDevice(directory);
    const turn = await requestWithSubscription(device, "device", utterance("What is the weather like?", "c1"), "c1");
    await waitFor(() => turn.events.filter((event) => event.kind === "speech.chunk").length === 2);
    const home = (turn.response.result as { taskId: string }).taskId;
    const interrupt = { action: "interrupt", speechMs: 900, transcript: "Wait", heard: { taskId: home, chunkIndex: 1, chars: 6 } };
    expect((await device.request("device", interrupt, "c2")).result).toEqual({ interrupted: true });
    await waitFor(() => ended(turn.events));
    turn.off();
    const late = turn.events.flatMap((event) => (event.kind === "speech.chunk" && event.chunkIndex > 1 ? [event] : []));
    expect(late.map((event) => event.text)).toEqual(["And it stays"]);
    const shown = captions.length;
    const trackCount = tracks.length;
    for (const chunk of late)
      await device.request(
        "device",
        { action: "spoken", taskId: home, chunkIndex: chunk.chunkIndex, chars: 0, done: false, started: true },
        `s${chunk.chunkIndex}`,
      );
    await delay(50);
    expect(captions).toHaveLength(shown);
    expect(tracks).toHaveLength(trackCount);
  });

  it("asks a question on a screen, ended once by the first answer, a tap or a word, and offers it only with a screen", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const ask = (input: unknown) =>
      handle.runtime.tools.get("display.ask")?.handler({ input, signal: new AbortController().signal, context: {} } as never);
    const offered = async () => (await handle.runtime.tools.listOffered({ workspaceId: "default" })).map((tool) => tool.id);
    expect(await offered()).not.toContain("display.ask");
    const screen = await attachDevice(directory);
    const frames: ClientEvent[] = [];
    screen.onEvent(({ event }) => frames.push(event));
    await screen.request("device", { action: "display", capabilities: SCREEN }, "d1");
    await waitFor(() => frames.some((event) => event.kind === "display.scene"));
    expect(await offered()).toContain("display.ask");

    // A tap: the first ends it, and a second, on the card now gone, is refused.
    const tapped = ask({ question: "Which room?", choices: ["Kitchen", "Hall"] });
    await waitFor(() => frames.some((event) => event.kind === "display.card"));
    const shown = frames.find((event) => event.kind === "display.card");
    const card = shown?.kind === "display.card" ? shown.card : undefined;
    await delay(350);
    const tap = (inputId: string, choiceId: string) =>
      screen.request(
        "device",
        { action: "input", input: { inputId, rev: card?.rev ?? 0, action: "select", cardId: card?.cardId, choiceId } },
        inputId,
      );
    expect((await tap("t1", "c1")).result).toEqual({ accepted: true });
    expect((await tap("t2", "c2")).result).toEqual({ accepted: false, reason: "stale" });
    expect(await tapped).toEqual({ answer: "accept", choice: "Kitchen", by: "touch" });

    // A word: the choice said answers it, starts no turn, and a tap after it is refused.
    const said = ask({ question: "Which room?", choices: ["Kitchen", "Hall"] });
    await waitFor(() => frames.filter((event) => event.kind === "display.card").length === 2);
    const device = await attachDevice(directory);
    expect((await device.request("device", utterance("The hall, please", "v1"), "v1")).result).toMatchObject({
      kind: "intent",
      intent: "answer",
      text: "",
    });
    expect(await said).toEqual({ answer: "accept", choice: "Hall", by: "voice" });
    // Said again (a retry): answered alike, and nothing more happens.
    expect((await device.request("device", utterance("The hall, please", "v1"), "v1b")).result).toMatchObject({ intent: "answer" });

    // "Stop" is never an answer, even as a choice: it holds still, and the question waits on.
    const stopping = ask({ question: "Go on?", choices: ["Stop", "Keep going"] });
    await waitFor(() => frames.filter((event) => event.kind === "display.card").length === 3);
    expect((await device.request("device", utterance("stop", "v2"), "v2")).result).toMatchObject({ kind: "intent", intent: "stop" });
    expect((await device.request("device", utterance("keep going", "v3"), "v3")).result).toMatchObject({ intent: "answer" });
    expect(await stopping).toEqual({ answer: "accept", choice: "Keep going", by: "voice" });
  });

  it("shows a screen the approval the device was asked, as its title and never its input, and clears it once decided", async () => {
    const { directory, handle, door } = await doorAwaitingApproval();
    const approvalId = approvalIn(door.events)?.approvalId ?? "";
    const screen = await attachDevice(directory);
    const frames: ClientEvent[] = [];
    screen.onEvent(({ event }) => frames.push(event));
    await screen.request("device", { action: "display", capabilities: SCREEN }, "d1");
    await waitFor(() => frames.some((event) => event.kind === "display.scene"));
    const scene = frames.find((event) => event.kind === "display.scene");
    const card = scene?.kind === "display.scene" ? scene.scene.cards[0] : undefined;
    expect(card).toMatchObject({ slot: "approval", kind: "approval", confirm: "tap", armMs: 300, tainted: false });
    expect(card?.title).toBe(approvalIn(door.events)?.display?.title ?? approvalIn(door.events)?.summary);
    expect(JSON.stringify(card)).not.toContain("room");
    expect(displayHubOf(handle.runtime).state.cards[0]?.approvalId).toBe(approvalId);
    const device = await attachDevice(directory);
    const touched = await device.request("device", { action: "decide", approvalId, approved: true, by: "touch" }, "t1");
    expect(touched.ok, JSON.stringify(touched.error)).toBe(true);
    await waitFor(() => frames.some((event) => event.kind === "display.clear"));
    expect(frames.find((event) => event.kind === "display.clear")).toMatchObject({ clear: { what: "card", cardId: card?.cardId } });
    expect(displayHubOf(handle.runtime).state.cards).toEqual([]);
  });

  it("lets a touch on the device's screen answer the approval it shows, through the owner's gate, recorded as a touch", async () => {
    const { directory, handle } = await doorAwaitingApproval();
    const hub = displayHubOf(handle.runtime);
    const shown = hub.state.cards[0];
    const approvalId = shown?.approvalId ?? "";
    const screen = await attachDevice(directory);
    await screen.request("device", { action: "display", capabilities: SCREEN }, "d1");
    const touch = (inputId: string, fields: Record<string, unknown>) =>
      screen.request(
        "device",
        { action: "input", input: { inputId, rev: hub.state.rev, cardId: shown?.shown.cardId, ...fields } },
        inputId,
      );
    // Named against an older rev than the card's: refused, and nothing is decided.
    expect(
      (
        await screen.request(
          "device",
          { action: "input", input: { inputId: "old", rev: 0, action: "accept", cardId: shown?.shown.cardId } },
          "old",
        )
      ).result,
    ).toEqual({
      accepted: false,
      reason: "stale",
    });
    await delay(300);
    expect((await touch("t1", { action: "accept" })).result).toEqual({ accepted: true });
    expect(await handle.runtime.store.asPort().repositories.approvals.get(approvalId)).toMatchObject({
      state: "granted",
      decidedBy: "device:touch",
    });
    // The sidecar's connection sends no screen's input.
    const sidecar = await attachDevice(directory);
    await sidecar.request("device", { action: "watch", camera: false }, "w1");
    expect((await sidecar.request("device", { action: "input", input: { inputId: "s1", rev: 0, action: "wake" } }, "s1")).error?.code).toBe(
      "NOT_AUTHORIZED",
    );
  });

  it("draws on a version 4 board's screen on its line, takes its tap on the approval it shows, and offers it no motion", async () => {
    const directory = directories.create();
    const { path: boardPath, lines, say, unplug } = await screenBoard(directory);
    const handle = await startDevice(directory, callsInTurn(["house.door"], "Door open."), true, ["mutating"], boardPath);
    registerHouseTool(handle, "house.door", false);
    await setSettings(handle.runtime.store.asPort().repositories, { voiceCore: ["house.door"] });
    // The board is a screen at the device: it is given the scene, in version 4, as it says hello.
    await waitFor(() => lines.some((line) => line.startsWith("4 ") && line.includes(" scene ")));
    expect(displayHubOf(handle.runtime).sinks.map((sink) => [sink.id, sink.trust])).toEqual([[`line:${boardPath}`, "local"]]);
    // It names no limits, so it has nothing to move: no motion tool is offered.
    const offered = (await handle.runtime.tools.listOffered({} as never)).map((tool) => tool.id);
    expect(offered.filter((id) => id.startsWith("motion."))).toEqual([]);

    const device = await attachDevice(directory);
    const door = await requestWithSubscription(device, "device", utterance("Open the door", "d1"), "d1");
    await waitFor(() => approvalIn(door.events) !== undefined);
    const approvalId = approvalIn(door.events)?.approvalId ?? "";
    await waitFor(() => lines.some((line) => line.includes(" card ")));
    const cardLine = lines.find((line) => line.includes(" card ")) ?? "";
    const card = JSON.parse(cardLine.slice(cardLine.indexOf("{"), cardLine.lastIndexOf("*"))) as { card: { cardId: string; rev: number } };
    // Tapped once it is armed: the owner's gate takes it as the confirm button, recorded as a touch.
    await delay(350);
    say({ type: "input", input: { inputId: "t1", rev: card.card.rev, action: "accept", cardId: card.card.cardId } }, 4);
    await waitFor(async () => (await handle.runtime.store.asPort().repositories.approvals.get(approvalId))?.state === "granted");
    expect(await handle.runtime.store.asPort().repositories.approvals.get(approvalId)).toMatchObject({ decidedBy: "device:touch" });
    await waitFor(() => ended(door.events));
    door.off();
    // Unplugged: the screen is let go.
    unplug();
    await waitFor(() => displayHubOf(handle.runtime).sinks.length === 0);
  });

  it("holds a screen's board on a port of its own beside the motion controller, each dropped apart from the other", async () => {
    const directory = directories.create();
    const { controller, said } = await motionController(directory);
    const screen = await screenBoard(directory, "screen.sock");
    const handle = await startDevice(directory, undefined, true, [], controller.socketPath, {}, screen.path);
    const hub = displayHubOf(handle.runtime);
    await waitFor(() => hub.sinks.some((sink) => sink.id === `line:${screen.path}`));
    await waitFor(() => said.includes("the owner said hello"));
    // The motion controller keeps its tools: the screen's board is offered no motion of its own.
    expect(MOTION_TOOL_IDS.every((id) => handle.runtime.tools.has(id))).toBe(true);
    const offered = (await handle.runtime.tools.listOffered({} as never)).map((tool) => tool.id);
    expect(MOTION_TOOL_IDS.every((id) => offered.includes(id))).toBe(true);
    // The screen is told the agent's cues, as a screen with no motors is.
    embodimentOf(handle.runtime).dispatch({ kind: "wake" });
    await waitFor(() => screen.lines.some((line) => line.includes(" cue ") && line.includes('"lifecycle":"listening"')));
    // Unplugged, the screen is let go; the controller's line stays.
    const hellos = said.filter((line) => line === "the owner said hello").length;
    screen.unplug();
    await waitFor(() => hub.sinks.length === 0);
    await delay(300);
    expect(said.filter((line) => line === "the owner said hello").length).toBe(hellos);
    // Its line is opened again on its own, and the screen attached again.
    await waitFor(() => hub.sinks.some((sink) => sink.id === `line:${screen.path}`), 15_000);
    // The controller goes: its line drops, and the screen's stays.
    await controller.close();
    await delay(500);
    expect(hub.sinks.map((sink) => sink.id)).toEqual([`line:${screen.path}`]);
  }, 30_000);

  it("wakes the sidecar to listen at a touch on the screen, and stops the agent at its stop", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const sidecar = await attachDevice(directory);
    const effects: unknown[] = [];
    sidecar.onEvent(({ event }) => {
      if (event.kind === "device.effect") effects.push(event);
    });
    await sidecar.request("device", { action: "watch", camera: false }, "w1");
    const screen = await attachDevice(directory);
    await screen.request("device", { action: "display", capabilities: SCREEN }, "d1");
    const rev = displayHubOf(handle.runtime).state.rev;
    expect((await screen.request("device", { action: "input", input: { inputId: "w1", rev, action: "wake" } }, "w1")).result).toEqual({
      accepted: true,
    });
    await waitFor(() => effects.length === 1);
    expect(JSON.stringify(effects[0])).toContain('"listen"');
    expect(embodimentOf(handle.runtime).state.lifecycle).toBe("listening");
    expect((await screen.request("device", { action: "input", input: { inputId: "s1", rev, action: "stop" } }, "s1")).result).toEqual({
      accepted: true,
    });
    expect(embodimentOf(handle.runtime).state.holdStill).toBe(true);
    // Muted, a touch wakes nothing.
    await sidecar.request("device", { action: "sensor", event: "mute.on", eventId: "m1" }, "m1");
    expect((await screen.request("device", { action: "input", input: { inputId: "w2", rev, action: "wake" } }, "w2")).result).toEqual({
      accepted: false,
      reason: "not-allowed",
    });
    expect(effects).toHaveLength(1);
  });

  it("clears a screen's approval card decided on another client after the device that was asked went away", async () => {
    const { directory, handle, door } = await doorAwaitingApproval();
    const taskId = (door.response.result as { taskId: string }).taskId;
    const hub = displayHubOf(handle.runtime);
    // The device that was asked closed its connection: the approval still waits, and so does its card.
    expect(hub.state.cards).toHaveLength(1);
    const live = await findLiveOwner(directory);
    if (live === undefined) throw new Error("no owner");
    const owner = await createIpcClient({ ...live, maxAttempts: 1 });
    running.push(() => owner.close());
    const approved = await owner.request("approve", { taskId, workspaceId: "default", verdict: "approve" }, "a1");
    expect(approved.ok, JSON.stringify(approved.error)).toBe(true);
    await waitFor(() => hub.state.cards.length === 0);
  });

  it("marks on a screen the mute switch and a timer the device runs", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const screen = await attachDevice(directory);
    const statuses: unknown[] = [];
    screen.onEvent(({ event }) => {
      if (event.kind === "display.status") statuses.push(event.status);
    });
    await screen.request("device", { action: "display", capabilities: SCREEN }, "d1");
    const device = await attachDevice(directory);
    const timer = await device.request("device", utterance("set a timer for 5 minutes", "u1"), "u1");
    expect(timer.result).toMatchObject({ kind: "intent", effects: [{ kind: "timer.set", seconds: 300 }] });
    await waitFor(() => statuses.length > 0);
    expect(statuses.at(-1)).toMatchObject({ muted: false, timer: { endsInMs: expect.any(Number) } });
    embodimentOf(handle.runtime).dispatch({ kind: "mute", on: true });
    await waitFor(() => (statuses.at(-1) as { muted: boolean }).muted);
  });

  it("sends no screen the person's words while two people are present, and takes them off as the second arrives", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const screen = await attachDevice(directory);
    const frames: ClientEvent[] = [];
    screen.onEvent(({ event }) => frames.push(event));
    await screen.request("device", { action: "display", capabilities: SCREEN }, "d1");
    const device = await attachDevice(directory);
    await device.request("device", { action: "sensor", kind: "presence.entered", data: { count: 1 }, eventId: "p1" }, "p1");
    await device.request("device", { action: "partial", text: "call my doctor", utteranceId: "u1", stable: false }, "u1");
    await waitFor(() => frames.some((event) => event.kind === "display.caption"));
    // A second person: the caption leaves every screen, and nothing private is drawn again while they are there.
    await device.request("device", { action: "sensor", kind: "presence.entered", data: { count: 2 }, eventId: "p2" }, "p2");
    await waitFor(() => frames.some((event) => event.kind === "display.clear"));
    expect(displayHubOf(handle.runtime).state.caption).toBeUndefined();
    await device.request("device", { action: "partial", text: "and my bank", utteranceId: "u2", stable: false }, "u2");
    await waitFor(() => displayHubOf(handle.runtime).state.caption?.shown.text === "and my bank");
    await delay(50);
    expect(JSON.stringify(frames)).not.toContain("my bank");
    // A screen that attaches now is not given it either.
    const late = await attachDevice(directory);
    const scene: ClientEvent[] = [];
    late.onEvent(({ event }) => scene.push(event));
    await late.request("device", { action: "display", capabilities: SCREEN }, "d2");
    await waitFor(() => scene.length > 0);
    expect(JSON.stringify(scene)).not.toContain("my bank");
    expect(displayHubOf(handle.runtime).state.caption?.shown.text).toBe("and my bank");
  });

  it("beats a screen on its subscription while the scene is still, and stops once it lets the screen go", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const screen = await attachDevice(directory);
    const beats: (string | undefined)[] = [];
    screen.onEvent(({ subscriptionId, event }) => {
      if (event.kind === "display.beat") beats.push(subscriptionId);
    });
    const { subscriptionId } = (await screen.request("device", { action: "display", capabilities: SCREEN }, "d1")).result as {
      subscriptionId: string;
    };
    // Nothing changes, and it hears the owner a few times to each liveness time all the same.
    await waitFor(() => beats.length >= 2, 5_000);
    expect(beats.every((beat) => beat === subscriptionId)).toBe(true);
    expect((await screen.request("unsubscribe", { subscriptionId }, "u1")).result).toEqual({ unsubscribed: true });
    const heard = beats.length;
    await delay(DISPLAY_LIVENESS_MS / 2);
    expect(beats).toHaveLength(heard);
  });

  it("frees a screen's place when it unsubscribes, is replaced or closes, and refuses one past the most it holds", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const hub = displayHubOf(handle.runtime);
    const screen = await attachDevice(directory);
    const first = (await screen.request("device", { action: "display", capabilities: SCREEN }, "d1")).result as { subscriptionId: string };
    expect(hub.sinks).toHaveLength(1);
    // A second display on the connection replaces the first.
    await screen.request("device", { action: "display", capabilities: SCREEN }, "d2");
    await waitFor(() => hub.sinks.length === 1 && hub.sinks[0]?.id !== `socket:${first.subscriptionId}`);
    const second = hub.sinks[0]?.id.replace("socket:", "") ?? "";
    expect((await screen.request("unsubscribe", { subscriptionId: second }, "u1")).result).toEqual({ unsubscribed: true });
    expect(hub.sinks).toHaveLength(0);
    await screen.request("device", { action: "display", capabilities: SCREEN }, "d3");
    expect(hub.sinks).toHaveLength(1);
    await screen.close();
    await waitFor(() => hub.sinks.length === 0);
    // Held full by other screens, the owner refuses one more.
    for (let index = 0; index < DISPLAY_MAX_SINKS; index += 1)
      hub.attach({ id: `fake:${String(index)}`, trust: "readonly", capabilities: SCREEN, send: () => undefined, close: () => undefined });
    const another = await attachDevice(directory);
    expect((await another.request("device", { action: "display", capabilities: SCREEN }, "d4")).error?.code).toBe("UNAVAILABLE");
  });

  it("tells a watching sidecar the agent's cue, as the watch opens and as it changes, and the reflexes with no controller", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    // The tests run at any hour: out of quiet hours, so the agent may move on its own.
    await setSettings(handle.runtime.store.asPort().repositories, {});
    await recheckQuietHours(handle.runtime);
    const sidecar = await attachDevice(directory);
    const cues: { subscriptionId: string | undefined; cue: unknown; expressive: boolean }[] = [];
    sidecar.onEvent(({ subscriptionId, event }) => {
      if (event.kind === "device.cue") cues.push({ subscriptionId, cue: event.cue, expressive: event.expressive });
    });
    const watch = (await sidecar.request("device", { action: "watch", camera: false }, "w1")).result as { subscriptionId: string };
    await waitFor(() => cues.length === 1);
    expect(cues[0]).toEqual({
      subscriptionId: watch.subscriptionId,
      cue: { lifecycle: "idle", affect: { expression: "neutral" } },
      expressive: true,
    });
    expect((await sidecar.request("device", { action: "settings" }, "s1")).result).toMatchObject({
      reflexes: { faceVoice: false, stopOnPickup: true, expressive: true },
    });
    await sidecar.request("device", { action: "partial", text: "what time", utteranceId: "p1", stable: false }, "p1");
    await waitFor(() => cues.some((told) => (told.cue as { lifecycle: string }).lifecycle === "listening"));
    // A fast intent is answered with a gesture, sent once.
    await sidecar.request("device", utterance("what time is it", "u1"), "u1");
    await waitFor(() => cues.some((told) => (told.cue as { gesture?: unknown }).gesture !== undefined));
    expect(cues.filter((told) => (told.cue as { gesture?: unknown }).gesture !== undefined)).toHaveLength(1);
    // A spoken stop holds the agent's own motion: the cue again, with expressive off, and no gesture.
    await sidecar.request("device", utterance("stop", "u2"), "u2");
    await waitFor(() => cues.at(-1)?.expressive === false);
    expect(cues.at(-1)?.cue).not.toHaveProperty("gesture");
    // Each cue comes with the hold it was sent under: the stop's never said moving first.
    expect(cues.filter((told) => (told.cue as { lifecycle: string }).lifecycle === "idle").at(-1)?.expressive).toBe(false);
    // The next utterance lifts the hold: its gesture comes with expressive on, so a body does it.
    await sidecar.request("device", utterance("what time is it", "u3"), "u3");
    await waitFor(() => cues.filter((told) => (told.cue as { gesture?: unknown }).gesture !== undefined).length === 2);
    expect(cues.filter((told) => (told.cue as { gesture?: unknown }).gesture !== undefined).at(-1)?.expressive).toBe(true);
    // Watched again, the earlier subscription is told nothing more: only the new one hears the next cue.
    const again = (await sidecar.request("device", { action: "watch", camera: false }, "w2")).result as { subscriptionId: string };
    await waitFor(() => cues.at(-1)?.subscriptionId === again.subscriptionId);
    const before = cues.length;
    embodimentOf(handle.runtime).dispatch({ kind: "mute", on: true });
    await waitFor(() => cues.length > before);
    await delay(50);
    expect(cues.slice(before).map((told) => told.subscriptionId)).toEqual([again.subscriptionId]);
  });

  it("loads the model and the voice prompt with one background call at start (serve's voiceWarmUpEnabled)", async () => {
    const directory = directories.create();
    const model = createFixtureModel({ turns: [{ text: "" }] });
    const calls: { readonly site: string | undefined; readonly system: string | undefined }[] = [];
    const recording: ModelPort = {
      ...model,
      stream: (request, options) => {
        calls.push({ site: options.site, system: request.messages[0]?.text });
        return model.stream(request, options);
      },
    };
    const handle = await serve(
      fixtureRuntimeOptions(directory, { deviceProfile: true, voiceWarmUpEnabled: true }),
      { dataDirectory: directory, drainDeadlineMs: 2_000 },
      { stdout: () => {}, stderr: () => {}, isTty: false },
      { modelOverride: recording },
    );
    running.push(() => handle.shutdown("test cleanup"));
    await waitFor(() => calls.length === 1);
    expect(calls).toEqual([{ site: "warm-up", system: VOICE_SYSTEM_PROMPT }]);
  });

  it("offers a spoken turn motion.stop once a controller is set, unless the workspace lists its own tools", async () => {
    const directory = directories.create();
    const controller = await startSimulatedController({ socketPath: socketEndpoint(directory, "motion.sock") });
    running.push(() => controller.close());
    const offered: string[][] = [];
    const fixture = createFixtureModel({ turns: [{ text: "Ready." }, { text: "Ready." }] });
    const handle = await startDevice(
      directory,
      {
        ...fixture,
        stream: async (request, options) => {
          offered.push(request.tools.map((tool) => tool.id));
          return await fixture.stream(request, options);
        },
      },
      true,
      [],
      controller.socketPath,
    );
    const device = await attachDevice(directory);
    const first = await requestWithSubscription(device, "device", utterance("Are you there", "m1"), "m1");
    await waitFor(() => ended(first.events));
    first.off();
    expect(offered[0]).toContain("motion.stop");
    await setSettings(handle.runtime.store.asPort().repositories, { voiceCore: ["reminders.list"] });
    const second = await requestWithSubscription(device, "device", utterance("And now", "m2"), "m2");
    await waitFor(() => ended(second.events));
    second.off();
    expect(offered.at(-1)).not.toContain("motion.stop");
  });

  it("moves through the controller only on the button, never on a spoken yes", async () => {
    const directory = directories.create();
    const { controller, said } = await motionController(directory, undefined, 2);
    const handle = await startDevice(
      directory,
      callsInTurn(["motion.turn", "motion.turn", "motion.turn"], "Done.", { degrees: -90 }),
      true,
      ["mutating"],
      controller.socketPath,
    );
    expect(MOTION_TOOL_IDS.every((id) => handle.runtime.tools.has(id))).toBe(true);
    const repositories = handle.runtime.store.asPort().repositories;
    await setSettings(repositories, { voiceCore: ["motion.turn", "motion.stop"] });
    const simulateWith = async (approve: "voice" | "button") => {
      const io = capture();
      const options = {
        action: "simulate",
        utterances: spokenWavs(directory, ["Turn to your left"]),
        outDirectory: join(directory, `out-${approve}`),
        approve,
        format: "json",
        dataDirectory: directory,
      } as const;
      expect(await deviceCliCommand(options, io.io), io.err()).toBe(EXIT.ok);
      return (JSON.parse(io.out()) as SimulatedRun).turns[0]?.approvals;
    };
    // A spoken "yes" never moves the device: it asks for the button, which nobody pressed.
    expect(await simulateWith("voice")).toEqual([{ tool: "motion.turn", approved: false, by: "voice" }]);
    // The owner opened the line as it started, and set the reflexes: nothing moved.
    const moves = () => said.filter((line) => line.startsWith("turn"));
    await waitFor(() => said.includes("reflexes: faceVoice off, stopOnPickup on"));
    expect(moves()).toEqual([]);
    expect(await simulateWith("button")).toEqual([{ tool: "motion.turn", approved: true, by: "button" }]);
    expect(moves()).toEqual(["turn -90°", "turn -90°: done"]);
    // A deny rule on the motion tools refuses the move before anyone is asked, and the controller is given nothing.
    await repositories.toolPolicy.putRule({
      ruleId: "no-motion",
      toolPattern: "motion.*",
      decision: "deny",
      workspaceId: "default",
      source: "operator",
      createdBy: "operator",
      createdVia: "cli",
      createdAt: "2026-12-02T00:00:00.000Z",
    });
    expect(await simulateWith("button")).toEqual([]);
    expect(moves()).toEqual(["turn -90°", "turn -90°: done"]);
  });

  it("stops the motors on a spoken stop, with no model and no approval", async () => {
    const directory = directories.create();
    const { controller, said } = await motionController(directory, 1000);
    const handle = await startDevice(directory, undefined, true, ["mutating"], controller.socketPath);
    const device = await attachDevice(directory);
    const moving = handle.runtime.tools.get("motion.move")?.handler({ input: { distanceCm: 50 } } as never);
    await waitFor(() => said.includes("move 50 cm"));
    const stop = await device.request("device", { action: "utterance", text: "Stop", utteranceId: "u-stop" }, "u-stop");
    expect(stop.result).toMatchObject({ kind: "intent", intent: "stop" });
    await expect(moving).resolves.toMatchObject({ outcome: "stopped" });
    expect(said.at(-1)).toBe("move 50 cm: stopped (told to stop)");
  });

  it("moves at once on a spoken command when a rule allows its tool, and asks Home otherwise", async () => {
    const directory = directories.create();
    const { controller, said } = await motionController(directory);
    const handle = await startDevice(directory, undefined, true, ["mutating"], controller.socketPath);
    const repositories = handle.runtime.store.asPort().repositories;
    await repositories.toolPolicy.putRule({
      ruleId: "look-freely",
      toolPattern: "motion.look_at",
      decision: "allow",
      workspaceId: "default",
      source: "operator",
      createdBy: "operator",
      createdVia: "cli",
      createdAt: "2026-12-02T00:00:00.000Z",
    });
    const device = await attachDevice(directory);
    const look = await device.request("device", utterance("could you look to your left", "l1"), "l1");
    expect(look.result).toEqual({ kind: "intent", intent: "look", text: "Looking left.", lang: "en", effects: [] });
    await waitFor(() => said.some((line) => line.startsWith("look") && line.endsWith("done")));
    // A retry after a dropped connection is answered alike, and the head does not move again.
    expect((await device.request("device", utterance("could you look to your left", "l1"), "l1-again")).result).toEqual(look.result);
    expect(said.filter((line) => line.startsWith("look") && !line.includes(":"))).toHaveLength(1);
    // No rule lets it turn: Home is asked, as before, and raises the approval in its turn.
    const turn = await device.request("device", utterance("turn right please", "t1"), "t1");
    expect(turn.result).toMatchObject({ kind: "turn" });
    expect(said.some((line) => line.startsWith("turn"))).toBe(false);
    // Once there is a Home, a command is saved in its history, as a fast intent is.
    expect((await device.request("device", utterance("look straight ahead", "l2"), "l2")).result).toMatchObject({ text: "Looking ahead." });
    const home = await repositories.tasks.homeOf("default", "operator");
    await waitFor(async () => JSON.stringify(await repositories.transcripts.page(home ?? "", { limit: 10 })).includes("Looking ahead."));
  });

  it("says when a spoken move ends blocked, and nothing when it is stopped", async () => {
    const directory = directories.create();
    const said: string[] = [];
    const controller = await startSimulatedController({
      socketPath: socketEndpoint(directory, "motion.sock"),
      blockAfterCm: 20,
      msPer: 20,
      log: (line) => said.push(line),
    });
    running.push(() => controller.close());
    const handle = await startDevice(directory, undefined, true, ["mutating"], controller.socketPath);
    await handle.runtime.store.asPort().repositories.toolPolicy.putRule({
      ruleId: "move-freely",
      toolPattern: "motion.move",
      decision: "allow",
      workspaceId: "default",
      source: "operator",
      createdBy: "operator",
      createdVia: "cli",
      createdAt: "2026-12-02T00:00:00.000Z",
    });
    const device = await attachDevice(directory);
    const told: string[] = [];
    device.onEvent(({ event }) => {
      if (event.kind === "device.effect") told.push(event.text);
    });
    await device.request("device", { action: "watch", camera: false }, "w");
    const move = await device.request("device", utterance("move forward half a meter", "m1"), "m1");
    expect(move.result).toMatchObject({ kind: "intent", text: "Moving forward." });
    await waitFor(() => told.length === 1);
    expect(told).toEqual(["Something is in my way."]);
    expect(said).toContain("move 50 cm: blocked");
    // Stopped by a spoken "stop": nothing more is said of it.
    await device.request("device", utterance("move forward half a meter", "m2"), "m2");
    await waitFor(() => said.filter((line) => line === "move 50 cm").length === 2);
    await device.request("device", utterance("stop", "s1"), "s1");
    await waitFor(() => said.at(-1)?.startsWith("move 50 cm: stopped") === true);
    // Talked over, with no turn running: the move stops, and is not spoken of either.
    await device.request("device", utterance("move forward half a meter", "m3"), "m3");
    await waitFor(() => said.filter((line) => line === "move 50 cm").length === 3);
    expect((await device.request("device", { action: "interrupt", speechMs: 900 }, "i1")).result).toEqual({ interrupted: true });
    await waitFor(() => said.filter((line) => line.startsWith("move 50 cm: stopped")).length === 2);
    // Its controller gone mid-move: that is said.
    await device.request("device", utterance("move forward half a meter", "m4"), "m4");
    await waitFor(() => said.filter((line) => line === "move 50 cm").length === 4);
    await controller.close();
    await waitFor(() => told.length === 2);
    expect(told).toEqual(["Something is in my way.", "I couldn't finish that move."]);
  });

  it("counts the taps the motion controller reports, for tavi device status (SER8 DEV-18)", async () => {
    const directory = directories.create();
    const controller = await startSimulatedController({ socketPath: socketEndpoint(directory, "motion.sock") });
    running.push(() => controller.close());
    await startDevice(directory, undefined, true, ["mutating"], controller.socketPath);
    const device = await attachDevice(directory);
    await device.request("device", { action: "watch", camera: false }, "w");
    const eventsOf = async (id: string) =>
      ((await device.request("device", { action: "settings" }, id)).result as { motion?: { events?: { event: string; count: number }[] } })
        .motion?.events;
    await waitFor(
      async () =>
        ((await device.request("device", { action: "settings" }, "a")).result as { motion?: { attached?: boolean } }).motion?.attached ===
        true,
    );
    controller.felt("tap");
    await waitFor(async () => (await eventsOf("e1"))?.some((entry) => entry.event === "tap") === true);
    controller.felt("tap");
    await waitFor(async () => (await eventsOf("e2"))?.find((entry) => entry.event === "tap")?.count === 2);
    expect((await eventsOf("e3"))?.map((entry) => entry.event)).toEqual(["tap"]);
  });

  it("says a fault the motion controller reports once, and again only after it cleared", async () => {
    const directory = directories.create();
    const controller = await startSimulatedController({ socketPath: socketEndpoint(directory, "motion.sock") });
    running.push(() => controller.close());
    await startDevice(directory, undefined, true, ["mutating"], controller.socketPath);
    const device = await attachDevice(directory);
    const told: string[] = [];
    device.onEvent(({ event }) => {
      if (event.kind === "device.effect") told.push(event.text);
    });
    await device.request("device", { action: "watch", camera: false }, "w");
    controller.fault("stall");
    await waitFor(() => told.length === 1);
    controller.fault("stall");
    await delay(200);
    expect(told).toEqual(["Something is holding my head."]);
    controller.fault("overheat");
    await waitFor(() => told.length === 2);
    expect(told).toEqual(["Something is holding my head.", "My motors are too hot to move."]);
  });

  it("holds motion nobody asked for while the board is short of memory and throttled, and frees it as it recovers", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const { qos } = await boardAtEase(handle);
    expect(embodimentOf(handle.runtime).state.pressureMinimal).toBe(false);
    qos.readWith(async () => ({ availableRatio: 0.01, throttled: true }));
    await qos.check();
    await qos.check();
    expect(embodimentOf(handle.runtime).state.pressureMinimal).toBe(true);
    qos.readWith(async () => ({ availableRatio: 0.5, throttled: false }));
    await qos.check();
    await qos.check();
    expect(embodimentOf(handle.runtime).state.pressureMinimal).toBe(false);
  });

  it("tells the embodiment arbiter what the device hears, and where the voice came from", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    const device = await attachDevice(directory);
    // The tests run at any hour: out of quiet hours, so attention to the voice is not held.
    await setSettings(handle.runtime.store.asPort().repositories, {});
    await recheckQuietHours(handle.runtime);
    const told: unknown[] = [];
    embodimentOf(handle.runtime).attach((output) => told.push(output));
    expect(embodimentOf(handle.runtime).state.lifecycle).toBe("idle");
    // The wake word: listening at once, before any words.
    expect((await device.request("device", { action: "wake" }, "k1")).result).toEqual({ listening: true });
    expect(embodimentOf(handle.runtime).state.lifecycle).toBe("listening");
    await device.request("device", { action: "partial", text: "what time", utteranceId: "p1", stable: false }, "p1");
    expect(embodimentOf(handle.runtime).state.lifecycle).toBe("listening");
    await device.request("device", { action: "sensor", kind: "audio.direction", eventId: "d1", data: { azimuthDeg: 25 } }, "d1");
    expect(told).toContainEqual({ kind: "attend", gaze: { azimuthDeg: 25, weight: 1 } });
    // With its elevation, when the sidecar's array can tell it.
    await device.request(
      "device",
      { action: "sensor", kind: "audio.direction", eventId: "d2", data: { azimuthDeg: 30, elevationDeg: 12 } },
      "d2",
    );
    expect(told).toContainEqual({ kind: "attend", gaze: { azimuthDeg: 30, elevationDeg: 12, weight: 1 } });
    // A fast intent is answered at once: thinking, a nod, and idle again.
    await device.request("device", utterance("what time is it", "u1"), "u1");
    expect(embodimentOf(handle.runtime).state.lifecycle).toBe("idle");
    expect(told).toContainEqual(expect.objectContaining({ kind: "cue", cue: expect.objectContaining({ lifecycle: "thinking" }) }));
    const cues = () => told.filter((output) => (output as { kind: string }).kind === "cue").length;
    const before = cues();
    // A spoken stop holds still at once: no nod first, and expressive motion held.
    await device.request("device", utterance("stop", "u2"), "u2");
    expect(cues()).toBe(before);
    expect(embodimentOf(handle.runtime).state.holdStill).toBe(true);
    await device.request("device", { action: "sensor", kind: "mute.on", eventId: "m1" }, "m1");
    expect(embodimentOf(handle.runtime).state.lifecycle).toBe("muted");
    // Muted, the wake word was not heard: nothing changes.
    expect((await device.request("device", { action: "wake" }, "k2")).result).toEqual({ listening: false });
    expect(embodimentOf(handle.runtime).state.lifecycle).toBe("muted");
  });

  it("tells a version 3 motion controller where the voice came from", async () => {
    const directory = directories.create();
    const { controller, said } = await motionController(directory, undefined, 3);
    const handle = await startDevice(directory, undefined, true, undefined, controller.socketPath);
    // The tests run at any hour: out of quiet hours, so attention to the voice is not held.
    await setSettings(handle.runtime.store.asPort().repositories, {});
    await recheckQuietHours(handle.runtime);
    const device = await attachDevice(directory);
    await vi.waitFor(() => expect(said.some((line) => line.startsWith("reflexes"))).toBe(true), { timeout: 5000 });
    await device.request("device", { action: "sensor", kind: "audio.direction", eventId: "d1", data: { azimuthDeg: 25 } }, "d1");
    await vi.waitFor(() => expect(said).toContain("attend 25° (weight 1)"), { timeout: 5000 });
    // The voice's track, as a chunk is said: the head sways with it.
    embodimentOf(handle.runtime).dispatch({ kind: "speechTrack", track: { chunkId: "t1-0", frameMs: 50, levels: "2585", ageMs: -400 } });
    await vi.waitFor(() => expect(said).toContain("speech t1-0 4 levels (age -400 ms)"), { timeout: 5000 });
    // For tavi device status: the line, its version, the controller's deadman and a beat's round trip.
    await vi.waitFor(
      async () =>
        expect(((await device.request("device", { action: "settings" }, "s1")).result as { motion?: unknown }).motion).toMatchObject({
          attached: true,
          version: 3,
          deadmanMs: 300,
          roundTripMs: expect.any(Number),
        }),
      { timeout: 5000 },
    );
    // Quiet hours hold the head's own motion, and its attention.
    await quietAroundNow(handle);
    await recheckQuietHours(handle.runtime);
    await vi.waitFor(() => expect(said.filter((line) => line.startsWith("attend")).at(-1)).toBe("attend 25° (weight 0)"), {
      timeout: 5000,
    });
    // The reflexes line is its own message, which may reach the controller before or after the attention's.
    await vi.waitFor(() => expect(said.filter((line) => line.startsWith("reflexes")).at(-1)).toContain("expressive off"), {
      timeout: 5000,
    });
    // Shutting down, the head is told the agent sleeps before its line closes.
    await handle.shutdown("test");
    await vi.waitFor(() => expect(said).toContain("cue asleep -"), { timeout: 2000 });
  });

  it("reads other commands with no model: a volume level, the microphone, and pausing the sensors", async () => {
    const directory = directories.create();
    const handle = await startDevice(directory);
    await setSettings(handle.runtime.store.asPort().repositories, { sensorOnArrive: "Greet them." });
    const device = await attachDevice(directory);
    const say = async (text: string, id: string) => (await device.request("device", utterance(text, id), id)).result;
    expect(await say("please set the volume to six", "v1")).toEqual({
      kind: "intent",
      intent: "volume.set",
      text: "Volume 6.",
      lang: "en",
      effects: [{ kind: "volume.set", level: 6 }],
    });
    expect(await say("please mute yourself", "m1")).toMatchObject({
      intent: "mute",
      text: "Microphone off.",
      effects: [{ kind: "mute", on: true }],
    });
    // Muted by voice, the owner hears nothing until the switch is off (SER8 DEV-3).
    expect(await say("pause the sensors", "p0")).toEqual({ kind: "muted" });
    await device.request("device", { action: "sensor", event: "mute.off", eventId: "m2" }, "m2");
    expect(await say("pause the sensors", "p1")).toMatchObject({ intent: "sensors.pause", text: "Sensors paused." });
    const arrived = await device.request("device", { action: "sensor", event: "person.appeared", eventId: "a1" }, "a1");
    expect(arrived.result).toEqual({ kind: "ignored", reason: "paused" });
    // An alarm still passes.
    const smoke = await device.request("device", { action: "sensor", kind: "safety.smoke", eventId: "s1" }, "s1");
    expect(smoke.result).toMatchObject({ kind: "effect" });
    expect(await say("resume the sensors", "p2")).toMatchObject({ intent: "sensors.resume", text: "Sensors on." });
    expect(await say("pause the sensors", "p3")).toMatchObject({ intent: "sensors.pause" });
    // Paused before a restart: still paused after it, and `tavi device status` says so.
    await device.close();
    await handle.shutdown("restart");
    await startDevice(directory);
    const back = await attachDevice(directory);
    const settings = await back.request("device", { action: "settings" }, "st1");
    expect(settings.result).toMatchObject({ sensors: { paused: true } });
    const held = await back.request("device", { action: "sensor", event: "person.appeared", eventId: "a3" }, "a3");
    expect(held.result).toEqual({ kind: "ignored", reason: "paused" });
    const resume = await back.request("device", utterance("resume the sensors", "p4"), "p4");
    expect(resume.result).toMatchObject({ intent: "sensors.resume" });
    const again = await back.request("device", { action: "sensor", event: "person.appeared", eventId: "a2" }, "a2");
    expect(again.result).toMatchObject({ kind: "turn" });
    // A sentence that only shares a command's words goes to Home.
    const home = await back.request("device", utterance("stop by the bakery on the way home", "n1"), "n1");
    expect(home.result).toMatchObject({ kind: "turn" });
  });

  it("stops the motors when a barge-in stops the turn, and when the owner shuts down", async () => {
    const directory = directories.create();
    const { controller, said } = await motionController(directory, 1000);
    const handle = await startDevice(directory, speaksThenWaits("Let me move over there. "), true, ["mutating"], controller.socketPath);
    const device = await attachDevice(directory);
    const turn = await requestWithSubscription(device, "device", utterance("Come here", "move"), "move");
    await waitFor(() => chunksOf(turn.events).length > 0);
    const move = (distanceCm: number) => handle.runtime.tools.get("motion.move")?.handler({ input: { distanceCm } } as never);
    // A barge-in that stops the turn stops a move running in it (the handler is called directly: the interrupt's path).
    const moving = move(50);
    await waitFor(() => said.includes("move 50 cm"));
    expect((await device.request("device", { action: "interrupt", speechMs: 900 }, "i-move")).result).toEqual({ interrupted: true });
    await expect(moving).resolves.toMatchObject({ outcome: "stopped" });
    expect(said.at(-1)).toBe("move 50 cm: stopped (told to stop)");
    turn.off();
    // The owner shutting down stops a move still running before anything else winds down.
    const last = move(40)?.catch(() => undefined);
    await waitFor(() => said.includes("move 40 cm"));
    await handle.shutdown("test");
    await last;
    // Told to stop by the owner, not stopped because its socket went away.
    await waitFor(() => said.some((line) => line.startsWith("move 40 cm: stopped")));
    expect(said.filter((line) => line.startsWith("move 40 cm: stopped"))).toEqual(["move 40 cm: stopped (told to stop)"]);
  });

  it("stops Home's moving turn when the device is picked up, and turns toward no voice while muted", async () => {
    const directory = directories.create();
    const { controller, said } = await motionController(directory, 1000, 2);
    const handle = await startDevice(directory, speaksThenWaits("Let me move over there. "), true, ["mutating"], controller.socketPath);
    await setSettings(handle.runtime.store.asPort().repositories, { motionReflexes: ["faceVoice", "stopOnPickup"] });
    const device = await attachDevice(directory);
    // The sidecar is told the reflexes too, and the controller once it reads them again.
    expect((await device.request("device", { action: "settings" }, "s1")).result).toMatchObject({
      reflexes: { faceVoice: true, stopOnPickup: true },
    });
    await device.request("device", { action: "sensor", event: "mute.on", eventId: "m1" }, "m1");
    await waitFor(() => said.at(-1) === "reflexes: faceVoice off, stopOnPickup on");
    await device.request("device", { action: "sensor", event: "mute.off", eventId: "m2" }, "m2");
    await waitFor(() => said.at(-1) === "reflexes: faceVoice on, stopOnPickup on");
    const turn = await requestWithSubscription(device, "device", utterance("Come here", "move"), "move");
    await waitFor(() => chunksOf(turn.events).length > 0);
    const moving = handle.runtime.tools.get("motion.move")?.handler({ input: { distanceCm: 50 } } as never);
    await waitFor(() => said.includes("move 50 cm"));
    controller.pickup();
    await expect(moving).resolves.toMatchObject({ outcome: "stopped" });
    expect(said).toContain("move 50 cm: stopped (picked up)");
    // The turn that moved it is stopped, as a barge-in stops it, and the world state knows the device was lifted.
    const home = await handle.runtime.store.asPort().repositories.tasks.homeOf("default", "operator");
    await waitFor(() => !handle.runtime.abortRegistry.has(home ?? ""));
    expect((await sensorHubOf(handle.runtime)).world.device()).toMatchObject({ pose: { panDeg: 0, tiltDeg: 0 } });
    expect((await sensorHubOf(handle.runtime)).world.device().lastPickupMs).toBeTypeOf("number");
    turn.off();
  });

  it("tells Home what the sensors say in its step note, and the model may read the whole snapshot", async () => {
    const directory = directories.create();
    const model = createFixtureModel({ turns: [{ text: SUNNY }] });
    const handle = await startDevice(directory, model);
    const device = await attachDevice(directory);
    // Before any sensor spoke, nothing is said of the room.
    await device.request("device", utterance("What is the weather like?", "w1"), "w1");
    await waitFor(() => model.calls.length === 1);
    expect(JSON.stringify(model.calls[0])).not.toContain("sensors say now");
    await device.request("device", { action: "sensor", kind: "presence.entered", eventId: "p1", data: { count: 2 } }, "p1");
    await device.request("device", utterance("And tomorrow?", "w2"), "w2");
    await waitFor(() => model.calls.length === 2);
    const asked = JSON.stringify(model.calls[1]);
    expect(asked).toContain("What the device's sensors say now (measured, not the person's words): More than one person is here.");
    // In the step note, after the conversation: the system prompt every call shares is the one before.
    const systemText = (call: number) => (model.calls[call]?.messages[0] as { readonly text?: string } | undefined)?.text;
    expect(systemText(1)).toBe(systemText(0));
    const snapshot = await handle.runtime.tools.get("sensors.snapshot")?.handler({ input: {} } as never);
    expect(snapshot).toMatchObject({ world: { presence: { state: "present", count: 2 } } });
  });

  it("says why a simulated turn failed, and exits 4", async () => {
    const directory = directories.create();
    const fixture = createFixtureModel({ turns: [{ text: "never said" }] });
    const down: ModelPort = {
      ...fixture,
      stream: async (request): Promise<ModelOutcome> => ({
        status: "failed",
        attemptId: request.attemptId,
        text: "",
        toolCalls: [],
        usage: {},
        error: { code: "provider", message: "the model server is down", retryable: false },
      }),
    };
    await startDevice(directory, down);
    const io = capture();
    const options = {
      action: "simulate",
      utterances: spokenWavs(directory, ["Say hello"]),
      outDirectory: join(directory, "out"),
      dataDirectory: directory,
    } as const;
    expect(await deviceCliCommand(options, io.io)).toBe(EXIT.unavailable);
    expect(io.out()).toMatch(/01 heard "Say hello": a turn that failed\n {3}\w+: [^\n]+/);
  });

  it("hears every file before it talks to the owner, and only 16 kHz mono WAVs with their words beside them", async () => {
    const directory = directories.create();
    await startDevice(directory);
    const device = await attachDevice(directory);
    const mute = join(directory, "mute.wav");
    writeFileSync(mute, wavOf(new Int16Array(1_600)));
    await expect(fakeSpeechEngines.hear(mute)).rejects.toThrow("mute.txt");
    const loud = join(directory, "loud.wav");
    writeFileSync(loud, wavOf(new Int16Array(1_600), 44_100));
    writeFileSync(join(directory, "loud.txt"), "Hello\n");
    await expect(fakeSpeechEngines.hear(loud)).rejects.toThrow("16 kHz mono");
    // A good file then a bad one: nothing reaches the owner, and nothing is written.
    const out = join(directory, "out");
    await expect(
      simulateDevice(device, { utterances: [...spokenWavs(directory, ["What time is it"]), mute], outDirectory: out }),
    ).rejects.toThrow("mute.txt");
    expect(existsSync(out)).toBe(false);
  });
});

/** WAVs of a second's silence, each with what it says beside it, as the simulator hears them. */
function spokenWavs(directory: string, texts: readonly string[]): string[] {
  return texts.map((text, index) => {
    const wav = join(directory, `said-${String(index)}.wav`);
    writeFileSync(wav, wavOf(new Int16Array(16_000)));
    writeFileSync(wav.replace(/\.wav$/, ".txt"), `${text}\n`);
    return wav;
  });
}
