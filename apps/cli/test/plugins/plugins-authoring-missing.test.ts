import { join } from "node:path";

import { needsPosix, temporaryDirectories } from "@tavi/test-support";
import { afterAll, describe, expect, it, vi } from "vitest";

import { EXIT, main } from "../../src/main.js";
import { capture } from "../support/attached-owner.js";
import { directSandbox } from "../support/direct-sandbox.js";

/**
 * An install without the `authoring` pack: the importer is faked to "missing" for `rolldown` (it is really there),
 * and the sandbox runs unconfined so the check reaches the bundler on any host. `tavi plugins validate` then
 * refuses with how to add the pack, and exits as a missing resource does.
 */

vi.mock("../../src/shared/optional-import.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/shared/optional-import.js")>();
  return {
    ...actual,
    optionalImport: (specifier: string, packageName: string, importer?: (specifier: string) => Promise<unknown>) =>
      packageName === "rolldown" ? Promise.resolve(undefined) : actual.optionalImport(specifier, packageName, importer),
  };
});

vi.mock("../../src/features/sandbox/host.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/features/sandbox/host.js")>();
  return {
    ...actual,
    withOwnerSandbox: async <T>(_sandbox: unknown, work: (sandbox: typeof directSandbox) => Promise<T>) => await work(directSandbox),
  };
});

const EXAMPLES = join(import.meta.dirname, "..", "..", "..", "..", "examples");
const directories = temporaryDirectories({ prefix: "tavi-authoring-missing-" });
afterAll(() => directories.cleanup());

const tavi = async (argv: readonly string[]) => {
  const out = capture();
  return { code: await main([...argv], { io: out.io }), stdout: out.stdout(), stderr: out.stderr() };
};

describe("tavi plugins validate without the authoring pack", () => {
  // Off macOS and Linux `register` is never run, so the bundler is never asked for.
  it.skipIf(needsPosix(import.meta.url))("is refused with how to install the pack", async () => {
    for (const format of [[], ["--format", "json"]]) {
      const refused = await tavi([
        "plugins",
        "validate",
        join(EXAMPLES, "mods", "acme-guard"),
        ...format,
        "--data-dir",
        directories.create(),
      ]);
      expect(refused.code).toBe(EXIT.unavailable);
      expect(refused.stderr).toBe("Plugin authoring is not installed. Install it with: tavi plugins install authoring\n");
      expect(refused.stdout).toBe("");
    }
  });

  it("still checks a ui-only plugin, which runs no code and needs no bundler", async () => {
    const checked = await tavi([
      "plugins",
      "validate",
      join(EXAMPLES, "ui-plugins", "minimal-browser-view"),
      "--data-dir",
      directories.create(),
    ]);
    expect(checked.stderr).toBe("");
    expect(checked.code).toBe(EXIT.ok);
  });
});
