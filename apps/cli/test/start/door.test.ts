import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { turnDoor } from "../../src/features/start/door.js";
import { serviceManager } from "../../src/features/start/manager.js";
import { startRecord } from "../../src/features/start/record.js";
import { bringUp } from "../../src/features/start/units.js";
import { computer, PARTS, type Platform } from "./computer.js";

/** The door turned on from a page, against a service manager made here (`computer.ts`). */

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

let dataDirectory: string;
beforeEach(() => {
  dataDirectory = directories.create("tavi-door-");
});

function house(platform: Platform) {
  const machine = computer(platform, dataDirectory);
  const state = { on: false, byHand: false, hears: true, opens: true };
  const running = (): boolean => state.byHand || (state.hears && machine.running.has(PARTS.door));
  const door = {
    turn: async (on: boolean) => void (state.on = on),
    running,
    listening: () => ({ open: running() && state.opens ? ["192.168.1.20"] : [], port: 9443 }),
    state: () => (!state.on ? "off" : running() ? "on" : "unheard") as "off" | "on" | "unheard",
  };
  return {
    machine,
    state,
    turn: async (on: boolean, system = machine.system) => await turnDoor(door, on, dataDirectory, { system, build: "1.0.0" }),
  };
}

describe("the door turned on from a page", () => {
  for (const platform of ["darwin", "linux", "win32"] as const)
    it(`has its program run, once, on ${platform}`, async () => {
      const { machine, turn } = house(platform);
      expect(await turn(true)).toEqual({ door: "on", kept: "now" });
      expect(machine.running.get(PARTS.door)).toContain(dataDirectory);
      machine.refusals.set("start", "It runs already.");
      expect(await turn(true)).toEqual({ door: "on", kept: "now" });
    });

  it("starts it at login where the rest of Tavi starts then, and only for now where it does not", async () => {
    for (const atLogin of [true, false]) {
      dataDirectory = directories.create("tavi-door-");
      const { machine, turn } = house("linux");
      const manager = serviceManager(machine.system);
      if (manager === undefined) throw new Error("no service manager");
      await bringUp(
        manager,
        machine.system,
        { part: "serve", atLogin },
        { record: startRecord(dataDirectory), build: "1.0.0", again: false },
      );
      expect(await turn(true)).toEqual({ door: "on", kept: atLogin ? "login" : "now" });
      expect(machine.enabled.has(`${PARTS.door}.service`) || machine.enabled.has(PARTS.door)).toBe(atLogin);
    }
  });

  it("leaves one that somebody runs in a terminal, and one that still runs once the door is off", async () => {
    const { machine, state, turn } = house("linux");
    state.byHand = true;
    expect(await turn(true)).toEqual({ door: "on", kept: "now" });
    expect(machine.running.has(PARTS.door)).toBe(false);
    state.byHand = false;
    await turn(true);
    expect(await turn(false)).toEqual({ door: "off" });
    expect(machine.running.has(PARTS.door)).toBe(true);
  });

  it("says what a service file that cannot be written gave", async () => {
    const { machine, turn } = house("linux");
    const writeText = async () => await Promise.reject(new Error("EACCES: permission denied"));
    expect(await turn(true, { ...machine.system, writeText })).toMatchObject({
      unkept: { why: "failed", said: expect.stringContaining("EACCES") as string },
    });
  });

  it("leaves a service of this name that is another data directory's", async () => {
    const { machine, state, turn } = house("linux");
    const manager = serviceManager(machine.system);
    if (manager === undefined) throw new Error("no service manager");
    const other = directories.create("tavi-other-");
    const how = { record: startRecord(other), build: "1.0.0", again: false };
    await bringUp(manager, { ...machine.system, dataDirectory: other }, { part: "door", atLogin: true }, how);
    state.hears = false;
    expect(await turn(true)).toMatchObject({ door: "unheard", unkept: { why: "by-hand" } });
    expect(machine.running.get(PARTS.door)).toContain(other);
  });

  it("keeps what `tavi start` recorded meanwhile", async () => {
    const record = startRecord(dataDirectory);
    const page = startRecord(dataDirectory);
    record.keep({ atLogin: true });
    page.keep({ port: 9000 });
    record.writing("serve", "a service file");
    record.started("serve", "1.0.0");
    expect([page.atLogin(), record.port(), page.olderThan("serve", "2.0.0")]).toEqual([true, 9000, true]);
  });

  it("says why nothing listens: no service manager, a start that failed, or a program that says nothing", async () => {
    const without = house("linux");
    const { machine } = without;
    machine.refusals.set("show-environment", "Failed to connect to bus");
    expect(await without.turn(true)).toEqual({
      door: "unheard",
      unkept: { why: "by-hand", command: `tavi door serve --data-dir '${dataDirectory}'` },
    });

    dataDirectory = directories.create("tavi-door-");
    const failing = house("linux");
    failing.machine.refusals.set(`start ${PARTS.door}`, "Unit is masked.");
    const said = await failing.turn(true);
    expect(said).toMatchObject({ door: "unheard", unkept: { why: "failed", said: expect.stringContaining("Unit is masked.") as string } });

    dataDirectory = directories.create("tavi-door-");
    const silent = house("linux");
    silent.state.hears = false;
    expect(await silent.turn(true)).toEqual({ door: "unheard", unkept: { why: "starting" } });

    // It runs, and another program has the port.
    dataDirectory = directories.create("tavi-door-");
    const closed = house("linux");
    closed.state.opens = false;
    expect(await closed.turn(true)).toEqual({ door: "on", unkept: { why: "closed", port: 9443 } });
  });
});
