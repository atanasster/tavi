import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

/** What `install.ps1`'s own text has to be. Only the release workflow runs the script itself, on Windows. */
describe("the installer scripts", () => {
  it("keeps install.ps1 plain ASCII with no byte-order mark, which `irm … | iex` runs as part of the first command", () => {
    // Without a mark, Windows PowerShell 5.1 reads a script file in the system's code page, so nothing in it may need one.
    const bytes = readFileSync(join(repositoryRoot, "scripts", "install.ps1"));
    const at = bytes.findIndex((byte) => byte > 0x7f);
    const line = at === -1 ? undefined : bytes.subarray(0, at).toString("utf8").split("\n").length;
    expect(line, "the line of the first character that is not ASCII").toBeUndefined();
  });
});
