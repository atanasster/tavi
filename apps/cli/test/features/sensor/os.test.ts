import { REPORTABLE_SENSOR_KINDS } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { loadedSensorHub } from "../../../src/features/device/sensors.js";
import { SENSOR_REPORT_KINDS } from "../../../src/features/sensor/parse.js";
import { osProbesOf, startOsProbes } from "../../../src/features/sensor/os.js";

describe("the owner's OS probes", () => {
  it("load nothing until one is on, then note what they read in the world state, as this computer's", async () => {
    const runtime = {};
    let noted = 0;
    const ran: string[] = [];
    const host = {
      platform: "linux" as const,
      run: async (command: string) => {
        ran.push(command);
        if (command === "gsettings") return "false\n";
        throw new Error(`spawn ${command} ENOENT`);
      },
      readText: async () => "",
      list: async () => [],
    };
    const options = { now: () => new Date("2026-12-03T12:00:00.000Z"), onNoted: () => (noted += 1), host };
    await startOsProbes(runtime, [], options);
    expect(osProbesOf(runtime)).toBeUndefined();
    expect(loadedSensorHub(runtime)).toBeUndefined();

    await startOsProbes(runtime, ["focus", "mic"], options);
    await osProbesOf(runtime)?.poll();
    expect(loadedSensorHub(runtime)?.world.attention()).toMatchObject({ busy: true });
    expect(noted).toBeGreaterThan(0);
    expect(osProbesOf(runtime)?.status()).toEqual([
      { probe: "focus", state: "on" },
      { probe: "mic", state: "unavailable", reason: "its tool failed: spawn pactl ENOENT" },
    ]);
    expect(loadedSensorHub(runtime)?.ingress.sources()).toEqual([expect.objectContaining({ source: "os" })]);
    // Turned off: read no more.
    await startOsProbes(runtime, [], options);
    const asked = ran.length;
    await osProbesOf(runtime)?.poll();
    expect(ran.length).toBe(asked);
    osProbesOf(runtime)?.stop();
  });

  it("report only the kinds the registry lets a person report", () => {
    expect([...SENSOR_REPORT_KINDS].sort()).toEqual([...REPORTABLE_SENSOR_KINDS].sort());
  });
});
