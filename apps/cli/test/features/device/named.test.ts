import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { deviceOperationKey, isDeviceChat, isOwnersHardwareTool } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT } from "../../../src/cli/exit.js";
import type { ResolvedDataDirectory } from "../../../src/cli/store.js";
import { type DeviceCliHost, deviceCliCommand } from "../../../src/features/device/client.js";
import {
  addNamedDevice,
  NAMED_DEVICES_FILE,
  NAMED_DEVICES_MAX,
  readNamedDevices,
  removeNamedDevice,
  renameNamedDevice,
} from "../../../src/features/device/named.js";
import { type DeviceCliOptions, parseDevice } from "../../../src/features/device/parse.js";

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
    expect(readNamedDevices(directory)).toEqual([{ id: "mini-tavi", name: "The desk" }]);
    const refused = await run(directory, "remove", "kitchen");
    expect(refused.code).not.toBe(EXIT.ok);
    expect(refused.err).toContain('no device is called "kitchen"');
  });

  it("lets a device approve on its screen only while its person says so, whatever it is called", async () => {
    const directory = directories.create();
    await run(directory, "add", "mini-tavi");
    expect((await run(directory, "list")).out).toContain("approves nothing");
    expect((await run(directory, "approvals", "mini-tavi", "on")).code).toBe(EXIT.ok);
    expect((await run(directory, "rename", "mini-tavi", "Desk")).code).toBe(EXIT.ok);
    expect(readNamedDevices(directory)).toEqual([{ id: "mini-tavi", name: "Desk", approves: true }]);
    expect((await run(directory, "list")).out).toContain("approves on its screen");
    expect((await run(directory, "approvals", "mini-tavi", "off")).code).toBe(EXIT.ok);
    expect(readNamedDevices(directory)).toEqual([{ id: "mini-tavi", name: "Desk" }]);
    expect((await run(directory, "approvals", "kitchen", "on")).err).toContain('no device is called "kitchen"');
    // One removed and added again starts with nothing allowed.
    await run(directory, "approvals", "mini-tavi", "on");
    await run(directory, "remove", "mini-tavi");
    await run(directory, "add", "mini-tavi");
    expect(readNamedDevices(directory)).toEqual([{ id: "mini-tavi", name: "mini-tavi" }]);
  });

  it("refuses a device whose socket's path would be too long to open", async () => {
    const directory = join(directories.create(), "a-long-way-down-in-some-other-folder");
    const refused = await run(directory, "add", "x".repeat(32));
    expect(refused.err).toContain("choose a shorter id, or --data-dir");
    expect(readNamedDevices(directory)).toEqual([]);
  });

  it("asks for what a command misses, and takes no more", () => {
    expect(() => parseDevice(["add"])).toThrow("needs the device's id");
    expect(() => parseDevice(["rename", "mini-tavi"])).toThrow("needs its new name");
    expect(() => parseDevice(["approvals", "mini-tavi", "always"])).toThrow("takes on or off");
    expect(() => parseDevice(["approvals", "mini-tavi"])).toThrow("on or off");
    expect(() => parseDevice(["remove", "a", "b"])).toThrow("takes the device's id only");
    expect(() => parseDevice(["list", "a"])).toThrow("takes no positional arguments");
  });

  it.each(["", ".", "..", "../up", "a/b", ".hidden", "ends.", "with space", "x".repeat(33)])("refuses %j as an id", (id) => {
    expect(() => addNamedDevice(directories.create(), id)).toThrow("a device's id is 1 to 32");
  });

  it("refuses an id or a name that could be taken for another's, and a name no chat could show", () => {
    const directory = directories.create();
    addNamedDevice(directory, "mini-tavi", "Desk");
    addNamedDevice(directory, "kitchen");
    expect(() => addNamedDevice(directory, "Mini-Tavi")).toThrow("there is a device mini-tavi already");
    expect(() => addNamedDevice(directory, "third", " desk ")).toThrow("already called Desk");
    expect(() => renameNamedDevice(directory, "kitchen", "DESK")).toThrow("already called Desk");
    expect(renameNamedDevice(directory, "mini-tavi", "desk").name).toBe("desk");
    for (const name of ["  ", "two\nlines", "\u202Ebackwards", "x".repeat(41)])
      expect(() => renameNamedDevice(directory, "kitchen", name)).toThrow("a device's name");
    expect(() => removeNamedDevice(directory, "constructor")).toThrow("no device is called");
  });

  it("keeps a list it cannot read, and holds a bounded number of devices", () => {
    const directory = directories.create();
    for (let n = 0; n < NAMED_DEVICES_MAX; n += 1) addNamedDevice(directory, `d${String(n)}`);
    expect(() => addNamedDevice(directory, "one-more")).toThrow(`at most ${String(NAMED_DEVICES_MAX)}`);
    const path = join(directory, NAMED_DEVICES_FILE);
    writeFileSync(path, '{"devices":[{"id":"../up","name":"x"}]}');
    expect(() => addNamedDevice(directory, "d1")).toThrow("is not one tavi wrote");
    expect(readFileSync(path, "utf8")).toContain("../up");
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

  it("tells the tools of the owner's own hardware, which no named device's chat uses, from the rest", () => {
    const ids = ["memory.search", "web_search", "camera.look", "motion.move", "display.show", "sensors.snapshot"];
    expect(ids.filter((id) => !isOwnersHardwareTool(id))).toEqual(["memory.search", "web_search"]);
  });
});
