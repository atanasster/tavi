import { type DeviceRecord, freeDeviceHandle } from "@tavi/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { SqliteStore } from "../src/persistence/store.js";

const stores: SqliteStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const registry = () => {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  stores.push(store);
  return store.asPort().repositories.devices;
};
const AT = "2026-03-01T01:00:00.000Z";
const LATER = "2026-03-02T01:00:00.000Z";
const device = (id: string, name = id): Pick<DeviceRecord, "id" | "handle" | "name" | "area" | "approves"> => ({
  id,
  handle: freeDeviceHandle(id, []),
  name,
  area: null,
  approves: false,
});
const digest = (letter: string): string => letter.repeat(64);

describe("the registry of devices", () => {
  it("keeps each device as it was added, and what is changed of it", async () => {
    const devices = registry();
    await devices.add(device("Hall_1", "Hall"), AT);
    await devices.add(device("kitchen", "Кухня"), LATER);
    await devices.change("Hall_1", { name: "The hall", area: "Hall", handle: "hall", approves: true });
    expect(await devices.list()).toEqual([
      { id: "Hall_1", handle: "hall", name: "The hall", area: "Hall", approves: true, addedAt: AT, parts: [] },
      { id: "kitchen", handle: "kitchen", name: "Кухня", area: null, approves: false, addedAt: LATER, parts: [] },
    ]);
    expect((await devices.remove("Hall_1")).name).toBe("The hall");
    expect(await devices.get("Hall_1")).toBeUndefined();
    await expect(async () => await devices.change("Hall_1", { name: "x" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("holds no two with one id, handle or name, whatever their case", async () => {
    const devices = registry();
    await devices.add(device("kitchen", "Кухня"), AT);
    await expect(async () => await devices.add({ ...device("KITCHEN", "x"), handle: "other" }, AT)).rejects.toThrow("the id");
    await expect(async () => await devices.add(device("other", "КУХНЯ"), AT)).rejects.toThrow("the name");
    await expect(async () => await devices.add({ ...device("other"), handle: "kitchen" }, AT)).rejects.toThrow("the handle");
    expect(await devices.list()).toHaveLength(1);
  });

  it("knows a board by the digest of its token, until it is replaced, taken out, or its device is", async () => {
    const devices = registry();
    await devices.add(device("greenhouse"), AT);
    const part = { deviceId: "greenhouse", unitId: null, now: AT };
    await devices.putPart({ ...part, part: "ear", tokenSha256: digest("a") });
    const both = await devices.putPart({ ...part, part: "eye", tokenSha256: digest("b") });
    expect(both.parts.map((one) => one.part)).toEqual(["ear", "eye"]);
    expect(JSON.stringify(both)).not.toContain(digest("a"));
    expect(await devices.partByToken(digest("a"))).toEqual({ deviceId: "greenhouse", part: "ear" });
    await devices.seen("greenhouse", "ear", LATER);
    expect((await devices.get("greenhouse"))?.parts[0]?.seenAt).toBe(LATER);

    await devices.putPart({ ...part, part: "ear", tokenSha256: digest("c") });
    expect(await devices.partByToken(digest("a"))).toBeUndefined();
    await devices.removePart("greenhouse", "ear");
    expect(await devices.partByToken(digest("c"))).toBeUndefined();
    await devices.remove("greenhouse");
    expect(await devices.partByToken(digest("b"))).toBeUndefined();
    await expect(async () => await devices.putPart({ ...part, part: "ear", tokenSha256: "short" })).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });

  it("makes a handle of what a device is called, and never one that is taken", () => {
    expect(freeDeviceHandle("Greenhouse sensor (2nd)", [])).toBe("greenhouse-sensor-2nd");
    expect(freeDeviceHandle("greenhouse", ["greenhouse", "greenhouse-2"])).toBe("greenhouse-3");
    expect(freeDeviceHandle("Кухня", [])).toBe("device");
    const long = "a-very-long-name-of-a-thing";
    expect(freeDeviceHandle(long, [freeDeviceHandle(long, [])]).length).toBeLessThanOrEqual(24);
  });
});
