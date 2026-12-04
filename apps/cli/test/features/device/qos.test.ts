import { describe, expect, it } from "vitest";

import { createDeviceQos, type QosReading, qosLevelOf, readBoard } from "../../../src/features/device/qos.js";
import { qosLine } from "../../../src/features/device/simulator.js";

describe("the board's load", () => {
  it("asks to conserve when throttled or short of memory, and for the minimum when very short or both", () => {
    expect(qosLevelOf({ availableRatio: 0.5, throttled: false })).toEqual({ level: "normal", reasons: [] });
    expect(qosLevelOf({ availableRatio: 0.5, throttled: true })).toEqual({ level: "conserve", reasons: ["throttled"] });
    expect(qosLevelOf({ availableRatio: 0.1, throttled: false })).toEqual({ level: "conserve", reasons: ["memory"] });
    expect(qosLevelOf({ availableRatio: 0.1, throttled: true })).toEqual({ level: "minimal", reasons: ["throttled", "memory"] });
    expect(qosLevelOf({ availableRatio: 0.03, throttled: false })).toEqual({ level: "minimal", reasons: ["memory"] });
  });

  it("tells the sidecar at once when pressed harder, eases only after two readings, and nothing on watch while at ease", async () => {
    let reading: QosReading = { availableRatio: 0.5, throttled: false };
    const qos = createDeviceQos(async () => reading);
    const told: string[] = [];
    const send = (state: { level: string }) => {
      told.push(state.level);
      return true;
    };
    qos.attach(send);
    expect(told).toEqual([]);
    reading = { availableRatio: 0.5, throttled: true };
    await qos.check();
    expect(told).toEqual(["conserve"]);
    await qos.check();
    expect(told).toEqual(["conserve"]);
    reading = { availableRatio: 0.5, throttled: false };
    await qos.check();
    expect(qos.current.level).toBe("conserve");
    await qos.check();
    expect(told).toEqual(["conserve", "normal"]);
    // A sidecar that watches while the board is pressed is told at once.
    reading = { availableRatio: 0.02, throttled: false };
    await qos.check();
    const later: string[] = [];
    qos.attach((state) => {
      later.push(state.level);
      return true;
    });
    expect(later).toEqual(["minimal"]);
    expect(qos.sendIs(send)).toBe(false);
  });

  it("tries again at the next reading when the level could not be sent", async () => {
    const qos = createDeviceQos(async () => ({ availableRatio: 0.5, throttled: true }));
    const tries: boolean[] = [];
    let open = false;
    qos.attach(() => {
      tries.push(open);
      return open;
    });
    await qos.check();
    open = true;
    await qos.check();
    await qos.check();
    expect(tries).toEqual([false, true]);
  });

  it("tells the owner each reading taken, and nothing when the board could not be read", async () => {
    const readings: QosReading[] = [];
    let fails = false;
    const qos = createDeviceQos(
      async () => {
        if (fails) throw new Error("unreadable");
        return { availableRatio: 0.5, throttled: true };
      },
      60_000,
      (reading) => readings.push(reading),
    );
    await qos.check();
    fails = true;
    await qos.check();
    expect(readings).toEqual([{ availableRatio: 0.5, throttled: true }]);
  });

  it("is at ease off Linux, without reading anything", async () => {
    expect(await readBoard("darwin")).toEqual({ availableRatio: 1, throttled: false });
    expect(await readBoard("win32")).toEqual({ availableRatio: 1, throttled: false });
  });

  it("is noted by the simulated sidecar with what it changes", () => {
    expect(qosLine("conserve", ["throttled"])).toBe(
      "* the owner asks to conserve (throttled): the detector runs less often, sound events are dropped",
    );
    expect(qosLine("minimal", ["memory"])).toContain("only the wake word and safety are kept");
    expect(qosLine("normal", [])).toBe("* the owner says the board is at ease: detector and sound events at full rate");
  });
});
