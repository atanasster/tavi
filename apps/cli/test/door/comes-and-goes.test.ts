import { canonicalJson, type HardwareShown } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { freePort, waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { OWNER_TIME } from "../../src/features/device/device-time.js";
import { declares, deviceCommand, directories, door, joined, rootOf, running, serving } from "../support/door-home.js";
import { hubOwner } from "../support/hub-owner.js";
import { listens } from "../support/link-client.js";
import { addDevices, withDevices } from "../support/named-devices.js";

/** A board that comes and goes, such as a reader in a car, that dials a real owner through its door. */

const DAY = 86_400_000;
const READER = canonicalJson({
  manifest: 1,
  device: { model: "car-reader" },
  capabilities: { reach: { mode: "comes" } },
  readings: [{ id: "car.fuel", quantity: "fuelPct", unit: "%" }],
});

/** An owner of `directory` with its door open. */
async function opened(directory: string) {
  const owner = await hubOwner(directory, running);
  const port = await freePort();
  await door(directory, "on", "--listen", "127.0.0.1", "--port", String(port));
  const program = serving(directory);
  await waitFor(async () => await listens(port));
  const { runtime, terminal } = owner;
  const told = async () => {
    const source = runtime.heartbeat.signals.list().find(({ id }) => id === "devices")?.source;
    const now = runtime.clock.now();
    const asks = { workspaceId: "default", principalId: "operator", now, timezone: "UTC", signal: AbortSignal.timeout(5_000) };
    const answer = (await source?.collect(asks)) ?? [];
    return ("signals" in answer ? answer.signals : answer).map(({ key, data }) => ({ key, data }));
  };
  /** An hour and more goes by with the door listening: a step of the clock that long is taken for a sleep of the computer. */
  const listened = async () => {
    for (let minute = 0; minute < 62; minute += 1) {
      OWNER_TIME.advance(60_000);
      await told();
    }
    return await told();
  };
  const shown = async () => {
    const answer = await terminal.request("hardware", { action: "show", id: "greenhouse" }, `show-${String(Math.random())}`);
    return (answer.result as HardwareShown).device;
  };
  const stop = async (): Promise<void> => {
    program.stop();
    await program.exit;
    await owner.stop();
  };
  return {
    home: { directory, runtime, terminal, port, root: await rootOf(directory), device: deviceCommand(directory) },
    listened,
    shown,
    stop,
  };
}

describe("a board that comes and goes, at the door of a real owner", () => {
  it("has its last value kept as it leaves, told after a restart, and is missed by when it was last here", {
    timeout: 60_000,
  }, async () => {
    const directory = directories.create();
    await addDevices(directory, ["greenhouse"], [], "operator");
    running.push(() => OWNER_TIME.reset());
    const first = await opened(directory);
    const board = await joined(first.home, "reader", [{ cap: "manifest", digest: sha256Hex(READER), bytes: Buffer.byteLength(READER) }]);
    await declares(board, READER);
    await waitFor(async () => (await first.home.device("show", "greenhouse")).out.includes("waits for you"));
    expect((await first.home.device("approve", "greenhouse", "reader")).code).toBe(0);
    expect((await first.home.device("away", "greenhouse", "3")).code).toBe(0);
    const measured = async () => (await first.shown()).reports.flatMap(({ readings }) => readings);
    // What it says before its door knows that it is approved is not taken: a reader says it again, too.
    await waitFor(async () => {
      board.send({ type: "reading", id: "car.fuel", value: 41, ageMs: 0 });
      return (await measured()).length === 1;
    });
    const { deviceLast } = first.home.runtime.store.asPort().repositories;
    expect(await deviceLast.list("greenhouse")).toEqual([]);
    // As each board does once a minute: its door says by that when it went.
    board.send({ type: "health", uptime: 1 });
    await waitFor(async () => (await first.shown()).connected);
    board.socket.close();
    await board.closed;
    // Well before the door lets the device go, and before the minute is over that it is else written after.
    await waitFor(async () => (await deviceLast.list("greenhouse")).length === 1, 10_000);
    const [kept] = await deviceLast.list("greenhouse");
    expect(kept).toMatchObject({ board: "reader", kind: "device.reading", name: "car.fuel", quantity: "fuelPct", unit: "%", value: 41 });
    await first.stop();

    OWNER_TIME.advance(DAY);
    const second = await opened(directory);
    const { comes, reports, parts } = await second.shown();
    expect(reports).toMatchObject([{ board: "reader", comes: true, readings: [{ id: "car.fuel", value: 41, stale: true }] }]);
    const measuredAt = Date.parse(reports[0]?.readings[0]?.at ?? "");
    expect(Math.abs(measuredAt - Date.parse(kept?.at ?? ""))).toBeLessThan(1_000);
    expect(comes?.awaySince).toBe(parts[0]?.seenAt);
    expect(await second.listened()).toEqual([]);
    await second.stop();

    // With nothing kept, when it was last here says it all the same.
    await withDevices(directory, async (registry) => void (await registry.away("greenhouse", { keepsSaid: false })));
    OWNER_TIME.advance(3 * DAY);
    const third = await opened(directory);
    expect((await third.shown()).reports).toEqual([]);
    const lastHeard = new Date(Math.round(Date.parse(parts[0]?.seenAt ?? "") / 60_000) * 60_000).toISOString();
    expect(await third.listened()).toEqual([{ key: "device:missed:greenhouse/reader", data: { device: "greenhouse", lastHeard } }]);
  });
});
