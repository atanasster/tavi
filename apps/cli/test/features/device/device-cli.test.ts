import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  DEVICE_DISCOVERY_FILE,
  DEVICE_PROTOCOL_MIN_VERSION,
  DEVICE_PROTOCOL_VERSION,
  DEVICE_TOKEN_FILE,
  type DeviceSettingsResult,
} from "@tavi/contracts";
import { makePrivateDirectory, privacyProblem } from "@tavi/node-kit";
import { capture, socketEndpoint, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT } from "../../../src/cli/exit.js";
import { parseArgs } from "../../../src/cli/parse.js";
import { levelOf, samplesOf, toneWav, wavOf, type AudioRunner } from "../../../src/features/device/audio.js";
import { deviceCliCommand, motionLine, sensorLines, type DeviceCliHost } from "../../../src/features/device/client.js";
import { connectToDevice } from "../../../src/features/device/endpoint-client.js";
import { startSimulatedController } from "../../../src/features/device/motion-sim.js";
import { groupIdOf } from "../../../src/features/device/folder.js";
import { deviceFillers, devicePhrasesIn } from "../../../src/features/device/fillers.js";
import type { DeviceCliOptions } from "../../../src/features/device/parse.js";

const directories = temporaryDirectories({ prefix: "tavi-device-cli-" });
afterEach(() => directories.cleanup());

const SETTINGS: DeviceSettingsResult = {
  language: "en",
  followUpMs: 6_000,
  endpointMs: 600,
  questionEndpointMs: 360,
  phrases: devicePhrasesIn("en"),
  fillers: deviceFillers(),
  resumeWithinMs: 2_000,
};

/** A Linux device whose tools and owner the test plays. */
function hostWith(
  overrides: Partial<DeviceCliHost> = {},
): DeviceCliHost & { readonly calls: { command: string; args: readonly string[]; input?: Buffer }[] } {
  const calls: { command: string; args: readonly string[]; input?: Buffer }[] = [];
  const audio: AudioRunner = async (command, args, input) => {
    calls.push({ command, args, ...(input === undefined ? {} : { input }) });
    return { code: 0, stdout: command === "arecord" ? toneWav(300, 0.5) : Buffer.alloc(0), stderr: "" };
  };
  return {
    platform: "linux",
    audio,
    fetch: async () => new Response("never fetched", { status: 500 }),
    askSettings: async () => SETTINGS,
    connect: async () => {
      throw new Error("ENOENT device.json");
    },
    board: async () => ({}),
    ...overrides,
    calls,
  };
}

const optionsOf = (argv: string[], dataDirectory: string) => {
  const parsed = parseArgs(["device", ...argv]);
  if (parsed.device === undefined) throw new Error(`not a device command: ${argv.join(" ")}`);
  return { ...(parsed.device as DeviceCliOptions), dataDirectory };
};

const mode = (path: string): string => (statSync(path).mode & 0o777).toString(8);

describe("tavi device", () => {
  it("parses its actions and refuses what each does not take", () => {
    expect(parseArgs(["device", "test-mic", "--seconds", "5", "--alsa-device", "plughw:1,0"]).device).toEqual({
      action: "test-mic",
      seconds: 5,
      alsaDevice: "plughw:1,0",
    });
    expect(parseArgs(["device", "simulate", "sensor:person.appeared", "--out", "o"]).device).toMatchObject({
      utterances: ["sensor:person.appeared"],
    });
    expect(parseArgs(["device", "simulate", "what.wav", "--out", "o", "--camera", "table.jpg"]).device).toMatchObject({
      camera: "table.jpg",
    });
    expect(
      parseArgs(["device", "simulate", "what.wav", "--out", "o", "--camera", "t.jpg", "--camera-delay", "6000", "--camera-age", "3000"])
        .device,
    ).toMatchObject({ camera: "t.jpg", cameraDelayMs: 6000, cameraAgeMs: 3000 });
    expect(
      parseArgs(["device", "simulate", "what.wav", "--out", "o", "--camera", "t.jpg", "--camera-code", "https://example.com/menu"]).device,
    ).toMatchObject({ camera: "t.jpg", cameraCode: "https://example.com/menu" });
    expect(parseArgs(["device", "simulate", "--script", "s.json", "--out", "o"]).device).toEqual({
      action: "simulate",
      utterances: [],
      script: "s.json",
      outDirectory: "o",
    });
    expect(parseArgs(["device", "simulate-controller", "--listen", "m.sock", "--block-after-cm", "20"]).device).toEqual({
      action: "simulate-controller",
      listen: "m.sock",
      blockAfterCm: 20,
    });
    expect(parseArgs(["device", "simulate-controller", "--listen", "m.sock", "--protocol", "2"]).device).toEqual({
      action: "simulate-controller",
      listen: "m.sock",
      protocol: 2,
    });
    expect(
      parseArgs(["device", "simulate-controller", "--listen", "m.sock", "--display", "round", "--screen-only", "--touch"]).device,
    ).toEqual({
      action: "simulate-controller",
      listen: "m.sock",
      display: "round",
      screenOnly: true,
      touch: true,
    });
    expect(
      parseArgs(["device", "simulate", "a.wav", "b.WAV", "--out", "o", "--approve", "button", "--interrupt-after", "2"]).device,
    ).toEqual({
      action: "simulate",
      utterances: ["a.wav", "b.WAV"],
      outDirectory: "o",
      approve: "button",
      interruptAfter: 2,
    });
    expect(
      parseArgs(["device", "simulate", "touch:wake", "a.wav", "--out", "o", "--display", "round", "--approve", "stale-tap"]).device,
    ).toMatchObject({ utterances: ["touch:wake", "a.wav"], display: "round", approve: "stale-tap" });
    expect(parseArgs(["device", "simulate", "a.wav", "--out", "o", "--cues", "--measured-track", "--partials"]).device).toMatchObject({
      cues: true,
      measuredTrack: true,
      partials: true,
    });
    expect(
      parseArgs(["device", "check-sidecar", "--device-dir", "/run/tavi-device", "--within", "5000", "--unattended"]).device,
    ).toMatchObject({
      action: "check-sidecar",
      deviceDirectory: "/run/tavi-device",
      withinMs: 5_000,
      unattended: true,
    });
    expect(parseArgs(["device", "check-controller", "/dev/ttyACM0", "--baud", "115200", "--reboot"]).device).toEqual({
      action: "check-controller",
      controllerPath: "/dev/ttyACM0",
      baud: 115_200,
      reboot: true,
    });
    expect(parseArgs(["device", "check-display", "/run/screen.sock", "--format", "json"]).device).toEqual({
      action: "check-display",
      controllerPath: "/run/screen.sock",
      format: "json",
    });
    expect(parseArgs(["device", "check-manifest", "coach.json"]).device).toEqual({ action: "check-manifest", manifestFile: "coach.json" });
    for (const bad of [
      ["device", "check-manifest"],
      ["device", "check-manifest", "a", "b"],
      ["device", "check-manifest", "a", "--baud", "115200"],
      ["device", "check-display"],
      ["device", "check-display", "a", "b"],
      ["device", "check-display", "/dev/ttyACM1", "--reboot"],
      ["device", "check-controller"],
      ["device", "check-controller", "a", "b"],
      ["device", "check-sidecar", "/run/tavi-device"],
      ["device", "check-sidecar", "--within", "999"],
      ["device", "check-sidecar", "--within", "soon"],
      ["device", "check-sidecar", "--partials"],
      ["device", "simulate", "a.wav", "--out", "o", "--unattended"],
      ["device", "check-controller", "/dev/ttyACM0", "--baud", "1234"],
      ["device", "simulate-controller", "--reboot"],
      ["device", "status", "--cues"],
      ["device"],
      ["device", "dance"],
      ["device", "test-mic", "--seconds", "0"],
      ["device", "test-mic", "--seconds", "31"],
      ["device", "test-mic", "--manifest", "m.json"],
      ["device", "setup", "--group", "bad group"],
      ["device", "test-speaker", "--alsa-device", "hw;rm -rf"],
      ["device", "simulate", "--out", "o"],
      ["device", "simulate", "a.wav"],
      ["device", "simulate", "a.mp3", "--out", "o"],
      ["device", "simulate", "sensor:person.dancing", "--out", "o"],
      ["device", "simulate", "a.wav", "--out", "o", "--approve", "maybe"],
      ["device", "simulate", "a.wav", "--out", "o", "--display", "tv"],
      ["device", "simulate", "a.wav", "--out", "o", "--approve", "hold"],
      ["device", "simulate", "touch:wake", "a.wav", "--out", "o"],
      ["device", "simulate", "touch:dance", "--out", "o", "--display", "panel"],
      ["device", "simulate", "a.wav", "--out", "o", "--display", "mono", "--approve", "hold"],
      ["device", "simulate", "a.wav", "--out", "o", "--interrupt-after", "0"],
      ["device", "simulate", "a.wav", "--out", "o", "--camera"],
      ["device", "simulate", "a.wav", "--out", "o", "--camera-age", "3000"],
      ["device", "simulate", "a.wav", "--out", "o", "--camera-code", "x"],
      ["device", "simulate", "a.wav", "--out", "o", "--camera", "t.jpg", "--camera-code", "x".repeat(513)],
      ["device", "simulate", "a.wav", "--out", "o", "--camera", "t.jpg", "--camera-delay", "slow"],
      ["device", "simulate", "a.wav", "--script", "s.json", "--out", "o"],
      ["device", "simulate", "--script", "s.json"],
      ["device", "status", "--script", "s.json"],
      ["device", "status", "--camera", "table.jpg"],
      ["device", "simulate-controller"],
      ["device", "simulate-controller", "--listen", "m.sock", "--block-after-cm", "0"],
      ["device", "simulate-controller", "--listen", "m.sock", "--protocol", "4"],
      ["device", "simulate-controller", "--listen", "m.sock", "--display", "panel", "--protocol", "3"],
      ["device", "simulate-controller", "--listen", "m.sock", "--touch"],
      ["device", "simulate-controller", "--listen", "m.sock", "--display", "mono", "--touch"],
      ["device", "simulate-controller", "--listen", "m.sock", "--screen-only"],
      ["device", "simulate-controller", "--listen", "m.sock", "--display", "tv"],
      ["device", "simulate-controller", "--listen", "m.sock", "x.wav"],
      ["device", "status", "a.wav"],
    ])
      expect(() => parseArgs(bad), bad.join(" ")).toThrow();
  });

  it("sets up the device folder, 0750 on a board, and fetches only models whose checksum matches", async () => {
    const data = directories.create();
    const folder = join(data, "device");
    const models = join(data, "models");
    const good = Buffer.from("a speech model");
    const manifest = join(data, "manifest.json");
    const entry = (file: string, body: Buffer) => ({
      name: file,
      url: `https://models.example/${file}`,
      sha256: createHash("sha256").update(body).digest("hex"),
      file,
    });
    writeFileSync(manifest, JSON.stringify({ models: [entry("kws.onnx", good)] }));
    const served = new Map([["https://models.example/kws.onnx", good]]);
    const host = hostWith({ fetch: async (url) => new Response(served.get(url) ?? "", { status: served.has(url) ? 200 : 404 }) });
    const io = capture();
    const code = await deviceCliCommand(
      optionsOf(["setup", "--device-dir", folder, "--manifest", manifest, "--models", models, "--format", "json"], data),
      io.io,
      host,
    );
    expect(code, io.err()).toBe(EXIT.ok);
    if (process.platform === "win32") expect(privacyProblem(folder, statSync(folder))).toBeUndefined();
    else expect(mode(folder)).toBe("750");
    expect(readFileSync(join(models, "kws.onnx"))).toEqual(good);
    expect(JSON.parse(io.out()).models).toEqual([{ name: "kws.onnx", file: "kws.onnx", fetched: true }]);

    // A second run keeps what is in place; a body that is not what the manifest says is refused, nothing kept.
    served.set("https://models.example/asr.onnx", Buffer.from("tampered"));
    writeFileSync(manifest, JSON.stringify({ models: [entry("kws.onnx", good), entry("asr.onnx", Buffer.from("the real one"))] }));
    const again = capture();
    expect(
      await deviceCliCommand(
        optionsOf(["setup", "--device-dir", folder, "--manifest", manifest, "--models", models], data),
        again.io,
        host,
      ),
    ).toBe(EXIT.usage);
    expect(again.err()).toContain("SHA-256");
    expect(readdirSync(models)).toEqual(["kws.onnx"]);
  });

  it("refuses a group that does not exist, and a manifest that fetches over http or writes outside its folder", async () => {
    const data = directories.create();
    const io = capture();
    expect(
      await deviceCliCommand(
        optionsOf(["setup", "--device-dir", join(data, "d"), "--group", "no-such-group-x"], data),
        io.io,
        hostWith({ platform: process.platform }),
      ),
    ).toBe(EXIT.usage);
    // Windows has no group to give the folder: its sidecar is the owner's own account.
    const windows = capture();
    expect(
      await deviceCliCommand(
        optionsOf(["setup", "--device-dir", join(data, "w"), "--group", "x"], data),
        windows.io,
        hostWith({ platform: "win32" }),
      ),
    ).toBe(EXIT.usage);
    expect(windows.err()).toContain("--group is for Linux and macOS");
    expect(existsSync(join(data, "w"))).toBe(false);
    for (const model of [
      { name: "m", url: "http://models.example/m", sha256: "a".repeat(64), file: "m" },
      { name: "m", url: "https://models.example/m", sha256: "a".repeat(64), file: "../m" },
    ]) {
      const manifest = join(data, "bad.json");
      writeFileSync(manifest, JSON.stringify({ models: [model] }));
      const refused = capture();
      expect(
        await deviceCliCommand(
          optionsOf(["setup", "--device-dir", join(data, "d"), "--manifest", manifest, "--models", join(data, "m")], data),
          refused.io,
          hostWith(),
        ),
      ).toBe(EXIT.usage);
    }
    expect(existsSync(join(data, "m"))).toBe(false);
  });

  it("fetches models only as their folder's account, refuses a failed download and two models in one file", async () => {
    const data = directories.create();
    const manifest = join(data, "manifest.json");
    const model = { name: "asr", url: "https://models.example/asr", sha256: "a".repeat(64), file: "asr.onnx" };
    // Only a manifest: the folder is left alone, so the sidecar's account can run it.
    writeFileSync(manifest, JSON.stringify({ models: [model] }));
    const offline = hostWith({
      fetch: async () => {
        throw new Error("getaddrinfo ENOTFOUND");
      },
    });
    const failed = capture();
    expect(
      await deviceCliCommand(optionsOf(["setup", "--manifest", manifest, "--models", join(data, "m")], data), failed.io, offline),
    ).toBe(EXIT.unavailable);
    expect(existsSync(join(data, "device"))).toBe(false);
    expect(readdirSync(join(data, "m"))).toEqual([]);
    // A folder whose parent is not there and cannot be made: setup says to make the parent once, as root.
    const blocked = join(data, "not-a-folder");
    writeFileSync(blocked, "");
    const unmade = capture();
    expect(
      await deviceCliCommand(
        optionsOf(["setup", "--manifest", manifest, "--models", join(blocked, "lib", "models")], data),
        unmade.io,
        hostWith(),
      ),
    ).toBe(EXIT.unavailable);
    expect(unmade.err()).toContain(`sudo install -d -o tavi-device -g tavi-device -m 0750 ${join(blocked, "lib")}`);
    writeFileSync(manifest, JSON.stringify({ models: [model, { ...model, name: "again" }] }));
    const twice = capture();
    expect(await deviceCliCommand(optionsOf(["setup", "--manifest", manifest], data), twice.io, hostWith())).toBe(EXIT.usage);
  });

  it("reads TAVI_DEVICE_DIR, and says why the owner would refuse a folder open to others", async () => {
    const data = directories.create();
    const folder = join(data, "open");
    mkdirSync(folder, { mode: 0o755 });
    if (process.platform === "win32") execFileSync("icacls", [folder, "/grant", "*S-1-1-0:(OI)(CI)R"]);
    else chmodSync(folder, 0o755);
    const previous = process.env["TAVI_DEVICE_DIR"];
    process.env["TAVI_DEVICE_DIR"] = folder;
    try {
      const io = capture();
      expect(await deviceCliCommand(optionsOf(["status"], data), io.io, hostWith())).toBe(EXIT.unavailable);
      expect(io.out()).toContain(`device folder ${folder}: ${process.platform === "win32" ? "not this account's alone" : "mode 755"}`);
      expect(io.out()).toContain(process.platform === "win32" ? "icacls" : "chmod 750");
    } finally {
      if (previous === undefined) delete process.env["TAVI_DEVICE_DIR"];
      else process.env["TAVI_DEVICE_DIR"] = previous;
    }
  });

  it("reads a WAV whose data chunk claims more than it holds, as arecord writes to a pipe, and an odd chunk before it", () => {
    const wav = wavOf(new Int16Array([1_000, -2_000, 3_000]));
    wav.writeUInt32LE(0xffffffff, 40);
    expect(Array.from(samplesOf(wav) ?? [])).toEqual([1_000, -2_000, 3_000]);
    const odd = Buffer.concat([wav.subarray(0, 36), Buffer.from("LIST"), Buffer.from([3, 0, 0, 0, 1, 2, 3, 0]), wav.subarray(36)]);
    expect(Array.from(samplesOf(odd) ?? [])).toEqual([1_000, -2_000, 3_000]);
    expect(samplesOf(Buffer.from("not a wav"))).toBeUndefined();
  });

  it("says to start the owner when nothing answers a simulation", async () => {
    const io = capture();
    const options = optionsOf(["simulate", "a.wav", "--out", "o"], directories.create());
    expect(await deviceCliCommand(options, io.io, hostWith())).toBe(EXIT.unavailable);
    expect(io.err()).toContain("start tavi serve --profile device");
  });

  it("reads a group's id from the group file", () => {
    const data = directories.create();
    const file = join(data, "group");
    writeFileSync(file, "root:x:0:\naudio:x:29:pi\ntavi-device:x:998:tavi\n");
    expect(groupIdOf("tavi-device", file)).toBe(998);
    expect(groupIdOf("29", file)).toBe(29);
    expect(groupIdOf("nobody-here", file)).toBeUndefined();
  });

  it("says how the device stands: its folder, whether the owner answers, and how it takes turns", async () => {
    const data = directories.create();
    const folder = join(data, "device");
    makePrivateDirectory(folder);
    const io = capture();
    expect(await deviceCliCommand(optionsOf(["status", "--device-dir", folder], data), io.io, hostWith())).toBe(EXIT.ok);
    expect(io.out()).toContain("owner: answers on the device endpoint");
    expect(io.out()).toContain("listens 6000 ms after speaking; an utterance ends after 600 ms of silence (360 ms after a question)");
    const down = capture();
    const unanswered = hostWith({
      askSettings: async () => {
        throw new Error("ENOENT device.json");
      },
    });
    expect(await deviceCliCommand(optionsOf(["status", "--device-dir", folder, "--format", "json"], data), down.io, unanswered)).toBe(
      EXIT.unavailable,
    );
    expect(JSON.parse(down.out()).endpoint).toMatchObject({ answers: false });
    expect(io.out()).not.toContain("simulating");
    // An owner started with --simulate says so.
    const simulated = capture();
    const simulating = hostWith({ askSettings: async () => ({ ...SETTINGS, simulated: true }) });
    expect(await deviceCliCommand(optionsOf(["status", "--device-dir", folder], data), simulated.io, simulating)).toBe(EXIT.ok);
    expect(simulated.out()).toContain("simulating: started with --simulate, so a test may force the board's load");
  });

  it("says how its spoken turns have gone, from the owner's log, and the board's clock and power", async () => {
    const data = directories.create();
    const folder = join(data, "device");
    makePrivateDirectory(folder);
    const turns = [400, 800, 1_200].map((firstSpeechMs, index) => ({
      at: `2026-12-03T08:00:0${String(index)}.000Z`,
      firstSpeechMs,
      doneMs: firstSpeechMs * 3,
      end: "task.completed",
    }));
    // The owner's log is in its state folder, under the data directory.
    mkdirSync(join(data, "device-state"), { mode: 0o700 });
    // A fast intent, answered with no model (SER8 DEV-10): counted apart, its quick answer kept out of the turns' end.
    const intent = { at: "2026-12-03T08:00:03.000Z", doneMs: 30, end: "task.completed", intent: true };
    writeFileSync(join(data, "device-state", "stages.jsonl"), `${[...turns, intent].map((turn) => JSON.stringify(turn)).join("\n")}\n`);
    const host = hostWith({
      board: async () => ({ clockSynced: false, power: { now: ["under-voltage"], sinceBoot: ["under-voltage", "throttled"] } }),
    });
    const io = capture();
    expect(await deviceCliCommand(optionsOf(["status", "--device-dir", folder], data), io.io, host)).toBe(EXIT.ok);
    expect(io.out()).toContain("spoken turns (the last 4): 3 answered by the model, 1 fast intent");
    expect(io.out()).toContain("a fast intent's answer: p50 30 ms, p95 30 ms");
    expect(io.out()).toContain("to the first word said: p50 800 ms, p95 1200 ms");
    expect(io.out()).toContain("to the end: p50 2400 ms, p95 3600 ms");
    expect(io.out()).toContain("clock: not synchronised");
    expect(io.out()).toContain("power: now under-voltage; since boot under-voltage, throttled");
    const json = capture();
    expect(await deviceCliCommand(optionsOf(["status", "--device-dir", folder, "--format", "json"], data), json.io, host)).toBe(EXIT.ok);
    expect(JSON.parse(json.out())).toMatchObject({
      stages: {
        turns: 4,
        intents: 1,
        intentDone: { p50: 30, p95: 30 },
        firstSpeech: { p50: 800, p95: 1_200 },
        done: { p50: 2_400, p95: 3_600 },
      },
      board: { clockSynced: false, power: { now: ["under-voltage"] } },
    });
  });

  it("hears the microphone in memory and says how loud, and plays a tone, with ALSA on Linux only", async () => {
    const host = hostWith();
    const heard = capture();
    expect(await deviceCliCommand(optionsOf(["test-mic", "--seconds", "1", "--alsa-device", "plughw:1,0"], "/x"), heard.io, host)).toBe(
      EXIT.ok,
    );
    expect(heard.out()).toContain("the microphone works");
    // To stdout ("-"), never a file.
    expect(host.calls[0]).toMatchObject({ command: "arecord", args: expect.arrayContaining(["-D", "plughw:1,0", "-d", "1", "-"]) });

    const silent = hostWith({ audio: async () => ({ code: 0, stdout: wavOf(new Int16Array(16_000)), stderr: "" }) });
    const quiet = capture();
    expect(await deviceCliCommand(optionsOf(["test-mic"], "/x"), quiet.io, silent)).toBe(EXIT.unavailable);
    expect(quiet.out()).toContain("nothing was heard");

    const played = capture();
    expect(await deviceCliCommand(optionsOf(["test-speaker"], "/x"), played.io, host)).toBe(EXIT.ok);
    const tone = host.calls.at(-1)?.input;
    expect(host.calls.at(-1)?.command).toBe("aplay");
    expect(tone === undefined ? undefined : levelOf(samplesOf(tone) ?? new Int16Array()).peakDbfs).toBeLessThan(-9);

    const mac = capture();
    expect(await deviceCliCommand(optionsOf(["test-speaker"], "/x"), mac.io, hostWith({ platform: "darwin" }))).toBe(EXIT.unavailable);
    expect(mac.err()).toContain("ALSA");

    const missing = capture();
    const noTools = hostWith({
      audio: async () => {
        throw Object.assign(new Error("spawn arecord ENOENT"), { code: "ENOENT" });
      },
    });
    expect(await deviceCliCommand(optionsOf(["test-mic"], "/x"), missing.io, noTools)).toBe(EXIT.unavailable);
    expect(missing.err()).toContain("apt install alsa-utils");
  });
});

describe("tavi device status's motion controller line", () => {
  it("says whether it is attached, its version, and on version 3 its round trip and deadman", () => {
    expect(motionLine({ attached: true, version: 3, roundTripMs: 2, deadmanMs: 300, lostFrames: 0 })).toBe(
      "motion controller: attached, protocol version 3, a beat answered in 2 ms, stops on its own after 300 ms of silence",
    );
    expect(motionLine({ attached: true, version: 2, lostFrames: 4 })).toBe(
      "motion controller: attached, protocol version 2; 4 of its frames lost",
    );
    expect(motionLine({ attached: false, lostFrames: 0 })).toBe("motion controller: not attached");
  });

  it("lists what the controller reported of being touched (SER8 DEV-10)", () => {
    const events = [
      { event: "tap" as const, count: 2, last: "2026-12-18T10:00:00.000Z" },
      { event: "pickup" as const, count: 1, last: "2026-12-18T10:00:09.000Z" },
    ];
    expect(motionLine({ attached: true, version: 3, lostFrames: 0, events })).toBe(
      "motion controller: attached, protocol version 3\n  reported: tap 2× (last 2026-12-18T10:00:00.000Z), pickup 1× (last 2026-12-18T10:00:09.000Z)",
    );
  });
});

describe("tavi device status's sensor lines", () => {
  it("say each source's counts and the quiet hours, and warn when the clock is not synchronised", () => {
    const counts = { received: 4, started: 1, debounced: 1, rateLimited: 0, quiet: 1, notWanted: 0, flooded: 0, unknown: 1 };
    const lines = sensorLines(
      {
        quietHours: { start: "22:00", end: "08:00" },
        capabilities: ["presence.entered"],
        sources: [{ source: "device:cam0", ...counts, lastSeen: "2026-12-03T10:00:00.000Z" }],
      },
      false,
    );
    expect(lines).toEqual([
      "sensors: quiet 22:00-08:00 (the clock is not synchronised, so these hours may be off)",
      "  the sidecar reports: presence.entered",
      "  device:cam0: 4 received, 1 started; held back: 1 too soon, 0 too often, 1 quiet hours, 0 not wanted, 0 flooded, 1 unknown; last 2026-12-03T10:00:00.000Z",
    ]);
    expect(sensorLines({ sources: [] }, true)).toEqual(["sensors: no quiet hours", "  nothing received yet"]);
    expect(sensorLines({ sources: [], muted: true }, true)).toEqual([
      "sensors: no quiet hours",
      "  muted: the owner hears nothing until the sidecar reports mute.off (the switch, or tavi device simulate sensor:mute.off)",
      "  nothing received yet",
    ]);
  });

  it("checks a controller's firmware, printing what it measured, and fails one that does not conform", async () => {
    const data = directories.create();
    const simulated = await startSimulatedController({ socketPath: socketEndpoint(data, "c.sock") });
    try {
      // What it measured is printed; whether it conforms at native USB's bounds is the unit tests', on a loaded machine.
      const io = capture();
      const code = await deviceCliCommand(optionsOf(["check-controller", simulated.socketPath], data), io.io, hostWith());
      expect(io.out()).toMatch(/ {2}(ok {2}|FAIL) deadman: stopped [\d.]+ ms after the owner fell silent/);
      expect(code).toBe(io.out().includes("It conforms.") ? EXIT.ok : EXIT.unavailable);
      expect(io.err()).toContain("timing a stop");
      const json = capture();
      await deviceCliCommand(optionsOf(["check-controller", simulated.socketPath, "--format", "json"], data), json.io, hostWith());
      expect(JSON.parse(json.out())).toMatchObject({ controller: { version: 3 }, checks: expect.any(Array) });
    } finally {
      await simulated.close();
    }
    // A path that is not there is refused in a line, not a crash.
    const missing = capture();
    expect(await deviceCliCommand(optionsOf(["check-controller", join(data, "nothing")], data), missing.io, hostWith())).toBe(
      EXIT.unavailable,
    );
    expect(missing.err()).toContain("cannot be opened");
    const nothing = capture();
    const slow = await startSimulatedController({ socketPath: socketEndpoint(data, "slow.sock"), bootMs: 60_000 });
    try {
      expect(await deviceCliCommand(optionsOf(["check-controller", slow.socketPath], data), nothing.io, hostWith())).toBe(EXIT.unavailable);
      expect(nothing.out()).toContain("FAIL handshake: no hello answered within 3000 ms");
    } finally {
      await slow.close();
    }
  }, 30_000);

  it("checks a screen, failing a board that names none, and refuses a path it cannot open", async () => {
    const data = directories.create();
    // A head with no screen: its hello names none, so the check ends at the handshake.
    const head = await startSimulatedController({ socketPath: socketEndpoint(data, "head.sock") });
    try {
      const io = capture();
      expect(await deviceCliCommand(optionsOf(["check-display", head.socketPath], data), io.io, hostWith())).toBe(EXIT.unavailable);
      expect(io.out()).toContain("FAIL handshake: version 3, naming no screen");
      expect(io.out()).toContain("It does not conform");
      expect(io.err()).toBe("saying hello\n");
      const json = capture();
      await deviceCliCommand(optionsOf(["check-display", head.socketPath, "--format", "json"], data), json.io, hostWith());
      expect(JSON.parse(json.out())).toMatchObject({ ok: false, checks: [{ name: "handshake", result: "fail" }] });
    } finally {
      await head.close();
    }
    const missing = capture();
    expect(await deviceCliCommand(optionsOf(["check-display", join(data, "nothing")], data), missing.io, hostWith())).toBe(
      EXIT.unavailable,
    );
    expect(missing.err()).toContain("cannot be opened");
  }, 30_000);
});

describe("tavi device simulate-qos", () => {
  it("takes a level or board, and nothing else", () => {
    expect(parseArgs(["device", "simulate-qos", "minimal"]).device).toMatchObject({ action: "simulate-qos", qosLevel: "minimal" });
    expect(parseArgs(["device", "simulate-qos", "board", "--format", "json"]).device).toMatchObject({ qosLevel: "board", format: "json" });
    expect(() => parseArgs(["device", "simulate-qos"])).toThrow("needs a level");
    expect(() => parseArgs(["device", "simulate-qos", "high"])).toThrow("takes one of normal, conserve, minimal, board");
    expect(() => parseArgs(["device", "simulate-qos", "normal", "minimal"])).toThrow("takes one of");
  });
});

describe("tavi device simulate-clock", () => {
  it("takes one of --set with its offset and --advance", () => {
    expect(parseArgs(["device", "simulate-clock", "--set", "2026-03-02T02:10:00+02:00"]).device).toMatchObject({
      action: "simulate-clock",
      clockSet: "2026-03-02T02:10:00+02:00",
    });
    expect(parseArgs(["device", "simulate-clock", "--advance", "600000", "--format", "json"]).device).toMatchObject({
      clockAdvanceMs: 600_000,
      format: "json",
    });
    expect(() => parseArgs(["device", "simulate-clock"])).toThrow("one of --set <time>, --advance <ms> and --reset");
    expect(parseArgs(["device", "simulate-clock", "--reset"]).device).toMatchObject({ clockReset: true });
    expect(() => parseArgs(["device", "simulate-clock", "--reset", "--advance", "1"])).toThrow("one of");
    expect(() => parseArgs(["device", "simulate-clock", "--set", "2026-03-02T02:10:00Z", "--advance", "1"])).toThrow("one of");
    expect(() => parseArgs(["device", "simulate-clock", "--set", "2026-03-02T02:10:00"])).toThrow("with its offset");
    expect(() => parseArgs(["device", "simulate-clock", "--advance", "-5"])).toThrow("--advance must be");
  });
});

describe("connecting to the device endpoint", () => {
  it("refuses an owner whose versions leave this tavi's out, before it dials", async () => {
    const folder = directories.create();
    const discovery = { sessionId: "s", endpoint: join(folder, "device.sock"), pid: 1, startedAt: "2026-12-06T08:00:00.000Z" };
    writeFileSync(join(folder, DEVICE_TOKEN_FILE), "A".repeat(44));
    const newer = DEVICE_PROTOCOL_VERSION + 1;
    writeFileSync(
      join(folder, DEVICE_DISCOVERY_FILE),
      JSON.stringify({ ...discovery, protocolVersion: newer + 1, minProtocolVersion: newer }),
    );
    await expect(connectToDevice(folder)).rejects.toThrow(
      `the owner's device endpoint takes protocol ${String(newer)} to ${String(newer + 1)}; this tavi speaks ${String(DEVICE_PROTOCOL_MIN_VERSION)} to ${String(DEVICE_PROTOCOL_VERSION)}`,
    );
    // An owner from before the range takes its one version only.
    writeFileSync(join(folder, DEVICE_DISCOVERY_FILE), JSON.stringify({ ...discovery, protocolVersion: newer }));
    await expect(connectToDevice(folder)).rejects.toThrow(`takes protocol ${String(newer)}; this tavi speaks`);
  });
});

describe("tavi device away", () => {
  it("takes after how many days its person is told, or never, and whether what it said is kept", () => {
    const away = (...argv: string[]) => parseArgs(["device", "away", ...argv]).device;
    expect(away("car")).toEqual({ action: "away", deviceId: "car" });
    expect(away("car", "30")).toEqual({ action: "away", deviceId: "car", missedAfterDays: 30 });
    expect(away("car", "never", "--keep", "off")).toEqual({ action: "away", deviceId: "car", missedAfterDays: null, keepsSaid: false });
    for (const days of ["0", "366", "a week"]) expect(() => away("car", days)).toThrow(/takes 1 to 365 days, or never/);
    expect(() => away("car", "--keep", "maybe")).toThrow(/--keep takes on or off/);
    expect(() => away()).toThrow(/needs the device's id/);
    expect(parseArgs(["device", "approve", "car", "--keep", "off"]).device).toMatchObject({ keepsSaid: false });
    expect(parseArgs(["device", "accept", "0a0a", "--keep", "on"]).device).toMatchObject({ keepsSaid: true });
  });
});

describe("the command line of a unit that waits", () => {
  it("names it by enough of its id, and says where it goes one way", () => {
    expect(() => parseArgs(["device", "accept", "0a0"])).toThrow(/at least the first four characters/);
    expect(() => parseArgs(["device", "decline"])).toThrow(/device decline needs/);
    expect(() => parseArgs(["device", "accept", "0a0a", "--into", "hall", "--name", "Hall"])).toThrow(/--name is for a device of its own/);
    expect(() => parseArgs(["device", "accept", "0a0a", "--replace", "ear"])).toThrow(/say which with --into/);
    expect(parseArgs(["device", "accept", "0a0a", "--into", "hall", "--replace", "ear", "--marked"]).device).toMatchObject({
      unit: "0a0a",
      into: "hall",
      replaces: "ear",
      marked: true,
    });
  });
});
