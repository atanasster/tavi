import { describe, expect, it, vi } from "vitest";

import { homeAssistantSnapshotReader } from "../../../src/features/sensor/sources.js";

/** The `home-sensors` pack left out: `@tavi/plugin-sensors` does not resolve. */
vi.mock("../../../src/shared/optional-import.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/shared/optional-import.js")>();
  return {
    ...actual,
    optionalImport: (specifier: string, packageName: string | readonly string[], importer?: (specifier: string) => Promise<unknown>) =>
      [packageName].flat().includes("@tavi/plugin-sensors")
        ? Promise.resolve(undefined)
        : actual.optionalImport(specifier, packageName, importer),
  };
});

describe("the sensors plugin's package missing", () => {
  it("refuses a camera snapshot with the line that says how to add it", async () => {
    await expect(homeAssistantSnapshotReader()).rejects.toMatchObject({
      code: "UNAVAILABLE",
      message: expect.stringContaining("tavi plugins install tavi.sensors"),
    });
  });
});
