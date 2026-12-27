import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import {
  DEVICE_DISCOVERY_FILE,
  DEVICE_TOKEN_FILE,
  DeviceClientEventSchema,
  DeviceDiscoverySchema,
  HOME_HISTORY_STEP_S,
  type ClientEvent,
  type DeviceHome,
} from "@tavi/contracts";
import { createIpcClient, DatabaseClient } from "@tavi/runtime";
import { capture, delay, temporaryDirectories, waitFor } from "@tavi/test-support";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { afterEach, describe, expect, it } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";

import { EXIT, main } from "../../src/main.js";
import { namedDeviceFolder } from "../../src/features/device/named.js";
import { serve } from "../../src/server/serve.js";
import { fixtureServeOptions } from "../support/serve-fixture.js";

/** A real owner, a home system it reads, and the screens of two devices: from the command that names a sensor to the glass. */

const directories = temporaryDirectories({ prefix: "tavi-home-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
});

/** A leak detector on endpoint 1, a contact sensor on 2 and a thermometer on 3. */
const NODE = {
  node_id: 4,
  available: true,
  attributes: {
    "1/29/0": [{ "0": 67, "1": 1 }],
    "1/69/0": false,
    "2/29/0": [{ "0": 21, "1": 1 }],
    "2/69/0": true,
    "3/1026/0": 2146,
  },
};

/** A Matter server in this process, as the real one speaks; `send` sends an event. */
async function matterServer(): Promise<{ readonly url: string; readonly send: (event: string, data: unknown) => void }> {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const sockets = new Set<WebSocket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.send(JSON.stringify({ fabric_id: 1, schema_version: 11, min_supported_schema_version: 9, sdk_version: "x" }));
    socket.on("message", (raw) => {
      const { message_id, command } = JSON.parse(String(raw)) as { message_id: string; command: string };
      if (command === "start_listening") socket.send(JSON.stringify({ message_id, result: [NODE] }));
    });
  });
  running.push(async () => {
    for (const socket of sockets) socket.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return {
    url: `ws://127.0.0.1:${String((server.address() as AddressInfo).port)}/ws`,
    send: (event, data) => {
      for (const socket of sockets) socket.send(JSON.stringify({ event, data }));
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
  client.onEvent(({ event }) => {
    DeviceClientEventSchema.parse(event);
    const { kind, ...rest } = event as ClientEvent;
    if (kind !== "device.home") return;
    const { rooms, doors, alarms } = rest as unknown as DeviceHome;
    homes.push({ rooms, doors, alarms });
  });
  await client.request("device", { action: "watch", camera: false } as never, `watch-${id}`);
  return homes;
}

describe("a home's sensors on a device's screen", () => {
  it("come from the home system by the names a person gave them, a leak within two seconds, and only what was turned on", async () => {
    const directory = directories.create();
    const home = await matterServer();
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

    await tavi("sensor", "source", "add", "matter", "--url", home.url, "--entity", "4/3");
    await tavi("sensor", "place", "4/1", "--is", "water", "--name", "Under the sink", "--room", "Pantry");
    await tavi("sensor", "place", "4/2", "--is", "door", "--name", "Garden gate");
    await tavi("sensor", "place", "4/3", "--is", "temperature", "--room", "Pantry");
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
    home.send("attribute_updated", [4, "1/69/0", true]);
    await waitFor(() => hall.at(-1)?.alarms[0]?.state === "alarm");
    expect(performance.now() - wetAt).toBeLessThan(2_000);

    // Its battery is out: whatever it said last, it is not dry.
    home.send("attribute_updated", [4, "1/69/0", false]);
    await waitFor(() => hall.at(-1)?.alarms[0]?.state === "fine");
    home.send("node_updated", { ...NODE, available: false });
    await waitFor(() => hall.at(-1)?.alarms[0]?.state === "lost");

    await tavi("device", "shows", "hall", "--kinds", "none");
    await waitFor(() => hall.at(-1)?.alarms.length === 0);
    expect(hall.at(-1)).toEqual(nothing);
    expect(JSON.stringify(hall)).not.toContain("gate");
    expect(desk).toEqual([nothing]);
    expect(older).toEqual([]);
    expect(logged.join("\n")).not.toMatch(/Pantry|sink|gate|21\.5/u);
  });

  it("are remembered by an owner that was told to, from the first reading to the last before it stops", async () => {
    const directory = directories.create();
    const home = await matterServer();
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
    await tavi("sensor", "source", "add", "matter", "--url", home.url, "--entity", "4/3");
    await tavi("sensor", "place", "4/3", "--is", "temperature", "--room", "Pantry");
    const written = async (): Promise<readonly number[]> => {
      const store = await DatabaseClient.open({
        databasePath: join(directory, "tavi.sqlite"),
        artifactsDirectory: join(directory, "artifacts"),
      });
      try {
        const { workspaceSettings, homeHistory } = store.asPort().repositories;
        const { settings } = await workspaceSettings.get("default");
        const sensor = settings.sensorHome?.sensors[0]?.sensor ?? "";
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
    home.send("attribute_updated", [4, "3/1026/0", 1950]);
    await delay(300);
    home.send("attribute_updated", [4, "3/1026/0", 2210]);
    await delay(300);
    await owner.shutdown("the last is saved");
    const seen = await written();
    expect([Math.min(...seen), Math.max(...seen)]).toEqual([195, 221]);
    expect(logged.join("\n")).not.toMatch(/Pantry|19\.5|22\.1/u);
  });
});
