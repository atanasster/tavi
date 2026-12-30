import type { DeviceLastValue } from "@tavi/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { SqliteStore } from "../src/persistence/store.js";

const stores: SqliteStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const AT = "2026-03-01T01:00:00.000Z";
const LATER = "2026-03-01T18:40:00.000Z";
const FUEL: DeviceLastValue = {
  board: "reader",
  kind: "device.reading",
  name: "car.fuel",
  quantity: "fuelPct",
  unit: "%",
  value: 62.5,
  at: LATER,
};
const CABIN: DeviceLastValue = {
  board: "reader",
  kind: "env.reading",
  name: "temperatureC",
  quantity: null,
  unit: null,
  value: -3,
  at: LATER,
};

const opened = () => {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  stores.push(store);
  const { devices, deviceLast } = store.asPort().repositories;
  for (const id of ["car", "van"]) devices.add({ id, handle: id, name: id, area: null, about: null, approves: false }, AT);
  const board = (part: string, now = AT, replaces?: string) =>
    devices.putPart({
      ...{ deviceId: "car", part, tokenSha256: "3f".repeat(32), unitId: null, now },
      ...(replaces === undefined ? {} : { replaces }),
    });
  board("reader");
  return { devices, last: deviceLast, board };
};

describe("what a device that comes and goes last measured", () => {
  it("is kept for its device alone, in place of what was kept of it", () => {
    const { last } = opened();
    last.put("car", [CABIN, FUEL]);
    last.put("van", [{ ...FUEL, board: null, value: 20 }]);
    expect(last.list("car")).toEqual([FUEL, CABIN]);
    last.put("car", [{ ...FUEL, value: 60 }]);
    expect(last.list("car")).toEqual([{ ...FUEL, value: 60 }]);
    expect(last.list("van")).toEqual([{ ...FUEL, board: null, value: 20 }]);
  });

  it("is of no device that is not there, and of no board that is another by now", () => {
    const { last, board } = opened();
    last.put("nobody", [FUEL]);
    expect(last.list("nobody")).toEqual([]);
    last.put("car", [
      { ...FUEL, board: null },
      { ...FUEL, board: "other" },
    ]);
    expect(last.list("car")).toEqual([]);
    board("reader", "2026-03-02T01:00:00.000Z");
    last.put("car", [FUEL]);
    expect(last.list("car")).toEqual([]);
  });

  it("goes with its board, with the one that takes its place, and with its device", () => {
    const { devices, last, board } = opened();
    last.put("car", [FUEL]);
    board("reader");
    expect(last.list("car")).toEqual([]);
    last.put("car", [FUEL]);
    board("reader-2", AT, "reader");
    expect(last.list("car")).toEqual([]);
    last.put("car", [{ ...FUEL, board: "reader-2" }]);
    devices.removePart("car", "reader-2", AT);
    expect(last.list("car")).toEqual([]);
    board("reader");
    last.put("car", [FUEL]);
    devices.remove("car", AT);
    expect(last.list("car")).toEqual([]);
  });

  it("goes once its person has nothing kept, and nothing is kept from then on", () => {
    const { devices, last } = opened();
    last.put("car", [FUEL]);
    devices.change("car", { missedAfterDays: null });
    expect(last.list("car")).toEqual([FUEL]);
    devices.change("car", { keepsSaid: false });
    expect(last.list("car")).toEqual([]);
    last.put("car", [FUEL]);
    expect(last.list("car")).toEqual([]);
    devices.change("car", { keepsSaid: true });
    last.put("car", [FUEL]);
    expect(last.list("car")).toEqual([FUEL]);
  });
});
