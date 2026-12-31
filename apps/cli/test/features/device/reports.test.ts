import type { DeviceRecord } from "@tavi/contracts";
import { descriptionOf, type MadeDevice } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { deviceReports } from "../../../src/features/device/reports.js";

/** What a person is shown of what a device last measured. */

const NOW = "2026-12-25T12:00:00.000Z";
const device = { id: "fern", handle: "fern", name: "Fern", parts: [] } as unknown as DeviceRecord;
const FERN: MadeDevice = {
  device: { model: "fern" },
  readings: [{ id: "deep", quantity: "rootThirst", unit: "mT", title: "Root thirst" }],
};
const manifest = descriptionOf(FERN);

describe("what a device last measured", () => {
  it("is told with what its maker calls it, when it was taken, and when it was said again since", () => {
    const last = [
      { source: "device:fern", kind: "device.reading", data: { reading: "deep", value: 12 }, ageMs: 14_000, saidMs: 0, holds: true },
    ];
    const [report] = deviceReports({ device, last, approved: new Map([[null, manifest]]) }, [], NOW);
    expect(report?.readings).toEqual([
      {
        id: "deep",
        quantity: "rootThirst",
        unit: "mT",
        title: "Root thirst",
        value: 12,
        at: "2026-12-25T11:59:46.000Z",
        saidAt: NOW,
        stale: false,
      },
    ]);
    expect(report).not.toHaveProperty("comes");
  });

  it("says of each board by itself whether it comes and goes", () => {
    const parts = ["reader", "garage"].map((part) => ({ part }));
    const last = parts.map(({ part }) => ({
      ...{ source: `device:fern/${part}`, kind: "device.reading", data: { reading: "deep", value: 12 } },
      ...{ ageMs: 86_400_000, holds: false },
    }));
    const approved = new Map([
      ["reader", descriptionOf({ ...FERN, capabilities: { reach: { mode: "comes" } } })],
      ["garage", manifest],
    ]);
    const reports = deviceReports({ device: { ...device, parts } as unknown as DeviceRecord, last, approved }, [], NOW);
    expect(reports.map(({ board, comes }) => [board, comes])).toEqual([
      ["reader", true],
      ["garage", undefined],
    ]);
  });
});
