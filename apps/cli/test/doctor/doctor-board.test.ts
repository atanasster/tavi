import { describe, expect, it } from "vitest";

import { boardHealth, parseThrottled } from "../../src/features/doctor/board.js";
import type { DoctorDocument } from "../../src/features/doctor/reports.js";
import { doctorSummary } from "../../src/features/doctor/client.js";

describe("a board's health", () => {
  it("reads what the firmware says is happening now and has happened since boot", () => {
    expect(parseThrottled("throttled=0x50005\n")).toEqual({
      now: ["under-voltage", "throttled"],
      sinceBoot: ["under-voltage", "throttled"],
    });
    expect(parseThrottled("throttled=0x80000")).toEqual({ now: [], sinceBoot: ["soft-temperature-limit"] });
    expect(parseThrottled("throttled=0x0")).toEqual({ now: [], sinceBoot: [] });
    expect(parseThrottled('error=1 error_msg="Command not registered"')).toBeUndefined();
  });

  it("asks timedatectl and vcgencmd on Linux, and leaves out what is not there", async () => {
    const asked: string[] = [];
    const health = await boardHealth(
      "linux",
      async (command) => {
        asked.push(command);
        return command === "timedatectl" ? "no\n" : "throttled=0x10000\n";
      },
      async () => undefined,
    );
    expect(asked.sort()).toEqual(["timedatectl", "vcgencmd"]);
    expect(health).toEqual({ clockSynced: false, power: { now: [], sinceBoot: ["under-voltage"] } });
    await expect(boardHealth("linux", async (command) => (command === "timedatectl" ? "yes" : undefined))).resolves.toEqual({
      clockSynced: true,
    });
    await expect(boardHealth("darwin", async () => "yes")).resolves.toEqual({});
  });

  it("warns in the summary about an unsynchronised clock, a weak power supply and a slowed CPU", () => {
    const summary = (board: unknown) =>
      doctorSummary({
        buildId: "test",
        runtime: { engine: "node", version: "v22", persistenceMode: "in-process", deviceProfile: true, board },
      } as unknown as DoctorDocument)
        .split("\n")
        .filter((line) => /Clock|Power|CPU/.test(line));
    expect(summary({ clockSynced: false, power: { now: ["under-voltage"], sinceBoot: ["under-voltage"] } })).toEqual([
      "– Clock: not synchronised, so reminders and routines may fire at the wrong time (a board with no real-time clock needs the network at boot: timedatectl)",
      "– Power: under-voltage now; use the board's own power supply",
      "✓ CPU: not slowed since boot",
    ]);
    expect(
      summary({ clockSynced: true, power: { now: [], sinceBoot: ["under-voltage", "frequency-capped", "soft-temperature-limit"] } }),
    ).toEqual([
      "✓ Clock: synchronised",
      "– Power: under-voltage since boot; use the board's own power supply",
      "– CPU: frequency capped, near its temperature limit since boot; check the board's cooling and power supply",
    ]);
    expect(summary({ power: { now: ["throttled"], sinceBoot: ["throttled"] } })).toEqual([
      "✓ Power: no under-voltage since boot",
      "– CPU: throttled now; check the board's cooling and power supply",
    ]);
    expect(summary({})).toEqual([]);
  });
});
