import { describe, expect, it } from "vitest";

import { isEncodedCommandFlag, normalizeWindowsCommandName, readPowerShellScript } from "../src/powershell-commands.js";

describe("PowerShell fail-closed command reader", () => {
  it("reads plain literal commands and pipelines cleanly", () => {
    expect(readPowerShellScript("git status --short")).toEqual({
      commands: [["git", "status", "--short"]],
      opaque: [],
    });
    expect(readPowerShellScript("Get-ChildItem 'src\\app' | Select-Object -First 5")).toEqual({
      commands: [
        ["Get-ChildItem", "src\\app"],
        ["Select-Object", "-First", "5"],
      ],
      opaque: [],
    });
    expect(readPowerShellScript("node -e 'console.log(\"$not_expanded\")'")).toEqual({
      commands: [["node", "-e", 'console.log("$not_expanded")']],
      opaque: [],
    });
  });

  it("normalizes Windows command paths and extensions case-insensitively", () => {
    expect(normalizeWindowsCommandName("C:\\Program Files\\Git\\cmd\\GIT.EXE")).toBe("git");
    expect(normalizeWindowsCommandName("pwsh.exe")).toBe("pwsh");
    expect(normalizeWindowsCommandName("scripts\\build.ps1")).toBe("build");
  });

  it("detects -EncodedCommand in every prefix spelling", () => {
    for (const flag of ["-e", "-ec", "-enc", "-enco", "-encoded", "-EncodedCommand", "/enc", "/E"]) {
      expect(isEncodedCommandFlag(flag), flag).toBe(true);
    }
    for (const flag of ["-c", "-Command", "-NoProfile", "encoded"]) {
      expect(isEncodedCommandFlag(flag), flag).toBe(false);
    }
  });

  it("marks every bypass class opaque (never auto-approved)", () => {
    const bypassCorpus = [
      "git --% status",
      "echo $env:SECRET",
      'echo "hello $user"',
      "echo $(whoami)",
      "Get-ChildItem @splatArgs",
      "i`ex 'rm -rf /'",
      "iex 'Write-Output 1'",
      "Invoke-Expression 'dir'",
      "& $cmd arg",
      ". .\\script.ps1",
      "& { Remove-Item foo }",
      "powershell -enc SQBFAFgA",
      "pwsh -e SQBFAFgA",
      "cmd /c dir",
      "cmd.exe /c whoami",
      "wsl ls -la",
      "wsl.exe -- ls",
      "echo 'unclosed",
      "echo hi > out.txt",
      ".'iex' 'whoami'",
      '."cmd" /c whoami',
      "echo \u2018#\u2019 ; Remove-Item build",
    ];
    for (const line of bypassCorpus) {
      const reading = readPowerShellScript(line);
      expect(reading.opaque.length, `expected opaque for: ${line}`).toBeGreaterThan(0);
    }

    // CR-terminated comments must not swallow the following command.
    const crComment = readPowerShellScript("git status # ok\rRemove-Item -Recurse -Force build");
    expect(crComment.commands).toEqual([
      ["git", "status"],
      ["Remove-Item", "-Recurse", "-Force", "build"],
    ]);

    // Backtick-escaped quote must not desync quote state and hide trailing commands.
    const backtickQuote = readPowerShellScript('echo `" ; Remove-Item -Recurse -Force build');
    expect(backtickQuote.opaque.length).toBeGreaterThan(0);
    expect(backtickQuote.commands.some((cmd) => cmd[0] === "Remove-Item")).toBe(true);
  });
});
