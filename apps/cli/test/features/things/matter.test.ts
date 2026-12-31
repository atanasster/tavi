import { existsSync, mkdirSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";

import { HomeSchema, type Home, type ThingProvider } from "@tavi/contracts";
import { delay, temporaryDirectories } from "@tavi/test-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { doctorSummary } from "../../../src/features/doctor/client.js";
import type { DoctorDocument } from "../../../src/features/doctor/reports.js";
import { leaveMatter, mayLeaveMatter } from "../../../src/features/matter/leave.js";
import { matterLeftLines } from "../../../src/features/matter/left.js";
import { createMatterWays } from "../../../src/features/things/matter.js";
import { computer, PARTS } from "../../start/computer.js";

/** The ways to what speaks Matter, with no server and no thing: what is turned on when, and what is let go of. */

const directories = temporaryDirectories({ prefix: "tavi-ways-" });
afterEach(() => directories.cleanup());
let dataDirectory: string;
beforeEach(() => {
  dataDirectory = directories.create();
});

const home = (matter: Readonly<Record<string, string>>): Home => HomeSchema.parse({ rooms: [], things: [], matter });

function ways(options: { readonly platform?: NodeJS.Platform; readonly turnOn?: () => Promise<void> } = {}) {
  const there: string[] = [];
  const warned: string[] = [];
  let turnedOn = 0;
  const made = createMatterWays({
    dataDirectory,
    things: {
      attach: ({ id }: ThingProvider) => {
        there.push(id);
        return async () => void there.splice(there.indexOf(id), 1);
      },
    },
    turnOn: async () => {
      turnedOn += 1;
      await options.turnOn?.();
    },
    warn: (message) => void warned.push(message),
    platform: options.platform ?? "linux",
  });
  return { ...made, there, warned, turnedOn: () => turnedOn };
}

describe("the ways to what speaks Matter", () => {
  it("are none until a home has a use for one", async () => {
    const { renew, there, about } = ways();
    await renew(undefined);
    expect(there).toEqual([]);
    expect(await about()).toBeUndefined();
    expect(existsSync(join(dataDirectory, "matter"))).toBe(false);
  });

  it("are the servers that somebody named, for as long as they are named", async () => {
    const { renew, there } = ways();
    await renew(home({ attic: "ws://192.0.2.1:5580/ws", cellar: "ws://192.0.2.2:5580/ws" }));
    expect(there).toHaveLength(2);
    const before = [...there];
    await renew(home({ attic: "ws://192.0.2.1:5580/ws", cellar: "ws://192.0.2.2:5580/ws" }));
    expect(there).toEqual(before);
    await renew(home({ cellar: "ws://192.0.2.2:5580/ws" }));
    expect(there).toEqual([before[1]]);
    // One that moved is asked where it is now, and no longer where it was.
    await renew(home({ cellar: "ws://192.0.2.3:5580/ws" }));
    expect(there).toHaveLength(1);
  });

  it("have Tavi's own turned on once, by the first thing that is added", async () => {
    const { own, there, turnedOn } = ways();
    const [first, second] = await Promise.all([own(), own()]);
    expect(first).toBe(second);
    expect(there).toHaveLength(1);
    expect(turnedOn()).toBeGreaterThan(0);
    expect(statSync(join(dataDirectory, "matter")).mode & 0o077).toBe(0);
  });

  it("have Tavi's own back at the next start", async () => {
    mkdirSync(join(dataDirectory, "matter", "server"), { recursive: true });
    const { renew, there, turnedOn } = ways();
    await renew(undefined);
    expect(there).toHaveLength(1);
    // The service manager keeps it running: hearing of it starts nothing.
    expect(turnedOn()).toBe(0);
  });

  it("are a server the home runs itself where Tavi's own cannot run", async () => {
    const { own, renew, there } = ways({ platform: "win32" });
    await expect(own()).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await renew(home({ attic: "ws://192.0.2.1:5580/ws" }));
    expect(there).toHaveLength(1);
  });

  it("say why where its program would not start", async () => {
    const { own, renew, there } = ways({ turnOn: async () => await Promise.reject(new Error("It would not.")) });
    await expect(own()).rejects.toThrow("It would not.");
    // The folder it was given counts for nothing at the next start.
    await renew(undefined);
    expect(there).toEqual([]);
  });
});

describe("a home that is given up", () => {
  const system = () => ({ ...computer("linux", dataDirectory).system, sleep: async () => await delay(1) });

  it("has nothing to leave where it never had a light", async () => {
    expect(await leaveMatter(dataDirectory, system())).toBeUndefined();
  });

  it("says that the things could not be told where the server does not start, and is given up all the same", async () => {
    mkdirSync(join(dataDirectory, "matter", "server"), { recursive: true });
    const left = await leaveMatter(dataDirectory, { ...system(), nodePath: process.execPath, entryPath: join(dataDirectory, "none.mjs") });
    expect(left).toMatchObject({ left: [], notReached: [], why: expect.stringContaining("did not start") });
    expect(matterLeftLines(left ?? { left: [], notReached: [] })).toMatch(/reset each of them/u);
  });

  it("is not given up while its server runs as somebody else's, and nothing is let go of before that is known", async () => {
    const socket = join(dataDirectory, "matter", "matter.sock");
    mkdirSync(join(dirname(socket), "server"), { recursive: true });
    let asked = 0;
    const server = createServer((connection) => {
      connection.on("data", () => (asked += 1));
      connection.on("error", () => undefined);
    });
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    try {
      await expect(mayLeaveMatter(dataDirectory, system())).rejects.toThrow(/as the administrator/u);
      await expect(leaveMatter(dataDirectory, system())).rejects.toThrow(/nothing was let go of/u);
      expect(asked).toBe(0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("names what let go, and what did not answer", () => {
    expect(matterLeftLines({ left: ["Lamp", "Plug"], notReached: [] })).toBe("lights and plugs let go of: Lamp, Plug\n");
    expect(matterLeftLines({ left: [], notReached: ["Shelf"] })).toMatch(/did not answer.*Shelf/u);
  });

  it("ends the service that keeps the server running", async () => {
    mkdirSync(join(dataDirectory, "matter", "server"), { recursive: true });
    const machine = computer("linux", dataDirectory);
    await leaveMatter(dataDirectory, {
      ...machine.system,
      nodePath: process.execPath,
      entryPath: "none.mjs",
      sleep: async () => await delay(1),
    });
    expect(machine.running.has(PARTS.matter)).toBe(false);
  });
});

describe("what tavi doctor says of the home's lights and plugs", () => {
  const lines = (things: object) =>
    doctorSummary({
      buildId: "test",
      runtime: { engine: "node", version: "v24", persistenceMode: "in-process", things },
    } as unknown as DoctorDocument).split("\n");

  it("names each way, what did not answer, and what keeps a new one out", () => {
    const said = lines({
      ways: [
        { by: "Tavi's Matter server", things: 3, away: 1 },
        { by: "attic", isDown: true, why: "nobody answers there" },
      ],
      hasIpv6: false,
      hasBluetooth: false,
    });
    expect(said.filter((line) => line.includes("Tavi's Matter server"))).toEqual([
      expect.stringMatching(/^✓ .*3/u),
      expect.stringMatching(/^– .*1/u),
    ]);
    expect(said).toContainEqual(expect.stringMatching(/^✗ .*attic.*nobody answers there/u));
    expect(said).toContainEqual(expect.stringMatching(/^✗ .*IPv6/u));
    expect(said).toContainEqual(expect.stringMatching(/^– .*Bluetooth/u));
  });

  it("names a network that passes on nothing said to all, which without IPv6 is no second fault", () => {
    const deaf = (more: object) =>
      lines({ ways: [{ by: "home", things: 0 }], hasMulticast: false, ...more }).filter((line) => line.includes("✗"));
    expect(deaf({ hasIpv6: true })).toHaveLength(deaf({ hasIpv6: true, hasMulticast: true }).length + 1);
    expect(deaf({ hasIpv6: false })).toHaveLength(deaf({ hasIpv6: true, hasMulticast: true }).length + 1);
  });

  it("calls the home's own systems by the names that people know", () => {
    const ways = [
      { by: "ha:home", things: 4 },
      { by: "mqtt:home", isDown: true, why: "refused", things: 0 },
    ];
    const said = lines({ ways, hasIpv6: true }).join("\n");
    expect(said).toMatch(/Home Assistant.*4/u);
    expect(said).toMatch(/MQTT.*refused/u);
    expect(said).not.toMatch(/(?:ha|mqtt):home/u);
  });

  it("is nothing for a home with none", () => {
    expect(lines({ ways: [], hasIpv6: false }).filter((line) => /IPv6|Matter/u.test(line))).toEqual([]);
  });
});
