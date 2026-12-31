import { readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import {
  canonicalJson,
  DEFAULT_HOME_ASSISTANT_TOKEN_REF,
  DEVICE_DISCOVERY_FILE,
  DEVICE_TOKEN_FILE,
  DeviceClientEventSchema,
  DeviceDiscoverySchema,
  HOME_HISTORY_HOUR_S,
  HOME_HISTORY_STEP_S,
  HomeChartSchema,
  instantForLocalTime,
  linkChartPieces,
  localDateTime,
  shiftLocalDate,
  LinkServerMessageSchema,
  type ClientEvent,
  type DeviceHome,
  type HomeChart,
  type HomeChartAsk,
  type HomePage,
  HomePageSchema,
  type ModelRequest,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { sha256Hex } from "@tavi/node-kit";
import { createIpcClient, DatabaseClient, type IpcClient } from "@tavi/runtime";
import { capture, delay, fakePlug, fakeThings, temporaryDirectories, waitFor } from "@tavi/test-support";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { afterEach, describe, expect, it } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";

import { EXIT, main } from "../../src/main.js";
import { namedDeviceFolder } from "../../src/features/device/named.js";
import { readSensorSetting, saveSensorSetting } from "../../src/features/sensor/setting.js";
import { serve } from "../../src/server/serve.js";
import { withDevices } from "../support/named-devices.js";
import { fixtureServeOptions } from "../support/serve-fixture.js";

/** A real owner, a home system it reads, and the screens of two devices: from the command that names a sensor to the glass. */

const directories = temporaryDirectories({ prefix: "tavi-home-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
});

/** A leak detector, a gate, a thermometer, and a sensor of who is there, as Home Assistant has them. */
const STATES: Readonly<Record<string, readonly [state: string, deviceClass: string]>> = {
  "binary_sensor.sink": ["off", "moisture"],
  "binary_sensor.gate": ["off", "door"],
  "sensor.pantry": ["21.46", "temperature"],
  "binary_sensor.pantry": ["on", "occupancy"],
};
const TOKEN = "a-token-of-this-test";

/** A Home Assistant in this process, as the real one speaks; `says` changes how one is. */
async function homeAssistant(
  directory: string,
): Promise<{ readonly add: readonly string[]; readonly says: (entity: string, state: string) => void }> {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const sockets = new Set<WebSocket>();
  const now = new Map(Object.entries(STATES).map(([entity, [state]]) => [entity, state]));
  const seconds = (): number => Date.now() / 1_000;
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.send(JSON.stringify({ type: "auth_required", ha_version: "2026.11.0" }));
    socket.on("message", (raw) => {
      const { type, id, access_token, entity_ids = [] } = JSON.parse(String(raw)) as Record<string, string> & { entity_ids?: string[] };
      if (type === "auth") socket.send(JSON.stringify({ type: access_token === TOKEN ? "auth_ok" : "auth_invalid" }));
      if (type !== "subscribe_entities") return;
      const a = entity_ids.flatMap((entity) =>
        STATES[entity] === undefined ? [] : [[entity, { s: now.get(entity), a: { device_class: STATES[entity][1] }, lc: seconds() }]],
      );
      socket.send(JSON.stringify({ id, type: "event", event: { a: Object.fromEntries(a) } }));
    });
  });
  running.push(async () => {
    for (const socket of sockets) socket.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const file = join(directory, "token");
  writeFileSync(file, TOKEN, { mode: 0o600 });
  const io = capture();
  const kept = await main(["credentials", "set", DEFAULT_HOME_ASSISTANT_TOKEN_REF, "--file", file, "--data-dir", directory], { io: io.io });
  expect(kept, io.err()).toBe(EXIT.ok);
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return {
    add: ["sensor", "source", "add", "home-assistant", "--url", url, "--entity", "sensor.pantry"],
    says: (entity, state) => {
      now.set(entity, state);
      const event = { c: { [entity]: { "+": { s: state, lc: seconds() } } } };
      for (const socket of sockets) socket.send(JSON.stringify({ id: 1, type: "event", event }));
    },
  };
}

/** A device's sidecar that watches, with each home it was sent. */
async function watcher(directory: string, id: string, speaks?: number): Promise<readonly DeviceHome[]> {
  const folder = namedDeviceFolder(directory, id);
  const discovery = DeviceDiscoverySchema.parse(JSON.parse(readFileSync(join(folder, DEVICE_DISCOVERY_FILE), "utf8")));
  const protocolVersion = speaks ?? discovery.protocolVersion;
  const client = await createIpcClient({
    endpoint: discovery.endpoint,
    sessionId: discovery.sessionId,
    token: readFileSync(join(folder, DEVICE_TOKEN_FILE), "utf8"),
    speaks: protocolVersion,
    protocolVersion,
    maxAttempts: 1,
  });
  running.push(() => client.close());
  const homes: DeviceHome[] = [];
  const opened: HomePage[] = [];
  const kinds: string[] = [];
  pages.set(homes, opened);
  spoken.set(homes, kinds);
  devices.set(homes, client);
  client.onEvent(({ event }) => {
    DeviceClientEventSchema.parse(event);
    const { kind, ...rest } = event as ClientEvent;
    kinds.push(kind);
    if (kind === "device.page") {
      const { page, room, reading, ago, days } = rest as unknown as HomePage;
      opened.push(HomePageSchema.parse(definedOnly({ page, room, reading, ago, days })));
    }
    if (kind !== "device.home") return;
    const { rooms, doors, alarms, kept, days, measures } = rest as unknown as DeviceHome;
    homes.push({ rooms, doors, alarms, ...definedOnly({ kept, days, measures }) });
  });
  await client.request("device", { action: "watch", camera: false } as never, `watch-${id}`);
  charts.set(homes, async (ask) => {
    const answer = await client.request("device", { action: "chart", ...ask } as never, `chart-${String(asks++)}`);
    if (!answer.ok) throw new Error(answer.error?.code);
    return HomeChartSchema.parse(answer.result);
  });
  return homes;
}
let asks = 0;
/** The pages that the device of a watcher was told to open, the kinds of all that it was sent, and its connection. */
const pages = new WeakMap<readonly DeviceHome[], readonly HomePage[]>();
const spoken = new WeakMap<readonly DeviceHome[], readonly string[]>();
const devices = new WeakMap<readonly DeviceHome[], IpcClient>();
/** What the sidecar of a watcher is answered of a chart. */
const charts = new WeakMap<readonly DeviceHome[], (ask: HomeChartAsk) => Promise<HomeChart>>();

describe("a home's sensors on a device's screen", () => {
  it("come from the home system by the names a person gave them, a leak within two seconds, and only what was turned on", async () => {
    const directory = directories.create();
    const home = await homeAssistant(directory);
    const logged: string[] = [];
    const handle = await serve(
      fixtureServeOptions(directory, { logger: { level: "debug", sink: (line) => void logged.push(JSON.stringify(line)) } }),
      { dataDirectory: directory, drainDeadlineMs: 2_000 },
      { stdout: (text) => void logged.push(text), stderr: (text) => void logged.push(text), isTty: false },
      { modelOverride: createFixtureModel({ turns: [{ text: "Sure." }] }) },
    );
    running.push(() => handle.shutdown("test cleanup"));
    const tavi = async (...argv: string[]): Promise<string> => {
      const io = capture();
      const code = await main([...argv, "--data-dir", directory], { io: io.io });
      expect(code, io.err()).toBe(EXIT.ok);
      return io.out();
    };
    await tavi("device", "add", "hall");
    await tavi("device", "add", "desk");
    const [hall, desk, older] = [await watcher(directory, "hall"), await watcher(directory, "desk"), await watcher(directory, "desk", 15)];
    const nothing = { rooms: [], doors: [], alarms: [] };
    await waitFor(() => hall.length > 0);
    expect(hall).toEqual([nothing]);

    await tavi(...home.add);
    await tavi("sensor", "place", "binary_sensor.sink", "--is", "water", "--name", "Under the sink", "--room", "Pantry");
    await tavi("sensor", "place", "binary_sensor.gate", "--is", "door", "--name", "Garden gate");
    await tavi("sensor", "place", "sensor.pantry", "--is", "temperature", "--room", "Pantry");
    // Named and read, and still told to nobody.
    await delay(500);
    expect(hall).toEqual([nothing]);
    expect(await tavi("device", "shows", "hall")).toBe("hall shows nothing of your home's sensors\n");
    expect(await tavi("device", "shows", "hall", "--kinds", "alarms,temperature")).toBe("hall shows of your home: temperature, alarms\n");
    await waitFor(() => hall.at(-1)?.alarms[0]?.state === "fine");
    expect(hall.at(-1)).toMatchObject({
      rooms: [{ name: "Pantry", temperature: 21.5 }],
      doors: [],
      alarms: [{ name: "Under the sink", is: "water", state: "fine" }],
    });

    const wetAt = performance.now();
    home.says("binary_sensor.sink", "on");
    await waitFor(() => hall.at(-1)?.alarms[0]?.state === "alarm");
    expect(performance.now() - wetAt).toBeLessThan(2_000);

    // Its battery is out: whatever it said last, it is not dry.
    home.says("binary_sensor.sink", "off");
    await waitFor(() => hall.at(-1)?.alarms[0]?.state === "fine");
    home.says("binary_sensor.sink", "unavailable");
    await waitFor(() => hall.at(-1)?.alarms[0]?.state === "lost");

    // Who was in is noted from now on, and said to be told to everybody who sees it.
    await tavi(...home.add, "--entity", "binary_sensor.pantry");
    await tavi("sensor", "place", "binary_sensor.pantry", "--is", "presence", "--room", "Pantry");
    expect(await tavi("device", "shows", "hall", "--kinds", "presence-day")).toBe(
      "hall shows of your home: presence, presence-day\nEverybody who sees its screen learns when somebody was home over the last 24 hours, and when nobody was.\n",
    );
    await waitFor(() => hall.at(-1)?.rooms[0]?.was?.endsWith("1") === true);
    expect(hall.at(-1)?.rooms).toMatchObject([{ name: "Pantry", who: "somebody", was: `${"-".repeat(95)}1` }]);
    home.says("binary_sensor.pantry", "off");
    await waitFor(() => hall.at(-1)?.rooms[0]?.who === "nobody");
    // Somebody was, in that quarter of an hour.
    expect(hall.at(-1)?.rooms[0]?.was).toContain("1");

    // Who is in now goes with when somebody was, and what is said of one list is taken out of the other.
    expect(await tavi("device", "shows", "hall", "--asked", "presence")).toContain("hall shows nothing of your home's sensors by itself\n");
    await waitFor(() => hall.at(-1)?.rooms.length === 0);
    expect(JSON.parse(await tavi("device", "shows", "hall", "--format", "json"))).toEqual({ shows: [], asked: ["presence"] });
    // Its doors were turned on only now.
    expect(JSON.stringify(hall)).not.toContain("gate");
    expect(JSON.parse(await tavi("device", "shows", "hall", "--kinds", "doors", "--asked", "doors,co2", "--format", "json"))).toMatchObject(
      {
        device: { shows: ["doors"], showsAsked: ["co2"] },
      },
    );

    await tavi("device", "shows", "hall", "--kinds", "none", "--asked", "none");
    await waitFor(() => hall.at(-1)?.doors.length === 0);
    expect(hall.at(-1)).toEqual(nothing);
    expect(desk).toEqual([nothing]);
    expect(older).toEqual([]);
    expect(logged.join("\n")).not.toMatch(/Pantry|sink|gate|21\.5/u);
  });

  it("may be a board's of a device of one's own: on another's glass and remembered, once it has a place", async () => {
    const directory = directories.create();
    // Made up, and called what nobody has heard of: tavi knows it by its manifest alone.
    const text = canonicalJson({
      manifest: 1,
      device: { model: "made-up" },
      readings: [
        { id: "warmth", quantity: "temperatureC", unit: "Cel", everyS: { min: 60, max: 3_600, setting: "every" } },
        { id: "damp", quantity: "humidityPct", unit: "%" },
        { id: "soil", quantity: "soilMoisture", title: "Pot", unit: "%", step: 0.1 },
      ],
      settings: [{ id: "every", type: "integer", min: 60, max: 3_600, default: 600, unit: "s", level: "preference" }],
    });
    await withDevices(directory, async (registry) => {
      await registry.add("porch", "Porch", "operator");
      await registry.add("hall", "Hall", "operator");
      await registry.admit("porch", "air", "1".repeat(64));
      await registry.describe("porch", "air", text);
      await registry.approve("porch", "air", sha256Hex(text));
    });
    const logged: string[] = [];
    const handle = await serve(
      fixtureServeOptions(directory, { logger: { level: "debug", sink: (line) => void logged.push(JSON.stringify(line)) } }),
      { dataDirectory: directory, drainDeadlineMs: 2_000 },
      { stdout: (said) => void logged.push(said), stderr: (said) => void logged.push(said), isTty: false },
      { modelOverride: createFixtureModel({ turns: [{ text: "Sure." }] }) },
    );
    running.push(() => handle.shutdown("test cleanup"));
    const tavi = async (...argv: string[]): Promise<void> => {
      const io = capture();
      expect(await main([...argv, "--data-dir", directory], { io: io.io }), io.err()).toBe(EXIT.ok);
    };
    const hall = await watcher(directory, "hall");
    const porch = devices.get(await watcher(directory, "porch"));
    if (porch === undefined) throw new Error("the porch is not connected");
    let sent = 0;
    const says = async (reading: string, value: number): Promise<void> => {
      sent += 1;
      const report = { action: "sensor", kind: "device.reading", eventId: `r${String(sent)}`, source: "air", data: { reading, value } };
      expect(await porch.request("device", report as never, `r${String(sent)}`)).toMatchObject({ ok: true });
    };
    await tavi("sensor", "place", "porch/air/warmth", "--is", "temperature", "--room", "Balcony");
    await tavi("sensor", "history", "--kinds", "temperature");
    await tavi("device", "shows", "hall", "--kinds", "temperature,humidity");
    await says("warmth", 21.5);
    // One that has no place is told to no screen.
    await says("damp", 40);
    await waitFor(() => hall.at(-1)?.rooms[0]?.temperature === 21.5);
    expect(hall.at(-1)?.rooms).toEqual([{ name: "Balcony", picture: "room", temperature: 21.5 }]);
    expect(hall.at(-1)?.kept).toEqual(["temperature"]);
    await waitFor(async () => (await charts.get(hall)?.({ room: "Balcony", reading: "temperature", ago: 0 }))?.day?.at(-1) === 215);

    await tavi("sensor", "place", "porch/air/damp", "--is", "humidity", "--room", "Balcony");
    await says("damp", 41);
    await waitFor(() => hall.at(-1)?.rooms[0]?.humidity === 41);
    await tavi("sensor", "unplace", "porch/air/warmth");
    await waitFor(() => hall.at(-1)?.rooms[0]?.temperature === undefined);

    // What only its description has a name for is told to a sidecar that knows of such, and to one from before nothing of it is.
    await tavi("device", "add", "attic");
    const before = await watcher(directory, "attic", 17);
    const { value: named, revision } = await readSensorSetting(directory, "home", capture().io);
    if (named === undefined) throw new Error("the home has no names");
    const measure = { title: "Pot", unit: "%", digits: 1 };
    const soil = { id: "device:porch/air/soil", kind: "sensor", room: "Balcony", has: [{ is: "of:soilMoisture", measure }] };
    expect(await saveSensorSetting(directory, "home", { ...named, things: [...named.things, soil] }, revision, capture().io)).toBe(EXIT.ok);
    for (const screen of ["hall", "attic"]) await tavi("device", "shows", screen, "--kinds", "humidity,of:soilMoisture");
    await says("soil", 31.54);
    await waitFor(() => hall.at(-1)?.rooms[0]?.others?.[0]?.now === 31.5);
    expect(hall.at(-1)?.measures).toEqual([{ reading: "of:soilMoisture", title: "Pot", unit: "%" }]);
    await says("damp", 47);
    await waitFor(() => before.at(-1)?.rooms[0]?.humidity === 47);
    expect(JSON.stringify(before)).not.toMatch(/of:|others|measures/u);
    expect(logged.join("\n")).not.toMatch(/Balcony|21\.5|31\.5/u);
  });

  it("are remembered by an owner that was told to, from the first reading to the last before it stops", async () => {
    const directory = directories.create();
    const home = await homeAssistant(directory);
    const logged: string[] = [];
    const start = async () =>
      await serve(
        fixtureServeOptions(directory, { logger: { level: "debug", sink: (line) => void logged.push(JSON.stringify(line)) } }),
        { dataDirectory: directory, drainDeadlineMs: 5_000 },
        { stdout: (text) => void logged.push(text), stderr: (text) => void logged.push(text), isTty: false },
        { modelOverride: createFixtureModel({ turns: [{ text: "Sure." }] }) },
      );
    const tavi = async (...argv: string[]): Promise<void> => {
      const io = capture();
      expect(await main([...argv, "--data-dir", directory], { io: io.io }), io.err()).toBe(EXIT.ok);
    };
    let owner = await start();
    running.push(() => owner.shutdown("test cleanup"));
    await tavi(...home.add);
    await tavi("sensor", "place", "sensor.pantry", "--is", "temperature", "--room", "Pantry");
    const written = async (): Promise<readonly number[]> => {
      const store = await DatabaseClient.open({
        databasePath: join(directory, "tavi.sqlite"),
        artifactsDirectory: join(directory, "artifacts"),
      });
      try {
        const { workspaceSettings, homeHistory } = store.asPort().repositories;
        const { settings } = await workspaceSettings.get("default");
        const sensor = settings.home?.things[0]?.id ?? "";
        const stretches = await homeHistory.stretches("default", { sensor, is: "temperature" }, HOME_HISTORY_STEP_S, 0, 5e9);
        return stretches.flatMap(({ low, high }) => [low, high]);
      } finally {
        await store.close();
      }
    };
    await owner.shutdown("nothing was asked for");
    expect(await written()).toEqual([]);

    owner = await start();
    await tavi("sensor", "history", "--kinds", "temperature");
    home.says("sensor.pantry", "19.5");
    await delay(300);
    home.says("sensor.pantry", "22.1");
    await delay(300);
    await owner.shutdown("the last is saved");
    const seen = await written();
    expect([Math.min(...seen), Math.max(...seen)]).toEqual([195, 221]);
    expect(logged.join("\n")).not.toMatch(/Pantry|19\.5|22\.1/u);
  });

  it("are drawn as they were: a day on the glass is the one in the store, with its gaps where they were", async () => {
    const directory = directories.create();
    const home = await homeAssistant(directory);
    const logged: string[] = [];
    const start = async () => {
      const owner = await serve(
        fixtureServeOptions(directory, { logger: { level: "debug", sink: (line) => void logged.push(JSON.stringify(line)) } }),
        { dataDirectory: directory, drainDeadlineMs: 5_000 },
        { stdout: (text) => void logged.push(text), stderr: (text) => void logged.push(text), isTty: false },
        { modelOverride: createFixtureModel({ turns: [{ text: "Sure." }] }) },
      );
      running.push(() => owner.shutdown("test cleanup"));
      return owner;
    };
    const tavi = async (...argv: string[]): Promise<void> => {
      const io = capture();
      expect(await main([...argv, "--data-dir", directory], { io: io.io }), io.err()).toBe(EXIT.ok);
    };
    const first = await start();
    await tavi("device", "add", "hall");
    await tavi(...home.add);
    await tavi("sensor", "place", "sensor.pantry", "--is", "temperature", "--room", "Pantry");
    await tavi("sensor", "history", "--kinds", "temperature");
    await tavi("device", "shows", "hall", "--kinds", "temperature");
    await first.shutdown("a day is put into its store");

    // Thirty hours up to an hour ago, of which nobody heard three: another number each ten minutes.
    const step = HOME_HISTORY_STEP_S;
    const end = Math.floor(Date.now() / 1_000 / step) * step - 3_600;
    const gone = (at: number): boolean => at >= end - 10 * 3_600 && at < end - 7 * 3_600;
    const stretches = Array.from({ length: 180 }, (_, back) => end - (179 - back) * step)
      .filter((at) => !gone(at))
      .map((at) => ({ at, low: 150, mean: 160 + ((at / step) % 90), high: 260, covered: step }));
    const store = await DatabaseClient.open({
      databasePath: join(directory, "tavi.sqlite"),
      artifactsDirectory: join(directory, "artifacts"),
    });
    const { workspaceSettings, homeHistory } = store.asPort().repositories;
    const sensor = (await workspaceSettings.get("default")).settings.home?.things[0]?.id ?? "";
    const zone = (await workspaceSettings.get("default")).settings.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const of = { sensor, is: "temperature" } as const;
    await homeHistory.add("default", [{ ...of, until: end + step, habit: { longestMs: 0, secondMs: 0, followedMs: 0 }, stretches }], end);
    await store.close();

    await start();
    const hall = await watcher(directory, "hall");
    await waitFor(() => (hall.at(-1)?.days?.length ?? 0) > 0);
    expect(hall.at(-1)).toMatchObject({ kept: ["temperature"], days: [{ room: "Pantry", reading: "temperature" }] });
    const chart = await charts.get(hall)?.({ room: "Pantry", reading: "temperature", ago: 0 });
    if (chart?.day === undefined) throw new Error("no day came");
    // The test may run over the end of ten minutes: then all of it is one further on.
    const last = Math.floor(Date.now() / 1_000 / step) * step;
    const drawn = new Map(chart.day.map((read, place) => [place, read]));
    const inStore = new Map(stretches.map(({ at, mean }) => [at, mean]));
    const shift = [last, last - step].find((now) => drawn.get(143 - (now - end) / step) === inStore.get(end)) ?? last;
    for (let place = 0; place < 137; place++) {
      const at = shift - (143 - place) * step;
      expect(drawn.get(place), `the ten minutes ${String(143 - place)} back`).toBe(inStore.get(at) ?? null);
    }
    expect([...drawn.values()].filter((read) => read === null).length).toBeGreaterThanOrEqual(18);
    expect(chart.past?.at(-1)).not.toBeNull();
    for (const piece of linkChartPieces(7, chart)) {
      expect(LinkServerMessageSchema.parse(piece)).toEqual(piece);
      expect(Buffer.byteLength(JSON.stringify(piece))).toBeLessThanOrEqual(1_024);
    }
    // Yesterday, from its midnight on by the household's clock.
    const { year, month, day } = shiftLocalDate(localDateTime(new Date(), zone), -1);
    const midnight = instantForLocalTime({ year, month, day, hour: 0, minute: 0 }, zone).getTime() / 1_000;
    const before = await charts.get(hall)?.({ room: "Pantry", reading: "temperature", ago: 1 });
    for (let place = 0; place < 144; place++)
      expect(before?.day?.[place], `yesterday's ten minutes ${String(place)}`).toBe(inStore.get(midnight + place * step) ?? null);
    expect(await charts.get(hall)?.({ room: "Pantry", reading: "humidity", ago: 0 })).toEqual({});
    await tavi("sensor", "history", "--kinds", "none");
    await waitFor(() => hall.at(-1)?.kept === undefined);
    expect(await charts.get(hall)?.({ room: "Pantry", reading: "temperature", ago: 0 })).toEqual({});
    expect(logged.join("\n")).not.toMatch(/Pantry|"day"/u);
  });

  it("answer who asks a device by voice, open the page on its glass, and stay there for as long as it is asked", async () => {
    const directory = directories.create();
    const home = await homeAssistant(directory);
    const logged: string[] = [];
    const ask = (id: string, input: object) => ({ text: "", toolCalls: [{ id, name: "home.sensors", input }] });
    const requests: ModelRequest[] = [];
    const answers = createFixtureModel({
      turns: [
        ask("h1", { room: "pantry" }),
        { text: "Twenty-one and a half." },
        ask("h2", { what: "presence" }),
        { text: "I may not say." },
        ask("h3", { room: "pantry", what: "temperature", when: "year" }),
        { text: "It was colder before." },
      ],
    });
    const model = {
      ...answers,
      stream: async (...given: Parameters<typeof answers.stream>) => {
        requests.push(given[0]);
        return await answers.stream(...given);
      },
    };
    const handle = await serve(
      fixtureServeOptions(directory, { logger: { level: "debug", sink: (line) => void logged.push(JSON.stringify(line)) } }),
      { dataDirectory: directory, drainDeadlineMs: 2_000 },
      { stdout: (text) => void logged.push(text), stderr: (text) => void logged.push(text), isTty: false },
      { modelOverride: model },
    );
    running.push(() => handle.shutdown("test cleanup"));
    const tavi = async (...argv: string[]): Promise<string> => {
      const io = capture();
      expect(await main([...argv, "--data-dir", directory], { io: io.io }), io.err()).toBe(EXIT.ok);
      return io.out();
    };
    await tavi("device", "add", "hall");
    await tavi(...home.add);
    await tavi("sensor", "place", "sensor.pantry", "--is", "temperature", "--room", "Pantry");
    expect(await tavi("device", "shows", "hall", "--asked", "temperature")).toContain("temperature");
    const hall = await watcher(directory, "hall");
    const device = devices.get(hall);
    if (device === undefined) throw new Error("nobody watches");
    await device.request("device", { action: "settings", capabilities: { kinds: [], home: true } } as never, "settings");
    await waitFor(() => hall.length > 0);
    await delay(500);
    // Until somebody asks, nothing of it is on the glass.
    expect(hall.every(({ rooms }) => rooms.length === 0)).toBe(true);
    const say = async (id: string, text: string): Promise<void> => {
      const answer = await device.request("device", { action: "utterance", utteranceId: id, text } as never, id);
      expect(answer.ok, JSON.stringify(answer)).toBe(true);
    };
    await say("u1", "How is the pantry?");
    await waitFor(() => pages.get(hall)?.length === 1);
    expect(pages.get(hall)).toEqual([{ page: "room", room: "Pantry" }]);
    expect(hall.at(-1)?.rooms).toMatchObject([{ name: "Pantry", temperature: 21.5 }]);
    await waitFor(() => requests.length === 2);
    // Up front, with no search for it first.
    expect(JSON.stringify(requests[0]?.tools)).toContain("home_sensors");
    const told = JSON.stringify(requests[1]?.messages);
    expect(told).toContain("21.5");
    expect(told).toContain("onScreenNow");
    await waitFor(() => spoken.get(hall)?.some((kind) => kind === "task.completed") === true);
    await say("u2", "Who is in?");
    await waitFor(() => requests.length === 4);
    expect(JSON.stringify(requests[3]?.messages)).toContain("this device may not say anything of presence");
    expect(pages.get(hall)).toHaveLength(1);
    await waitFor(() => spoken.get(hall)?.filter((kind) => kind === "task.completed").length === 2);

    // An hour of forty days ago, which only a year still has, and one of today.
    await tavi("sensor", "history", "--kinds", "temperature", "--keep", "year");
    const store = await DatabaseClient.open({
      databasePath: join(directory, "tavi.sqlite"),
      artifactsDirectory: join(directory, "artifacts"),
    });
    const { workspaceSettings, homeHistory } = store.asPort().repositories;
    const sensor = (await workspaceSettings.get("default")).settings.home?.things[0]?.id ?? "";
    const of = { sensor, is: "temperature" } as const;
    const now = Math.floor(Date.now() / 1_000 / 3_600) * 3_600;
    const before = now - 40 * 86_400;
    const stretch = (at: number, mean: number) => ({ at, low: mean - 5, mean, high: mean + 5, covered: 600 });
    const batch = {
      ...of,
      until: now,
      habit: { longestMs: 0, secondMs: 0, followedMs: 0 },
      stretches: [stretch(before, 42), stretch(now, 187)],
    };
    // Kept once the server has taken the setting up.
    const deadline = Date.now() + 20_000;
    let hours: readonly unknown[] = [];
    while (hours.length === 0 && Date.now() < deadline) {
      await homeHistory.add("default", [batch], now);
      hours = await homeHistory.stretches("default", of, HOME_HISTORY_HOUR_S, before, before + 1);
      if (hours.length === 0) await delay(100);
    }
    await store.close();
    expect(hours).toHaveLength(1);
    await say("u3", "How was the pantry this year?");
    await waitFor(() => requests.length === 6);
    const year = JSON.stringify(requests[5]?.messages);
    expect(year).toContain("monthsNotKnown");
    expect(year).toContain("3.7");
    expect(pages.get(hall)?.at(-1)).toEqual({ page: "span", room: "Pantry", reading: "temperature", days: 30 });
    expect(logged.join("\n")).not.toMatch(/Pantry|21\.5/u);
  });

  it("have what each room draws among them, where a person turned that on: asked for, it opens, and only there is it told", async () => {
    const directory = directories.create();
    const PLUGS = ["fake:home/1", "fake:home/2"] as const;
    const fake = fakeThings(
      "fake:home",
      PLUGS.map((id) => fakePlug(id)),
    );
    const requests: ModelRequest[] = [];
    const ask = (id: string) => ({ text: "", toolCalls: [{ id, name: "home.power", input: { room: "living room" } }] });
    const answers = createFixtureModel({ turns: [{ text: "I cannot say." }, ask("p1"), { text: "Two hundred and thirty watts." }] });
    const model = {
      ...answers,
      stream: async (...given: Parameters<typeof answers.stream>) => {
        requests.push(given[0]);
        return await answers.stream(...given);
      },
    };
    const logged: string[] = [];
    const handle = await serve(
      fixtureServeOptions(directory, {
        logger: { level: "debug", sink: (line) => void logged.push(JSON.stringify(line)) },
        thingProviders: [fake.provider],
      }),
      { dataDirectory: directory, drainDeadlineMs: 2_000 },
      { stdout: (text) => void logged.push(text), stderr: (text) => void logged.push(text), isTty: false },
      { modelOverride: model },
    );
    running.push(() => handle.shutdown("test cleanup"));
    const tavi = async (...argv: string[]): Promise<string> => {
      const io = capture();
      expect(await main([...argv, "--data-dir", directory], { io: io.io }), io.err()).toBe(EXIT.ok);
      return io.out();
    };
    await tavi("device", "add", "hall");
    for (const [n, id] of PLUGS.entries())
      await tavi("home", "place", id, "--room", "Living room", "--name", ["TV", "lamp"][n] ?? "", "--remember", "month");
    fake.says(PLUGS[0], "2", "power", 200_000);
    fake.says(PLUGS[1], "2", "power", 30_000);
    const hall = await watcher(directory, "hall");
    const device = devices.get(hall);
    if (device === undefined) throw new Error("nobody watches");
    await device.request("device", { action: "settings", capabilities: { kinds: [], home: true } } as never, "settings");
    const say = async (id: string, text: string): Promise<void> => {
      const answer = await device.request("device", { action: "utterance", utteranceId: id, text } as never, id);
      expect(answer.ok, JSON.stringify(answer)).toBe(true);
    };
    const ends = async (count: number): Promise<void> =>
      await waitFor(() => spoken.get(hall)?.filter((kind) => kind === "task.completed").length === count);
    await say("u1", "Show me the living room's power.");
    await ends(1);
    expect(JSON.stringify(requests[0]?.tools)).not.toContain("home_power");
    expect(hall.every(({ rooms }) => rooms.length === 0)).toBe(true);

    expect(await tavi("device", "shows", "hall", "--asked", "power")).toMatch(
      /five minutes: power\nWhoever asks it is told what the home, .* which says when somebody is in\.\n$/u,
    );
    await delay(500);
    expect(hall.every(({ rooms }) => rooms.length === 0)).toBe(true);
    await say("u2", "Show me the living room's power.");
    await waitFor(() => pages.get(hall)?.length === 1);
    expect(pages.get(hall)).toEqual([{ page: "line", room: "Living room", reading: "of:homePower" }]);
    const others = [{ reading: "of:homePower", now: 230, digits: 0 }];
    expect(hall.at(-1)).toMatchObject({
      ...{ rooms: [{ name: "Living room", others }], kept: ["of:homePower"] },
      measures: [{ reading: "of:homePower", title: "Power", unit: "W" }],
    });
    await ends(2);
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain("onScreenNow");
    // Its chart is of both: of these ten minutes, some seconds of which they drew 16 W.
    const last = async (): Promise<number> =>
      (await charts.get(hall)?.({ room: "Living room", reading: "of:homePower", ago: 0 }))?.day?.at(-1) ?? 0;
    await waitFor(async () => (await last()) > 30);
    fake.says(PLUGS[0], "2", "power", 0);
    await waitFor(() => hall.at(-1)?.rooms[0]?.others?.[0]?.now === 30);
    expect(logged.join("\n")).not.toMatch(/Living room|TV/u);
  });
});
