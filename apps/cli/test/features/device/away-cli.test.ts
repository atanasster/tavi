import { canonicalJson } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { capture, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT } from "../../../src/cli/exit.js";
import { parseArgs } from "../../../src/cli/parse.js";
import { deviceCliCommand, type DeviceCliHost } from "../../../src/features/device/client.js";
import { withDevices } from "../../support/named-devices.js";

/** `tavi device away` and the approval of a device that comes and goes, with no owner: on the database itself. */

const directories = temporaryDirectories({ prefix: "tavi-away-" });
afterEach(() => directories.cleanup());

const run = async (dataDirectory: string, ...argv: string[]) => {
  const { device } = parseArgs(["device", ...argv]);
  const said = capture();
  const exit = await deviceCliCommand({ ...device, dataDirectory } as never, said.io, { platform: "linux" } as DeviceCliHost);
  return { exit, out: said.stdout(), err: said.stderr() };
};
const BOILER = canonicalJson({
  manifest: 1,
  device: { model: "boiler" },
  faults: [{ id: "stored", title: "Stored faults", level: "warn" }],
});
const CAR = canonicalJson({ manifest: 1, device: { model: "car-reader" }, capabilities: { reach: { mode: "comes" } } });

describe("tavi device away", () => {
  it("says before the approval what is kept, and changes it and the days afterwards", async () => {
    const directory = directories.create();
    await withDevices(directory, async (registry) => {
      for (const id of ["car", "hall"]) await registry.add(id);
      await registry.describe("car", null, CAR);
    });
    expect((await run(directory, "show", "car")).out).toMatch(
      /it comes and goes\. Tavi keeps the last value of each.*--keep off keeps nothing/u,
    );
    const approved = await run(directory, "approve", "car", "--digest", sha256Hex(CAR).slice(0, 12));
    expect(approved.exit).toBe(EXIT.ok);
    expect(approved.out).toContain("your heartbeat tells you, once, when it is away for more than 14 days");
    expect(approved.out).toContain("you are not told now, since your heartbeat is off");
    expect(approved.out).toContain("tavi heartbeat on");
    expect(approved.out).toContain("tavi device away car --keep off");
    expect((await run(directory, "away", "car", "1")).out).toContain("away for more than 1 day, if");
    const never = await run(directory, "away", "car", "never", "--keep", "off");
    expect(never.out).toContain("you are never told");
    expect(never.out).not.toContain("heartbeat");
    expect(never.out).toContain("nothing it said is kept");
    expect(JSON.parse((await run(directory, "away", "car", "--format", "json")).out)).toEqual({
      device: "car",
      missedAfterDays: null,
      keepsSaid: false,
    });
    for (const [argv, why] of [
      [["hall"], "hall neither says that it comes and goes nor which faults it has"],
      [["hall", "--keep", "off"], "hall neither says that it comes and goes nor which faults it has"],
      [["hall", "3"], "hall does not say that it comes and goes"],
    ] as const) {
      const refused = await run(directory, "away", ...argv);
      expect(refused.exit).not.toBe(EXIT.ok);
      expect(refused.err).toContain(why);
    }
  });

  it("says the same of the faults of a device, which has days away only where it comes and goes", async () => {
    const directory = directories.create();
    await withDevices(directory, async (registry) => {
      await registry.add("boiler");
      await registry.describe("boiler", null, BOILER);
    });
    const shown = (await run(directory, "show", "boiler")).out;
    expect(shown).toContain("1 fault list (stored)");
    expect(shown).toMatch(
      /it says which faults it has\. Tavi keeps the faults.*The times show when it was in use: --keep off keeps nothing/u,
    );
    const digest = sha256Hex(BOILER).slice(0, 12);
    const approved = await run(directory, "approve", "boiler", "--digest", digest, "--keep", "off");
    expect(approved.out).toContain("nothing it said is kept");
    expect((await run(directory, "away", "boiler", "--keep", "on")).out).toContain("tavi device away boiler --keep off");
    const refused = await run(directory, "away", "boiler", "3");
    expect(refused.err).toContain("boiler does not say that it comes and goes");
    // What it has is known to an owner that runs, and to nobody else.
    expect((await run(directory, "faults", "boiler")).err).toContain("tavi serve");
    for (const argv of [
      ["boiler", "stored"],
      ["boiler", "stored", "loud"],
      ["boiler", "--keep", "on"],
    ])
      expect(() => parseArgs(["device", "faults", ...argv]), argv.join(" ")).toThrow(/device faults takes|--keep takes/);
    const { device } = parseArgs(["device", "faults", "boiler", "stored", "default", "--board", "ear", "--keep", "year"]);
    expect(device).toMatchObject({ faultList: { list: "stored", level: null }, deviceBoard: "ear", keepsFaults: "year" });
  });
});
