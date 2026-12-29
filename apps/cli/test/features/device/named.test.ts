import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { DEVICES_MAX, deviceOperationKey, isDeviceChat, isOwnersHardwareTool } from "@tavi/contracts";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT } from "../../../src/cli/exit.js";
import type { ResolvedDataDirectory } from "../../../src/cli/store.js";
import { type DeviceCliHost, deviceCliCommand } from "../../../src/features/device/client.js";
import { DEVICE_TIMERS_FILE, LISTED_DEVICES_FILE, namedDeviceFolder, namedDeviceStateFolder } from "../../../src/features/device/named.js";
import { serveNamedDevice, startDeviceTurn, type DeviceChatDependencies } from "../../../src/features/device/named-owner.js";
import { type DeviceCliOptions, parseDevice } from "../../../src/features/device/parse.js";
import { withDevices } from "../../support/named-devices.js";

const directories = temporaryDirectories({ prefix: "tavi-nl-" });
afterEach(() => directories.cleanup());

/** What the command reaches: no owner answers anywhere, and a socket's path is held to a unix one's length. */
const host: DeviceCliHost = {
  platform: "linux",
  audio: async () => unreached(),
  fetch: async () => unreached(),
  askSettings: async () => unreached(),
  connect: async () => unreached(),
  board: async () => unreached(),
};
function unreached(): never {
  throw new Error("nothing answers here");
}

/** The devices there are, as the owner would serve them. */
const devicesIn = async (directory: string) =>
  await withDevices(directory, (devices) => devices.list().map(({ id, name, approves }) => ({ id, name, approves })));

/** Runs `tavi device <argv>` on `directory`. */
async function run(directory: string, ...argv: string[]): Promise<{ readonly code: number; readonly out: string; readonly err: string }> {
  const parsed = parseDevice(argv);
  if (parsed.command !== "device") throw new Error(`parsed as ${parsed.command}`);
  let [out, err] = ["", ""];
  const code = await deviceCliCommand(
    { ...parsed.device, dataDirectory: directory } as ResolvedDataDirectory<DeviceCliOptions>,
    {
      stdout: (text: string) => {
        out += text;
      },
      stderr: (text: string) => {
        err += text;
      },
      isTty: false,
    },
    host,
  );
  return { code, out, err };
}

describe("the devices served by name", () => {
  it("adds, lists, renames and removes a device from the command", async () => {
    const directory = directories.create();
    expect((await run(directory, "list")).out).toContain("no device is served by name");
    expect(await run(directory, "add", "mini-tavi")).toMatchObject({ code: EXIT.ok });
    expect((await run(directory, "add", "kitchen", "--name", "Кухня")).out).toContain("kitchen, called Кухня");
    expect((await run(directory, "rename", "mini-tavi", "The desk")).code).toBe(EXIT.ok);
    const listed = JSON.parse((await run(directory, "list", "--format", "json")).out) as { devices: unknown[] };
    expect(listed.devices).toMatchObject([
      { id: "mini-tavi", name: "The desk", answers: false },
      { id: "kitchen", name: "Кухня", answers: false },
    ]);
    expect((await run(directory, "remove", "kitchen")).code).toBe(EXIT.ok);
    expect(await devicesIn(directory)).toEqual([{ id: "mini-tavi", name: "The desk", approves: false }]);
    const refused = await run(directory, "remove", "kitchen");
    expect(refused.code).not.toBe(EXIT.ok);
    expect(refused.err).toContain("No device has the id kitchen");
  });

  it("lets a device approve on its screen only while its person says so, whatever it is called", async () => {
    const directory = directories.create();
    await run(directory, "add", "mini-tavi");
    expect((await run(directory, "list")).out).toContain("approves nothing");
    expect((await run(directory, "approvals", "mini-tavi", "on")).code).toBe(EXIT.ok);
    expect((await run(directory, "rename", "mini-tavi", "Desk")).code).toBe(EXIT.ok);
    expect(await devicesIn(directory)).toEqual([{ id: "mini-tavi", name: "Desk", approves: true }]);
    expect((await run(directory, "list")).out).toContain("approves on its screen");
    expect((await run(directory, "approvals", "mini-tavi", "off")).code).toBe(EXIT.ok);
    expect(await devicesIn(directory)).toEqual([{ id: "mini-tavi", name: "Desk", approves: false }]);
    expect((await run(directory, "approvals", "kitchen", "on")).err).toContain("No device has the id kitchen");
    // One removed and added again starts with nothing allowed.
    await run(directory, "approvals", "mini-tavi", "on");
    await run(directory, "remove", "mini-tavi");
    await run(directory, "add", "mini-tavi");
    expect(await devicesIn(directory)).toEqual([{ id: "mini-tavi", name: "mini-tavi", approves: false }]);
  });

  it("refuses a device whose socket's path would be too long to open", async () => {
    const directory = join(directories.create(), "a-long-way-down-in-some-other-folder");
    const refused = await run(directory, "add", "x".repeat(32));
    expect(refused.err).toContain("choose a shorter id, or --data-dir");
    expect(await devicesIn(directory)).toEqual([]);
  });

  it("asks for what a command misses, and takes no more", () => {
    expect(() => parseDevice(["add"])).toThrow("needs the device's id");
    expect(() => parseDevice(["rename", "mini-tavi"])).toThrow("needs its new name");
    expect(() => parseDevice(["approvals", "mini-tavi", "always"])).toThrow("takes on or off");
    expect(() => parseDevice(["approvals", "mini-tavi"])).toThrow("on or off");
    expect(() => parseDevice(["remove", "a", "b"])).toThrow("takes the device's id only");
    for (const taken of [
      ["remove", "cellar"],
      ["forget", "cellar", "floor"],
      ["replace", "cellar", "floor"],
      ["accept", "abcd"],
    ]) {
      expect(parseDevice([...taken, "--sounding"])).toMatchObject({ device: { action: taken[0], sounding: true } });
      expect(parseDevice(taken)).not.toHaveProperty("device.sounding", true);
    }
    expect(() => parseDevice(["rename", "a", "b", "--sounding"])).toThrow("--sounding");
    expect(() => parseDevice(["list", "a"])).toThrow("takes no positional arguments");
    expect(() => parseDevice(["plug", "a"])).toThrow("needs the port its board is on");
    expect(() => parseDevice(["plug", "a", "COM3"])).toThrow("needs a serial port, such as /dev/ttyACM0");
    expect(() => parseDevice(["plug", "a", "/dev/ttyACM0", "--baud", "fast"])).toThrow(/--baud/);
    expect(() => parseDevice(["plug", "/dev/ttyACM0", "--board", "uno"])).toThrow("say which device before the port");
    expect(() => parseDevice(["plug", "/tmp/port"])).toThrow("needs a serial port, such as /dev/ttyACM0");
    expect(() => parseDevice(["plug", "--baud", "9600"])).toThrow("say which");
    expect(() => parseDevice(["describe", "a"])).toThrow("needs the board");
    expect(() => parseDevice(["describe", "hall", "uno"])).toThrow("needs a unit: at least the first four characters of its id");
  });

  it("takes a port and a board that waits without a device", () => {
    const of = (...argv: string[]) => {
      const parsed = parseDevice(argv);
      return parsed.command === "device" ? parsed.device : undefined;
    };
    expect(of("plug")).toEqual({ action: "plug" });
    expect(of("plug", "/dev/ttyACM0", "--baud", "57600")).toEqual({ action: "plug", port: "/dev/ttyACM0", baud: 57_600 });
    expect(of("plug", "hall", "/dev/ttyACM0", "--board", "uno")).toEqual({
      action: "plug",
      deviceId: "hall",
      deviceBoard: "uno",
      port: "/dev/ttyACM0",
    });
    expect(of("describe", "0a1b2c3d", "uno.json")).toEqual({ action: "describe", unit: "0a1b2c3d", manifestFile: "uno.json" });
  });

  it("listens on no port while no owner runs", async () => {
    if (process.platform === "win32") return;
    const { code, err } = await run(directories.create(), "plug", "/dev/ttyACM0");
    expect([code, err]).toEqual([EXIT.unavailable, expect.stringContaining("tavi serve")]);
  });

  it("takes no rate for a board that another carries", async () => {
    await expect(run(directories.create(), "plug", "hall/pi/uno", "--baud", "57600")).rejects.toThrow(
      "the board that carries another sees to its rate",
    );
  });

  it("says of a port whether another name of it is better", async () => {
    const directory = directories.create();
    await run(directory, "add", "hall");
    const plugged = async (...args: string[]) => (await run(directory, "plug", "hall", ...args)).out;
    if (process.platform === "win32") return;
    expect(await plugged("/dev/ttyACM0", "--baud", "57600")).toBe(
      "cable of hall is the board on /dev/ttyACM0, at 57600 baud\n  nothing reads that port yet: run `tavi door serve`\n" +
        "  /dev/ttyACM0 may be another board after a restart: its link in /dev/serial/by-id/ stays the same\n",
    );
    expect(await plugged("/dev/tty.usbmodem11")).toContain("use /dev/cu.usbmodem11\n");
    expect(await plugged("/dev/serial/by-id/usb-Uno-if00", "--board", "uno")).toBe(
      "uno of hall is the board on /dev/serial/by-id/usb-Uno-if00, at 115200 baud\n  nothing reads that port yet: run `tavi door serve`\n",
    );
  });

  it("refuses an id or a name that could be taken for another's, and a name no chat could show", async () => {
    await withDevices(directories.create(), async (devices) => {
      for (const id of ["", ".", "..", "../up", "a/b", ".hidden", "ends.", "with space", "x".repeat(33)])
        await expect(devices.add(id), id).rejects.toThrow("A device's id is 1 to 32");
      await devices.add("mini-tavi", "Desk");
      await devices.add("kitchen");
      await expect(devices.add("Mini-Tavi")).rejects.toThrow("There is a device mini-tavi already");
      await expect(devices.add("third", " desk ")).rejects.toThrow("already called Desk");
      await expect(devices.rename("kitchen", "DESK")).rejects.toThrow("already called Desk");
      expect((await devices.rename("mini-tavi", "desk")).name).toBe("desk");
      for (const name of ["  ", "two\nlines", "\u202Ebackwards", "x".repeat(41)])
        await expect(devices.rename("kitchen", name)).rejects.toThrow("A device's name");
      await expect(devices.remove("constructor")).rejects.toThrow("No device has the id constructor");
    });
  });

  it("gives no code for a board while no owner runs to take it in", async () => {
    const directory = directories.create();
    await run(directory, "add", "mini-tavi");
    expect(await run(directory, "pair", "mini-tavi")).toMatchObject({
      code: 4,
      err: expect.stringContaining("only while `tavi serve` runs"),
    });
  });

  it("says that an earlier release's list cannot be read, and holds a bounded number of devices", async () => {
    const directory = directories.create();
    const path = join(directory, LISTED_DEVICES_FILE);
    writeFileSync(path, '{"devices":[{"id":"../up","name":"x"}]}');
    expect((await run(directory, "add", "d0")).err).toContain("is not one tavi wrote");
    expect(readFileSync(path, "utf8")).toContain("../up");
    rmSync(path);
    await withDevices(directory, async (devices) => {
      for (let n = 0; n < DEVICES_MAX; n += 1) await devices.add(`d${String(n)}`);
      await expect(devices.add("one-more")).rejects.toThrow(`at most ${String(DEVICES_MAX)}`);
    });
  });

  it("leaves out what no longer fits of an earlier release's list, and keeps nothing else waiting", async () => {
    const directory = directories.create();
    const path = join(directory, LISTED_DEVICES_FILE);
    writeFileSync(path, "{");
    await withDevices(directory, async (devices) => await devices.add("own", "d3"), { onUnreadable: () => {} });
    const listed = Array.from({ length: DEVICES_MAX }, (_, n) => ({ id: `d${String(n)}`, name: `d${String(n)}` }));
    writeFileSync(path, JSON.stringify({ devices: listed }));
    const left: unknown[] = [];
    const ids = await withDevices(directory, (devices) => devices.list().map(({ id }) => id), {
      warn: (_message, { device }) => left.push(device),
    });
    // `d3` has nothing of its own to be called by, and its place went to the last.
    expect(left).toEqual(["d3"]);
    expect(ids).toEqual(["own", ...listed.map(({ id }) => id).filter((id) => id !== "d3")]);
  });
});

describe("a named device's chat", () => {
  it("is an ordinary chat that something said to a named device began", () => {
    const key = deviceOperationKey("u1", "mini-tavi");
    expect(isDeviceChat({ creationOperationKey: key })).toBe(true);
    expect(isDeviceChat({ creationOperationKey: key, chatKind: "home" })).toBe(false);
    // The owner's own device speaks in Home, under a key with no device in it.
    expect(isDeviceChat({ creationOperationKey: deviceOperationKey("u1") })).toBe(false);
    expect(isDeviceChat({ creationOperationKey: "typed-1" })).toBe(false);
    expect(isDeviceChat({ creationOperationKey: null })).toBe(false);
  });

  it("is not kept for a device taken out while what it said was being admitted, whoever has its id next", async () => {
    const directory = directories.create();
    await withDevices(directory, async (devices) => {
      await devices.add("hall");
      const device = serveNamedDevice(devices, directory, "hall", () => {});
      let admit = (): void => {};
      const held = new Promise<void>((resolve) => (admit = resolve));
      const renamed: string[] = [];
      const deps = {
        tasks: { get: async () => undefined, getAdmission: async () => undefined },
        rename: async ({ title }: { title: string }) => renamed.push(title),
        quietSince: async () => undefined,
        carried: async () => ({}),
        leftTitle: async () => undefined,
        warn: () => {},
      } as unknown as DeviceChatDependencies;
      const who = { workspaceId: "default", principalId: "operator", operationKey: "u1" };
      let started = 0;
      const say = async () =>
        await startDeviceTurn(
          deps,
          device,
          who,
          async () => {
            started += 1;
            await held;
            return { ok: true, result: { taskId: "chat" } } as never;
          },
          async (work) => await work(),
        );
      const turn = say();
      await waitFor(() => started === 1);
      // The door that kept these does not run now: the next of the name is another device.
      const timers = join(namedDeviceFolder(directory, "hall"), DEVICE_TIMERS_FILE);
      mkdirSync(dirname(timers), { recursive: true });
      writeFileSync(timers, "[1]");
      await devices.remove("hall");
      expect(existsSync(timers)).toBe(false);
      await devices.add("hall");
      admit();
      await turn;
      expect(renamed).toEqual([]);
      expect(existsSync(join(namedDeviceStateFolder(directory, "hall"), "chat.json"))).toBe(false);
      expect(await say()).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
      expect(started).toBe(1);
    });
  });

  it("tells the tools of the owner's own hardware, which no named device's chat uses, from the rest", () => {
    const ids = ["memory.search", "web_search", "camera.look", "motion.move", "display.show", "sensors.snapshot"];
    expect(ids.filter((id) => !isOwnersHardwareTool(id))).toEqual(["memory.search", "web_search"]);
  });
});
