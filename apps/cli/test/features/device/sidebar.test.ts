import { HOUSEHOLD_PRINCIPAL_ID, type DeviceManifestTexts, type DeviceRecord } from "@tavi/contracts";
import type { LastReport } from "@tavi/sensors";
import { descriptionOf, manifestText, type MadeDevice } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { AWAY_AFTER_MS, standingNow, type Listened, type WatchedDevice } from "../../../src/features/device/last-heard.js";
import { sidebarDevices } from "../../../src/features/device/sidebar.js";

/** A device as its row in the sidebar says it, and whose rows there are. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse("2026-12-25T12:00:00.000Z");
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const LISTENED: Listened = { nowMs: NOW, heardSinceMs: NOW - 80 * HOUR, startedMs: NOW - 90 * HOUR };

type Part = DeviceRecord["parts"][number];
const board = (part: string, seenMs: number | undefined, more: Partial<Part> = {}): Part => ({
  part,
  unitId: null,
  addedAt: ago(100 * HOUR),
  seenAt: seenMs === undefined ? null : ago(seenMs),
  goneAt: null,
  cable: null,
  ...more,
});
const reading = (quantity: string, value: number, ageMs = 0): LastReport => ({
  source: "device:hall/ear",
  kind: "env.reading",
  data: { quantity, value },
  ageMs,
  holds: ageMs < 30 * MINUTE,
});
function device(parts: readonly Part[], more: Partial<WatchedDevice> = {}, manifest: MadeDevice = {}): WatchedDevice {
  const known = descriptionOf({ device: { model: "one" }, ...manifest });
  return {
    device: {
      id: "hall",
      handle: "hall",
      name: "Hall",
      area: null,
      parts: [...parts],
      manifests: [],
      belongsTo: null,
    } as unknown as DeviceRecord,
    last: [],
    approved: new Map((parts.length === 0 ? [null] : parts.map(({ part }) => part)).map((part) => [part, known])),
    health: [],
    connected: false,
    ...more,
  };
}
const well = (part: string, more: object = {}) => ({ part, health: { uptime: 5, at: ago(0), ...more } });

describe("how a device is", () => {
  it("is away once it was silent for two minutes, and says since when", () => {
    expect(standingNow(device([board("ear", AWAY_AFTER_MS - 1)]), LISTENED)).toEqual({ connected: false });
    expect(standingNow(device([board("ear", 2 * HOUR)]), LISTENED)).toEqual({ connected: false, away: { heardMs: NOW - 2 * HOUR } });
    expect(standingNow(device([board("ear", 2 * HOUR)], { health: [well("ear")] }), LISTENED)).toEqual({ connected: true });
  });

  it("is not away while it sleeps, until it missed two of its wakings", () => {
    const sleeps = { capabilities: { reach: { mode: "sleeps", wakes: { everyS: 3_600 } } } };
    expect(standingNow(device([board("ear", 90 * MINUTE)], {}, sleeps), LISTENED)).toEqual({ connected: false });
    expect(standingNow(device([board("ear", 3 * HOUR)], {}, sleeps), LISTENED).away).toEqual({ heardMs: NOW - 3 * HOUR });
  });

  it("is away as soon as any other where it comes and goes, and that is no fault of it", () => {
    const comes = {
      capabilities: { reach: { mode: "comes" } },
      readings: [{ id: "f", quantity: "fuelPct", unit: "%", everyS: { min: 60, max: 3_600 } }],
    };
    expect(standingNow(device([board("ear", 3 * MINUTE)], {}, comes), LISTENED)).toEqual({
      connected: false,
      away: { heardMs: NOW - 3 * MINUTE, comes: true },
    });
    expect(standingNow(device([], {}, comes), LISTENED)).toEqual({ connected: false });
    // With a board that should be there it is away as any device is.
    const two = device([board("ear", 3 * HOUR), board("eye", 2 * HOUR)], {}, comes);
    const mixed = { ...two, approved: new Map([...two.approved]).set("eye", descriptionOf({ device: { model: "one" } })) };
    expect(standingNow(mixed, LISTENED).away).toEqual({ heardMs: NOW - 2 * HOUR });
  });

  it("is not said to be away before anybody could have heard it, nor one that never came", () => {
    const gone = device([board("ear", 2 * HOUR)]);
    expect(standingNow(gone, { ...LISTENED, heardSinceMs: NOW - MINUTE })).toEqual({ connected: false });
    expect(standingNow(gone, { ...LISTENED, heardSinceMs: undefined })).toEqual({ connected: false });
    expect(standingNow(device([board("ear", undefined)]), LISTENED)).toEqual({ connected: false });
  });

  it("is away as a whole only while none of its boards is here, since the last of them was", () => {
    const two = [board("ear", 3 * HOUR), board("eye", 2 * HOUR), board("old", HOUR, { goneAt: ago(HOUR) })];
    expect(standingNow(device(two, { health: [well("ear")] }), LISTENED)).toEqual({ connected: true });
    expect(standingNow(device(two), LISTENED).away).toEqual({ heardMs: NOW - 2 * HOUR });
  });

  it("is, of one that is one thing, whether its own sidecar is here, once it was approved", () => {
    expect(standingNow(device([], { connected: true }), LISTENED)).toEqual({ connected: true });
    expect(standingNow(device([]), LISTENED)).toEqual({ connected: false, away: {} });
    expect(standingNow(device([]), { ...LISTENED, startedMs: NOW - MINUTE })).toEqual({ connected: false });
    expect(standingNow({ ...device([]), approved: new Map() }, LISTENED)).toEqual({ connected: false });
  });

  it("has the first thing it measures that is new enough, and a battery that is nearly empty", () => {
    const here = { health: [well("ear", { batteryPct: 9 })] };
    const last = [reading("humidityPct", 41), reading("temperatureC", 21.43)];
    expect(standingNow(device([board("ear", 0)], { ...here, last }), LISTENED)).toEqual({
      connected: true,
      batteryLow: true,
      reading: { value: 21.4, unit: "°C" },
    });
    expect(standingNow(device([board("ear", 0)], { last: [reading("temperatureC", 21, 5 * HOUR)] }), LISTENED).reading).toBeUndefined();
    const charging = [well("ear", { batteryPct: 9, charging: true })];
    expect(standingNow(device([board("ear", 0)], { health: charging }), LISTENED)).toEqual({ connected: true });
  });
});

describe("the devices of a sidebar", () => {
  const record = (id: string, area: string | null): DeviceRecord => ({ ...device([board("ear", 2 * HOUR)]).device, id, name: id, area });
  const HOLDERS: Readonly<Record<string, string>> = { sams: "p-sam", anas: "p-ana" };
  const devices = [
    record("wall", null),
    record("oven", "Kitchen"),
    record("sams", "Attic"),
    record("anas", "Hall"),
    record("lamp", "Hall"),
  ];
  const listed = async (
    viewer: Parameters<typeof sidebarDevices>[1],
    principalId: string,
    accountsOn = true,
    all = devices,
    texts: readonly DeviceManifestTexts[] = [],
  ) =>
    await sidebarDevices(
      {
        registry: { list: () => all, manifests: async () => texts },
        holderOf: (id) => HOLDERS[id] ?? HOUSEHOLD_PRINCIPAL_ID,
        accountsOn,
        watched: async (one) => ({ ...device([board("ear", 2 * HOUR)], { last: [reading("temperatureC", 20, 3 * MINUTE)] }), device: one }),
        listened: LISTENED,
        rooms: ["Kitchen", "hall"],
      },
      viewer,
      principalId,
      { oven: { pinned: true } },
    );

  it("are a member's own and the household's, of which they are told nothing that says who is at home", async () => {
    const rows = await listed({ ownOnly: true }, "p-sam");
    // By room as the household has them, then any other room, then none.
    expect(rows.map(({ id }) => id)).toEqual(["oven", "lamp", "sams", "wall"]);
    expect(rows[0]).toEqual({
      id: "oven",
      name: "oven",
      room: "Kitchen",
      closed: true,
      talks: true,
      connected: false,
      away: {},
      pinned: true,
    });
    expect(rows[2]).toMatchObject({ id: "sams", mine: true, away: { since: ago(3 * MINUTE) }, reading: { value: 20, unit: "°C" } });
    expect(rows[2]).not.toHaveProperty("closed");
  });

  it("are an admin's own and the household's, whole, and nobody else's", async () => {
    const rows = await listed({ ownOnly: true, admin: true }, "p-ana");
    expect(rows.map(({ id }) => id)).toEqual(["oven", "anas", "lamp", "wall"]);
    expect(rows[0]).toMatchObject({ away: { since: ago(3 * MINUTE) }, reading: { value: 20 } });
    expect(rows.some(({ closed }) => closed)).toBe(false);
  });

  it("say to an admin alone that one of them waits to be approved", async () => {
    const says = (approved: object | null, waiting: object | null) => ({ part: "ear", approved, waiting });
    const waits = async (
      viewer: Parameters<typeof sidebarDevices>[1],
      manifests: readonly object[],
      waiting: string | null = manifestText(),
    ) => {
      const one = { ...record("oven", "Kitchen"), manifests } as unknown as DeviceRecord;
      return (await listed(viewer, "p-ana", true, [one], [{ part: "ear", approved: null, waiting }]))[0]?.waits;
    };
    const admin = { ownOnly: true, admin: true };
    expect(await waits(admin, [says({}, {})])).toBe("changed");
    expect(await waits(admin, [says({}, {}), says(null, {})])).toBe("pending");
    expect(await waits(admin, [says({}, null)])).toBeUndefined();
    expect(await waits({ ownOnly: true }, [says(null, {})])).toBeUndefined();
    // What this Tavi cannot read, as of a program of another release, can be approved by nobody: it waits for no yes.
    expect(await waits(admin, [says(null, {})], '{"link":99}')).toBeUndefined();
    expect(await waits(admin, [says({}, {})], null)).toBeUndefined();
  });

  it("are all of them where nobody has an account, and nothing says whose any is", async () => {
    const rows = await listed({ ownOnly: false }, "p-sam", false);
    expect(rows).toHaveLength(5);
    expect(rows.some(({ mine }) => mine)).toBe(false);
  });
});
