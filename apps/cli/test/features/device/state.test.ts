import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { join } from "node:path";

import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { readSwitches } from "../../../src/features/device/sensors.js";
import { DEVICE_STATE_DIRECTORY, deviceStateDirectoryOf, moveStateFile, openDeviceState } from "../../../src/features/device/state.js";

const directories = temporaryDirectories({ prefix: "tavi-device-state-" });
afterEach(() => directories.cleanup());

describe("the device owner's state folder", () => {
  it("is under the data directory, whatever the device folder is", () => {
    const dataDirectory = directories.create();
    expect(deviceStateDirectoryOf({ dataDirectory })).toBe(join(dataDirectory, DEVICE_STATE_DIRECTORY));
  });

  it("is made owner-only, and takes the state an older owner left in the device folder, its own copy winning", async () => {
    const dataDirectory = directories.create();
    const deviceDirectory = join(directories.create(), "run-tavi-device");
    mkdirSync(deviceDirectory);
    for (const file of ["mute.json", "learned.json", "stages.jsonl", "decisions.jsonl", "decisions.jsonl.1", "directions.jsonl"])
      writeFileSync(join(deviceDirectory, file), `old ${file}`, { mode: 0o600 });
    // The socket, the cookie and the discovery file stay.
    writeFileSync(join(deviceDirectory, "device.token"), "cookie");
    const state = deviceStateDirectoryOf({ dataDirectory });
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, "learned.json"), "new learned.json");
    const moved: string[] = [];
    expect(await openDeviceState({ dataDirectory, deviceDirectory }, (file) => moved.push(file))).toBe(state);
    expect(moved.sort()).toEqual(["decisions.jsonl", "decisions.jsonl.1", "directions.jsonl", "mute.json", "stages.jsonl"]);
    expect(readFileSync(join(state, "mute.json"), "utf8")).toBe("old mute.json");
    expect(readFileSync(join(state, "learned.json"), "utf8")).toBe("new learned.json");
    for (const file of ["mute.json", "learned.json", "stages.jsonl"]) expect(existsSync(join(deviceDirectory, file)), file).toBe(false);
    expect(existsSync(join(deviceDirectory, "device.token"))).toBe(true);
    // Opened again, nothing moves.
    expect(await openDeviceState({ dataDirectory, deviceDirectory }, (file) => moved.push(file))).toBe(state);
    expect(moved).toHaveLength(5);
    if (process.platform !== "win32") expect(statSync(join(dataDirectory, DEVICE_STATE_DIRECTORY)).mode & 0o777).toBe(0o700);
  });
});

describe("moving a state file", () => {
  const crossing = (code: string): typeof rename =>
    (async (from, to) => {
      // The first call is the move itself, refused as a move across file systems is; the rest are the real rename.
      if (String(from).endsWith(".partial")) return await rename(from, to);
      throw Object.assign(new Error(`${code}: cannot rename`), { code });
    }) as typeof rename;

  it("copies across file systems by a file of its own, owner-only, renamed into place", async () => {
    const folder = directories.create();
    const from = join(folder, "from.json");
    const to = join(folder, "to.json");
    writeFileSync(from, "kept", { mode: 0o644 });
    await moveStateFile(from, to, crossing("EXDEV"));
    expect(readFileSync(to, "utf8")).toBe("kept");
    expect(existsSync(`${to}.partial`)).toBe(false);
    if (process.platform !== "win32") expect(statSync(to).mode & 0o777).toBe(0o600);
  });

  it("throws any other failure to move", async () => {
    const folder = directories.create();
    writeFileSync(join(folder, "from.json"), "kept");
    await expect(moveStateFile(join(folder, "from.json"), join(folder, "to.json"), crossing("EACCES"))).rejects.toThrow("EACCES");
    expect(existsSync(join(folder, "to.json"))).toBe(false);
  });
});

describe("the mute switch, read back", () => {
  it("is off with no file, as it was saved, and muted when the file is there but cannot be read", () => {
    const folder = directories.create();
    const unreadable: unknown[] = [];
    const read = () => readSwitches(folder, (error) => unreadable.push(error));
    expect(read()).toEqual({ muted: false, paused: false });
    writeFileSync(join(folder, "mute.json"), JSON.stringify({ muted: false, paused: true }));
    expect(read()).toEqual({ muted: false, paused: true });
    expect(unreadable).toEqual([]);
    for (const broken of ['{"muted":fal', "null", "", "[]"]) {
      writeFileSync(join(folder, "mute.json"), broken);
      expect(read(), JSON.stringify(broken)).toEqual({ muted: true, paused: false });
    }
    expect(unreadable).toHaveLength(4);
    // A folder in place of the file cannot be read either.
    const other = directories.create();
    mkdirSync(join(other, "mute.json"));
    expect(readSwitches(other)).toEqual({ muted: true, paused: false });
  });
});
