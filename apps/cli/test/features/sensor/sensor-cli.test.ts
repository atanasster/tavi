import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { HOME_ROOMS_MAX, type Home } from "@tavi/contracts";
import { readSensorSetting, saveSensorSetting } from "../../../src/features/sensor/setting.js";
import { withDevices } from "../../support/named-devices.js";
import { capture, delay, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT } from "../../../src/cli/exit.js";
import { parseArgs } from "../../../src/cli/parse.js";
import { DEVICE_DECISIONS_FILE, type SensorDecisionLine } from "../../../src/features/device/decisions.js";
import { writeSimulatedClock } from "../../../src/features/device/device-time.js";
import { deviceStateDirectoryOf } from "../../../src/features/device/state.js";
import { DEVICE_LEARNED_FILE, learnedWeights, readLearned, relearn } from "../../../src/features/device/learned.js";
import { sensorCliCommand } from "../../../src/features/sensor/client.js";

const directories = temporaryDirectories({ prefix: "tavi-sensor-" });
afterEach(() => directories.cleanup());

/** A greeting at `local`, `minute` minutes into the day, and, when `stopped`, the person stopping it three seconds on. */
function greeting(local: string, minute: number, stopped: boolean): SensorDecisionLine[] {
  const at = Date.UTC(2026, 11, 3, 0, minute);
  const line: SensorDecisionLine = {
    at: new Date(at).toISOString(),
    local,
    kind: "presence.entered",
    source: "device:cam0",
    mode: "shadow",
    p: 0.88,
    action: "react",
    outcome: "started",
    features: {},
  };
  return stopped ? [line, { ...line, at: new Date(at + 3_000).toISOString(), outcome: "dismissed" }] : [line];
}

/**
 * A data directory whose owner's state folder logged mornings that were mostly stopped, one a day over the ten days
 * before 2026-12-03: the gate scores a lesson on days it was not learned from.
 */
function loggedMornings(): { readonly dataDirectory: string; readonly folder: string } {
  const dataDirectory = directories.create();
  const folder = deviceStateDirectoryOf({ dataDirectory });
  mkdirSync(folder, { recursive: true });
  const lines = Array.from({ length: 10 }, (_, index) => greeting("07:30", (index - 10) * 1_440, index > 0)).flat();
  writeFileSync(join(folder, DEVICE_DECISIONS_FILE), `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
  return { dataDirectory, folder };
}

describe("tavi sensor review", () => {
  it("parses review with one of --accept or --reset", () => {
    expect(parseArgs(["sensor", "review", "--accept", "2"])).toEqual({ command: "sensor", sensor: { action: "review", accept: 2 } });
    expect(parseArgs(["sensor", "review", "--reset", "all", "--format", "json"])).toMatchObject({
      command: "sensor",
      sensor: { action: "review", reset: "all", format: "json" },
    });
    expect(() => parseArgs(["sensor", "review", "--accept", "1", "--reset", "1"])).toThrow(/one at a time/);
    expect(() => parseArgs(["sensor", "review", "--accept", "0"])).toThrow(/number or all/);
    expect(() => parseArgs(["sensor", "learn"])).toThrow(/Unknown sensor action/);
    expect(parseArgs(["sensor", "report", "os.focus", "on"])).toEqual({
      command: "sensor",
      sensor: { action: "report", kind: "os.focus", on: true },
    });
    expect(parseArgs(["sensor", "report", "os.mic", "off"])).toMatchObject({ sensor: { kind: "os.mic", on: false } });
    expect(() => parseArgs(["sensor", "report", "os.idle", "on"])).toThrow(/takes one of os.focus, os.mic, os.meeting/);
    expect(() => parseArgs(["sensor", "report", "os.focus", "maybe"])).toThrow(/on or off/);
    expect(() => parseArgs(["sensor", "report", "os.focus"])).toThrow(/needs a kind and on or off/);
    expect(() => parseArgs(["sensor", "report", "os.focus", "on", "--accept", "1"])).toThrow(/does not accept --accept/);
  });

  it("says when nothing is learned yet", async () => {
    const io = capture();
    expect(await sensorCliCommand({ action: "review", dataDirectory: directories.create() }, io.io)).toBe(EXIT.ok);
    expect(io.out()).toContain("Nothing learned yet. While sensor.learn is on (tavi config get sensor.learn says if it is)");
  });

  it("learns from the log, lists it in words, and accepts and resets it", async () => {
    const { dataDirectory, folder } = loggedMornings();
    const learned = await relearn(folder, new Date("2026-12-03T12:00:00.000Z"));
    expect(learned.promoted).toBe(true);
    expect(learned.candidate.falseInterrupts).toBeLessThanOrEqual(learned.current.falseInterrupts);
    if (process.platform !== "win32") expect(statSync(join(folder, DEVICE_LEARNED_FILE)).mode & 0o777).toBe(0o600);

    const listed = capture();
    expect(await sensorCliCommand({ action: "review", dataDirectory }, listed.io)).toBe(EXIT.ok);
    expect(listed.out()).toContain("1. Greets you less often before 09:00 (from 10 times, 10% let stand)");

    expect(await sensorCliCommand({ action: "review", dataDirectory, accept: 1 }, capture().io)).toBe(EXIT.ok);
    expect((await readLearned(folder)).accepted).toEqual(["presence.entered@early"]);
    // An accepted lesson is kept as it is when the owner learns again.
    const kept = (await readLearned(folder)).shifts;
    await relearn(folder, new Date("2026-12-03T13:00:00.000Z"));
    expect((await readLearned(folder)).shifts).toEqual(kept);

    const reset = capture();
    expect(
      await sensorCliCommand(
        { action: "review", dataDirectory, reset: "all", format: "json" },
        reset.io,
        () => new Date("2026-12-04T00:00:00.000Z"),
      ),
    ).toBe(EXIT.ok);
    expect(JSON.parse(reset.out())).toMatchObject({ statements: [] });
    expect(await readLearned(folder)).toMatchObject({
      shifts: [],
      accepted: [],
      resets: { "presence.entered@early": "2026-12-04T00:00:00.000Z" },
    });
    // Reset: what happened before is not learned again.
    await relearn(folder, new Date("2026-12-04T01:00:00.000Z"));
    expect((await readLearned(folder)).shifts).toEqual([]);

    const missing = capture();
    expect(await sensorCliCommand({ action: "review", dataDirectory, accept: 3 }, missing.io)).toBe(EXIT.usage);
    expect(missing.err()).toContain("there is no statement 3");
  });

  it("stamps a reset in the device's stepped time when its owner's clock was stepped", async () => {
    const { dataDirectory, folder } = loggedMornings();
    await relearn(folder, new Date("2026-12-03T12:00:00.000Z"));
    // The owner's clock was set a month on (`device simulate-clock`): a reset made now hides the decisions of that month.
    const stepped = Date.parse("2027-01-15T09:00:00.000Z") - Date.now();
    // Kept with the owner's state, not in the device folder (SER8 DEV-9).
    writeSimulatedClock(folder, stepped);
    expect(await sensorCliCommand({ action: "review", dataDirectory, reset: "all" }, capture().io)).toBe(EXIT.ok);
    const stamped = Date.parse((await readLearned(folder)).resets["presence.entered@early"] ?? "");
    expect(Math.abs(stamped - Date.parse("2027-01-15T09:00:00.000Z"))).toBeLessThan(60_000);
  });

  it("relearns on demand with no owner: scores both, adopts only when it may, and refuses an adopted alarm shift", async () => {
    const { dataDirectory, folder } = loggedMornings();
    const run = async (extra: Record<string, unknown>) => {
      const out = capture();
      const code = await sensorCliCommand({ action: "review", dataDirectory, relearn: true, format: "json", ...extra }, out.io);
      return { code, out };
    };
    // A dry run scores and writes nothing.
    const dry = await run({ dryRun: true });
    expect(dry.code).toBe(EXIT.ok);
    const scored = JSON.parse(dry.out.out()) as { promoted: boolean; promotes: boolean; current: unknown; candidate: unknown };
    expect(scored).toMatchObject({ promoted: false, promotes: true, shifts: [{ kind: "presence.entered", period: "early" }] });
    expect(scored.current).toMatchObject({ falseInterrupts: 9 });
    expect(scored.candidate).toMatchObject({ falseInterrupts: 0 });
    expect(existsSync(join(folder, DEVICE_LEARNED_FILE))).toBe(false);
    // Then it adopts.
    const real = await run({});
    expect(JSON.parse(real.out.out())).toMatchObject({ promoted: true, promotes: true });
    expect((await readLearned(folder)).shifts).toHaveLength(1);
    // A shift from outside need only score no worse: one that greets every morning is worse, and kept out.
    const eager = join(directories.create(), "eager.json");
    writeFileSync(eager, JSON.stringify([{ kind: "presence.entered", period: "early", shift: 3, samples: 10, acceptRate: 1 }]));
    const kept = await run({ adopt: eager });
    expect(JSON.parse(kept.out.out())).toMatchObject({ promoted: false, promotes: false });
    // The same lesson brought from outside scores as well as the one in use, and is taken though it buys nothing.
    const same = join(directories.create(), "same.json");
    writeFileSync(same, JSON.stringify((await readLearned(folder)).shifts));
    expect(JSON.parse((await run({ adopt: same })).out.out())).toMatchObject({ promoted: true, promotes: true });
    // A shift for an alarm is refused before anything is scored.
    const alarm = join(directories.create(), "alarm.json");
    writeFileSync(alarm, JSON.stringify({ shifts: [{ kind: "safety.smoke", period: "early", shift: -1, samples: 10, acceptRate: 0 }] }));
    const refused = await run({ adopt: alarm });
    expect(refused.code).toBe(EXIT.usage);
    expect(refused.out.err()).toContain("safety.smoke@early moves a safety kind");
  });

  it("adopts brought shifts on a device that has decided nothing yet, making its state folder", async () => {
    const dataDirectory = directories.create();
    const folder = deviceStateDirectoryOf({ dataDirectory });
    const brought = join(directories.create(), "brought.json");
    writeFileSync(brought, JSON.stringify([{ kind: "presence.entered", period: "early", shift: -2, samples: 10, acceptRate: 0.1 }]));
    const out = capture();
    const code = await sensorCliCommand({ action: "review", dataDirectory, relearn: true, format: "json", adopt: brought }, out.io);
    expect(code).toBe(EXIT.ok);
    expect(JSON.parse(out.out())).toMatchObject({ promoted: true, promotes: true });
    expect((await readLearned(folder)).shifts).toHaveLength(1);
  });

  it("parses --relearn with --dry-run or --adopt, apart from --accept and --reset", () => {
    expect(parseArgs(["sensor", "review", "--relearn", "--dry-run", "--format", "json"])).toMatchObject({
      sensor: { action: "review", relearn: true, dryRun: true, format: "json" },
    });
    expect(parseArgs(["sensor", "review", "--relearn", "--adopt", "x.json"])).toMatchObject({ sensor: { adopt: "x.json" } });
    expect(() => parseArgs(["sensor", "review", "--dry-run"])).toThrow(/go with --relearn/);
    expect(() => parseArgs(["sensor", "review", "--relearn", "--reset", "all"])).toThrow(/apart from --accept and --reset/);
  });

  it("gives the owner the prior moved by what it learned, and reads the file again once it changes", async () => {
    const { folder } = loggedMornings();
    let monotonic = 0;
    const weights = learnedWeights(folder, { now: () => new Date("2026-12-03T12:00:00.000Z"), monotonicMs: () => monotonic });
    const { PRIOR_WEIGHTS } = await import("@tavi/sensors");
    const prior = PRIOR_WEIGHTS.bias["presence.entered"] ?? 0;
    // The first call starts learning in the background; a later one reads what it wrote.
    await weights(7);
    for (let tries = 0; tries < 50 && (await readLearned(folder)).shifts.length === 0; tries += 1) await delay(10);
    monotonic += 1_000;
    expect((await weights(7)).bias["presence.entered"]).toBeLessThan(prior);
    expect((await weights(12)).bias["presence.entered"]).toBe(prior);
    writeFileSync(join(folder, DEVICE_LEARNED_FILE), JSON.stringify({ version: 1, shifts: [], accepted: [], resets: {} }));
    expect((await weights(7)).bias["presence.entered"]).toBe(prior);
    expect(readFileSync(join(folder, DEVICE_LEARNED_FILE), "utf8")).not.toContain("cam0");
  });

  it("learns nothing more when frozen, and still applies what it learned", async () => {
    const { folder } = loggedMornings();
    await relearn(folder, new Date("2026-12-03T12:00:00.000Z"));
    const learned = readFileSync(join(folder, DEVICE_LEARNED_FILE), "utf8");
    writeFileSync(join(folder, DEVICE_LEARNED_FILE), JSON.stringify({ ...JSON.parse(learned), shifts: [] }));
    const weights = learnedWeights(folder, { now: () => new Date("2026-12-03T12:00:00.000Z"), monotonicMs: () => 0 });
    const { PRIOR_WEIGHTS } = await import("@tavi/sensors");
    const prior = PRIOR_WEIGHTS.bias["presence.entered"] ?? 0;
    // The log still teaches the morning lesson; frozen, nothing learns it again.
    expect((await weights(7, { relearn: false })).bias["presence.entered"]).toBe(prior);
    await delay(50);
    expect((await readLearned(folder)).shifts).toEqual([]);
    writeFileSync(join(folder, DEVICE_LEARNED_FILE), learned);
    expect((await weights(7, { relearn: false })).bias["presence.entered"]).toBeLessThan(prior);
  });

  it("reads a learned file cut short as nothing learned, says so once, and learns over it", async () => {
    const { dataDirectory, folder } = loggedMornings();
    writeFileSync(join(folder, DEVICE_LEARNED_FILE), '{"version":1,"shi');
    const said: string[] = [];
    const weights = learnedWeights(folder, {
      now: () => new Date("2026-12-03T12:00:00.000Z"),
      monotonicMs: () => 0,
      onDiagnostic: (message) => said.push(message),
    });
    const { PRIOR_WEIGHTS } = await import("@tavi/sensors");
    expect((await weights(7, { relearn: false })).bias["presence.entered"]).toBe(PRIOR_WEIGHTS.bias["presence.entered"]);
    writeFileSync(join(folder, DEVICE_LEARNED_FILE), "[]");
    await weights(7, { relearn: false });
    const unparsable = "the device's learned sensor weights are not a learned file: read as none, until it learns again";
    expect(said).toEqual([unparsable]);
    // Read well again, then cut short once more: said again.
    writeFileSync(join(folder, DEVICE_LEARNED_FILE), JSON.stringify({ version: 1, shifts: [], accepted: [], resets: {} }));
    await weights(7, { relearn: false });
    writeFileSync(join(folder, DEVICE_LEARNED_FILE), "{");
    await weights(7, { relearn: false });
    expect(said).toEqual([unparsable, unparsable]);

    const review = capture();
    expect(await sensorCliCommand({ action: "review", dataDirectory }, review.io)).toBe(EXIT.ok);
    expect(review.err()).toContain("sensor review: learned.json is not JSON");
    expect(review.out()).toContain("Nothing learned yet.");
    // `--relearn` says so too, once, and the lesson it adopts replaces the file, whole.
    const relearned = capture();
    expect(await sensorCliCommand({ action: "review", dataDirectory, relearn: true }, relearned.io)).toBe(EXIT.ok);
    expect(relearned.err().match(/learned\.json is not JSON/gu)).toHaveLength(1);
    expect((await readLearned(folder)).shifts).toHaveLength(1);
    expect(readdirSync(folder).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});

describe("tavi sensor source", () => {
  it("parses add, list and remove", () => {
    expect(
      parseArgs([
        "sensor",
        "source",
        "add",
        "home-assistant",
        "--url",
        "http://homeassistant.local:8123",
        "--entity",
        "binary_sensor.front_door",
        "--entity",
        "sensor.office_temperature",
      ]),
    ).toMatchObject({
      command: "sensor",
      sensor: {
        action: "source",
        sourceVerb: "add",
        adapter: "home-assistant",
        url: "http://homeassistant.local:8123",
        entities: ["binary_sensor.front_door", "sensor.office_temperature"],
        tokenRef: "homeassistant.token",
      },
    });
    expect(parseArgs(["sensor", "source", "list"])).toMatchObject({ sensor: { action: "source", sourceVerb: "list" } });
    expect(parseArgs(["sensor", "source", "remove", "home-assistant"])).toMatchObject({
      sensor: { sourceVerb: "remove", adapter: "home-assistant" },
    });
    expect(() => parseArgs(["sensor", "source", "add", "home-assistant", "--url", "http://ha:8123"])).toThrow(/at least one --entity/);
    expect(() => parseArgs(["sensor", "source", "add", "zigbee", "--url", "http://ha:8123", "--entity", "a.b"])).toThrow(
      /takes home-assistant/,
    );
    expect(() => parseArgs(["sensor", "source", "remove"])).toThrow(/needs the home system/);
    expect(() => parseArgs(["sensor", "source", "list", "--url", "x"])).toThrow(/does not accept --url/);
    expect(() => parseArgs(["sensor", "source", "watch"])).toThrow(/takes add, list, remove/);
    expect(
      parseArgs([
        "sensor",
        "source",
        "add",
        "mqtt",
        "--url",
        "mqtt://192.168.1.20:1883",
        "--entity",
        "binary_sensor.hall_motion_occupancy",
        "--username",
        "tavi",
        "--password-ref",
        "mqtt.password",
      ]),
    ).toMatchObject({
      sensor: {
        adapter: "mqtt",
        url: "mqtt://192.168.1.20:1883",
        username: "tavi",
        passwordRef: "mqtt.password",
        entities: ["binary_sensor.hall_motion_occupancy"],
      },
    });
    expect(() =>
      parseArgs(["sensor", "source", "add", "home-assistant", "--url", "http://ha:8123", "--entity", "a.b", "--username", "me"]),
    ).toThrow(/--username is for sensor source add mqtt/);
    expect(() => parseArgs(["sensor", "source", "add", "mqtt", "--url", "mqtt://b", "--entity", "a.b", "--token-ref", "x"])).toThrow(
      /takes --password-ref/,
    );
    expect(() =>
      parseArgs(["sensor", "source", "add", "matter", "--url", "ws://127.0.0.1:5580/ws", "--entity", "4/1", "--token-ref", "x"]),
    ).toThrow(/a Matter server takes no credential/);
  });

  it("adds, lists and removes Home Assistant with no owner running, and refuses an address or entity it cannot read", async () => {
    const dataDirectory = directories.create();
    const run = async (options: Record<string, unknown>) => {
      const io = capture();
      const code = await sensorCliCommand({ action: "source", dataDirectory, ...options } as never, io.io);
      return { code, out: io.out(), err: io.err() };
    };
    expect((await run({ sourceVerb: "list" })).out).toContain("No home system is read");
    const added = await run({
      sourceVerb: "add",
      adapter: "home-assistant",
      url: "http://homeassistant.local:8123/",
      entities: ["binary_sensor.front_door", "binary_sensor.front_door", "sensor.office_temperature"],
      tokenRef: "homeassistant.token",
    });
    expect(added, added.err).toMatchObject({ code: EXIT.ok });
    expect(added.out).toBe(
      "Reading 2 entities from home-assistant at http://homeassistant.local:8123.\nStore its long-lived access token: tavi credentials set homeassistant.token --file <path>\n",
    );
    expect((await run({ sourceVerb: "list" })).out).toBe(
      "home-assistant http://homeassistant.local:8123 (token: homeassistant.token)\n  binary_sensor.front_door\n  sensor.office_temperature\n",
    );
    const badUrl = await run({ sourceVerb: "add", adapter: "home-assistant", url: "http://me:secret@ha:8123", entities: ["a.b"] });
    expect(badUrl).toMatchObject({ code: EXIT.usage });
    expect(badUrl.err).toContain("a user name or password in the address");
    const badEntity = await run({ sourceVerb: "add", adapter: "home-assistant", url: "http://ha:8123", entities: ["Front Door"] });
    expect(badEntity).toMatchObject({ code: EXIT.usage });
    expect(badEntity.err).toContain("is not an entity id");
    const mqtt = await run({
      sourceVerb: "add",
      adapter: "mqtt",
      url: "mqtt://192.168.1.20:1883",
      entities: ["binary_sensor.hall_motion_occupancy"],
      username: "tavi",
      passwordRef: "mqtt.password",
    });
    expect(mqtt.out).toBe(
      "Reading 1 entities from mqtt at mqtt://192.168.1.20:1883.\nStore its password: tavi credentials set mqtt.password --file <path>\n",
    );
    expect((await run({ sourceVerb: "list" })).out).toContain(
      "mqtt mqtt://192.168.1.20:1883 (user tavi, password: mqtt.password)\n  binary_sensor.hall_motion_occupancy\n",
    );
    const badBroker = await run({ sourceVerb: "add", adapter: "mqtt", url: "http://192.168.1.20", entities: ["a.b"] });
    expect(badBroker.err).toContain("is not an MQTT broker's address: not mqtt or mqtts");
    const badPrefix = await run({ sourceVerb: "add", adapter: "mqtt", url: "mqtt://b", entities: ["a.b"], discoveryPrefix: "home/#" });
    expect(badPrefix.err).toContain("is not a discovery prefix");
    expect((await run({ sourceVerb: "remove", adapter: "mqtt" })).out).toBe("Stopped reading mqtt.\n");
    expect((await run({ sourceVerb: "remove", adapter: "home-assistant" })).out).toBe("Stopped reading home-assistant.\n");
    expect((await run({ sourceVerb: "list" })).out).toContain("No home system is read");
  });

  it("adds, lists and removes a Matter server's endpoints, and refuses an address or endpoint it cannot read", async () => {
    const dataDirectory = directories.create();
    const run = async (options: Record<string, unknown>) => {
      const io = capture();
      const code = await sensorCliCommand({ action: "source", dataDirectory, ...options } as never, io.io);
      return { code, out: io.out(), err: io.err() };
    };
    const matter = await run({ sourceVerb: "add", adapter: "matter", url: "ws://127.0.0.1:5580/ws", entities: ["4/1", "7/2"] });
    expect(matter.out).toBe("Reading 2 endpoints from matter at ws://127.0.0.1:5580/ws.\n");
    expect((await run({ sourceVerb: "list" })).out).toContain("matter ws://127.0.0.1:5580/ws\n  4/1\n  7/2\n");
    const badServer = await run({ sourceVerb: "add", adapter: "matter", url: "http://127.0.0.1:5580", entities: ["4/1"] });
    expect(badServer.err).toContain("is not a Matter server's WebSocket: not ws or wss");
    const badEndpoint = await run({ sourceVerb: "add", adapter: "matter", url: "ws://127.0.0.1:5580/ws", entities: ["sensor.x"] });
    expect(badEndpoint.err).toContain('"sensor.x" is not a Matter endpoint, <node id>/<endpoint>, such as 4/1');
    expect((await run({ sourceVerb: "remove", adapter: "matter" })).out).toBe("Stopped reading matter.\n");
  });
});

describe("tavi sensor place, unplace, room, home, history and comfortable", () => {
  it("parses them, and refuses what is not one", () => {
    const parsed = (...argv: string[]) => parseArgs(["sensor", ...argv]);
    expect(
      parsed("place", "binary_sensor.sink", "--is", "water", "--name", "Sink", "--room", "Kitchen", "--battery", "sensor.sink"),
    ).toMatchObject({
      sensor: { action: "place", sensor: "binary_sensor.sink", is: "water", name: "Sink", room: "Kitchen", battery: "sensor.sink" },
    });
    expect(parsed("room", "Kitchen", "--picture", "pot", "--rename", "Pantry", "--at", "1")).toMatchObject({
      sensor: { action: "room", room: "Kitchen", picture: "pot", rename: "Pantry", at: 1 },
    });
    expect(() => parsed("place", "binary_sensor.sink", "--is", "gas")).toThrow(/--is/);
    expect(() => parsed("place")).toThrow();
    expect(() => parsed("room", "Kitchen", "--at", "0")).toThrow(/--at must be a place in the list/);
    expect(() => parsed("home", "now")).toThrow();
  });

  it("give the home's sensors their places, in rooms that stand by themselves", async () => {
    const dataDirectory = directories.create();
    const run = async (options: Record<string, unknown>) => {
      const io = capture();
      const code = await sensorCliCommand({ dataDirectory, ...options } as never, io.io);
      return { code, out: io.out(), err: io.err() };
    };
    expect((await run({ action: "home" })).out).toContain("Nothing has a place yet");
    const early = await run({ action: "place", sensor: "sensor.kitchen", is: "temperature", room: "Kitchen" });
    expect(early, early.err).toMatchObject({ code: EXIT.ok });
    expect(early.out).toBe(
      "Kitchen\n  temperature: ha:sensor.kitchen\nNo home system is read yet: add one with tavi sensor source add.\nA device shows it once you turn its kind on: tavi device shows <id> --kinds <kinds>\n",
    );
    await run({ action: "source", sourceVerb: "add", adapter: "mqtt", url: "mqtt://192.168.1.20:1883", entities: ["a.b"] });
    // The one home system that is read is the one it is on.
    await run({ action: "place", sensor: "binary_sensor.sink", is: "water", name: "Sink", room: "Kitchen", battery: "sensor.sink" });
    await run({ action: "place", sensor: "4/1", is: "door", name: "Gate" });
    await run({ action: "place", sensor: "sensor.bed", is: "temperature", room: "Bedroom" });
    expect((await run({ action: "room", room: "Bedroom", picture: "bed", rename: "Спалня", at: 1 })).code).toBe(EXIT.ok);
    expect((await run({ action: "home" })).out).toBe(
      'Спалня (bed)\n  temperature: mqtt:sensor.bed\nKitchen\n  temperature: ha:sensor.kitchen\n  water "Sink": mqtt:binary_sensor.sink, battery mqtt:sensor.sink\nIn no room\n  door "Gate": matter:4/1\n',
    );
    // Placed again, it is changed; and a room that nothing is in any more is still a room.
    await run({ action: "place", sensor: "ha:sensor.kitchen", is: "temperature", room: "Спалня 2" });
    await run({ action: "unplace", sensor: "sensor.bed" });
    const home = JSON.parse((await run({ action: "home", format: "json" })).out) as { rooms: unknown[]; things: unknown[] };
    expect(home.rooms).toEqual([
      { id: "r2", name: "Спалня", picture: "bed" },
      { id: "r1", name: "Kitchen" },
      { id: "r3", name: "Спалня 2" },
    ]);
    expect(home.things).toHaveLength(3);
  });

  it("add, name and take out rooms, each by any of its names", async () => {
    const parsed = (...argv: string[]) => parseArgs(["sensor", "room", ...argv]);
    expect(parsed("Hall", "--add", "--also", "Хол, the lounge")).toMatchObject({
      sensor: { action: "room", room: "Hall", add: true, also: ["Хол", "the lounge"] },
    });
    expect(parsed("Hall", "--also", "none")).toMatchObject({ sensor: { also: [] } });
    expect(parsed("Hall", "--remove")).toMatchObject({ sensor: { remove: true } });
    expect(() => parsed("Hall")).toThrow(/needs --add/);
    expect(() => parsed("Hall", "--remove", "--at", "1")).toThrow(/no other flag/);
    expect(() => parsed("Hall", "--add", "--rename", "Loft")).toThrow(/leave --rename out/);

    const dataDirectory = directories.create();
    const run = async (options: Record<string, unknown>) => {
      const io = capture();
      const code = await sensorCliCommand({ dataDirectory, action: "room", ...options } as never, io.io);
      return { code, out: io.out(), err: io.err() };
    };
    expect((await run({ room: "Hall", add: true, also: ["Хол", "lounge"] })).out).toBe("Hall (also Хол, lounge)\n");
    await withDevices(dataDirectory, async (registry) => {
      await registry.add("panel", "Panel");
      await registry.place("panel", "Hall");
    });
    await run({ action: "place", sensor: "sensor.hall", is: "temperature", room: "хол" });
    // Its other names are its own, and a device goes with it as it is renamed.
    expect((await run({ room: "Lounge", rename: "Living room", picture: "sofa" })).out).toBe(
      "Living room (also Хол, lounge; sofa)\n  temperature: ha:sensor.hall\n",
    );
    const stands = async () => await withDevices(dataDirectory, (registry) => registry.get("panel")?.area);
    expect(await stands()).toBe("Living room");
    for (const [options, why] of [
      [{ room: "ХОЛ", add: true }, 'there is a room "Living room" already'],
      [{ room: "Attic", at: 1 }, "add it with --add"],
      [{ room: "Attic", add: true, also: ["lounge"] }, '"lounge" is the room "Living room" already'],
      [{ room: "Attic", add: true, also: ["attic"] }, "it does not fit"],
      [{ room: "Living room", remove: true }, "is not empty: ha:sensor.hall"],
    ] as const) {
      const refused = await run(options);
      expect(refused.code, refused.err).toBe(EXIT.usage);
      expect(refused.err).toContain(why);
    }
    await run({ action: "unplace", sensor: "sensor.hall" });
    expect((await run({ room: "lounge", remove: true })).out).toContain("Nothing has a place yet");
    expect(await stands()).toBeNull();
    expect((await run({ room: "Lamps", add: true })).out).toContain('"Lamps" is also what a kind of thing is called');
  });

  it("place a sensor of a device served by name, by its board or of one that is one thing", async () => {
    const dataDirectory = directories.create();
    const run = async (options: Record<string, unknown>) => {
      const io = capture();
      const code = await sensorCliCommand({ dataDirectory, ...options } as never, io.io);
      return { code, out: io.out(), err: io.err() };
    };
    const placed = await run({ action: "place", sensor: "greenhouse/coach/air.temp", is: "temperature", room: "Balcony" });
    // It needs no home system to be read.
    expect(placed.out).not.toContain("No home system is read yet");
    await run({ action: "place", sensor: "device:Porch.1/rh", is: "humidity", room: "Balcony" });
    expect((await run({ action: "home" })).out).toBe(
      "Balcony\n  temperature: device:greenhouse/coach/air.temp\n  humidity: device:Porch.1/rh\n",
    );
    await run({ action: "place", sensor: "greenhouse/sink", is: "water", room: "Balcony", name: "Barrel" });
    await run({ action: "place", sensor: "greenhouse/coach/flap", is: "window", name: "Flap" });
    expect((await run({ action: "home" })).out).toContain('  water "Barrel": device:greenhouse/sink\n');
    expect((await run({ action: "home" })).out).toContain('In no room\n  window "Flap": device:greenhouse/coach/flap\n');
    for (const [options, why] of [
      [{ action: "place", sensor: "greenhouse/a/b/c", is: "humidity", room: "Attic" }, "is not a sensor"],
      [{ action: "place", sensor: "greenhouse/", is: "humidity", room: "Attic" }, "is not a sensor"],
      [{ action: "place", sensor: "sensor.x", is: "humidity", room: "Attic", battery: "greenhouse/coach/pct" }, "a device's own battery"],
    ] as const) {
      const refused = await run(options);
      expect(refused.code, why).toBe(EXIT.usage);
      expect(refused.err).toContain(why);
    }
  });

  it("refuse what has no place", async () => {
    const dataDirectory = directories.create();
    const run = async (options: Record<string, unknown>) => {
      const io = capture();
      const code = await sensorCliCommand({ dataDirectory, ...options } as never, io.io);
      return { code, err: io.err() };
    };
    await run({ action: "place", sensor: "sensor.kitchen", is: "temperature", room: "Kitchen" });
    for (const [options, why] of [
      [{ action: "place", sensor: "sensor.oven", is: "temperature", name: "Oven" }, "--room"],
      [{ action: "place", sensor: "binary_sensor.sink", is: "water" }, "--name"],
      [{ action: "place", sensor: "The Sink", is: "water", name: "Sink" }, "is not a sensor"],
      [{ action: "place", sensor: "hue:lamp-4", is: "water", name: "Sink" }, "is not a sensor"],
      [{ action: "place", sensor: "binary_sensor.sink", is: "water", name: "s".repeat(33) }, "1 to 32 characters"],
      [{ action: "place", sensor: "binary_sensor.sink", is: "water", name: "水".repeat(22) }, "at most 64 bytes"],
      [{ action: "place", sensor: "4/1", is: "water", name: "Sink", battery: "4/2" }, "no battery is read from a Matter server"],
      [{ action: "unplace", sensor: "sensor.oven" }, "has no place"],
      [{ action: "room", room: "Attic", rename: "Loft" }, "there is no room"],
    ] as const) {
      const refused = await run(options);
      expect(refused.code, refused.err).toBe(EXIT.usage);
      expect(refused.err).toContain(why);
    }
  });

  it("keep the name and the battery of one that is given another kind, and a room by one name once", async () => {
    const dataDirectory = directories.create();
    const run = async (options: Record<string, unknown>) => {
      const io = capture();
      const code = await sensorCliCommand({ dataDirectory, ...options } as never, io.io);
      return { code, out: io.out(), err: io.err() };
    };
    const sink = { action: "place", sensor: "binary_sensor.sink" };
    await run({ ...sink, is: "water", name: " Sink ", battery: "sensor.sink_battery" });
    await run({ ...sink, is: "smoke" });
    const kept = async () => JSON.parse((await run({ action: "home", format: "json" })).out) as Record<string, unknown>;
    expect(await kept()).toMatchObject({
      things: [{ name: "Sink", battery: "ha:sensor.sink_battery", has: [{ is: "water" }, { is: "smoke" }] }],
    });
    await run({ action: "room", room: " Hall ", add: true, also: ["Lobby"] });
    expect(await run({ action: "room", room: "Hall", rename: "Lobby" })).toMatchObject({ code: EXIT.ok });
    expect((await kept())["rooms"]).toEqual([expect.objectContaining({ name: "Lobby" })]);
    expect((await kept())["rooms"]).not.toEqual([expect.objectContaining({ also: expect.anything() })]);
  }, 120_000);

  it("remember the readings a person chose, for as long as they said, and none before", async () => {
    expect(parseArgs(["sensor", "history", "--kinds", "temperature,co2", "--keep", "year"])).toMatchObject({
      sensor: { action: "history", kinds: ["temperature", "co2"], keep: "year" },
    });
    expect(parseArgs(["sensor", "history", "--kinds", "none"])).toMatchObject({ sensor: { kinds: [] } });
    expect(() => parseArgs(["sensor", "history", "--kinds", "presence"])).toThrow(/--kinds takes temperature, humidity, co2, noise/);
    expect(() => parseArgs(["sensor", "history", "--keep", "forever"])).toThrow(/--keep must be one of month, year/);

    const dataDirectory = directories.create();
    const run = async (options: Record<string, unknown>) => {
      const io = capture();
      const code = await sensorCliCommand({ dataDirectory, ...options } as never, io.io);
      return { code, out: io.out(), err: io.err() };
    };
    await run({ action: "place", sensor: "sensor.kitchen", is: "temperature", room: "Kitchen" });
    expect((await run({ action: "history" })).out).toBe(
      "No reading is remembered. Choose which with tavi sensor history --kinds <kinds>.\n",
    );
    expect(await run({ action: "history", keep: "year" })).toMatchObject({ code: EXIT.usage });
    expect((await run({ action: "history", kinds: ["temperature", "co2", "co2"] })).out).toBe(
      "Remembered: temperature, co2, every ten minutes for 30 days.\nNo sensor of co2 has a place yet: give it one with tavi sensor place.\nCO₂ over a day also shows when somebody was in a room.\n",
    );
    await run({ action: "history", keep: "year" });
    // It stays as the home around it changes.
    await run({ action: "place", sensor: "sensor.bed", is: "temperature", room: "Bedroom" });
    await run({ action: "room", room: "Bedroom", picture: "bed" });
    await run({ action: "unplace", sensor: "sensor.bed" });
    expect(JSON.parse((await run({ action: "history", format: "json" })).out)).toEqual({ kinds: ["temperature", "co2"], keep: "year" });
    expect((await run({ action: "history", kinds: [] })).out).toContain("No reading is remembered");
  });

  it("say what is comfortable in this home, and take it back", async () => {
    expect(parseArgs(["sensor", "comfortable", "--temperature", "20-23.5", "--humidity", "usual"])).toMatchObject({
      sensor: { action: "comfortable", temperature: [20, 23.5], humidity: "usual" },
    });
    for (const wrong of ["20", "20-", "warm", "-5-20", "20 23"])
      expect(() => parseArgs(["sensor", "comfortable", "--temperature", wrong]), wrong).toThrow(/--temperature/);

    const dataDirectory = directories.create();
    const run = async (options: Record<string, unknown>) => {
      const io = capture();
      const code = await sensorCliCommand({ dataDirectory, action: "comfortable", ...options } as never, io.io);
      return { code, out: io.out(), err: io.err() };
    };
    expect((await run({})).out).toBe("Comfortable: 19 to 24 °C, and 30 to 60% humidity.\n");
    expect((await run({ temperature: [20, 23.5] })).out).toBe("Comfortable: 20 to 23.5 °C, and 30 to 60% humidity.\n");
    // What is remembered, and what is in which room, stays as it was.
    await run({ action: "place", sensor: "sensor.kitchen", is: "temperature", room: "Kitchen" });
    await run({ action: "history", kinds: ["temperature"] });
    expect(JSON.parse((await run({ humidity: [35, 55], format: "json" })).out)).toEqual({ temperature: [20, 23.5], humidity: [35, 55] });
    expect(JSON.parse((await run({ action: "home", format: "json" })).out)).toMatchObject({
      history: { kinds: ["temperature"] },
      comfortable: { temperature: [20, 23.5], humidity: [35, 55] },
    });
    // One room by itself, a range at first and then that it is outside.
    expect((await run({ room: "Kitchen", temperature: [16, 20] })).out).toMatch(/\nKitchen: 16 to 20 °C, and 35 to 55% humidity\.\n$/u);
    expect((await run({ room: "Kitchen" })).out).toBe("Kitchen: 16 to 20 °C, and 35 to 55% humidity.\n");
    expect(await run({ room: "Attic" })).toMatchObject({ code: EXIT.usage, err: expect.stringContaining('there is no room "Attic"') });
    expect(await run({ room: "Kitchen", outside: true, humidity: [30, 40] })).toMatchObject({ code: EXIT.usage });
    expect((await run({ room: "Kitchen", outside: true })).out).toMatch(/\nKitchen: outside\.\n$/u);
    expect(JSON.parse((await run({ room: "Kitchen", outside: false, format: "json" })).out)).toEqual({
      ...{ temperature: [20, 23.5], humidity: [35, 55] },
      rooms: [{ name: "Kitchen", comfortable: { temperature: [16, 20] } }],
    });
    await run({ room: "Kitchen", temperature: "usual" });
    expect(await run({ room: "Attic", outside: true })).toMatchObject({ err: expect.stringContaining('there is no room "Attic"') });
    expect(() => parseArgs(["sensor", "comfortable", "--outside", "yes"])).toThrow(/--room/);
    for (const [wrong, what] of [
      [{ temperature: [24, 20] }, "the lower one first"],
      [{ temperature: [19.2, 24] }, "by the half"],
      [{ humidity: [40, 101] }, "from 0 to 100%"],
    ] as const) {
      const refused = await run(wrong);
      expect(refused.code).toBe(EXIT.usage);
      expect(refused.err).toContain(what);
    }
    await run({ temperature: "usual", humidity: "usual" });
    expect(JSON.parse((await run({ action: "home", format: "json" })).out)).not.toHaveProperty("comfortable");
    // Every command opens the store three times, and this runs over a dozen: more than the suite's 30 s on a busy machine.
  }, 120_000);

  it("change a door to a window, and say when there is room for no more rooms", async () => {
    const dataDirectory = directories.create();
    const run = async (options: Record<string, unknown>) => {
      const io = capture();
      const code = await sensorCliCommand({ dataDirectory, format: "json", ...options } as never, io.io);
      return { code, out: io.out(), err: io.err() };
    };
    await run({ action: "place", sensor: "binary_sensor.bath", is: "door", name: "Bath" });
    const window = JSON.parse((await run({ action: "place", sensor: "binary_sensor.bath", is: "window", name: "Bath" })).out) as Home;
    expect(window.things).toEqual([{ id: "ha:binary_sensor.bath", kind: "sensor", name: "Bath", has: [{ is: "window" }] }]);
    const rooms = Array.from({ length: HOME_ROOMS_MAX }, (_, at) => ({ id: `r${String(at + 1)}`, name: `Room ${String(at)}` }));
    const { io } = capture();
    const { revision } = await readSensorSetting(dataDirectory, "home", io);
    expect(await saveSensorSetting(dataDirectory, "home", { ...window, rooms }, revision, io)).toBe(EXIT.ok);
    for (const more of [
      { action: "place", sensor: "sensor.t1", is: "temperature", room: "Attic" },
      { action: "room", room: "Attic", add: true },
    ])
      expect(await run(more)).toMatchObject({ code: EXIT.usage, err: expect.stringContaining("40 rooms already") });
    expect(await run({ action: "place", sensor: "sensor.t1", is: "temperature", room: "room 7" })).toMatchObject({ code: EXIT.ok });
  });
});
