import { capture, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT } from "../../../src/cli/exit.js";
import { parseArgs } from "../../../src/cli/parse.js";
import { deviceCliCommand, type DeviceCliHost } from "../../../src/features/device/client.js";
import { addDevices } from "../../support/named-devices.js";

/** `tavi device belongs`, with no owner: on the database itself. */

const directories = temporaryDirectories({ prefix: "tavi-belongs-" });
afterEach(() => directories.cleanup());

const run = async (dataDirectory: string, ...argv: string[]) => {
  const { device } = parseArgs(["device", ...argv]);
  const said = capture();
  const exit = await deviceCliCommand({ ...device, dataDirectory } as never, said.io, { platform: "linux" } as DeviceCliHost);
  return { exit, out: said.stdout(), err: said.stderr() };
};

describe("tavi device belongs", () => {
  it("says whose a device is, and gives it to the household and back", async () => {
    const directory = directories.create();
    await addDevices(directory, [["kitchen", "Kitchen"]]);
    expect((await run(directory, "belongs", "kitchen")).out).toContain("everyone in the room hears it");
    const given = await run(directory, "belongs", "kitchen", "household");
    expect(given).toMatchObject({ exit: EXIT.ok });
    expect(given.out).toContain("kitchen is everyone's at home");
    expect((await run(directory, "show", "kitchen")).out).toContain("Admins can read what is said to it");
    const nobody = await run(directory, "belongs", "kitchen", "Nobody");
    expect(nobody.exit).not.toBe(EXIT.ok);
    expect(nobody.err).toContain("Nobody with an account here has that name");
    expect(JSON.parse((await run(directory, "belongs", "kitchen", "operator", "--format", "json")).out)).toMatchObject({
      answersAs: "operator",
    });
  });

  it("takes whose a new device is as it is let in, and not for a board of another", () => {
    expect(parseArgs(["device", "accept", "0123", "--belongs", "household"]).device).toMatchObject({ deviceBelongs: "household" });
    expect(() => parseArgs(["device", "accept", "0123", "--into", "kitchen", "--belongs", "household"])).toThrow(/--belongs/);
  });
});
