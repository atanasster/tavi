/**
 * The command index is the only discovery surface an operator has, and nothing
 * tied it to the parser: a new command could be dispatched by `parseArgs` and
 * `main` while `tavi help` and every usage error stayed silent about it.
 *
 * The `Record<ParsedCommand["command"], true>` below is the gate. It is total
 * over the union, so adding a member to `ParsedCommand["command"]` without
 * adding it here does not compile, and it admits no key the union does not
 * have — a rename cannot leave a stale entry behind. The runtime assertions then
 * cover the half a type cannot: that the index actually spells the command.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { COMMAND_INDEX, FIRST_LINES } from "../../src/cli/help.js";
import { parseArgs, type ParsedCommand } from "../../src/cli/parse.js";

const PARSED_COMMANDS: Readonly<Record<ParsedCommand["command"], true>> = {
  run: true,
  serve: true,
  start: true,
  stop: true,
  uninstall: true,
  doctor: true,
  tasks: true,
  plugins: true,
  mcp: true,
  hub: true,
  chats: true,
  door: true,
  matter: true,
  people: true,
  apps: true,
  permissions: true,
  models: true,
  router: true,
  memory: true,
  skills: true,
  bindings: true,
  channels: true,
  artifacts: true,
  credentials: true,
  reports: true,
  schedules: true,
  reminders: true,
  todos: true,
  heartbeat: true,
  ideas: true,
  onboard: true,
  setup: true,
  browser: true,
  agents: true,
  projects: true,
  search: true,
  "system-prompt": true,
  config: true,
  service: true,
  device: true,
  sensor: true,
  home: true,
  camera: true,
  display: true,
  remote: true,
  sandbox: true,
  approvals: true,
  help: true,
  version: true,
  recover: true,
  cancel: true,
  abort: true,
  chat: true,
  ui: true,
  backup: true,
  export: true,
  restore: true,
  reset: true,
  logs: true,
  inspect: true,
  prune: true,
  inbox: true,
};

/**
 * The commands with no `tavi <command>` line, each with the reason it has none.
 *
 * Exactly two: `tavi help` prints the whole manual rather than appearing as a row
 * in it, and `--version` is documented as a flag. A third entry here would mean a
 * real command had quietly gone undocumented.
 */
const NOT_A_BARE_COMMAND_LINE: Readonly<Partial<Record<ParsedCommand["command"], string>>> = {
  help: "it prints the whole manual, this index first",
  version: "documented as the `tavi --version` flag",
};

describe("the command index", () => {
  it("is not what `tavi` alone prints: that is five lines, of commands that there are", () => {
    expect(FIRST_LINES).toMatchInlineSnapshot(`
      "Tavi, an assistant that runs on your own computer

        tavi start    Start it in the background, and open its page
        tavi chat     Chat with it here in the terminal
        tavi doctor   Check what is set up and what works
        tavi help     Every command
        Docs          https://github.com/atanasster/tavi#readme
      "
    `);
    expect(parseArgs([])).toEqual({ command: "help", usage: FIRST_LINES });
    expect(parseArgs(["--help"])).toEqual({ command: "help" });
    for (const [, command = ""] of FIRST_LINES.matchAll(/^ {2}tavi (\w+)/gmu)) expect(Object.keys(PARSED_COMMANDS)).toContain(command);
  });

  it("has a `tavi <command>` line for every command the parser dispatches", () => {
    const undocumented = Object.keys(PARSED_COMMANDS).filter(
      (command) => NOT_A_BARE_COMMAND_LINE[command as ParsedCommand["command"]] === undefined && !COMMAND_INDEX.includes(`tavi ${command}`),
    );
    expect(undocumented).toEqual([]);
  });

  it("documents the two exceptions the way it says it does", () => {
    expect(COMMAND_INDEX).toContain("tavi --version");
    expect(COMMAND_INDEX).not.toContain("tavi help");
    // The index lists command families, one line each; a command may not appear
    // twice, or a rename that forgot the old row would read as two commands.
    for (const command of Object.keys(PARSED_COMMANDS)) {
      const rows = COMMAND_INDEX.split("\n").filter((line) => line.includes(`tavi ${command} `));
      expect(rows.length, `rows for ${command}: ${rows.join(" | ")}`).toBeLessThanOrEqual(1);
    }
  });

  it("points at a glossary heading that exists, for the terms it keeps", () => {
    // The index keeps a few real terms (owner, principal, taint); the glossary
    // explains them once. A renamed heading would leave the pointer dangling.
    expect(COMMAND_INDEX).toContain("docs/CONCEPTS.md#glossary");
    const concepts = readFileSync(new URL("../../../../docs/CONCEPTS.md", import.meta.url), "utf8");
    expect(concepts).toMatch(/^## Glossary$/m);
    for (const term of ["owner", "principal", "taint", "operator", "epoch"]) {
      expect(concepts, term).toContain(`| **${term}** |`);
    }
  });

  it("reaches the parser: no command in the record is refused as unknown", () => {
    for (const command of Object.keys(PARSED_COMMANDS)) {
      // Every command except `run` may refuse a *missing argument*, which is a
      // usage error about the command rather than about the name. Only the
      // unknown-command error means the record and `parseArgs` disagree.
      try {
        parseArgs([command]);
      } catch (error) {
        expect(String(error), `${command} is not handled by parseArgs`).not.toMatch(/Unknown command/);
      }
    }
  });
});
