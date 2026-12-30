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
    for (const argv of [["hall"], ["hall", "3"]]) {
      const refused = await run(directory, "away", ...argv);
      expect(refused.exit).not.toBe(EXIT.ok);
      expect(refused.err).toContain("hall does not say that it comes and goes");
    }
  });
});
