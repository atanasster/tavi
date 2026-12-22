import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";

import {
  DEVICE_DISCOVERY_FILE,
  DEVICE_MAX_FRAME_BYTES,
  DEVICE_TOKEN_FILE,
  DeviceDiscoverySchema,
  IPC_MAX_FRAME_BYTES,
} from "@tavi/contracts";
import { createIpcClient, type IpcClient } from "@tavi/runtime";
import { delay, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { wavOf } from "../../../src/features/device/audio.js";
import { SIMULATED_SCREEN_CAPABILITIES } from "../../../src/features/device/display-sim.js";
import { deviceFillers, devicePhrasesIn } from "../../../src/features/device/fillers.js";
import { checkSidecar, sensorRatesOver, type SidecarCheckName, type SidecarReport } from "../../../src/features/device/sidecar-check.js";
import { type SimulatedStep, simulateDevice } from "../../../src/features/device/simulator.js";

const directories = temporaryDirectories({ prefix: "tavi-sc-" });
afterEach(() => directories.cleanup());

/** Connects to the device endpoint in `folder` as a sidecar does, in `speaks` (the newest it takes): the discovery file and the cookie, read now. */
async function connectTo(folder: string, speaks?: number): Promise<IpcClient> {
  const discovery = DeviceDiscoverySchema.parse(JSON.parse(readFileSync(join(folder, DEVICE_DISCOVERY_FILE), "utf8")));
  return await createIpcClient({
    endpoint: discovery.endpoint,
    sessionId: discovery.sessionId,
    token: readFileSync(join(folder, DEVICE_TOKEN_FILE), "utf8"),
    speaks: speaks ?? discovery.protocolVersion,
    protocolVersion: speaks ?? discovery.protocolVersion,
    maxAttempts: 1,
  });
}

/** A sidecar connected, set up, watching without a camera and woken, with one utterance's turn started. */
async function wokenTurn(folder: string) {
  const client = await connectTo(folder);
  const ask = async (payload: unknown, id: string) => (await client.request("device", payload, id)).result as { taskId?: string };
  await ask({ action: "settings" }, "s");
  await ask({ action: "watch", camera: false }, "w");
  await ask({ action: "wake" }, "k");
  const turn = await ask({ action: "utterance", text: "hello there", utteranceId: "u1" }, "u");
  return { client, ask, turn };
}

/** The check, run in a fresh device folder, with `sidecar` started once its endpoint is open. */
async function check(sidecar: (folder: string) => Promise<void>, withinMs = 1_000): Promise<SidecarReport> {
  const folder = join(directories.create(), "d");
  const report = checkSidecar({ directory: folder, withinMs, unattended: true });
  await waitFor(() => existsSync(join(folder, DEVICE_DISCOVERY_FILE)));
  const running = sidecar(folder).catch(() => {});
  const done = await report;
  await running;
  return done;
}

const resultOf = (report: SidecarReport, name: SidecarCheckName) => report.checks.find((one) => one.name === name)?.result;

/** Two WAVs with their words beside them, and a script that says each with the engine's timings. */
function script(folder: string): SimulatedStep[] {
  return ["What is the weather like today", "Open the front door please"].map((text, index) => {
    const wav = join(folder, `said-${String(index)}.wav`);
    writeFileSync(wav, wavOf(new Int16Array(16_000)));
    writeFileSync(wav.replace(/\.wav$/u, ".txt"), `${text}\n`);
    // The first said from ahead and a little left, as an array that says where speech came from does.
    return { say: wav, timing: { endpointMs: 300, sttMs: 120 }, ...(index === 0 ? { from: { azimuthDeg: -10, confidence: 0.9 } } : {}) };
  });
}

/** A screen that attaches and, given its card, answers it with `touch` at once: no waiting for it to arm. */
const hastyScreen = (touch: { readonly heldMs?: number; readonly waitMs?: number }) => async (folder: string) => {
  const sidecar = await connectTo(folder);
  await sidecar.request("device", { action: "settings" }, "s");
  const screen = await connectTo(folder);
  let subscriptionId: string | undefined;
  let card: { readonly cardId: string; readonly rev: number } | undefined;
  screen.onEvent((frame) => {
    if (frame.subscriptionId === subscriptionId && frame.event.kind === "display.scene") {
      const [first] = frame.event.scene.cards;
      if (first !== undefined) card = { cardId: first.cardId, rev: frame.event.scene.rev };
    }
  });
  await screen.request("device", { action: "display", capabilities: SIMULATED_SCREEN_CAPABILITIES.panel }, "d", {
    onResponse: (response) => {
      subscriptionId = (response.result as { subscriptionId?: string } | undefined)?.subscriptionId;
    },
  });
  await waitFor(() => card !== undefined, 5_000);
  if (touch.waitMs !== undefined) await delay(touch.waitMs);
  const shown = card as { readonly cardId: string; readonly rev: number };
  await screen.request(
    "device",
    {
      action: "input",
      input: {
        inputId: "t1",
        action: "accept",
        cardId: shown.cardId,
        rev: shown.rev,
        ...(touch.heldMs === undefined ? {} : { heldMs: touch.heldMs }),
      },
    },
    "i",
  );
  screen.close();
  sidecar.close();
};

/** A sidecar that asks `payloads` in order on one connection, and stops. */
const asking = (payloads: readonly unknown[], speaks?: number) => async (folder: string) => {
  const client = await connectTo(folder, speaks);
  for (const [index, payload] of payloads.entries()) await client.request("device", payload, `fake-${String(index)}`);
  client.close();
};

describe("check-sidecar's advice on streamed kinds", () => {
  it("names a ranger sent faster than five a second and a radar faster than two, and nothing slower", () => {
    const every = (kind: string, ms: number, count: number) => Array.from({ length: count }, (_, index) => ({ kind, atMs: index * ms }));
    expect(sensorRatesOver([...every("range.distance", 200, 10), ...every("presence.targets", 500, 6)])).toEqual([]);
    expect(
      sensorRatesOver([...every("range.distance", 100, 10), ...every("presence.targets", 250, 6), ...every("env.reading", 10, 50)]),
    ).toEqual(["range.distance 10 in a second (at most 5 advised)", "presence.targets 4 in a second (at most 2 advised)"]);
  });
});

describe("tavi device check-sidecar", () => {
  it("passes the reference sidecar, tavi device simulate, on every unattended check", async () => {
    const report = await check(async (folder) => {
      const out = join(folder, "..", "out");
      const [device, screen] = [await connectTo(folder), await connectTo(folder)];
      try {
        await simulateDevice(device, {
          utterances: script(join(folder, "..")),
          outDirectory: out,
          partials: true,
          eventTimeoutMs: 10_000,
          reconnect: () => connectTo(folder),
          screen: { client: screen, capabilities: SIMULATED_SCREEN_CAPABILITIES.panel },
        });
      } finally {
        screen.close();
      }
    }, 10_000);
    const results = Object.fromEntries(report.checks.map((one) => [one.name, one.result]));
    expect(report.checks.filter((one) => one.result === "fail")).toEqual([]);
    // What the simulator does not do, or was not asked to: no barge-in, no mute switch, no sensor, camera or report.
    expect(Object.entries(results).flatMap(([name, result]) => (result === "skipped" ? [name] : []))).toEqual([
      "interrupt",
      "muted",
      "sensor",
      "hints",
      "camera",
      "report",
    ]);
    expect(report.checks.find((one) => one.name === "source")).toMatchObject({
      result: "pass",
      detail: expect.stringContaining("said where"),
    });
    // The simulated screen touches only a card its own turn asks for: attached and shown its scene, its touch unjudged.
    expect(report.checks.find((one) => one.name === "screen")?.result).toBe("pass");
    expect(report.ok).toBe(true);
  }, 60_000);

  it("judges a sidecar's speech source by the version its hello agreed", async () => {
    const said = { action: "utterance", text: "Stop", utteranceId: "u1" };
    const sourceOf = async (sidecar: (folder: string) => Promise<void>) =>
      (await check(sidecar)).checks.find((one) => one.name === "source");
    expect(await sourceOf(asking([{ action: "settings" }, { ...said, source: { azimuthDeg: 145 } }], 9))).toMatchObject({
      result: "fail",
      detail: expect.stringContaining("source is device protocol 10; this connection agreed 9"),
    });
    expect(await sourceOf(asking([{ action: "settings" }, said], 9))).toMatchObject({
      result: "skipped",
      detail: expect.stringContaining("protocol 9"),
    });
    expect(await sourceOf(asking([{ action: "settings" }, { ...said, source: { beam: 3 } }]))).toMatchObject({ result: "pass" });
    const silent = asking([{ action: "settings", capabilities: { kinds: ["audio.direction"] } }, said]);
    expect(await sourceOf(silent)).toMatchObject({
      result: "pass",
      detail: expect.stringContaining("cannot tell the person from a television"),
    });
  });

  it("judges a sidecar that says it takes hints: kept through device.hints at 10, dropped after it or said at 9", async () => {
    const takes = { action: "settings", capabilities: { kinds: [], hints: true } };
    const watch = { action: "watch", camera: false };
    const hintsOf = async (sidecar: (folder: string) => Promise<void>) => (await check(sidecar)).checks.find((one) => one.name === "hints");
    expect(await hintsOf(asking([takes, watch, { action: "utterance", text: "Call Zlatoslava", utteranceId: "u1" }]))).toMatchObject({
      result: "pass",
      detail: expect.stringContaining("heard Zlatoslava as written"),
    });
    expect(await hintsOf(asking([takes, watch]))).toMatchObject({
      result: "fail",
      detail: expect.stringContaining("dropped the connection after a device.hints event"),
    });
    expect(await hintsOf(asking([takes, watch], 9))).toMatchObject({
      result: "fail",
      detail: expect.stringContaining("capabilities.hints is device protocol 10; this connection agreed 9"),
    });
    expect(await hintsOf(asking([{ action: "settings" }, watch]))).toMatchObject({ result: "skipped" });
  });
  it.each<[string, SidecarCheckName, (folder: string) => Promise<void>]>([
    [
      "a sidecar that watches before it asks for settings",
      "settings",
      asking([{ action: "watch", camera: false }, { action: "settings" }]),
    ],
    [
      "a sidecar that drops the line when a call is refused",
      "refused",
      asking([{ action: "settings" }, { action: "watch", camera: false }, { action: "wake" }]),
    ],
    [
      "a sidecar whose partial transcripts shrink",
      "partial",
      asking([
        { action: "settings" },
        { action: "watch", camera: false },
        { action: "partial", utteranceId: "u1", text: "hello there", stable: false },
        { action: "partial", utteranceId: "u1", text: "hello", stable: true },
        { action: "utterance", utteranceId: "u1", text: "hello" },
      ]),
    ],
    [
      "a sidecar that sends an utterance while its mute switch is on",
      "muted",
      asking([
        { action: "settings" },
        { action: "watch", camera: false },
        { action: "sensor", event: "mute.on", eventId: "e1" },
        { action: "utterance", utteranceId: "u1", text: "hello" },
      ]),
    ],
    [
      "a sidecar that reports a sensor kind it did not declare",
      "sensor",
      asking([
        { action: "settings", capabilities: { kinds: ["env.reading"] } },
        { action: "watch", camera: false },
        { action: "sensor", kind: "audio.direction", eventId: "e1" },
      ]),
    ],
    [
      "a sidecar that still reports sounds once the board is pressed",
      "qos",
      async (folder) => {
        const client = await connectTo(folder);
        await client.request("device", { action: "settings", capabilities: { kinds: ["audio.event"] } }, "s");
        await client.request("device", { action: "watch", camera: false }, "w");
        // The load is sent as the watch opens, and normal a while later: a sound reported between is one the level drops.
        await delay(500);
        await client.request("device", { action: "sensor", kind: "audio.event", data: { label: "door" }, eventId: "e1" }, "e");
        client.close();
      },
    ],
    ["a screen that answers its card before it is armed", "screen", hastyScreen({ heldMs: 5_000 })],
    ["a screen that accepts a hold card on a tap", "screen", hastyScreen({ waitMs: 1_200 })],
    [
      "a sidecar that says it heard more of a chunk than was sent",
      "interrupt",
      async (folder) => {
        const client = await connectTo(folder);
        const ask = async (payload: unknown, id: string) => (await client.request("device", payload, id)).result as { taskId?: string };
        await ask({ action: "settings" }, "s");
        await ask({ action: "watch", camera: false }, "w");
        const turn = await ask({ action: "utterance", text: "hello there", utteranceId: "u1" }, "u");
        await ask({ action: "interrupt", speechMs: 400, heard: { taskId: turn.taskId, chunkIndex: 0, chars: 999 } }, "i");
        client.close();
      },
    ],
    [
      "a sidecar that reports its chunks in the wrong order",
      "speech",
      async (folder) => {
        const { client, ask, turn } = await wokenTurn(folder);
        for (const chunkIndex of [2, 1, 0])
          await ask({ action: "spoken", taskId: turn.taskId, chunkIndex, done: true }, `p${String(chunkIndex)}`);
        client.close();
      },
    ],
    [
      "a sidecar that sends a chunk's measured track twice",
      "speech",
      async (folder) => {
        const { client, ask, turn } = await wokenTurn(folder);
        const track = { frameMs: 20, levels: "5555" };
        for (const chunkIndex of [0, 1, 2]) {
          await ask(
            { action: "spoken", taskId: turn.taskId, chunkIndex, chars: 0, done: false, started: true, track },
            `s${String(chunkIndex)}`,
          );
          if (chunkIndex === 1) await ask({ action: "spoken", taskId: turn.taskId, chunkIndex, chars: 0, done: false, track }, "again");
          await ask({ action: "spoken", taskId: turn.taskId, chunkIndex, done: true }, `p${String(chunkIndex)}`);
        }
        client.close();
      },
    ],
    [
      "a sidecar whose sensor report is not its kind's data",
      "sensor",
      asking([
        { action: "settings", capabilities: { kinds: ["env.reading"] } },
        { action: "watch", camera: false },
        { action: "sensor", kind: "env.reading", data: { quantity: "temperature", value: 21 }, eventId: "e1" },
      ]),
    ],
    [
      "a sidecar that sends a frame over the limit",
      "handshake",
      async (folder) => {
        const discovery = DeviceDiscoverySchema.parse(JSON.parse(readFileSync(join(folder, DEVICE_DISCOVERY_FILE), "utf8")));
        const token = readFileSync(join(folder, DEVICE_TOKEN_FILE), "utf8");
        const socket = connect(discovery.endpoint);
        await new Promise<void>((resolve) => socket.once("connect", resolve));
        socket.write(
          `${JSON.stringify({ type: "hello", protocolVersion: discovery.protocolVersion, token, sessionId: discovery.sessionId })}\n`,
        );
        socket.on("error", () => {});
        socket.write(`${" ".repeat(IPC_MAX_FRAME_BYTES + 1)}\n`);
        // The endpoint closes its end; this end, still holding what it could not send, is let go once the check is done.
        await waitFor(() => socket.destroyed || !existsSync(join(folder, DEVICE_DISCOVERY_FILE)), 10_000);
        socket.destroy();
      },
    ],
    [
      "a sidecar that does not come back after the owner closes the connection",
      "reconnect",
      async (folder) => {
        const out = join(folder, "..", "out");
        await simulateDevice(await connectTo(folder), { utterances: script(join(folder, "..")), outDirectory: out, eventTimeoutMs: 5_000 });
      },
    ],
  ])(
    "fails %s on %s",
    async (_, name, sidecar) => {
      const report = await check(sidecar);
      expect(resultOf(report, name), JSON.stringify(report.checks)).toBe("fail");
      expect(report.ok).toBe(false);
    },
    30_000,
  );

  it("does not hold a sound against a sidecar once the board is back to normal", async () => {
    const report = await check(async (folder) => {
      const client = await connectTo(folder);
      await client.request("device", { action: "settings", capabilities: { kinds: ["audio.event"] } }, "s");
      await client.request("device", { action: "watch", camera: false }, "w");
      // Past the check's settling time: the board was told normal again, and sounds are reported once more.
      await delay(2_000);
      await client.request("device", { action: "sensor", kind: "audio.event", data: { label: "door" }, eventId: "e1" }, "e");
      client.close();
    }, 3_000);
    expect(report.checks.find((one) => one.name === "qos")?.result).toBe("pass");
  }, 30_000);

  it.each([
    ["answers the capture with a frame, and reports a sensor kind it declared", "A".repeat(64), "pass"],
    ["answers the capture with a frame over the contract's size", "A".repeat(Math.ceil(DEVICE_MAX_FRAME_BYTES / 3) * 4 + 4), "fail"],
  ] as const)(
    "judges a sidecar with a camera that %s",
    async (_what, data, camera) => {
      const report = await check(async (folder) => {
        const client = await connectTo(folder);
        const answers: Promise<unknown>[] = [];
        client.onEvent(({ event }) => {
          if (event.kind !== "camera.capture") return;
          const { captureId } = event as { readonly captureId: string };
          answers.push(client.request("device", { action: "frame", captureId, mediaType: "image/jpeg", data }, "f").catch(() => undefined));
        });
        await client.request("device", { action: "settings", capabilities: { kinds: ["env.reading"] } }, "s");
        await client.request("device", { action: "watch", camera: true }, "w");
        await waitFor(() => answers.length > 0, 5_000);
        await Promise.all(answers);
        await client.request(
          "device",
          { action: "sensor", kind: "env.reading", data: { quantity: "temperatureC", value: 21 }, eventId: "e1" },
          "e",
        );
        client.close();
      }, 3_000);
      const result = (name: SidecarCheckName) => report.checks.find((one) => one.name === name)?.result;
      expect(result("camera")).toBe(camera);
      if (camera === "pass") expect(result("sensor")).toBe("pass");
    },
    30_000,
  );

  it("sends again only a call the owner's close cut off, and only once", async () => {
    const requests: string[] = [];
    const refusing = {
      request: async (_command: string, payload: { readonly action: string }) => {
        requests.push(payload.action);
        return { ok: false, error: { code: "UNAVAILABLE", message: "not now" } };
      },
      onEvent: () => () => {},
      onClose: () => () => {},
    } as unknown as IpcClient;
    let reconnects = 0;
    const out = join(directories.create(), "out");
    await expect(
      simulateDevice(refusing, {
        utterances: script(join(out, "..")),
        outDirectory: out,
        reconnect: async () => {
          reconnects += 1;
          return refusing;
        },
      }),
    ).rejects.toThrow("the owner refused: not now");
    // Refused with the connection still open: not a close, so neither sent again nor connected again.
    expect(requests).toEqual(["settings"]);
    expect(reconnects).toBe(0);
    // The transcript is written however the run ends, with why it ended.
    expect(readFileSync(join(out, "transcript.txt"), "utf8")).toContain("! the owner refused: not now");
  });

  it("hears the reply of a turn whose utterance the owner's close cut off, once it is sent again", async () => {
    /** An owner's connection that closes under the first utterance (`closing`), or answers it with a short reply. */
    const owner = (closing: boolean): IpcClient => {
      const events: ((frame: unknown) => void)[] = [];
      const closes: (() => void)[] = [];
      return {
        request: async (
          _command: string,
          payload: { readonly action: string },
          _id: string,
          options?: { readonly onResponse?: (response: unknown) => void },
        ) => {
          if (payload.action === "utterance" && closing) {
            for (const close of closes) close();
            return { ok: false, error: { code: "UNAVAILABLE", message: "closed" } };
          }
          const result =
            payload.action === "settings"
              ? {
                  language: "en",
                  followUpMs: 6_000,
                  endpointMs: 600,
                  questionEndpointMs: 360,
                  phrases: devicePhrasesIn("en"),
                  fillers: deviceFillers(),
                  resumeWithinMs: 2_000,
                }
              : payload.action === "utterance"
                ? { kind: "turn", taskId: "t1", subscriptionId: "s1", created: true, replay: false }
                : payload.action === "wake"
                  ? { listening: true }
                  : { subscriptionId: "w1", recorded: true };
          const response = { ok: true, result };
          options?.onResponse?.(response);
          // As an owner's do, after the answer: the turn is waiting on them by then.
          if (payload.action === "utterance")
            setTimeout(() => {
              for (const event of [
                { kind: "speech.chunk", blockId: "b", text: "Sunny.", chunkIndex: 0, lang: "en" },
                { kind: "task.completed", finalText: "Sunny." },
              ])
                for (const listener of events) listener({ subscriptionId: "s1", event });
            }, 20);
          return response;
        },
        onEvent: (listener: (frame: unknown) => void) => events.push(listener),
        onClose: (listener: () => void) => closes.push(listener),
      } as unknown as IpcClient;
    };
    const out = join(directories.create(), "out");
    const run = await simulateDevice(owner(true), {
      utterances: script(join(out, "..")).slice(0, 1),
      outDirectory: out,
      reconnect: async () => owner(false),
    });
    expect(run.turns).toMatchObject([{ kind: "turn", spoken: ["Sunny."], ended: "completed" }]);
  });

  it("waits as long as the owner's local model may take, and a stop ends the run with its transcript (SER8 DEV-1)", async () => {
    const waits: (number | undefined)[] = [];
    const actions: string[] = [];
    const slow = {
      request: async (_command: string, payload: { readonly action: string }, _id: string, options?: { readonly timeoutMs?: number }) => {
        actions.push(payload.action);
        waits.push(options?.timeoutMs);
        if (payload.action !== "settings") return await new Promise(() => {});
        return {
          ok: true,
          result: {
            language: "en",
            followUpMs: 5_000,
            endpointMs: 700,
            questionEndpointMs: 1_200,
            phrases: { startingUp: "Starting up." },
            fillers: {},
            resumeWithinMs: 1_500,
            replyWithinMs: 600_000,
          },
        };
      },
      onEvent: () => () => {},
      onClose: () => () => {},
    } as unknown as IpcClient;
    const out = join(directories.create(), "out");
    const stopping = new AbortController();
    const run = simulateDevice(slow, { utterances: script(join(out, "..")), outDirectory: out, stopped: stopping.signal });
    await vi.waitFor(() => expect(actions.length).toBeGreaterThan(1));
    stopping.abort();
    await expect(run).rejects.toThrow(`stopped before the run ended: what was heard and said so far is in ${join(out, "transcript.txt")}`);
    // The settings' own call waits the default; every call after them, the local model's first-byte wait.
    expect(waits.slice(1).every((wait) => wait === 600_000)).toBe(true);
    expect(readFileSync(join(out, "transcript.txt"), "utf8")).toContain("! stopped before the run ended");
  });
});
