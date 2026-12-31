import { get } from "node:https";
import { connect } from "node:net";
import { connect as secure } from "node:tls";

import { encodeLinkFrame, LINK_JPEG_MAX_BYTES, type LinkClientMessage, type LinkErrorCode, type LinkHeader } from "@tavi/contracts";
import { freePort, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

import type { LinkConnection } from "../../src/features/door/connection.js";
import type { LinkTimes } from "../../src/features/door/pulse.js";
import { openDoorListener } from "../../src/features/door/listener.js";
import { dialDoor, household, listens, type DialOptions } from "../support/link-client.js";

const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
});

const HEADER: LinkHeader = { channel: "still", slot: 0, last: false, tick: 1, ageMs: 5, ref: 7 };
/** A picture of `length` bytes, as far as the link looks at one. */
const jpeg = (length: number): Uint8Array => {
  const bytes = new Uint8Array(length);
  bytes.set([0xff, 0xd8]);
  return bytes;
};

/** What a plain request at the link's own path is answered. */
const asked = async (port: number, ca: string): Promise<number | undefined> =>
  await new Promise((resolve, reject) => {
    get({ host: "127.0.0.1", port, path: "/link", ca, servername: "tavi-door", agent: false }, (response) =>
      resolve(response.resume().statusCode),
    ).once("error", reject);
  });

/** A door listening on this computer, and what each client that connected said. */
async function door(times?: LinkTimes, upgradeMs?: number) {
  const port = await freePort();
  const { root, tls } = household();
  const seen = {
    connections: [] as LinkConnection[],
    messages: [] as LinkClientMessage[],
    frames: [] as (readonly [LinkHeader, number])[],
    refused: [] as LinkErrorCode[],
    closed: 0,
    log: [] as string[],
  };
  const listener = openDoorListener({
    onConnection: (connection) => {
      seen.connections.push(connection);
      connection.read({
        message: (message) => seen.messages.push(message),
        frame: (header, payload) => seen.frames.push([header, payload.byteLength]),
        refused: (error) => seen.refused.push(error),
        closed: () => (seen.closed += 1),
      });
    },
    log: (line) => seen.log.push(line),
    times,
    upgradeMs,
  });
  running.push(listener.stop);
  listener.present(tls);
  expect(await listener.listen(port, ["127.0.0.1"])).toEqual([]);
  const dial = async (options?: DialOptions) => {
    const client = await dialDoor(port, root.certificate, options);
    running.push(() => client.socket.terminate());
    return client;
  };
  return { port, root, tls, listener, seen, dial };
}

describe("the door's listener", () => {
  it("keeps a client that answers its pings, and lets go of one that is silent", async () => {
    const { seen, dial } = await door({ pingMs: 20, silentMs: 1_000 });
    const lively = await dial();
    const silent = await dial({ answers: false });
    await silent.closed;
    expect(silent.messages.filter((message) => message.type === "ping").map((ping) => ping["n"])).toEqual(
      expect.arrayContaining([1, 2, 3]),
    );
    expect(lively.socket.readyState).toBe(WebSocket.OPEN);
    expect(seen.closed).toBe(1);
    expect(seen.connections[0]?.from).toBe("127.0.0.1");
    expect(seen.connections[0]?.halfTripMs()).toBeGreaterThan(0);
    expect(seen.connections[1]?.send({ type: "hush" })).toBe(false);
  });

  it("reads messages and frames, and says what it could not read", async () => {
    const { seen, dial } = await door();
    const client = await dial();
    client.send({ type: "line", id: "base", text: "x" });
    client.send({ type: "line", id: "base", text: "x", loud: true });
    client.send({ type: "hello", link: 3 });
    client.socket.send("not json");
    client.socket.send(encodeLinkFrame(HEADER, jpeg(LINK_JPEG_MAX_BYTES)));
    client.socket.send(encodeLinkFrame(HEADER, new Uint8Array(4)));
    client.socket.send(new Uint8Array(3));
    await waitFor(() => seen.refused.length === 5);
    expect(seen.messages).toEqual([{ type: "line", id: "base", text: "x" }]);
    expect(seen.refused).toEqual(["malformed", "version", "malformed", "malformed", "malformed"]);
    expect(seen.frames).toEqual([[HEADER, LINK_JPEG_MAX_BYTES]]);
    seen.connections[0]?.close("order");
    expect(await client.closed).toBe(1005);
    expect(client.messages.at(-1)).toEqual({ type: "error", error: "order", fatal: true });
  });

  it("closes a connection whose message is over the link's limit", async () => {
    const { seen, dial } = await door();
    const client = await dial();
    client.socket.send(new Uint8Array(16 + LINK_JPEG_MAX_BYTES + 1));
    expect(await client.closed).toBe(1009);
    await waitFor(() => seen.closed === 1);
    expect(seen.frames).toEqual([]);
  });

  it("lets go of a client that does not read what it is sent", async () => {
    const { seen, dial } = await door();
    const client = await dial();
    client.socket.pause();
    const [connection] = seen.connections;
    let sent = 0;
    while (sent < 1_000 && connection?.sendFrame({ ...HEADER, channel: "sound-out" }, new Uint8Array(32_000)) === true) sent += 1;
    expect(sent).toBeLessThan(1_000);
    expect(seen.closed).toBe(1);
  });

  it("answers at /link alone, to no page, and shows nothing to whoever asks for one", async () => {
    const { port, root, seen, dial } = await door();
    await expect(dial({ path: "/" })).rejects.toThrow();
    await expect(dial({ path: "/link?token=1" })).rejects.toThrow();
    await expect(dial({ headers: { origin: "https://example.com" } })).rejects.toThrow();
    expect(await asked(port, root.certificate)).toBe(404);
    expect(seen.connections).toEqual([]);
  });

  it("listens only where it is told, says which addresses it could not have, and lets everybody go when it stops", async () => {
    const { port, listener, dial, seen } = await door();
    const client = await dial();
    const other = await freePort();
    expect(await listener.listen(other, ["127.0.0.1", "10.255.254.254"])).toEqual(["10.255.254.254"]);
    expect(seen.log.at(-1)).toContain("could not listen on 10.255.254.254");
    expect([await listens(port), await listens(other)]).toEqual([false, true]);
    // Whoever was connected at the port before is not cut off by the move.
    expect(client.socket.readyState).toBe(WebSocket.OPEN);
    listener.stop();
    await client.closed;
    expect(await listens(other)).toBe(false);
  });

  it("says once that it could not have an address, until it is told to stop", async () => {
    const { port, listener, seen } = await door();
    const misses = (): number => seen.log.filter((line) => line.includes("could not listen")).length;
    for (let look = 0; look < 3; look += 1)
      expect(await listener.listen(port, ["127.0.0.1", "10.255.254.254"])).toEqual(["10.255.254.254"]);
    expect(misses()).toBe(1);
    listener.stop();
    await listener.listen(port, ["10.255.254.254"]);
    expect(misses()).toBe(2);
  });

  it("lets go of a client still in its handshake when it stops, and opens nothing more", async () => {
    const { port, root, listener, seen } = await door();
    const raw = connect(port, "127.0.0.1");
    running.push(() => raw.destroy());
    await new Promise((resolve) => raw.once("connect", resolve));
    // Taken by the server too, not only by the system.
    await expect(asked(port, root.certificate)).resolves.toBe(404);
    listener.stop();
    const shaken = await new Promise<string>((resolve) => {
      const socket = secure({ socket: raw, ca: root.certificate, servername: "tavi-door" }, () => resolve("secured"));
      socket.once("error", () => resolve("refused"));
      socket.once("close", () => resolve("refused"));
    });
    expect(shaken).toBe("refused");
    expect(seen.connections).toEqual([]);

    const opening = listener.listen(port, ["127.0.0.1", "::1"]);
    listener.stop();
    expect(await opening).toEqual(["127.0.0.1", "::1"]);
    expect(await listens(port)).toBe(false);
  });

  it("lets go of a client that asks for nothing", async () => {
    const { port, root } = await door(undefined, 200);
    const socket = secure({ port, host: "127.0.0.1", ca: root.certificate, servername: "tavi-door" });
    socket.on("error", () => undefined);
    await new Promise((resolve) => socket.once("secureConnect", resolve));
    socket.resume();
    await new Promise((resolve) => socket.once("close", resolve));
  });
});
