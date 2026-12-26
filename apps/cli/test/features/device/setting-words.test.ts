import type { ShownDeviceSetting } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { parseDevice } from "../../../src/features/device/parse.js";
import { settingText } from "../../../src/features/device/setting-words.js";

/** `tavi device setting`: what is typed for a change, and how each setting is printed. */

const said = (...args: string[]) => {
  const parsed = parseDevice(["setting", "hall", ...args]);
  return "device" in parsed ? parsed.device?.setting : undefined;
};

describe("tavi device setting", () => {
  it("reads a figure, a yes or no, or a name, and what more is wanted of it", () => {
    expect(said()).toBeUndefined();
    expect(said("volume")).toEqual({ setting: "volume", changes: false });
    expect(said("volume", "40", "--pin", "--board", "ear")).toEqual({
      ...{ setting: "volume", changes: true, value: 40 },
      ...{ pinned: true, board: "ear" },
    });
    expect(said("greets", "false")).toMatchObject({ value: false });
    expect(said("colour", "warm")).toMatchObject({ value: "warm" });
    expect(said("volume", "--unpin")).toEqual({ setting: "volume", changes: true, pinned: false });
    expect(said("volume", "--level", "private")).toMatchObject({ changes: true, level: "private" });
  });

  it("refuses what makes no sense together", () => {
    for (const [args, why] of [
      [["volume", "40", "--pin", "--unpin"], "not both"],
      [["--pin"], "say which"],
      [["--board", "ear"], "say which"],
      [["volume", "--level", "open"], "--level must be"],
      [["volume", "40", "50"], "takes the device's id and the setting and its value only"],
    ] as const)
      expect(() => said(...args), why).toThrow(why);
  });

  it("prints what is in force, what is wanted beside it, and what it takes", () => {
    const volume: ShownDeviceSetting = {
      ...{ board: null, id: "volume", type: "integer", min: 0, max: 100, unit: "%", restarts: false },
      ...{ level: "preference", leastLevel: "preference", pinned: false, waits: false, held: false },
    } as const;
    expect(settingText(volume)).toBe(
      "volume: the device has not said yet\n  takes a whole number, 0 to 100 %; a chat you let may change it",
    );
    const at = "2026-12-26T12:00:00.000Z";
    const full = {
      ...({ ...volume, board: "ear", title: "Loudness", wanted: 95, pinned: true, held: true, level: "behaviour" } as const),
      said: { value: 80, status: "clamped", at },
    } as const;
    expect(settingText(full).split("\n")).toEqual([
      'volume of ear ("Loudness"): 80 %, the nearest it allows',
      "  wanted: 95 %",
      "  pinned: it goes back to that when it is changed at the device",
      "  takes a whole number, 0 to 100 %; you are asked each time a chat would change it",
      "  its new firmware makes something else of it: look at that and approve it first",
    ]);
    expect(settingText({ ...volume, wanted: 20, waits: true })).toContain("wanted: 20 %, once the device takes it");
  });
});
