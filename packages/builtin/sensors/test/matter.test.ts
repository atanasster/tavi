import { waitFor } from "@tavi/test-support";
import type { AddressInfo } from "node:net";

import { describe, expect, it } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";

import { createMatterSource, matterFact, matterObservation } from "../src/index.js";
import { collect, ignoring, servers, stopAtFirstWait } from "./support.js";

/** Node 4: an occupancy sensor on endpoint 1 and a contact sensor on endpoint 2. Node 7: a leak detector and a switch. */
const NODES = [
  {
    node_id: 4,
    available: true,
    attributes: {
      "1/29/0": [{ "0": 263, "1": 1 }],
      "1/1030/0": 1,
      "2/29/0": [{ "0": 21, "1": 1 }],
      "2/69/0": true,
      "3/1026/0": 2146,
    },
  },
  {
    node_id: 7,
    attributes: {
      "1/29/0": [{ deviceType: 67, revision: 1 }],
      "1/69/0": false,
      "2/59/1": 0,
      "2/1024/0": 30_001,
    },
  },
];

/**
 * A scripted matterjs-server in the test process: its server information on connect, then `start_listening` answered
 * with every node, as the real one does; `send` sends an event, `fail` makes it refuse to listen, and `hangs` answer no more.
 */
async function scriptedMatterServer(options: { readonly fail?: boolean; hangs?: boolean } = {}) {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const sockets: WebSocket[] = [];
  const commands: unknown[] = [];
  server.on("connection", (socket, request) => {
    expect(request.url).toBe("/ws");
    sockets.push(socket);
    socket.send(
      JSON.stringify({ fabric_id: 1, compressed_fabric_id: 2, schema_version: 11, min_supported_schema_version: 9, sdk_version: "x" }),
    );
    socket.on("message", (raw) => {
      const message = JSON.parse(String(raw)) as { message_id: string; command: string };
      commands.push(message);
      if (options.hangs === true) return;
      if (message.command === "server_info")
        socket.send(JSON.stringify({ message_id: message.message_id, result: { schema_version: 11 } }));
      if (message.command !== "start_listening") return;
      socket.send(
        JSON.stringify(
          options.fail === true
            ? { message_id: message.message_id, error_code: 3, details: "not ready" }
            : { message_id: message.message_id, result: NODES },
        ),
      );
    });
  });
  const port = (server.address() as AddressInfo).port;
  return {
    url: `ws://127.0.0.1:${String(port)}/ws`,
    commands,
    send: (message: unknown) => {
      for (const socket of sockets) socket.send(JSON.stringify(message));
    },
    dropAll: () => {
      for (const socket of sockets) socket.terminate();
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.terminate();
        server.close(() => resolve());
      }),
  };
}

describe("the Matter mapping", () => {
  const attributes = (entries: Record<string, unknown>) => new Map(Object.entries(entries));

  it("maps each cluster to its kind, a boolean state by the endpoint's device type", () => {
    expect(matterObservation(attributes({ "1/1030/0": 1 }), "1", 1030, 0, false)).toEqual({ kind: "presence.entered" });
    expect(matterObservation(attributes({ "1/1030/0": 0 }), "1", 1030, 0, false)).toEqual({ kind: "presence.left" });
    const contact = { "1/29/0": [{ "0": 21, "1": 1 }] };
    expect(matterObservation(attributes({ ...contact, "1/69/0": true }), "1", 69, 0, false)).toEqual({ kind: "contact.closed" });
    expect(matterObservation(attributes({ ...contact, "1/69/0": false }), "1", 69, 0, false)).toEqual({ kind: "contact.opened" });
    // A rain sensor's boolean state is no door.
    expect(matterObservation(attributes({ "1/29/0": [{ "0": 68, "1": 1 }], "1/69/0": true }), "1", 69, 0, false)).toBeUndefined();
    const leak = { "1/29/0": [{ "0": 67, "1": 1 }] };
    expect(matterObservation(attributes({ ...leak, "1/69/0": true }), "1", 69, 0, false)).toEqual({ kind: "safety.water" });
    expect(matterObservation(attributes({ ...leak, "1/69/0": false }), "1", 69, 0, false)).toBeUndefined();
    expect(matterObservation(attributes({ "1/92/1": 2 }), "1", 92, 1, false)).toEqual({ kind: "safety.smoke" });
    expect(matterObservation(attributes({ "1/92/2": 1 }), "1", 92, 2, false)).toEqual({ kind: "safety.co" });
    expect(matterObservation(attributes({ "1/92/1": 0 }), "1", 92, 1, false)).toBeUndefined();
    expect(matterObservation(attributes({ "1/1024/0": 30_001 }), "1", 1024, 0, false)).toEqual({
      kind: "env.reading",
      data: { quantity: "illuminanceLux", value: 1000 },
    });
    expect(matterObservation(attributes({ "1/1026/0": 2146 }), "1", 1026, 0, false)).toEqual({
      kind: "env.reading",
      data: { quantity: "temperatureC", value: 21.5 },
    });
    expect(matterObservation(attributes({ "1/1029/0": 4512 }), "1", 1029, 0, false)).toEqual({
      kind: "env.reading",
      data: { quantity: "humidityPct", value: 45.1 },
    });
  });

  it("takes a switch's position as a press only when it changes from rest", () => {
    expect(matterObservation(attributes({ "1/59/1": 1 }), "1", 59, 1, false)).toBeUndefined();
    expect(matterObservation(attributes({ "1/59/1": 1 }), "1", 59, 1, true)).toEqual({ kind: "button.pressed" });
    expect(matterObservation(attributes({ "1/59/1": 0 }), "1", 59, 1, true)).toBeUndefined();
  });
});

describe("the Matter source", () => {
  it("listens after the server's information, says the listed endpoints' state and each change, and goes down when dropped", async () => {
    const server = await scriptedMatterServer();
    servers.push(server);
    const source = createMatterSource({
      url: server.url,
      endpoints: ["4/1", "4/2", "7/1", "7/2", "not-an-endpoint"],
      now: () => new Date("2026-12-03T12:00:00.000Z"),
      sleep: async () => {},
    });
    const { emitted, down, controller, running } = collect(source);
    await waitFor(() => emitted.length === 3);
    expect(server.commands).toEqual([{ message_id: "listen", command: "start_listening" }]);
    // 4/3's temperature was not listed; 7/1's dry leak detector and 7/2's switch at rest say nothing.
    expect(emitted.map(({ sensor, kind, data }) => [sensor, kind, data])).toEqual([
      ["matter:4/1", "presence.entered", undefined],
      ["matter:4/2", "contact.closed", undefined],
      ["matter:7/2", "env.reading", { quantity: "illuminanceLux", value: 1000 }],
    ]);
    expect(source.status()).toMatchObject({ state: "connected", sensors: 4 });

    server.send({ event: "attribute_updated", data: [4, "2/69/0", false] });
    server.send({ event: "attribute_updated", data: [7, "2/59/1", 1] });
    server.send({ event: "attribute_updated", data: [7, "1/69/0", true] });
    server.send({ event: "attribute_updated", data: [4, "3/1026/0", 2500] });
    await waitFor(() => emitted.length === 6);
    expect(emitted.slice(3).map(({ sensor, kind }) => [sensor, kind])).toEqual([
      ["matter:4/2", "contact.opened"],
      ["matter:7/2", "button.pressed"],
      ["matter:7/1", "safety.water"],
    ]);

    // A quick press is an event, with or without its position seen changing; one on an endpoint not listed is not read.
    server.send({ event: "node_event", data: { node_id: 7, endpoint_id: 2, cluster_id: 59, event_id: 1, data: { newPosition: 1 } } });
    server.send({ event: "node_event", data: { node_id: 7, endpoint_id: 3, cluster_id: 59, event_id: 1, data: { newPosition: 1 } } });
    await waitFor(() => emitted.length === 7);
    expect(emitted[6]).toMatchObject({ sensor: "matter:7/2", kind: "button.pressed" });

    // A node that comes back says only what changed.
    server.send({ event: "node_updated", data: { ...NODES[0], attributes: { ...NODES[0]?.attributes, "1/1030/0": 0 } } });
    await waitFor(() => emitted.length >= 9);
    expect(emitted.slice(7).map(({ sensor, kind }) => [sensor, kind])).toEqual([
      ["matter:4/1", "presence.left"],
      ["matter:4/2", "contact.closed"],
    ]);

    server.dropAll();
    await waitFor(() => down.length > 0);
    expect(down[0]).toEqual(["matter:4/1", "matter:4/2", "matter:7/1", "matter:7/2"]);
    controller.abort();
    await running;
  });

  it("says that a sensor is heard for as long as its node answers, and when that ends", async () => {
    const options: { hangs?: boolean } = {};
    const server = await scriptedMatterServer(options);
    servers.push(server);
    let again = (): void => {};
    const source = createMatterSource({
      url: server.url,
      endpoints: ["4/2", "7/1"],
      now: () => new Date(),
      sleep: async () => {},
      every: (tick) => {
        again = tick;
        return () => {};
      },
    });
    const { heard, silent, down, controller, running } = collect(source);
    await waitFor(() => heard.some(({ fact }) => fact?.is === "water"));
    expect(heard).toContainEqual({ sensor: "matter:4/2", fact: { is: "contact", open: false }, ageMs: 0 });
    // Dry, which no observation says.
    expect(heard).toContainEqual({ sensor: "matter:7/1", fact: { is: "water", on: false }, ageMs: 0 });
    server.send({ event: "node_updated", data: { ...NODES[1], available: false } });
    await waitFor(() => silent.length === 1);
    expect(silent).toEqual(["matter:7/1"]);
    // What the server holds of it is what it last heard, whenever that was.
    const held = { sensor: "matter:7/1", fact: { is: "water", on: false } };
    expect(heard.at(-1)).toEqual(held);
    const shut = { sensor: "matter:4/2", fact: { is: "contact", open: false }, ageMs: 0 };
    let before = heard.length;
    again();
    await waitFor(() => heard.length === before + 2);
    expect(heard.slice(before)).toEqual([shut, held]);
    server.send({ event: "node_updated", data: { ...NODES[1], available: true } });
    await waitFor(() => heard.length === before + 3);
    expect(heard.at(-1)).toEqual({ ...held, ageMs: 0 });
    // It says that it does not know.
    const known = silent.length;
    server.send({ event: "attribute_updated", data: [7, "1/69/0", null] });
    await waitFor(() => silent.length === known + 1);
    server.send({ event: "attribute_updated", data: [7, "1/69/0", false] });
    await waitFor(() => heard.length === before + 4);
    // One that was taken away is not heard, however long the server runs on.
    server.send({ event: "endpoint_removed", data: { node_id: 4, endpoint_id: 2 } });
    server.send({ event: "node_removed", data: 7 });
    await waitFor(() => silent.length === known + 3);
    expect(silent.slice(known)).toEqual(["matter:7/1", "matter:4/2", "matter:7/1"]);
    before = heard.length;
    again();
    await waitFor(() => silent.length === known + 4);
    expect(heard).toHaveLength(before);
    // A server that answers no more says of nobody that they are away.
    options.hangs = true;
    again();
    expect(down).toEqual([]);
    again();
    await waitFor(() => down.length > 0);
    controller.abort();
    await running;
  });

  it("reads an alarm that is over, and nothing of a cluster no page shows", () => {
    const attributes = new Map<string, unknown>([
      ["1/92/1", 0],
      ["1/92/2", 2],
      ["1/1026/0", 2146],
      ["1/1029/0", 4_500],
      ["1/1024/0", 1],
      ["1/1030/0", 0],
    ]);
    expect(matterFact(attributes, "1", 92, 1)).toEqual({ is: "smoke", on: false });
    expect(matterFact(attributes, "1", 92, 2)).toEqual({ is: "co", on: true });
    expect(matterFact(attributes, "1", 92, 3)).toBeUndefined();
    expect(matterFact(attributes, "1", 1026, 0)).toEqual({ is: "temperature", value: 21.5 });
    expect(matterFact(attributes, "1", 1029, 0)).toEqual({ is: "humidity", value: 45 });
    expect(matterFact(attributes, "1", 1024, 0)).toBeUndefined();
    expect(matterFact(attributes, "1", 1030, 0)).toEqual({ is: "presence", there: false });
  });

  it("says when the server will not listen, and tries again", async () => {
    const server = await scriptedMatterServer({ fail: true });
    servers.push(server);
    const { controller, waits, sleep } = stopAtFirstWait();
    const source = createMatterSource({
      url: server.url,
      endpoints: ["4/1"],
      now: () => new Date(),
      sleep,
    });
    await source.start(ignoring, controller.signal);
    expect(source.status()).toEqual({ state: "down", sensors: 1, reason: "the server refused to listen: not ready" });
    expect(waits).toEqual([1_000]);
  });
});
