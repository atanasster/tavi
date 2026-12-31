import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { serviceManager } from "../../src/features/start/manager.js";
import { turnMatterOn } from "../../src/features/start/matter.js";
import { startRecord } from "../../src/features/start/record.js";
import { bringUp } from "../../src/features/start/units.js";
import { computer, PARTS } from "./computer.js";

/** The Matter server started by the owner for the first light, against a service manager made here (`computer.ts`). */

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

let dataDirectory: string;
beforeEach(() => {
  dataDirectory = directories.create("tavi-matter-");
});

describe("the Matter server's program", () => {
  for (const platform of ["darwin", "linux"] as const)
    it(`is kept running, and comes back with the rest of Tavi, on ${platform}`, async () => {
      const { system, running, enabled } = computer(platform, dataDirectory);
      const manager = serviceManager(system);
      if (manager === undefined) throw new Error("no service manager");
      const how = { record: startRecord(dataDirectory), build: "1.0.0", again: false };
      await bringUp(manager, system, { part: "serve", atLogin: true }, how);
      await turnMatterOn(dataDirectory, { system, build: "1.0.0" });
      expect(running.get(PARTS.matter)).toMatch(/matter/u);
      expect(running.get(PARTS.matter)).toContain(dataDirectory);
      if (platform === "linux") expect(enabled.has(`${PARTS.matter}.service`) || enabled.has(PARTS.matter)).toBe(true);
    });

  it("is a person's to run where nothing keeps programs running", async () => {
    const { system } = computer("linux", dataDirectory);
    await expect(turnMatterOn(dataDirectory, { system: { ...system, wsl: 1 }, build: "1.0.0" })).rejects.toThrow(/tavi matter serve/u);
  });

  it("says what the service manager gave", async () => {
    const machine = computer("linux", dataDirectory);
    machine.refusals.set("start", "It would not.");
    await expect(turnMatterOn(dataDirectory, { system: machine.system, build: "1.0.0" })).rejects.toThrow(/could not be started/u);
  });
});
