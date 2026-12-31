import {
  canonicalJson,
  decodeLinkLine,
  encodeLinkLine,
  LINK_MAX_LINE,
  LinkServerMessageSchema,
  UNITS_WAITING_MAX,
  type DoorAdmission,
  type DoorPayload,
  type DoorState,
  type HardwarePayload,
  type HardwareUnits,
} from "@tavi/contracts";
import { nowTimestamp } from "@tavi/contracts/util";
import { sha256Hex } from "@tavi/node-kit";
import type { IpcConnection } from "@tavi/runtime";
import { delay, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ONE_PERSONS } from "../support/whose.js";
import { hardwareCommand } from "../../src/features/device/hardware.js";
import type { DeviceRegistry } from "../../src/features/device/registry.js";
import type { SerialLine } from "../../src/features/device/serial-line.js";
import { openBoards } from "../../src/features/door/boards.js";
import { openDoorCables } from "../../src/features/door/cables.js";
import { openDoor } from "../../src/features/door/owner.js";
import { hostCaller } from "../../src/features/people/caller.js";
import { ANY_ROOMS, withDevices } from "../support/named-devices.js";

const directories = temporaryDirectories({ prefix: "tavi-plugged-" });
afterEach(() => directories.cleanup());

const PORT = "/dev/cu.usbmodem1101";
/** Another name of that port, as a link has. */
const LINK = "/dev/serial/by-id/usb-Uno";
const onto = (port: string): string => (port === LINK ? PORT : port);
const MANIFEST = canonicalJson({ manifest: 1, device: { model: "uno-room", title: "Uno room" } });
const HELLO = { type: "hello", link: 1, client: "uno-room", class: "S", board: "uno-r3", caps: 1, maxLine: 192 };
const CLAIM = { type: "cap", cap: "manifest", digest: sha256Hex(MANIFEST), bytes: MANIFEST.length };

/** A board on a port: it says who it is as the port opens, sends what it measures without asking, and answers no `want`. */
function uno(hello: object = HELLO) {
  const heard: string[] = [];
  let says = (_text: string): void => {};
  let ends = (): void => {};
  let seq = 0;
  const say = (message: object): void => says(`${encodeLinkLine(++seq, message as never)}\n`);
  const restart = (as: object = hello): void => {
    seq = 0;
    for (const message of [as, CLAIM]) say(message);
  };
  const line: SerialLine = {
    write: (text) => {
      const read = decodeLinkLine(text.trimEnd(), LinkServerMessageSchema, LINK_MAX_LINE);
      heard.push(read.ok ? read.message.type : "?");
      return true;
    },
    onData: (listener) => {
      says = listener;
      queueMicrotask(() => restart());
    },
    onClose: (listener) => (ends = listener),
    destroy: () => ends(),
  };
  return { line, heard, say, restart };
}

/** One on whose port nothing ever says who it is. */
function silent(): ReturnType<typeof uno> {
  const board = uno();
  return { ...board, line: { ...board.line, onData: () => {} } };
}

/** An owner and its door as they are, but in one process, with `board` on the one port that is free. */
async function home(registry: DeviceRegistry, directory: string, board: ReturnType<typeof uno>, own: readonly string[] = []) {
  const settings = new Map<string, string>();
  const door = await openDoor({
    settings: { get: async (key) => settings.get(key), set: async (key, value) => void settings.set(key, value) },
    secrets: { getSecret: async () => null, setSecret: async () => {} },
    devices: registry,
    folderOf: (id) => `/devices/${id}`,
    now: () => new Date(),
    newId: (prefix) => `${prefix}-1`,
    onError: (message) => expect.fail(message),
  });
  const connection = {
    createSubscription: () => undefined,
    sendDoorChanged: () => {
      void look();
      return true;
    },
    onClose: () => undefined,
  } as unknown as IpcConnection;
  const asker = { caller: hostCaller(false), connection, requestId: "r1" };
  const ask = async <T>(payload: DoorPayload): Promise<T> => {
    const answer = await door.command(payload, asker);
    if (!answer.ok) throw new Error(answer.error.message);
    return answer.result as T;
  };
  const opened: string[] = [];
  const inside: string[] = [];
  const boards = openBoards({
    ask: async (payload) => await ask<DoorAdmission>(payload),
    asked: async () => expect.fail("nobody asks to be added here"),
    reveals: async () => expect.fail("nobody asks to be added here"),
    describe: async (manifest) => (await ask<{ want: boolean }>({ action: "unit-manifest", ...manifest })).want,
    nextRoot: () => undefined,
    trusts: async () => undefined,
    left: async () => undefined,
    rooms: {
      join: ({ deviceId }, { part }) => {
        const place = `${deviceId}/${part}`;
        inside.push(place);
        const closed = (): void => void inside.splice(inside.indexOf(place), 1);
        return { refused: [], welcomed: () => {}, reader: { message: () => {}, frame: () => {}, refused: () => {}, closed } };
      },
    },
    log: () => {},
  });
  const cables = openDoorCables({
    take: (from, cable) => boards.take(from, cable),
    log: () => {},
    reopenMs: 5,
    open: async (port) => {
      opened.push(port);
      return board.line;
    },
  });
  let looking = Promise.resolve();
  /** What a door does when something changed, one after another. */
  const look = (): Promise<void> =>
    (looking = looking.then(async () => {
      const { revision, cables: read } = await ask<DoorState>({ action: "state" });
      cables.follow(read);
      await boards.check();
      await ask({ action: "serving", revision, addresses: [] });
    }));
  await ask({ action: "watch" });
  await look();
  const page = async (payload: HardwarePayload, isPage = true) =>
    await hardwareCommand(
      {
        whose: ONE_PERSONS,
        sees: { ownOnly: false },
        registry,
        dataDirectory: directory,
        platform: "darwin",
        answers: async () => true,
        hasSidecar: () => false,
        states: undefined,
        reports: async () => [],
        unproven: async () => undefined,
        door: async () => door.state(),
        doorRuns: async () => door.running(),
        turnDoor: undefined,
        tools: () => [],
        ports: {
          free: async (taken) => [PORT].filter((port) => !taken.includes(port)),
          same: async (port, ports) => ports.find((one) => onto(one) === onto(port)),
          own,
        },
        listening: async () => door,
        server: undefined,
        pair: undefined,
        ticket: undefined,
        joiner: undefined,
        rules: undefined,
        settings: undefined,
        rooms: ANY_ROOMS,
        home: undefined,
        watches: undefined,
        pages: undefined,
        // Nothing here asks who may read a board.
        repositories: {} as never,
        now: nowTimestamp,
        by: "operator",
      },
      payload,
      hostCaller(isPage),
    );
  const units = async () => ((await page({ action: "units" })) as { readonly result: HardwareUnits }).result.units;
  const end = async (): Promise<void> => {
    // One look may be the reason for the next.
    for (let last: typeof looking | undefined; last !== looking; ) await (last = looking);
    cables.follow([]);
    door.close();
  };
  const state = async () => (await ask<DoorState>({ action: "state" })).cables;
  const plugged = async (client: string) => await ask<DoorAdmission>({ action: "plugged", port: PORT, client, board: "uno-r3" });
  return { door, page, units, opened, inside, look, end, state, plugged };
}

const LISTEN: HardwarePayload = { action: "listen", cable: { port: PORT, baud: 115_200 } };
const refusedWith = (key: string) => ({ ok: false, error: { i18n: { key: `error.${key}` } } });

describe("a board without a network, plugged into the server", () => {
  it("waits once a person had the door listen there, and is described and let in from the page on the line it is on", async () => {
    const directory = directories.create();
    await withDevices(directory, async (registry) => {
      const board = uno();
      const { page, units, opened, inside, end } = await home(registry, directory, board);
      expect(await page({ action: "ports" })).toEqual({ ok: true, result: { ports: [PORT] } });
      // Nothing is opened unasked: that restarts many boards.
      expect(opened).toEqual([]);
      expect(await page({ ...LISTEN, cable: { port: "/dev/disk0", baud: 9_600 } })).toMatchObject(refusedWith("hardware.noPort"));
      expect(await page(LISTEN)).toMatchObject({ ok: true, result: { port: PORT } });
      await waitFor(async () => (await units())[0]?.manifest != null);
      const [unit] = await units();
      if (unit === undefined) return expect.fail();
      expect(unit).toMatchObject({ client: "uno-room", board: "uno-r3", cable: { port: PORT, baud: 115_200 }, manifest: { held: false } });
      expect(await page({ action: "ports" })).toEqual({ ok: true, result: { ports: [] } });
      // It may think that it is in, and says what it measures: nobody's, and no reason to hang up.
      board.say({ type: "health", uptime: 3 });
      board.say({ type: "health", uptime: "three" });
      await delay(5);
      // It restarted, and is the one it was.
      board.restart();
      await waitFor(() => board.heard.filter((type) => type === "waiting").length === 2);
      expect((await units())[0]).toMatchObject({ id: unit.id, cameAt: unit.cameAt });

      // The file beside a sketch has more in it than a board says of itself.
      const source = canonicalJson({ manifest: 1, device: { model: "uno-room" }, sketch: {} });
      expect(await page({ action: "describe-unit", unit: unit.id, text: source })).toMatchObject(refusedWith("hardware.notDescription"));
      const other = canonicalJson({ manifest: 1, device: { model: "another" } });
      expect(await page({ action: "describe-unit", unit: unit.id, text: other })).toMatchObject(refusedWith("hardware.otherManifest"));
      expect(await page({ action: "describe-unit", unit: unit.id, text: MANIFEST })).toMatchObject({ ok: true });
      const digest = sha256Hex(MANIFEST);
      expect((await units())[0]?.review?.digest).toBe(digest);
      expect(await page({ action: "accept", unit: unit.id, cameAt: unit.cameAt, digest })).toMatchObject({
        ok: true,
        result: {
          board: "uno-room",
          device: {
            id: "uno-room",
            name: "Uno room",
            parts: [{ unitId: null, cable: { port: PORT } }],
            manifests: [{ state: "approved" }],
          },
        },
      });
      await waitFor(() => inside.length === 1);
      expect([inside, board.heard.at(-1), await units(), opened]).toEqual([["uno-room/uno-room"], "welcome", [], [PORT]]);
      expect(await page(LISTEN)).toMatchObject(refusedWith("hardware.portTaken"));
      // Taken out, its port is read no more, and is free again.
      expect(await page({ action: "forget", id: "uno-room", board: "uno-room" })).toMatchObject({ ok: true });
      await waitFor(() => inside.length === 0);
      expect(await page({ action: "ports" })).toEqual({ ok: true, result: { ports: [PORT] } });
      await end();
    });
  });

  it("is another when another sketch is on it, and is read no more once it was turned away", async () => {
    const directory = directories.create();
    await withDevices(directory, async (registry) => {
      const board = uno();
      const { page, units, opened, look, end } = await home(registry, directory, board);
      await page(LISTEN);
      await waitFor(async () => (await units()).length === 1);
      const [first] = await units();
      board.restart({ ...HELLO, client: "bell" });
      await waitFor(async () => (await units())[0]?.client === "bell");
      const [second, more] = await units();
      expect([second?.id === first?.id, more]).toEqual([false, undefined]);
      expect(await page({ action: "decline", unit: second?.id ?? "" })).toMatchObject({ ok: true });
      await look();
      board.restart();
      await delay(5);
      await look();
      expect([await units(), opened]).toEqual([[], [PORT]]);
      // Turned away for good only until a person has the port looked at again.
      await page(LISTEN);
      await waitFor(async () => (await units()).length === 1);
      expect(opened).toEqual([PORT, PORT]);
      await end();
    });
  });

  it("is nobody's that says hello as a person says what its port is to be", async () => {
    const directory = directories.create();
    await withDevices(directory, async (registry) => {
      const { page, units, plugged, state, end } = await home(registry, directory, silent());
      await registry.add("hall", "Hall");
      const cable = { port: PORT, baud: 115_200 };
      await page(LISTEN);
      // Its hello came before the port was the hall's, and is answered after.
      const [, came] = await Promise.all([registry.plug("hall", cable, "uno"), plugged("bell")]);
      expect(came).toMatchObject({ admitted: { deviceId: "hall", part: "uno" } });
      expect(await units()).toEqual([]);
      await registry.removeBoard("hall", "uno");

      await page(LISTEN);
      await plugged("uno-room");
      const [unit] = await units();
      const [, late] = await Promise.all([page({ action: "decline", unit: unit?.id ?? "" }), plugged("bell")]);
      expect([late, await units(), await state()]).toEqual([{}, [], []]);
      await end();
    });
  });

  it("is read at the rate that was asked for last, and by one name", async () => {
    const directory = directories.create();
    await withDevices(directory, async (registry) => {
      const { page, units, opened, state, end } = await home(registry, directory, uno());
      await page(LISTEN);
      await waitFor(async () => (await units()).length === 1);
      const [first] = await units();
      const again = await page({ action: "listen", cable: { port: LINK, baud: 9_600 } }, false);
      expect(again).toMatchObject({ ok: true, result: { port: PORT } });
      await waitFor(async () => (await units())[0]?.cable?.baud === 9_600);
      const [second, more] = await units();
      expect([second?.id === first?.id, more, await state()]).toEqual([false, undefined, [{ port: PORT, baud: 9_600 }]]);
      expect(new Set(opened)).toEqual(new Set([PORT]));
      // Looked at again at a rate where nothing speaks, and turned away: it is read no more all the same.
      await page({ action: "listen", cable: { port: PORT, baud: 300 } }, false);
      await page({ action: "decline", unit: (await units())[0]?.id ?? "" });
      expect(await state()).toEqual([]);

      await registry.add("hall", "Hall");
      await registry.plug("hall", { port: PORT, baud: 9_600 }, "uno");
      expect(await page({ action: "listen", cable: { port: LINK, baud: 9_600 } }, false)).toMatchObject(refusedWith("hardware.portTaken"));
      await end();
    });
  });

  it("is not looked for on a port of Tavi's own, nor where there is no room for one that waits", async () => {
    const directory = directories.create();
    await withDevices(directory, async (registry) => {
      const { page, state, end } = await home(registry, directory, uno(), ["/dev/ttyACM9"]);
      const own: HardwarePayload = { action: "listen", cable: { port: "/dev/ttyACM9", baud: 9_600 } };
      expect(await page(own, false)).toMatchObject(refusedWith("hardware.portOwn"));
      for (let n = 0; n < UNITS_WAITING_MAX; n += 1)
        await registry.awaits({
          client: "ear",
          board: "s3",
          unit: { id: String(n).repeat(32), kind: "bench", store: "open" },
          tokenSha256: String(n).repeat(64),
        });
      expect(await page(LISTEN)).toMatchObject(refusedWith("hardware.tooManyUnits"));
      expect(await state()).toEqual([]);
      await end();
    });
  });

  it("is listened for ten minutes from the last time that was asked, and no longer than its owner runs", async () => {
    const directory = directories.create();
    await withDevices(directory, async (registry) => {
      const { door, state, end } = await home(registry, directory, silent());
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const cable = { port: PORT, baud: 115_200 };
        const minutes = (count: number) => vi.advanceTimersByTime(count * 60_000);
        door.listenOn(cable);
        minutes(9);
        expect(await state()).toEqual([cable]);
        door.listenOn(cable);
        minutes(9);
        expect(await state()).toEqual([cable]);
        minutes(1);
        expect(await state()).toEqual([]);
        door.listenOn(cable);
        await end();
        expect(await state()).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("is not looked for while no door runs", async () => {
    const directory = directories.create();
    await withDevices(directory, async (registry) => {
      const door = await openDoor({
        settings: { get: async () => undefined, set: async () => {} },
        secrets: { getSecret: async () => null, setSecret: async () => {} },
        devices: registry,
        folderOf: (id) => id,
        now: () => new Date(),
        newId: (prefix) => prefix,
        onError: (message) => expect.fail(message),
      });
      expect(door.listenOn({ port: PORT, baud: 9_600 })).toMatchObject(refusedWith("door.unheard"));
      door.close();
    });
  });
});
