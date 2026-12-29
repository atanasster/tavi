import { X509Certificate } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";

import type { Connection } from "@tavi/client/node";
import {
  canonicalJson,
  decodeLinkLine,
  DISPLAY_MAX_SINKS,
  encodeLinkFrame,
  encodeLinkLine,
  encodeMotionFrame,
  LINK_MAX_LINE,
  LinkServerMessageSchema,
  TODO_ALLOW_RULE_ID,
  type DoorName,
  type DoorStatus,
  type JoinTicket,
  type ModelPort,
} from "@tavi/contracts";
import { REMOTE_MIRROR_FILE, sha256Hex } from "@tavi/node-kit";
import { ipcPaths } from "@tavi/runtime";
import { capture, delay, freePort, needsPosix, waitFor } from "@tavi/test-support";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { describe, expect, it, vi } from "vitest";

import { JOIN_UNIT } from "../../../../packages/contracts/test/fixtures/join-vectors.mjs";

import { EXIT, main } from "../../src/main.js";
import { parseArgs } from "../../src/cli/parse.js";
import {
  createDoorSecretStore,
  createLocalCredentialStore,
  HOUSEHOLD_ROOT_REF,
  listCredentialRefs,
  plainCredentialStoreWarning,
} from "../../src/features/credentials/store.js";
import { cameraFrameOf } from "../../src/features/device/camera.js";
import { confirmsInForce } from "../../src/features/device/declared.js";
import { connectToDevice } from "../../src/features/device/endpoint-client.js";
import { startSimulatedController } from "../../src/features/device/motion-sim.js";
import { controllerCheckSocket, controllerSocket } from "../../src/features/door/motion-tunnel.js";
import { namedDeviceFolder } from "../../src/features/device/named.js";
import { discoveryDialer } from "../../src/server/owner-dialer.js";
import { closeAll, CODE, onNetwork, simulatedUnit } from "../join/unit.js";
import { addDevices } from "../support/named-devices.js";
import { declares, deviceCommand, directories, door, greenhouse, joined, rootOf, running, serving } from "../support/door-home.js";
import { hubOwner } from "../support/hub-owner.js";
import { dialDoor, listens } from "../support/link-client.js";
import { localVision, lookingModel } from "../support/looking-model.js";
import { hasPython, ptyBoard } from "../support/pty-board.js";

/** A board of the greenhouse with keys and a button, once the owner answers what is typed on it. */
async function typing(home: Awaited<ReturnType<typeof greenhouse>>, client: string, shows: readonly object[] = []) {
  const board = await joined(home, client, [...shows, { cap: "text" }, { cap: "input", id: client, control: "button" }]);
  const replies = (id: number) => board.messages.filter((message) => message.type === "reply" && message["id"] === id);
  const over = async (id: number) => await waitFor(() => replies(id).at(-1)?.["last"] === true);
  const reply = (id: number) =>
    replies(id)
      .map((message) => message["text"])
      .join("");
  const said = (id: number) => board.messages.findLast((message) => message.type === "said" && message["id"] === id)?.["result"];
  // The owner is asked as soon as it has the device's session.
  await waitFor(async () => {
    const asked = board.messages.length;
    board.send({ type: "say", id: 1, text: "What time is it?", lang: "en" });
    await waitFor(() => board.messages.slice(asked).some(({ type }) => type === "said"));
    return said(1) === "answered";
  });
  await over(1);
  return { board, said, reply, over };
}

describe("tavi door", () => {
  it("takes each action's own flags", () => {
    expect(parseArgs(["door", "on", "--listen", "192.168.1.5, 10.0.0.2", "--port", "9500"])).toMatchObject({
      command: "door",
      door: { action: "on", listen: ["192.168.1.5", "10.0.0.2"], port: 9500 },
    });
    expect(parseArgs(["door", "serve", "--windowless"])).toMatchObject({ door: { action: "serve", windowless: true } });
    expect(parseArgs(["door", "name", "Our home"])).toMatchObject({ door: { action: "name", name: "Our home" } });
    expect(parseArgs(["door", "name", "--default"])).toMatchObject({ door: { action: "name", name: null } });
    expect(() => parseArgs(["door", "name", "Our", "home"])).toThrow("put quotes around");
    expect(() => parseArgs(["door", "name", "Home", "--default"])).toThrow("--default goes with no name");
    expect(() => parseArgs(["door"])).toThrow("door needs an action");
    expect(() => parseArgs(["door", "open"])).toThrow("Unknown door action");
    expect(() => parseArgs(["door", "off", "--port", "9500"])).toThrow("door off does not accept --port");
    expect(() => parseArgs(["door", "renew", "--force"])).toThrow("--force goes with --finish");
    expect(() => parseArgs(["door", "on", "--port", "80"])).toThrow("--port must be a port number from 1024");
    expect(() => parseArgs(["door", "on", "--listen", "study.local"])).toThrow("--listen must be auto, or addresses");
  });

  it("is turned on and off with no owner running, for the next one", async () => {
    const directory = directories.create();
    expect((await door(directory, "status")).out).toContain("The door is off");
    const on = await door(directory, "on", "--listen", "10.255.254.254");
    expect(on.code).toBe(EXIT.ok);
    expect(on.out).toContain("  10.255.254.254:9443\n");
    expect(on.out).toContain("run `tavi serve` and `tavi door serve`");
    expect((await door(directory, "on", "--listen", "0.0.0.0")).code).not.toBe(EXIT.ok);
    expect(JSON.parse((await door(directory, "status", "--format", "json")).out)).toMatchObject({ on: true, listen: ["10.255.254.254"] });
    expect((await door(directory, "off")).out).toContain("The door is off");
  });

  it("listens while it is on, for whoever trusts the household's root, and not a moment after it is off", async () => {
    const directory = directories.create();
    await hubOwner(directory, running);
    const port = await freePort();
    const listener = serving(directory);
    expect((await door(directory, "status")).out).toContain("The door is off");
    expect(await listens(port)).toBe(false);

    // Told by the owner, which waits until it is open.
    const on = await door(directory, "on", "--listen", "127.0.0.1", "--port", String(port), "--format", "json");
    await waitFor(async () => await listens(port));
    expect(JSON.parse(on.out) as DoorStatus).toMatchObject({ on: true, port, addresses: ["127.0.0.1"] });
    expect((await door(directory, "status")).out).toBe(
      `The door is on: your home's boards and sensors reach Tavi at\n  127.0.0.1:${String(port)}\n`,
    );

    // Nobody has joined: each is told so, and let go.
    const hello = { type: "hello", link: 1, client: "ear", class: "W", board: "test", caps: 0 };
    for (const [proof, error] of [
      [{ token: "0".repeat(64) }, "token"],
      [{ pair: "123456" }, "pair"],
    ] as const) {
      const client = await dialDoor(port, await rootOf(directory));
      client.send({ ...hello, ...proof });
      await client.closed;
      expect(client.messages).toContainEqual({ type: "error", error, fatal: true });
    }
    // A unit that asks to be added is told who this is, and that this computer calls nobody back at an address of its own.
    const asks = await dialDoor(port, await rootOf(directory), { trustsAnyone: true });
    asks.send({ type: "asks", link: 1, unit: "0a".repeat(16), port: 80 });
    await asks.closed;
    const { name } = JSON.parse((await door(directory, "name", "--format", "json")).out) as DoorName;
    expect(asks.messages).toEqual([{ type: "asked", server: expect.stringMatching(/^[0-9a-f]{16}$/), name, refused: "unreachable" }]);
    expect((await door(directory, "name", "Our home")).out).toContain("Our home");
    const again = await dialDoor(port, await rootOf(directory), { trustsAnyone: true });
    again.send({ type: "asks", link: 1, unit: "0a".repeat(16), port: 80 });
    await again.closed;
    expect(again.messages).toMatchObject([{ name: "Our home" }]);
    expect((await door(directory, "name", "--default")).out).toContain(name);
    const early = await dialDoor(port, await rootOf(directory));
    early.send({ type: "say", id: 1, text: "hello" });
    await early.closed;
    expect(early.messages).toContainEqual({ type: "error", error: "order", fatal: true });

    const waiting = await dialDoor(port, await rootOf(directory));
    expect((await door(directory, "off")).code).toBe(EXIT.ok);
    await waiting.closed;
    expect(await listens(port)).toBe(false);
    listener.stop();
    expect(await listener.exit).toBe(EXIT.ok);
  });

  it("sees a unit that `tavi device join` handed a ticket, which dialled with no more than it was given", async () => {
    const { port, device } = await greenhouse();
    const unit = simulatedUnit();
    const { at } = await onNetwork(unit);
    const stdin = vi.spyOn(process, "stdin", "get").mockReturnValue(Readable.from([`${CODE}\n`]) as never);
    try {
      const joining = device("join", at);
      await waitFor(() => unit.given !== undefined);
      const { hint, root, token, client } = unit.given as JoinTicket;
      expect(hint).toBe(`127.0.0.1:${String(port)}`);
      const pem = new X509Certificate(Buffer.from(root, "base64")).toString();
      const board = await dialDoor(port, pem);
      const { unit: id, kind, store } = JOIN_UNIT;
      board.send({ type: "hello", link: 1, client, class: "W", board: "esp32-s3", caps: 0, unit: { id, kind, store }, ticket: token });
      const { code, out } = await joining;
      expect(code).toBe(EXIT.ok);
      expect(out).toContain(`let it in with: tavi device accept ${JOIN_UNIT.unit.slice(0, 8)}`);
      const accepted = await device("accept", JOIN_UNIT.unit.slice(0, 8), "--name", "Coach", "--area", "Hall", "--about", "Tells the air.");
      expect(accepted.code).toBe(EXIT.ok);
      await waitFor(() => board.messages.some(({ type }) => type === "welcome"));
      expect((await device("show", "coach")).out).toContain("coach, called Coach, in Hall\n  Tells the air.\n");
    } finally {
      stdin.mockRestore();
      closeAll();
    }
  });

  it("lets a unit in with a ticket, once a person said what it is to be, on the connection it waits on", async () => {
    const { port, root, device } = await greenhouse();
    const given = await device("ticket", "--board", "coach");
    expect([given.code, given.err]).toEqual([EXIT.ok, expect.stringContaining("good for one unit, until ")]);
    const { token: ticket, hint, client } = JSON.parse(given.out) as { token: string; hint: string; client: string };
    expect([hint, client]).toEqual([`127.0.0.1:${String(port)}`, "coach"]);
    const text = canonicalJson({ manifest: 1, device: { model: "coach-one", title: "Comfort coach" } });
    const unit = { id: "0a".repeat(16), kind: "bench", store: "open" };
    const hello = { type: "hello", link: 1, client, class: "W", board: "esp32-s3", caps: 1, unit };
    const says = async (proof: object) => {
      const board = await dialDoor(port, root);
      board.send({ ...hello, ...proof });
      board.send({ type: "cap", cap: "manifest", digest: sha256Hex(text), bytes: text.length });
      return board;
    };
    const board = await says({ ticket });
    await waitFor(() => board.messages.some(({ type }) => type === "waiting"));
    await declares(board, text);
    const spent = await says({ ticket });
    await spent.closed;
    expect(spent.messages).toContainEqual({ type: "error", error: "pair", fatal: true });

    await waitFor(async () => (await device("waiting")).out.includes("Comfort coach"));
    const { out } = await device("waiting");
    const digest = sha256Hex(text).slice(0, 12);
    expect(out).toContain("0a0a0a0a (coach): esp32-s3, built by hand");
    expect(out).toContain("whoever holds it can read your Wi-Fi's password");
    expect(out).toContain(`let it in with: tavi device accept 0a0a0a0a --digest ${digest}`);
    expect((await device("accept", "0b0b")).code).not.toBe(EXIT.ok);
    expect((await device("accept", "0a0a0a0a", "--digest", "0".repeat(12))).code).not.toBe(EXIT.ok);
    const accepted = await device("accept", "0a0a0a0a", "--name", "Coach", "--digest", digest);
    expect([accepted.code, accepted.out]).toEqual([EXIT.ok, expect.stringContaining("coach, called Coach, is a device now")]);
    await waitFor(() => board.messages.some(({ type }) => type === "welcome"));
    expect(board.messages.find(({ type }) => type === "welcome")).toMatchObject({ room: "coach" });
    expect((await device("waiting")).out).toBe("no unit waits for you\n");

    // Its token is good from now on, and until its device is taken out.
    const token = board.messages.find(({ type }) => type === "paired")?.["token"];
    board.socket.close();
    await board.closed;
    const again = await says({ token });
    await waitFor(() => again.messages.some(({ type }) => type === "welcome"));
    const removedAt = Date.now();
    expect((await device("remove", "coach")).out).toContain("coach: told to erase what your home gave it");
    await again.closed;
    expect(Date.now() - removedAt).toBeLessThan(1_000);
    const LET_GO = [{ type: "released" }, { type: "error", error: "token", fatal: true }];
    expect(again.messages.slice(-2)).toEqual(LET_GO);
    // One that was away is told the same as it comes back.
    const late = await says({ token });
    await late.closed;
    expect(late.messages).toEqual(LET_GO);

    // Another takes the place of a board, which is let go for it.
    const join = async (id: string) => {
      const joining = await says({ ticket: (JSON.parse((await device("ticket")).out) as { token: string }).token, unit: { ...unit, id } });
      await waitFor(() => joining.messages.some(({ type }) => type === "waiting"));
      return joining;
    };
    const old = await join("1a".repeat(16));
    expect((await device("accept", "1a1a", "--name", "Hall")).code).toBe(EXIT.ok);
    await waitFor(() => old.messages.some(({ type }) => type === "welcome"));
    const [young, twin] = [await join("1b".repeat(16)), await join(`1b1b${"0".repeat(28)}`)];
    const vague = await device("accept", "1b1b");
    expect([vague.code, vague.err]).toEqual([EXIT.resumeNotApplicable, expect.stringContaining("more than one unit's id begins 1b1b")]);
    const took = (await device("accept", "1b1b1b", "--into", "hall", "--replace", "coach")).out;
    expect(took).toContain("coach is a board of hall now\n  the one it replaces: told to erase");
    await old.closed;
    expect(old.messages.slice(-2)).toEqual(LET_GO);
    await waitFor(() => young.messages.some(({ type }) => type === "welcome"));
    await device("decline", "1b1b");
    await twin.closed;

    // One that is turned away is told so at once.
    const next = (JSON.parse((await device("ticket")).out) as { token: string }).token;
    const other = await says({ ticket: next });
    await waitFor(() => other.messages.some(({ type }) => type === "waiting"));
    expect((await device("decline", "0a0a")).out).toContain("is turned away");
    await other.closed;
    expect(other.messages.slice(-2)).toEqual(LET_GO);

    // One that is reset says so, is gone, and gets its old place back when it joins again.
    young.send({ type: "leaving" });
    await young.closed;
    expect(young.messages.slice(-2)).toEqual(LET_GO);
    expect((await device("show", "hall")).out).toContain("it was reset, and has to join again");
    const back = await join("1b".repeat(16));
    expect((await device("waiting")).out).toContain("it was coach of hall before it was reset");
    const again2 = await device("accept", "1b1b", "--into", "hall", "--replace", "coach");
    expect(again2.out).toContain("coach is a board of hall now");
    expect(again2.out).not.toContain("the one it replaces");
    await waitFor(() => back.messages.some(({ type }) => type === "welcome"));
    expect((await device("show", "hall")).out).not.toContain("it was reset");
    expect((await device("forget", "hall", "coach")).out).toContain("join it again to let it back\n  told to erase");
    await back.closed;
    expect(back.messages.slice(-2)).toEqual(LET_GO);
  });

  it("hands its units a new root while they trust the old, and is under it once they do", async () => {
    let announced = 0;
    const { directory, port, root, device } = await greenhouse(undefined, undefined, () => ({
      announce: () => {
        announced += 1;
        return async () => {};
      },
    }));
    const { token: ticket } = JSON.parse((await device("ticket")).out) as { token: string };
    const hello = {
      type: "hello",
      link: 1,
      client: "coach",
      class: "W",
      board: "esp32-s3",
      caps: 0,
      unit: { id: "0a".repeat(16), kind: "bench", store: "open" },
    };
    const unit = await dialDoor(port, root);
    unit.send({ ...hello, ticket });
    await waitFor(() => unit.messages.some(({ type }) => type === "waiting"));
    const offered = await door(directory, "renew");
    expect([offered.code, offered.out]).toEqual([EXIT.ok, expect.stringContaining("Do not yet: 0a0a0a0a")]);
    await device("accept", "0a0a0a0a");
    await waitFor(() => unit.messages.some(({ type }) => type === "root"));
    expect((await door(directory, "renew", "--finish")).err).toContain("coach/coach");
    const next = Buffer.from(String(unit.messages.find(({ type }) => type === "root")?.["root"]), "base64");
    unit.send({ type: "trusts", root: sha256Hex(next) });
    await waitFor(async () => (await door(directory, "renew")).out.includes("Every board trusts it"));
    expect((await door(directory, "renew", "--finish")).out).toBe("The new certificate is in force.\n");

    // It listens for this computer alone, which is nobody else's to find.
    expect(announced).toBe(0);
    await expect(dialDoor(port, root)).rejects.toThrow();
    // It was let go, to come back under the new one and forget the old.
    await unit.closed;
    expect(unit.messages.at(-1)).toEqual({ type: "error", error: "busy", fatal: true });
    const again = await dialDoor(port, new X509Certificate(next).toString());
    again.send({ ...hello, token: unit.messages.find(({ type }) => type === "paired")?.["token"] });
    await waitFor(() => again.messages.some(({ type }) => type === "welcome"));
    expect(again.messages.some(({ type }) => type === "root")).toBe(false);
  });

  it("lets a board in with a code, knows it by its token, and lets it go with its device", async () => {
    const directory = directories.create();
    await addDevices(directory, ["greenhouse"]);
    await hubOwner(directory, running);
    const port = await freePort();
    const device = deviceCommand(directory);
    expect((await device("pair", "greenhouse")).err).toContain("The door is off");
    await door(directory, "on", "--listen", "127.0.0.1", "--port", String(port));
    expect((await device("pair", "greenhouse")).out).toContain("nothing listens there yet: run `tavi door serve`");
    serving(directory);
    await waitFor(async () => await listens(port));
    expect((await device("pair", "attic")).err).toContain("No device has the id attic");

    const said = await device("pair", "greenhouse");
    expect(said.out).toContain(`the board dials wss://127.0.0.1:${String(port)}/link`);
    const pair = /the code (\d{6})/.exec(said.out)?.[1];
    // What a person gives the board is what the door shows itself under.
    const root = (await door(directory, "root")).out;
    const hello = { type: "hello", link: 1, client: "ear", class: "W", board: "test", caps: 0 };
    const board = await dialDoor(port, root);
    board.send({ ...hello, pair });
    const said1 = (type: string, from = board) => from.messages.find((message) => message.type === type);
    await waitFor(() => said1("welcome") !== undefined);
    expect(said1("welcome")).toEqual({ type: "welcome", room: "greenhouse", hub: 1 });
    const token = said1("paired")?.["token"];
    expect((await device("list")).out).toContain("\tboards: ear");
    board.socket.close();
    await board.closed;

    // The code was for one board; the token is for this one alone.
    for (const [proof, error] of [
      [{ pair }, "pair"],
      [{ client: "eye", token }, "token"],
    ] as const) {
      const other = await dialDoor(port, root);
      other.send({ ...hello, ...proof });
      await other.closed;
      expect(other.messages).toContainEqual({ type: "error", error, fatal: true });
    }
    const back = await dialDoor(port, root);
    back.send({ ...hello, token });
    await waitFor(() => said1("welcome", back) !== undefined);
    expect(JSON.parse((await device("list", "--format", "json")).out)).toMatchObject({
      devices: [{ parts: [{ part: "ear", seenAt: expect.any(String) }] }],
    });
    expect((await device("remove", "greenhouse")).code).toBe(EXIT.ok);
    await back.closed;
    expect(back.messages).toContainEqual({ type: "error", error: "token", fatal: true });
  });

  it("is one device to the owner whatever it is made of, and one no more once it is taken out", async () => {
    const directory = directories.create();
    await addDevices(directory, ["greenhouse"]);
    const { runtime, terminal } = await hubOwner(directory, running);
    const port = await freePort();
    await door(directory, "on", "--listen", "127.0.0.1", "--port", String(port));
    const listener = serving(directory);
    await waitFor(async () => await listens(port));
    const root = (await door(directory, "root")).out;
    const join = async (client: string) => {
      const { result } = await terminal.request("hardware", { action: "pair", id: "greenhouse" }, `pair-${client}`);
      const board = await dialDoor(port, root);
      board.send({ type: "hello", link: 1, client, class: "W", board: "test", caps: 0, pair: (result as { code: string }).code });
      await waitFor(() => board.messages.some((message) => message.type === "welcome"));
      return board;
    };
    const boards = [await join("ear"), await join("eye")];
    // Boards are for a device with no sidecar of its own.
    await runtime.devices.add("speaker");
    await waitFor(async () => {
      const { result } = await terminal.request("hardware", { action: "list" }, "listed");
      return (result as { devices: { id: string; answers: boolean }[] }).devices.some(({ id, answers }) => id === "speaker" && answers);
    });
    const sidecar = await connectToDevice(namedDeviceFolder(directory, "speaker"));
    expect((await sidecar.request("device", { action: "watch", camera: false }, "watch")).ok).toBe(true);
    expect(await terminal.request("hardware", { action: "pair", id: "speaker" }, "pair-speaker")).toMatchObject({
      ok: false,
      error: { code: "CONFLICT" },
    });
    sidecar.close();
    // The door watches for the device, as its sidecar would: its reminders and cards have somewhere to go.
    await waitFor(() => runtime.deviceCards.watched("greenhouse"));
    // Of the connections that fit on a device's endpoint, two boards take one.
    const others: Awaited<ReturnType<typeof connectToDevice>>[] = [];
    while (others.length < 1 + DISPLAY_MAX_SINKS) others.push(await connectToDevice(namedDeviceFolder(directory, "greenhouse")));
    await expect(connectToDevice(namedDeviceFolder(directory, "greenhouse"))).rejects.toThrow();
    for (const other of others) other.close();
    await runtime.devices.remove("greenhouse");
    await Promise.all(boards.map(async (board) => await board.closed));
    expect(runtime.deviceCards.watched("greenhouse")).toBe(false);
    listener.stop();
    expect(await listener.exit).toBe(EXIT.ok);
  });

  it("shows what a board says it is, puts it in force once approved, and keeps that for the board that replaces it", async () => {
    const { port, root, device } = await greenhouse();
    const text =
      '{"device":{"model":"ear-one","title":"Ухо"},"manifest":1,"readings":[{"id":"air.temp","quantity":"temperatureC","unit":"Cel"}]}';
    const join = async (client: string, said: string) => {
      const board = await dialDoor(port, root);
      board.send({ type: "hello", link: 1, client, class: "W", board: "test", caps: 2, pair: /the code (\d{6})/.exec(said)?.[1] });
      board.send({ type: "cap", cap: "input", id: "talk", control: "button" });
      board.send({ type: "cap", cap: "manifest", digest: sha256Hex(text), bytes: Buffer.byteLength(text) });
      return { board, heard: (type: string) => board.messages.filter((message) => message.type === type) };
    };
    const ear = await join("ear", (await device("pair", "greenhouse")).out);
    await waitFor(() => ear.heard("want").length === 1);
    ear.board.send({ type: "manifest", n: 0, text: text.slice(0, 30), last: false });
    ear.board.send({ type: "manifest", n: 1, text: text.slice(30), last: true });
    await waitFor(async () => (await device("show", "greenhouse")).out.includes("waits for you"));
    expect((await device("show", "greenhouse")).out).toContain("ear: Ухо (ear-one), waits for you\n  declares 1 reading (air.temp)\n");
    expect((await device("show", "greenhouse")).out).toContain(
      `tavi device approve greenhouse ear --digest ${sha256Hex(text).slice(0, 12)}\n`,
    );
    expect((await device("approve", "greenhouse", "--digest", "0".repeat(12))).code).toBe(EXIT.resumeNotApplicable);
    expect((await device("approve", "greenhouse", "eye")).code).toBe(EXIT.resumeNotApplicable);
    expect((await device("approve", "greenhouse", "--digest", sha256Hex(text).slice(0, 12))).out).toContain(
      "ear: Ухо (ear-one), approved\n",
    );
    expect((await device("list")).out).toContain("ear: Ухо (ear-one), approved");

    expect((await device("rename", "greenhouse", "Оранжерия")).err).toBe("");
    expect((await device("area", "greenhouse", "Garden")).out).toBe("greenhouse stands in Garden\n");
    await waitFor(() => ear.heard("named").length === 3);
    expect(ear.heard("named").at(-1)).toEqual({ type: "named", handle: "greenhouse", name: "Оранжерия", area: "Garden" });

    expect((await device("replace", "greenhouse", "eye")).err).toContain("greenhouse has no board eye");
    const next = await join("ear-2", (await device("replace", "greenhouse", "ear")).out);
    await waitFor(() => next.heard("named").length === 1);
    await ear.board.closed;
    expect(next.heard("want")).toEqual([]);
    // What the old one declared under the same name is the new one's, though it was still here.
    expect(next.heard("refuse")).toEqual([]);
    expect((await device("list")).out).toContain("\tboards: ear-2\tear-2: Ухо (ear-one), approved");
    expect((await device("forget", "greenhouse", "ear-2")).code).toBe(EXIT.ok);
    await next.board.closed;
    expect((await device("list")).out).not.toContain("boards:");
    // It takes another at once: what the door held for that one is no sidecar of the device's own.
    await waitFor(async () => (await device("pair", "greenhouse")).code === EXIT.ok);
  });

  it("hands on what an approved board senses, how it is, and what its button asks", async () => {
    const home = await greenhouse();
    const { device } = home;
    const text = canonicalJson({
      manifest: 1,
      device: { model: "ear-one" },
      readings: [{ id: "air.temp", quantity: "temperatureC", unit: "Cel" }],
    });
    const board = await joined(home, "ear", [
      { cap: "sensor", id: "air", family: "air", rateHz: 1 },
      { cap: "manifest", digest: sha256Hex(text), bytes: Buffer.byteLength(text) },
    ]);
    await declares(board, text);
    await waitFor(async () => (await device("show", "greenhouse")).out.includes("waits for you"));
    await device("approve", "greenhouse", "ear");
    board.send({ type: "health", uptime: 12, rssi: -61, batteryPct: 80 });
    board.send({ type: "sensor", part: "air", ageMs: 0, reading: { type: "quantity", quantity: "temperatureC", value: 21.5 } });
    const shown = async () => (await device("show", "greenhouse")).out;
    await waitFor(async () => (await shown()).includes("temperatureC 21.5 at "));
    expect(await shown()).toMatch(/\n {4}temperatureC 21\.5 at \S+; battery 80%, signal -61 dBm, up 12 s\n/);

    expect((await device("button", "greenhouse", "top", "Is it raining?", "--lang", "en")).out).toBe(
      'button top asks "Is it raining?" (en) when it is held\n',
    );
    expect((await device("button", "greenhouse", "side", "Колко е часът?", "--tap")).out).toBe(
      'button side asks "Колко е часът?" when it is pressed\n',
    );
    expect(await shown()).toContain('\n  button top asks "Is it raining?" (en) when it is held\n');
    expect((await device("button", "greenhouse", "top")).out).toBe("top asks nothing\n");
    expect(await shown()).not.toContain("Is it raining?");
    expect((await device("button", "greenhouse", "not a name", "Hi")).code).toBe(EXIT.usage);
  });

  it("answers what is typed on a board, in the chat of its device", async () => {
    const home = await greenhouse(createFixtureModel({ turns: [{ text: "Sure. All is well." }] }));
    const { board, said, reply, over } = await typing(home, "desk");
    expect(reply(1)).toMatch(/\d/);
    board.send({ type: "say", id: 100, text: "Tell me something nice" });
    await over(100);
    expect(said(100)).toBe("turn");
    expect(reply(100)).toBe("Sure. All is well.");
    const { tasks, transcripts } = home.runtime.store.asPort().repositories;
    const chats = await tasks.list(10);
    expect(chats).toHaveLength(1);
    const { entries } = await transcripts.page(chats[0]?.taskId ?? "", { limit: 10 });
    expect(JSON.stringify(entries)).toContain("Tell me something nice");
  });

  it("ends the reply to what was typed when a button is pressed, however soon", async () => {
    const story = createFixtureModel({ turns: [{ text: "Never told." }] });
    const home = await greenhouse({
      ...story,
      stream: async ({ attemptId }, { signal }) => {
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
        const error = { code: "aborted", message: "stopped", retryable: false } as const;
        return { status: "aborted", attemptId, text: "", toolCalls: [], usage: {}, error } as never;
      },
    });
    const { board, over, reply } = await typing(home, "desk");
    board.send({ type: "say", id: 100, text: "Tell me a long story" });
    board.send({ type: "input", id: "desk", event: "press", ageMs: 0 });
    await over(100);
    expect(reply(100)).toBe("");
  });

  it("answers each board what that board asked, also when another's question waits for an approval", async () => {
    const milk = { id: "t1", name: "todos.add", input: { text: "milk", operationKey: "milk" } };
    const [asks, tells] = [{ text: "", toolCalls: [milk] }, { text: "For the shelf." }].map((turn) =>
      createFixtureModel({ turns: [turn] }),
    );
    let calls = 0;
    const model = asks as ModelPort;
    const home = await greenhouse(
      { ...model, stream: async (...call) => await ((calls += 1) === 1 ? model : (tells as ModelPort)).stream(...call) },
      { approvalRequiredFor: ["mutating"] },
    );
    await home.runtime.store.asPort().repositories.toolPolicy.deleteRule("default", TODO_ALLOW_RULE_ID);
    const desk = await typing(home, "desk");
    const shelf = await typing(home, "shelf");
    desk.board.send({ type: "say", id: 100, text: "Add milk to my list" });
    await waitFor(() => desk.reply(100).includes("milk"));
    shelf.board.send({ type: "say", id: 100, text: "Tell me something else" });
    await Promise.all([desk.over(100), shelf.over(100)]);
    expect(shelf.reply(100)).toBe("For the shelf.");
    expect(desk.reply(100)).not.toContain("shelf");
  });

  it("answers what it sees with a picture its board took for that, once a person approved the camera", async () => {
    const { model, requests } = lookingModel("A row of tomatoes.");
    const home = await greenhouse(model, localVision);
    const text = canonicalJson({
      manifest: 1,
      device: { model: "eye-one" },
      capabilities: { sees: [{ id: "door", maxEdge: 640 }] },
    });
    const { board, reply, over } = await typing(home, "eye", [
      { cap: "camera", id: "door", width: 640, height: 480, fps: 5 },
      { cap: "manifest", digest: sha256Hex(text), bytes: Buffer.byteLength(text) },
    ]);
    await declares(board, text);
    await waitFor(async () => (await home.device("show", "greenhouse")).out.includes("waits for you"));
    const looks = () => board.messages.filter(({ type }) => type === "look");
    board.send({ type: "say", id: 100, text: "What do you see?", lang: "en" });
    await over(100);
    expect(looks()).toEqual([]);
    expect(requests.join("")).not.toContain("camera-frame:");

    expect((await home.device("approve", "greenhouse", "eye")).out).toContain("eye: eye-one, approved");
    const before = requests.length;
    board.send({ type: "say", id: 101, text: "What do you see?", lang: "en" });
    await waitFor(() => looks().length === 1);
    const picture = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xfe]), Buffer.from("tomatoes"), Buffer.from([0xff, 0xd9])]);
    const ref = Number(looks()[0]?.["look"]);
    board.socket.send(encodeLinkFrame({ channel: "still", slot: 0, last: true, tick: 1, ageMs: 20, ref }, picture));
    await over(101);
    expect(reply(101)).toBe("A row of tomatoes.");
    // The look came first: the model was asked once, with the picture.
    expect(requests).toHaveLength(before + 1);
    const shown = /camera-frame:[0-9a-f-]{36}/.exec(requests.at(-1) ?? "")?.[0] ?? "";
    expect(Buffer.from(cameraFrameOf(shown)?.data ?? []).toString("latin1")).toBe(picture.toString("latin1"));
  });

  it("shows the time, a reminder and a card on a board's screen, follows a turn with its light, and does what is answered there", async () => {
    const milk = { id: "t1", name: "todos.add", input: { text: "milk", operationKey: "milk" } };
    const home = await greenhouse(createFixtureModel({ turns: [{ text: "", toolCalls: [milk] }, { text: "Milk is on it." }] }), {
      approvalRequiredFor: ["mutating"],
      reminderSweepEnabled: true,
      scheduleSweepEnabled: true,
      reminderSweepIntervalMs: 50,
    });
    const { reminders, tasks, toolPolicy } = home.runtime.store.asPort().repositories;
    await toolPolicy.deleteRule("default", TODO_ALLOW_RULE_ID);
    expect((await home.device("approvals", "greenhouse", "on")).code).toBe(0);
    const screen = [{ cap: "clock" }, { cap: "remind" }, { cap: "card" }, { cap: "cue", confirm: false }];
    const { board, reply, over } = await typing(home, "mini", screen);
    const shown = (type: string) => board.messages.filter((message) => message.type === type);
    await waitFor(() => shown("clock").length > 0);
    expect(Math.abs(Number(shown("clock")[0]?.["unix"]) - Date.now() / 1_000)).toBeLessThan(60);

    board.send({ type: "say", id: 100, text: "Add milk to my list" });
    await waitFor(() => shown("card").length === 1);
    const [card] = shown("card");
    expect(card).toMatchObject({ card: "ask", title: "Add “milk” to your to-dos" });
    const lit = () => shown("cue").map((message) => message["cue"]);
    await waitFor(() => lit().at(-1) === "idle");
    const before = lit().length;
    board.send({ type: "answer", id: card?.["id"], answer: "yes" });
    await over(100);
    expect(reply(100)).toContain("Milk is on it.");
    expect(shown("card").at(-1)).toMatchObject({ card: "gone", id: card?.["id"] });
    await waitFor(() => lit().slice(before).join(" ") === "thinking speaking idle");
    const { todos } = await reminders.listTodos({ workspaceId: "default", principalId: "operator", statuses: ["open"], limit: 10 });
    expect(todos).toHaveLength(1);

    const [chat] = await tasks.list(1);
    await reminders.create({
      reminderId: "rem-ana",
      workspaceId: "default",
      principalId: "operator",
      text: "Call Ana",
      when: { kind: "once", at: new Date(Date.now() + 300).toISOString() },
      timezone: "UTC",
      deliverTo: { kind: "app" },
      createdBy: "agent",
      originTaskId: chat?.taskId ?? "",
      operationKey: "call",
      now: new Date().toISOString(),
    });
    await waitFor(() => shown("remind").length === 1);
    const [remind] = shown("remind");
    expect(remind).toMatchObject({ text: "Call Ana" });
    const unseen = async () => await reminders.fires({ workspaceId: "default", unseen: true, limit: 10 });
    expect(await unseen()).toHaveLength(1);
    board.send({ type: "answer", id: remind?.["id"], answer: "done" });
    await waitFor(async () => (await unseen()).length === 0);
  });

  it.skipIf(needsPosix(import.meta.url) || !hasPython)(
    "takes a board on a cable by its port, with the door off, and a yes from the one button that is for it",
    async () => {
      const manifest = {
        manifest: 1,
        device: { model: "uno-room", title: "Uno room" },
        capabilities: { inputs: [{ id: "b1", kind: "button", approves: true }], lights: { confirm: true } },
      } as const;
      const text = canonicalJson(manifest);
      const milk = { id: "t1", name: "todos.add", input: { text: "milk", operationKey: "milk" } };
      const home = await greenhouse(createFixtureModel({ turns: [{ text: "", toolCalls: [milk] }, { text: "Milk is on it." }] }), {
        approvalRequiredFor: ["mutating"],
      });
      const { directory, runtime, device } = home;
      const { reminders, toolPolicy } = runtime.store.asPort().repositories;
      await toolPolicy.deleteRule("default", TODO_ALLOW_RULE_ID);
      await device("approvals", "greenhouse", "on");
      await door(directory, "off");
      const uno = await ptyBoard([
        { type: "hello", link: 1, client: "uno", class: "S", board: "uno-r3", caps: 3, maxLine: 128 },
        { type: "cap", cap: "input", id: "b1", control: "button" },
        { type: "cap", cap: "cue", confirm: true },
        { type: "cap", cap: "manifest", digest: sha256Hex(text), bytes: Buffer.byteLength(text) },
      ]);
      running.push(uno.unplug);
      const got = (type: string) => uno.messages.filter((message) => message.type === type);
      expect((await device("plug", "greenhouse", uno.path)).out).toBe(`cable of greenhouse is the board on ${uno.path}, at 115200 baud\n`);
      await waitFor(() => got("welcome").length > 0);
      expect(got("welcome")[0]).toEqual({ type: "welcome", room: "greenhouse", hub: 1 });

      const shown = async () => (await device("show", "greenhouse")).out;
      const digest = sha256Hex(text).slice(0, 12);
      await waitFor(async () => (await shown()).includes("names a description nobody has given yet"));
      expect(await shown()).toContain(`\n  board cable, on ${uno.path} at 115200 baud, last connected `);
      expect(await shown()).toContain(`nobody has given yet, ${digest}: tavi device describe greenhouse cable `);
      const file = join(directory, "manifest.json");
      writeFileSync(file, JSON.stringify({ ...manifest, about: "Another." }));
      expect((await device("describe", "greenhouse", "cable", file)).err).toContain(`it names the one whose digest begins ${digest}`);
      // As a person would lay it out.
      writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
      expect((await device("describe", "greenhouse", "cable", file)).out).toContain("cable of greenhouse is described: look at it");
      expect(await shown()).not.toContain("nobody has given");
      expect((await device("approve", "greenhouse", "cable")).out).toContain("cable: Uno room (uno-room), approved\n");
      uno.send({ type: "health", uptime: 7 });
      await waitFor(async () => (await shown()).includes("\n    up 7 s\n"));

      await door(directory, "on");
      await waitFor(async () => await listens(home.port));
      const { board, reply, over } = await typing(home, "mini", [{ cap: "card" }]);
      board.send({ type: "say", id: 100, text: "Add milk to my list" });
      await waitFor(() => got("cue").at(-1)?.["confirm" as never] === true);
      // It could not have been read sooner.
      await delay(400);
      uno.send({ type: "input", id: "b1", event: "press", ageMs: 0 });
      await over(100);
      expect(reply(100)).toContain("Milk is on it.");
      expect(got("cue").at(-1)).toMatchObject({ confirm: false });
      const { todos } = await reminders.listTodos({ workspaceId: "default", principalId: "operator", statuses: ["open"], limit: 10 });
      expect(todos).toHaveLength(1);

      // It stayed as the door opened to the network, and goes with its record.
      expect(got("welcome")).toHaveLength(1);
      expect((await device("forget", "greenhouse", "cable")).code).toBe(EXIT.ok);
      expect(await shown()).not.toContain("board cable");
      // Its port is read no more.
      const before = uno.messages.length;
      uno.send({ type: "hello", link: 1, client: "uno", class: "S", board: "uno-r3", caps: 0 });
      await delay(200);
      expect(uno.messages.slice(before)).toEqual([]);
    },
  );

  it("carries a screen that a board has to the owner, which knows it by the code it was paired with", async () => {
    // A screen shows the device that the computer itself is.
    const home = await greenhouse(undefined, { deviceProfile: true });
    const display = async (...args: string[]) => {
      const io = capture();
      expect(await main(["display", ...args, "--data-dir", home.directory], { io: io.io })).toBe(EXIT.ok);
      return io.out();
    };
    const board = await joined(home, "pi", [{ cap: "display", id: "face" }]);
    const says = (message: object): void => board.send({ type: "line", id: "face", text: JSON.stringify(message) });
    const heard = () =>
      board.messages.flatMap((message) =>
        message.type === "line" && message["id"] === "face" ? [JSON.parse(String(message["text"])) as Record<string, unknown>] : [],
      );
    const of = (type: string) => heard().findLast((message) => message["type"] === type);
    const hello = {
      type: "hello",
      capabilities: {
        catalog: ["face", "card.approval", "status"],
        face: "procedural",
        width: 240,
        height: 240,
        shape: "round",
        color: "rgb565",
        update: "fast",
        pointer: "none",
        buttons: 0,
        text: { scripts: ["latin"], lines: 2, columns: 20 },
      },
    };
    // Its board is let in, which says nothing of who sees the screen.
    says({ ...hello, token: "A".repeat(43) });
    await waitFor(() => board.messages.some((message) => message.type === "closed" && message["id"] === "face"));
    expect(of("refused")).toMatchObject({ reason: "unpaired" });
    const code = /\b\d{6}\b/.exec(await display("pair", "greenhouse-face"))?.[0];
    says({ type: "pair", code });
    await waitFor(() => of("paired") !== undefined);
    says({ ...hello, token: of("paired")?.["token"] });
    await waitFor(() => of("attached") !== undefined);
    expect(of("attached")).toEqual({ type: "attached", name: "greenhouse-face" });
    const listed = async () => await display("list");
    const there = await listed();
    board.socket.close();
    await waitFor(async () => (await listed()) !== there);
  });

  it("shows a device on the screen its board was approved with, with no code, for as long as that is in force", async () => {
    const home = await greenhouse();
    const { device } = home;
    const capabilities = {
      catalog: ["face", "caption", "card.message", "status"],
      face: "procedural",
      width: 240,
      height: 240,
      shape: "round",
      color: "rgb565",
      update: "fast",
      pointer: "coarse",
      buttons: 0,
      text: { scripts: ["latin"], lines: 2, columns: 20 },
    };
    const text = canonicalJson({ manifest: 1, device: { model: "panel-one" }, capabilities: { shows: capabilities } });
    const board = await joined(home, "Pi.Panel", [
      { cap: "display", id: "face" },
      { cap: "manifest", digest: sha256Hex(text), bytes: Buffer.byteLength(text) },
    ]);
    const says = (message: object): void => board.send({ type: "line", id: "face", text: JSON.stringify(message) });
    const heard = (type: string) =>
      board.messages
        .flatMap((message) => (message.type === "line" ? [JSON.parse(String(message["text"])) as Record<string, unknown>] : []))
        .filter((message) => message["type"] === type);
    const closed = () => board.messages.filter(({ type }) => type === "closed").length;
    await declares(board, text);
    await waitFor(async () => (await device("show", "greenhouse")).out.includes("waits for you"));
    says({ type: "hello", capabilities });
    await waitFor(() => closed() === 1);
    expect(heard("refused")).toEqual([
      expect.objectContaining({ reason: "unpaired", message: expect.stringContaining("was not approved with a screen") as string }),
    ]);

    expect((await device("approve", "greenhouse")).code).toBe(EXIT.ok);
    says({ type: "hello", capabilities });
    await waitFor(() => heard("scene").length === 1);
    expect(heard("attached")).toEqual([{ type: "attached", name: "pi-panel" }]);
    await waitFor(() => heard("beat").length > 1);
    says({ type: "input", input: { inputId: "i1", rev: 9_999, action: "stop" } });
    await waitFor(() => heard("answer").length === 1);
    expect(heard("answer")).toEqual([{ type: "answer", inputId: "i1", accepted: true }]);

    // New firmware says that it has no screen, and a person takes its word for it.
    const later = canonicalJson({ manifest: 1, device: { model: "panel-one" } });
    await home.runtime.devices.describe("greenhouse", "Pi.Panel", later);
    expect((await device("approve", "greenhouse")).code).toBe(EXIT.ok);
    await waitFor(() => closed() === 2);
  });

  it("opens two screens of one board at a time, so that the owner has room for whoever else asks", async () => {
    const home = await greenhouse(undefined, { deviceProfile: true });
    const ids = Array.from({ length: 12 }, (_, n) => `face-${String(n)}`);
    const board = await joined(
      home,
      "pi",
      ids.map((id) => ({ cap: "display", id })),
    );
    for (const id of ids) board.send({ type: "line", id, text: JSON.stringify({ type: "pair", code: "000000" }) });
    const those = (type: string) => new Set(board.messages.flatMap((message) => (message.type === type ? [message["id"]] : [])));
    await waitFor(() => those("closed").size === 10 && those("line").size === 2);
    expect((await home.device("list")).code).toBe(EXIT.ok);
  });

  it.skipIf(needsPosix(import.meta.url))(
    "carries the lines of a controller once a check of it passed through the door",
    async () => {
      const home = await greenhouse();
      const { directory } = home;
      const board = await joined(home, "pi", [{ cap: "motion", id: "wheels" }]);
      // What its firmware does: its controller's lines both ways, as they are.
      const plugged = async (socket: string, options = {}) => {
        const socketPath = join(directory, socket);
        const controller = await startSimulatedController({ socketPath, ...options });
        running.push(() => controller.close());
        const line = createConnection(socketPath);
        running.push(() => line.destroy());
        createInterface({ input: line }).on("line", (text) => board.send({ type: "line", id: "wheels", text }));
        return line;
      };
      let line = await plugged("controller.sock");
      /** The door told the board, that many times by now, that an end is gone: another may come. */
      const letGo = async (times: number) => await waitFor(() => board.messages.filter(({ type }) => type === "closed").length === times);
      let passedOn = 0;
      const passing = setInterval(() => {
        for (const message of board.messages.slice(passedOn)) if (message.type === "line") line.write(`${String(message["text"])}\n`);
        passedOn = board.messages.length;
      }, 1);
      running.push(() => clearInterval(passing));
      const device = async (...args: string[]) => {
        const io = capture();
        return { exit: await main(["device", ...args, "--data-dir", directory], { io: io.io }), out: io.out(), err: io.err() };
      };
      const folder = join(directory, "devices", "greenhouse");
      const served = controllerSocket(folder, "pi", "wheels");
      await waitFor(() => existsSync(controllerCheckSocket(folder, "pi", "wheels")));
      expect(existsSync(served)).toBe(false);
      expect((await device("check-controller", "greenhouse/pi/head")).err).toContain("greenhouse/pi/head is not at the door");

      const checked = await device("check-controller", "greenhouse/pi/wheels");
      expect(checked).toMatchObject({ exit: EXIT.ok, err: expect.stringContaining(`--motion-controller ${served}`) });
      await waitFor(() => existsSync(served));
      expect((await device("show", "greenhouse")).out).toContain(`controller wheels passed its check: ${served}`);
      const owner = createConnection(served);
      running.push(() => owner.destroy());
      let heard = "";
      owner.on("data", (data) => (heard += String(data)));
      owner.write(`${encodeMotionFrame(1, { type: "hello" }, 1)}\n`);
      await waitFor(() => heard.includes(" hello "));

      // While the owner has it, a check does not reach it, and takes nothing away.
      expect((await device("check-controller", "greenhouse/pi/wheels")).err).toContain("nothing is noted of it");
      expect([existsSync(served), owner.destroyed]).toEqual([true, false]);
      // Checked again with other firmware, it fails, and is the owner's no more.
      owner.destroy();
      await letGo(2);
      const keeps = line;
      line = await plugged("slower.sock", { deadmanMs: 800 });
      keeps.destroy();
      expect(await device("check-controller", "greenhouse/pi/wheels")).toMatchObject({
        exit: EXIT.unavailable,
        out: expect.stringContaining("its deadman is 800 ms"),
        err: expect.stringContaining("is not served to `tavi serve` until a check of it passes"),
      });
      await waitFor(() => !existsSync(served));
      await letGo(3);
      line.destroy();
      line = await plugged("again.sock");
      expect(await device("check-controller", "greenhouse/pi/wheels")).toMatchObject({ exit: EXIT.ok });
      await waitFor(() => existsSync(served));

      // Set up again, it is another board to whoever would move it.
      await joined(home, "pi", [{ cap: "motion", id: "wheels" }]);
      await waitFor(() => !existsSync(served));
      expect((await device("show", "greenhouse")).out).not.toContain("passed its check");
    },
    60_000,
  );

  it("takes a board that another carries, once a person said what it is, and never a yes from it", async () => {
    const home = await greenhouse();
    const { device } = home;
    expect((await device("plug", "greenhouse/pi/uno")).err).toContain("greenhouse has no board pi");
    const pi = await joined(home, "pi", [{ cap: "gateway", max: 2 }]);
    /** What a sketch sends: who it is, and that again as it is told that the door did not know it. */
    const text = canonicalJson({
      manifest: 1,
      device: { model: "uno-room" },
      readings: [{ id: "air.temp", quantity: "temperatureC", unit: "Cel" }],
      parts: [{ id: "board", capabilities: { inputs: [{ id: "yes", kind: "button", approves: true }] } }],
    });
    const caps = [
      { type: "cap", cap: "sensor", id: "air", family: "air", rateHz: 1 },
      { type: "cap", cap: "input", id: "yes", control: "button" },
      { type: "cap", cap: "manifest", digest: sha256Hex(text), bytes: Buffer.byteLength(text) },
    ];
    let seq = 0;
    const says = (message: object): void => pi.send({ type: "sub", client: "uno", line: encodeLinkLine(++seq, message as never) });
    const begins = (): void => {
      seq = 0;
      for (const message of [
        { type: "hello", link: 1, client: "uno-room", class: "S", board: "uno-r3", caps: caps.length, maxLine: 256 },
        ...caps,
      ])
        says(message);
    };
    const told = (): readonly string[] =>
      pi.messages.flatMap((message) => {
        if (message.type !== "sub") return [];
        const read = decodeLinkLine(String(message["line"]), LinkServerMessageSchema, LINK_MAX_LINE);
        return read.ok ? [read.message.type] : [];
      });
    begins();
    await waitFor(() => told().includes("error"));
    expect((await device("waiting")).out).not.toContain("uno-room");
    await waitFor(async () => (await device("plug")).out.includes("greenhouse/pi/uno\n"));

    const looking = device("plug", "greenhouse/pi/uno");
    await waitFor(async () => {
      begins();
      await delay(50);
      return told().includes("waiting");
    });
    const { out } = await looking;
    expect(out).toContain("uno-r3, plugged into greenhouse/pi/uno\n");
    const unit = /^([0-9a-f]{8}) /m.exec(out)?.[1] ?? "";
    const file = join(home.directory, "uno-room.json");
    writeFileSync(file, text);
    await device("describe", unit, file);
    const digest = sha256Hex(text).slice(0, 12);
    expect((await device("accept", unit, "--into", "greenhouse", "--board", "uno", "--digest", digest)).code).toBe(EXIT.ok);
    await waitFor(() => told().includes("welcome"));
    const shown = async () => (await device("show", "greenhouse")).out;
    expect(await shown()).toContain("\n  board uno, on greenhouse/pi/uno, last connected ");
    says({ type: "sensor", part: "air", ageMs: 0, reading: { type: "quantity", quantity: "temperatureC", value: 19.5 } });
    await waitFor(async () => (await shown()).includes("temperatureC 19.5 at "));
    // Whoever carries it is on the network, and could press it.
    const { devices } = home.runtime;
    const greenhouseNow = devices.get("greenhouse");
    if (greenhouseNow === undefined) return expect.fail();
    expect(await confirmsInForce(devices, greenhouseNow)).toEqual([]);

    // Taken out, it is new again as it says who it is.
    expect((await device("forget", "greenhouse", "uno")).code).toBe(EXIT.ok);
    await waitFor(() => told().at(-1) === "error");
    begins();
    await waitFor(async () => (await device("plug")).out.includes("greenhouse/pi/uno\n"));
    // Nor is it there without the one that carried it.
    expect((await device("forget", "greenhouse", "pi")).code).toBe(EXIT.ok);
    expect((await device("plug")).out).not.toContain("greenhouse/pi/uno");
  });

  it("voids a code after five wrong ones", async () => {
    const directory = directories.create();
    await addDevices(directory, ["greenhouse"]);
    const owner = await hubOwner(directory, running);
    await door(directory, "on", "--listen", "127.0.0.1");
    const { result } = await owner.terminal.request("hardware", { action: "pair", id: "greenhouse" }, "p1");
    const { code } = result as { code: string };
    const wrong = code === "000000" ? "000001" : "000000";
    const tried = async (given: string, id: string) =>
      (await owner.terminal.request("door", { action: "pair", client: "ear", code: given, tokenSha256: "0".repeat(64) }, id)).result;
    for (let n = 0; n < 5; n += 1) expect(await tried(wrong, `w${String(n)}`)).toEqual({});
    expect(await tried(code, "right")).toEqual({});
  });

  it("lets go of a client that says nothing", async () => {
    const directory = directories.create();
    await hubOwner(directory, running);
    const port = await freePort();
    await door(directory, "on", "--listen", "127.0.0.1", "--port", String(port));
    serving(directory, { helloMs: 50 });
    await waitFor(async () => await listens(port));
    const client = await dialDoor(port, await rootOf(directory));
    await client.closed;
    expect(client.messages.every((message) => message.type === "ping")).toBe(true);
  });

  it("waits for the hello of a client that answers its pings first", async () => {
    const directory = directories.create();
    await hubOwner(directory, running);
    const port = await freePort();
    await door(directory, "on", "--listen", "127.0.0.1", "--port", String(port));
    serving(directory, { times: { pingMs: 20, silentMs: 5_000 } });
    await waitFor(async () => await listens(port));
    const client = await dialDoor(port, await rootOf(directory));
    await waitFor(() => client.messages.length > 2);
    client.send({ type: "hello", link: 1, client: "ear", class: "W", board: "test", caps: 0, token: "0".repeat(64) });
    await client.closed;
    expect(client.messages.at(-1)).toEqual({ type: "error", error: "token", fatal: true });
  });

  it("closes the connection to an owner it was still dialling when it stopped", async () => {
    const directory = directories.create();
    await hubOwner(directory, running);
    let answer = (_connection: Connection | undefined): void => undefined;
    let dialled = false;
    const listener = serving(directory, {
      dial: async () => {
        dialled = true;
        return await new Promise((resolve) => (answer = resolve));
      },
    });
    await waitFor(() => dialled);
    listener.stop();
    expect(await listener.exit).toBe(EXIT.ok);
    const late = await discoveryDialer(directory, { as: "door" })();
    expect(late?.closed).toBe(false);
    answer(late);
    await waitFor(() => late?.closed === true);
  });

  it("stops for its service manager to start it again when the owner is another version", async () => {
    const directory = directories.create();
    const owner = await hubOwner(directory, running);
    const { discoveryPath } = ipcPaths(directory);
    const discovery = JSON.parse(readFileSync(discoveryPath, "utf8")) as object;
    writeFileSync(discoveryPath, JSON.stringify({ ...discovery, protocolVersion: 1 }), { mode: 0o600 });
    const listener = serving(directory);
    expect(await listener.exit).toBe(EXIT.unavailable);
    expect(listener.said()).toContain("`tavi serve` is another version now");
    await owner.stop();
  });

  it("does not run beside a mirror of an owner elsewhere, nor windowless where that means nothing", async () => {
    const directory = directories.create();
    writeFileSync(
      join(directory, REMOTE_MIRROR_FILE),
      JSON.stringify({ version: 1, target: "study", remoteDataDirectory: "/home/tavi/.tavi", remoteHome: "/home/tavi" }),
    );
    const listener = serving(directory);
    expect(await listener.exit).toBe(EXIT.unavailable);
    expect(listener.said()).toContain("runs on study; run `tavi door serve` there");
    if (process.platform === "win32") return;
    const windowless = await door(directories.create(), "serve", "--windowless");
    expect([windowless.code, windowless.err]).toEqual([EXIT.usage, expect.stringContaining("--windowless is for a Windows logon task")]);
  });

  it("waits for an owner, stays open while one restarts, and closes when it stays away", async () => {
    const directory = directories.create();
    const port = await freePort();
    await door(directory, "on", "--listen", "127.0.0.1", "--port", String(port));
    const listener = serving(directory, { retryMs: 50, ownerAwayMs: 300 });
    await waitFor(() => listener.said().includes("waiting for `tavi serve`"));
    const owner = await hubOwner(directory, running);
    await waitFor(async () => await listens(port));
    const root = await rootOf(directory);
    await owner.stop();
    expect(await listens(port)).toBe(true);
    await waitFor(async () => !(await listens(port)));
    await hubOwner(directory, running);
    await waitFor(async () => await listens(port));
    // The same household, though both processes began again.
    expect(await rootOf(directory)).toBe(root);
    (await dialDoor(port, root)).socket.terminate();
  });

  it("keeps the household's root where no credential's name leads", async () => {
    const directory = directories.create();
    await hubOwner(directory, running);
    const port = await freePort();
    await door(directory, "on", "--listen", "127.0.0.1", "--port", String(port));
    serving(directory);
    await waitFor(async () => await listens(port));
    const kept = join(directory, "credentials", ".door");
    expect(readdirSync(kept)).toEqual([HOUSEHOLD_ROOT_REF]);
    expect(await listCredentialRefs(directory)).toEqual({ valid: [], invalid: [] });
    expect(await createLocalCredentialStore(directory).getSecret(HOUSEHOLD_ROOT_REF)).toBeNull();
    for (const name of [".door", `.door/${HOUSEHOLD_ROOT_REF}`])
      await expect(createLocalCredentialStore(directory).getSecret(name)).rejects.toThrow();
  });

  it("encrypts the household's root with the credentials", async () => {
    const directory = directories.create();
    await createDoorSecretStore(directory).setSecret(HOUSEHOLD_ROOT_REF, "a root");
    const file = join(directory, "credentials", ".door", HOUSEHOLD_ROOT_REF);
    expect(readFileSync(file, "utf8")).toBe("a root");
    expect(await plainCredentialStoreWarning(directory)).toContain("1 credential is kept as plain 0600 files");
    // What a write that was interrupted leaves holds the root as it is.
    const left = join(directory, "credentials", ".door", `${HOUSEHOLD_ROOT_REF}.0123456789ab.tmp`);
    writeFileSync(left, "a root", { mode: 0o600 });
    const io = capture();
    expect(await main(["credentials", "encrypt", "--data-dir", directory], { io: io.io }), io.err()).toBe(EXIT.ok);
    expect(existsSync(left)).toBe(false);
    expect(readFileSync(file, "utf8")).not.toContain("a root");
    expect(io.out() + io.err()).not.toContain(".door");
    expect(await createDoorSecretStore(directory).getSecret(HOUSEHOLD_ROOT_REF)).toBe("a root");

    // Anything else there is said, since a copy of the folder carries it.
    writeFileSync(join(directory, "credentials", ".door", "notes"), "mine", { mode: 0o600 });
    const again = capture();
    await main(["credentials", "encrypt", "--format", "json", "--data-dir", directory], { io: again.io });
    expect(JSON.parse(again.out())).toMatchObject({ unencrypted: [".door/notes"], removedTemporaries: 0 });
  });
});
