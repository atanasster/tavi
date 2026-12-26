import type { DeviceSettingRecord } from "@tavi/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { SqliteStore } from "../src/persistence/store.js";

const stores: SqliteStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const AT = "2026-03-01T01:00:00.000Z";
const TOKEN = "3f".repeat(32);
const VOLUME: DeviceSettingRecord = {
  device: "hall",
  board: "ear",
  id: "volume",
  wanted: 40,
  n: 3,
  pinned: true,
  level: "behaviour",
  said: { value: 60, status: "clamped", n: 2, at: AT },
};

const opened = () => {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  stores.push(store);
  const { devices, deviceSettings } = store.asPort().repositories;
  for (const id of ["hall", "lamp"]) devices.add({ id, handle: id, name: id, area: null, about: null, approves: false }, AT);
  const board = (part: string, replaces?: string) =>
    devices.putPart({ deviceId: "hall", part, tokenSha256: TOKEN, unitId: null, now: AT, ...(replaces === undefined ? {} : { replaces }) });
  board("ear");
  return { devices, settings: deviceSettings, board };
};

describe("what is wanted of a device's settings", () => {
  it("is kept as it was put, for its device alone, in the order of its boards", () => {
    const { settings } = opened();
    const night: DeviceSettingRecord = { device: "hall", board: null, id: "night", wanted: false, n: 0, pinned: false };
    settings.put(VOLUME, AT);
    settings.put(night, AT);
    settings.put({ ...VOLUME, device: "lamp", board: null }, AT);
    expect(settings.list("hall")).toEqual([night, VOLUME]);

    // Nothing of what it was stays: nobody wants a value of it any more, and it is held to its manifest's level.
    const { wanted: _wanted, level: _level, said: _said, ...bare } = VOLUME;
    settings.put({ ...bare, pinned: false }, AT);
    expect(settings.list("hall")[1]).toEqual({ ...bare, pinned: false });
  });

  it("is refused for a device that is not there", () => {
    const { settings } = opened();
    expect(() => settings.put({ ...VOLUME, device: "nobody" }, AT)).toThrowError(/nobody/u);
  });

  it("goes with its board, and with its device", () => {
    const { devices, settings } = opened();
    settings.put(VOLUME, AT);
    settings.put({ ...VOLUME, board: null }, AT);
    devices.removePart("hall", "ear", AT);
    expect(settings.list("hall").map(({ board }) => board)).toEqual([null]);
    devices.remove("hall", AT);
    expect(settings.list("hall")).toEqual([]);
  });

  it("is wanted of the board that takes the place of another, which has said nothing yet", () => {
    const { settings, board } = opened();
    settings.put(VOLUME, AT);
    const { said: _said, ...wanted } = VOLUME;
    board("ear-2", "ear");
    expect(settings.list("hall")).toEqual([{ ...wanted, board: "ear-2" }]);
    settings.put({ ...VOLUME, board: "ear-2" }, AT);
    board("ear-2");
    expect(settings.list("hall")).toEqual([{ ...wanted, board: "ear-2" }]);
  });
});
