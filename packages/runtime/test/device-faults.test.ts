import type { DeviceFault, DeviceFaultList, DeviceFaultsKept } from "@tavi/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { SqliteStore } from "../src/persistence/store.js";

const stores: SqliteStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const ADDED = "2026-03-01T01:00:00.000Z";
const READ = "2026-03-01T17:10:00.000Z";
const HEARD = "2026-03-01T18:40:00.000Z";
const STORED: DeviceFaultList = {
  ...{ board: "reader", list: "stored", from: "7E8" },
  ...{ readAt: READ, boardSince: ADDED, firstAt: HEARD, more: false },
};
const P0420: DeviceFault = {
  ...{ board: "reader", list: "stored", from: "7E8", code: "P0420" },
  ...{ firstSeen: READ, lastSeen: READ, goneSince: null, timesBack: 0 },
  came: { id: "3f2a", since: READ, count: 2, kind: "first" },
  news: 0,
  back: 0,
};
const GONE: DeviceFault = {
  ...P0420,
  code: "P0301",
  goneSince: HEARD,
  timesBack: 2,
  came: { id: "91bc", since: HEARD, count: 1, kind: "new" },
  news: 2,
  back: 1,
};
const KEPT: DeviceFaultsKept = { lists: [STORED], faults: [GONE, P0420] };
const NOTHING: DeviceFaultsKept = { lists: [], faults: [] };

const opened = () => {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  stores.push(store);
  const { devices, deviceFaults } = store.asPort().repositories;
  for (const id of ["car", "van"]) devices.add({ id, handle: id, name: id, area: null, about: null, approves: false }, ADDED);
  const board = (part: string, now = ADDED, replaces?: string) =>
    devices.putPart({
      ...{ deviceId: "car", part, tokenSha256: "3f".repeat(32), unitId: null, now },
      ...(replaces === undefined ? {} : { replaces }),
    });
  board("reader");
  return { devices, faults: deviceFaults, board };
};

describe("the faults a device said it has", () => {
  it("are kept for their device alone, in place of what was kept of it, and a list that holds none is kept too", () => {
    const { faults } = opened();
    faults.put("car", KEPT);
    const van: DeviceFaultList = { ...STORED, board: null, boardSince: null, from: null, more: true };
    faults.put("van", { lists: [van], faults: [] });
    expect(faults.read("car")).toEqual(KEPT);
    expect(faults.read("van")).toEqual({ lists: [van], faults: [] });
    faults.put("car", { lists: [{ ...STORED, readAt: HEARD }], faults: [] });
    expect(faults.read("car")).toEqual({ lists: [{ ...STORED, readAt: HEARD }], faults: [] });
    expect(faults.read("nobody")).toEqual(NOTHING);
  });

  it("are of no device that is not there, and of no board that is another by now, however long ago it read them", () => {
    const { faults, board } = opened();
    faults.put("nobody", KEPT);
    expect(faults.read("nobody")).toEqual(NOTHING);
    for (const other of [null, "other"]) {
      faults.put("car", { lists: [{ ...STORED, board: other }], faults: [{ ...P0420, board: other }] });
      expect(faults.read("car")).toEqual(NOTHING);
    }
    faults.put("car", { lists: [{ ...STORED, readAt: "2026-02-01T01:00:00.000Z" }], faults: [] });
    expect(faults.read("car").lists).toHaveLength(1);
    // One let in while the clock was ahead, and one after it was put back: each is told from the one before it all the same.
    for (const now of ["2026-03-02T01:00:00.000Z", "2026-02-01T01:00:00.000Z"]) {
      board("reader", now);
      faults.put("car", KEPT);
      expect(faults.read("car")).toEqual(NOTHING);
      faults.put("car", { lists: [{ ...STORED, boardSince: now }], faults: [] });
      expect(faults.read("car").lists).toHaveLength(1);
    }
  });

  it("go with their board, with the one that takes its place, and with their device; what a person said of a list stays for a board like it", () => {
    const { devices, faults, board } = opened();
    faults.setLevel("car", { board: "reader", list: "pending" }, "warn");
    faults.put("car", KEPT);
    board("reader");
    expect(faults.read("car")).toEqual(NOTHING);
    faults.put("car", KEPT);
    board("reader-2", ADDED, "reader");
    expect(faults.read("car")).toEqual(NOTHING);
    expect(faults.levels("car")).toEqual([{ board: "reader-2", list: "pending", level: "warn" }]);
    faults.put("car", { lists: [{ ...STORED, board: "reader-2" }], faults: [{ ...P0420, board: "reader-2" }] });
    expect(faults.read("car").faults).toHaveLength(1);
    devices.removePart("car", "reader-2", ADDED);
    expect(faults.read("car")).toEqual(NOTHING);
    expect(faults.levels("car")).toEqual([]);
    board("reader");
    faults.put("car", KEPT);
    devices.remove("car", ADDED);
    expect(faults.read("car")).toEqual(NOTHING);
  });

  it("go once its person has nothing kept, and none is kept from then on", () => {
    const { devices, faults } = opened();
    faults.setLevel("car", { board: "reader", list: "stored" }, "critical");
    faults.put("car", KEPT);
    devices.change("car", { keepsFaults: "year" });
    expect(faults.read("car")).toEqual(KEPT);
    devices.change("car", { keepsSaid: false });
    expect(faults.read("car")).toEqual(NOTHING);
    faults.put("car", KEPT);
    expect(faults.read("car")).toEqual(NOTHING);
    expect(faults.levels("car")).toHaveLength(1);
    expect(devices.change("car", { keepsSaid: true })).toMatchObject({ keepsSaid: true, keepsFaults: "year" });
    faults.put("car", KEPT);
    expect(faults.read("car")).toEqual(KEPT);
  });

  it("matter as a person says, until they leave it to the maker again", () => {
    const { faults } = opened();
    const stored = { board: "reader", list: "stored" };
    faults.setLevel("car", stored, "info");
    faults.setLevel("car", stored, "critical");
    expect(faults.levels("car")).toEqual([{ ...stored, level: "critical" }]);
    faults.setLevel("car", stored, null);
    expect(faults.levels("car")).toEqual([]);
    faults.setLevel("van", { board: null, list: "stored" }, "info");
    expect(faults.levels("van")).toEqual([{ board: null, list: "stored", level: "info" }]);
    expect(() => faults.setLevel("car", { board: null, list: "stored" }, "info")).toThrow("there is no board");
    expect(() => faults.setLevel("nobody", { board: null, list: "stored" }, "info")).toThrow("there is no board");
  });
});
