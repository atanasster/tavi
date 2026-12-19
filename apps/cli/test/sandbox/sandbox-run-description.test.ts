import { ToolDefinitionSchema } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import { afterAll, describe, expect, it } from "vitest";

import { sandboxBase } from "../../src/features/sandbox/sandbox-policy.js";
import { sandboxRunDescription } from "../../src/features/sandbox/sandbox-run.js";

const directories = temporaryDirectories();
afterAll(() => directories.cleanup());

/** The most a tool definition's description may hold (`ToolDefinitionSchema`). */
const DESCRIPTION_MAX = ToolDefinitionSchema.shape.description.maxLength ?? 0;

describe("sandbox.run's description", () => {
  // An owner refuses to start on a description over the limit, and tests run on one platform only.
  it.each(["linux", "win32", "darwin"] as const)("fits a tool description on %s", (platform) => {
    const base = sandboxBase({ dataDirectory: directories.create("tavi-data-"), ownerEnv: { PATH: "/usr/bin" } });
    const description = sandboxRunDescription(platform, base);
    expect(DESCRIPTION_MAX).toBeGreaterThan(0);
    expect(description.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
  });
});
