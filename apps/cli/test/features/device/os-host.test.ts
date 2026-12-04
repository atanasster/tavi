import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { temporaryDirectories } from "@tavi/test-support";
import { afterAll, describe, expect, it } from "vitest";

import { systemOsProbeHost } from "../../../src/features/device/os-host.js";

const directories = temporaryDirectories();
afterAll(() => directories.cleanup());

// Running a tool is the probes' own tests' to script with a host of their own: no test here runs one.
describe("the OS probes' host on this computer", () => {
  it("says the platform it was given, reads a file as text and lists a folder", async () => {
    const folder = directories.create("tavi-os-host-");
    writeFileSync(join(folder, "capacity"), "87\n");
    const host = systemOsProbeHost("linux");
    expect(host.platform).toBe("linux");
    expect(await host.readText(join(folder, "capacity"))).toBe("87\n");
    expect(await host.list(folder)).toEqual(["capacity"]);
    await expect(host.readText(join(folder, "missing"))).rejects.toThrow();
  });
});
