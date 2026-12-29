import type { DeviceRecord } from "@tavi/contracts";
import { describe, expect, it, vi } from "vitest";

import { deviceHolders, giveDevice, holderOfDevice, OWN_DEVICE } from "../../../src/features/device/holder.js";

/** Whom a device answers as (plans/SHARED-DEVICE-PLAN.md, 4.2). */

const HERE = new Set(["operator", "p-sam"]);
const home = (accountsOn: boolean) => ({ mainPerson: "operator", accountsOn, isHere: (id: string) => HERE.has(id) });

describe("whom a device answers as", () => {
  it.each([
    // said of it, with no accounts, with accounts
    [null, "operator", "household"],
    ["household", "household", "household"],
    ["operator", "operator", "operator"],
    ["p-sam", "operator", "p-sam"],
    ["p-gone", "operator", "household"],
  ])("said to be %s: %s with no accounts, %s with them", (belongsTo, without, withAccounts) => {
    expect(holderOfDevice({ belongsTo }, home(false))).toBe(without);
    expect(holderOfDevice({ belongsTo }, home(true))).toBe(withAccounts);
  });
});

const registryOf = (belongsTo: Record<string, string | null>) => {
  const held = new Map(Object.entries(belongsTo));
  const get = (id: string) => (held.has(id) ? ({ id, name: id, belongsTo: held.get(id) } as DeviceRecord) : undefined);
  return {
    held,
    get,
    list: () => [...held.keys()].flatMap((id) => get(id) ?? []),
    belongs: async (id: string, to: string | null) => {
      held.set(id, to);
      return get(id) as DeviceRecord;
    },
  };
};

describe("the holders of a home's devices", () => {
  it("tell of each device that answers as somebody else since, and of no other", () => {
    const registry = registryOf({ kitchen: null, desk: "operator" });
    let accountsOn = false;
    const failed = vi.fn();
    const holders = deviceHolders(registry, () => home(accountsOn), failed);
    const changed: string[] = [];
    holders.onChange(() => {
      throw new Error("no");
    });
    const stop = holders.onChange((id) => changed.push(id));
    holders.settle();
    expect(changed).toEqual([]);
    expect(holders.anyHousehold()).toBe(false);
    accountsOn = true;
    holders.settle();
    holders.settle();
    expect(changed).toEqual(["kitchen"]);
    // One that fails keeps nobody else from hearing of it.
    expect(failed).toHaveBeenCalledOnce();
    expect(holders.anyHousehold()).toBe(true);
    expect([holders.of("kitchen"), holders.of("desk"), holders.of("none")]).toEqual(["household", "operator", undefined]);
    stop();
    registry.held.set("desk", "household");
    holders.settle();
    expect(changed).toEqual(["kitchen"]);
  });
});

describe("the holder of the device that Tavi itself runs on", () => {
  it.each([
    [true, "household"],
    [false, "operator"],
  ])("changes once people have accounts, only where there is such a device: %s, %s", (hasOwn, then) => {
    let accountsOn = false;
    const holders = deviceHolders(registryOf({}), () => home(accountsOn), vi.fn(), hasOwn);
    const changed: string[] = [];
    holders.onChange((id) => changed.push(id));
    expect(holders.of(OWN_DEVICE)).toBe("operator");
    accountsOn = true;
    holders.settle();
    expect(holders.of(OWN_DEVICE)).toBe(then);
    expect([holders.anyHousehold(), changed]).toEqual(hasOwn ? [true, [OWN_DEVICE]] : [false, []]);
  });
});

describe("giving a device to somebody", () => {
  const giving = (answers = false) => {
    const registry = registryOf({ kitchen: null });
    return { registry, deps: { registry, isHere: (id: string) => HERE.has(id), answersNow: async () => answers } };
  };

  it("takes a person here, the household, or nobody in particular", async () => {
    const { registry, deps } = giving();
    for (const to of ["p-sam", "household", null]) {
      await giveDevice(deps, "kitchen", to);
      expect(registry.held.get("kitchen")).toBe(to);
    }
  });

  it("refuses somebody who is not here, and a device that is not", async () => {
    const { registry, deps } = giving();
    await expect(giveDevice(deps, "kitchen", "p-gone")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(giveDevice(deps, "attic", "p-sam")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(registry.held.get("kitchen")).toBeNull();
  });

  it("waits until the device has answered", async () => {
    const { registry, deps } = giving(true);
    await expect(giveDevice(deps, "kitchen", "p-sam")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(registry.held.get("kitchen")).toBeNull();
  });
});
