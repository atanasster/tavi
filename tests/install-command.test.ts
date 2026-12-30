import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { INSTALL_POSIX, INSTALL_WINDOWS } from "../scripts/install-command.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string): string => readFileSync(join(root, path), "utf8");
/** A web address of an installer, wherever it stands in a line. */
const ADDRESS = /https?:\/\/\S+\/install\.(?:sh|ps1)\b/;
/** Every line that names an installer's web address, as a reader would copy it: out of its comment and of its settings. */
const commandsIn = (text: string): string[] =>
  text
    .split("\n")
    .filter((line) => ADDRESS.test(line))
    .map((line) =>
      line
        .replace(/^\s*(?:#\s*)?/, "")
        .trim()
        .replace(/\| (?:TAVI_[A-Z_]+=\S+ )+sh$/, "| sh")
        .replace(/^(?:\$env:TAVI_[A-Z_]+='[^']*'; )+/, "")
        .replace(/(?:; \$env:TAVI_[A-Z_]+='')+$/, ""),
    );
const wrong = (text: string): string[] => commandsIn(text).filter((command) => command !== INSTALL_POSIX && command !== INSTALL_WINDOWS);

/** Pages not yet added are read too. The change log keeps what it said at the time. */
const pages = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "*.md", "scripts/install.ps1"], {
  cwd: root,
  encoding: "utf8",
})
  .split("\0")
  .filter((path) => path !== "" && !/^(?:plans\/|CHANGELOG\.md$|CODE_REVIEW_REPORT)/.test(path) && existsSync(join(root, path)));

describe("the install command", () => {
  it.each(pages.filter((path) => commandsIn(read(path)).length > 0))("is the one command in %s", (path) => {
    expect(wrong(read(path))).toEqual([]);
  });

  it("is what install.sh's own comment and its word to a Windows reader say", () => {
    const [comment, ...others] = commandsIn(read("scripts/install.sh"));
    expect(comment).toBe(INSTALL_POSIX);
    expect(others).toEqual([expect.stringContaining(INSTALL_WINDOWS.replace("atanasster/tavi", "$REPOSITORY"))]);
  });

  it.each(["README.md", "docs/bg/README.md", "docs/use-cases/get-started/install.md"])(
    "is given for both kinds of system in %s",
    (path) => {
      expect(commandsIn(read(path))).toEqual([INSTALL_POSIX, INSTALL_WINDOWS]);
    },
  );

  it("comes in the README before anything else a reader is asked to do", () => {
    expect(read("README.md").split("\n## ")[1]).toMatch(/^Quick install\n/);
  });

  it.each([
    INSTALL_POSIX.replace("github.com", "example.com"),
    INSTALL_POSIX.replace("/releases/latest/download/", "/raw/main/scripts/"),
    INSTALL_POSIX.replace("curl -fsSL", "wget -qO-"),
    `Run \`${INSTALL_POSIX.replace("atanasster", "another")}\` first.`,
    `$env:TAVI_PACKS='pdf'; ${INSTALL_WINDOWS.replace("latest/download", "download/v0.5.0")}`,
  ])("finds another one: %s", (line) => {
    expect(wrong(`Text.\n\n${line}\n`)).toHaveLength(1);
  });

  it.each([
    `# ${INSTALL_POSIX}`,
    INSTALL_POSIX.replace("| sh", "| TAVI_PACKS=pdf TAVI_NO_PATH=1 sh"),
    `$env:TAVI_ROLLBACK='1'; ${INSTALL_WINDOWS}; $env:TAVI_ROLLBACK=''`,
  ])("lets its settings by: %s", (line) => {
    expect(wrong(line)).toEqual([]);
  });
});
