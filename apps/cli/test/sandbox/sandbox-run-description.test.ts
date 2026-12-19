import { ToolDefinitionSchema } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import { afterAll, describe, expect, it } from "vitest";

import { sandboxBase } from "../../src/features/sandbox/sandbox-policy.js";
import { placeholderNote, sandboxRunDescription } from "../../src/features/sandbox/sandbox-run.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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

describe("sandbox.run's placeholders (SER8 AIR-9)", () => {
  it("names the protected names a listing showed that are not on disk, on Linux only", () => {
    const folder = directories.create("tavi-work-");
    writeFileSync(join(folder, "invoice.pdf"), "");
    mkdirSync(join(folder, ".vscode"));
    const listing = "HEAD\nbunfig.toml\ninvoice.pdf\nlefthook.yml\nmise\nmise.toml\n.vscode\n";
    const { placeholders } = placeholderNote("linux", listing, [folder]);
    expect(placeholders).toBe(
      `HEAD, lefthook.yml, mise.toml, mise, bunfig.toml: the sandbox's empty placeholders for names it never lets the shell create, not files on disk (none is in ${folder})`,
    );
    // A real one, and a name nobody protects, are files like any other.
    expect(placeholders).not.toContain(".vscode");
    expect(placeholders).not.toContain("invoice.pdf");
    // No placeholders elsewhere, nor when the output names none.
    expect(placeholderNote("darwin", listing, [folder])).toEqual({});
    expect(placeholderNote("linux", "invoice.pdf\n", [folder])).toEqual({});
    expect(placeholderNote("linux", listing, [])).toEqual({});
    // A long listing names the file last; git's own output mentions HEAD without listing it.
    expect(placeholderNote("linux", "-rw-r--r-- 1 tavi tavi 0 Dec 19 10:00 mise.toml\n", [folder]).placeholders).toMatch(/^mise\.toml:/u);
    expect(
      placeholderNote("linux", "* main\n  remotes/origin/HEAD -> origin/main\nabc123 (HEAD -> main) fix: mise setup\n", [folder]),
    ).toEqual({});
  });
});
