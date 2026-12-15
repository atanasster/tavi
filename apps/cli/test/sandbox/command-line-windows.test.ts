import { execFileSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { evaluateGate, readPowerShellScript } from "@tavi/contracts";

import { assessSandboxRun } from "../../src/features/approvals/call-assessors.js";
import { encodedCommandRefusal, sandboxArgv, splitCommandLine } from "../../src/features/sandbox/command-line.js";
import { readRootProblem } from "../../src/features/sandbox/parse.js";

describe("Windows command-line splitting and PowerShell shell", () => {
  it("keeps backslashes literal in Windows paths when splitting", () => {
    expect(splitCommandLine("C:\\tools\\x.exe --flag", "win32")).toEqual(["C:\\tools\\x.exe", "--flag"]);
    expect(splitCommandLine('C:\\tools\\x.exe "C:\\my dir\\file.txt"', "win32")).toEqual(["C:\\tools\\x.exe", "C:\\my dir\\file.txt"]);
    // PowerShell splatting (`@args`) stays in the shell.
    expect(splitCommandLine("Get-ChildItem @params", "win32")).toBeUndefined();
  });

  it("wraps shell lines in PowerShell with UTF-8 prelude on win32", () => {
    const argv = sandboxArgv("Get-ChildItem | Select-Object -First 5", undefined, "win32");
    expect(argv.shell).toBe(true);
    expect(argv.shellKind).toBe("powershell");
    expect(argv.command.toLowerCase()).toMatch(/(pwsh|powershell)(\.exe)?$/);
    expect(argv.args.slice(0, 4)).toEqual(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"]);
    expect(argv.args[4]).toContain("UTF8Encoding");
    expect(argv.args[4]).toContain("Get-ChildItem | Select-Object -First 5");
  });

  it("refuses PowerShell -EncodedCommand and its unambiguous prefixes", () => {
    for (const flag of ["-e", "-ec", "-enc", "-encodedcommand", "-EncodedCommand", "/enc"]) {
      expect(encodedCommandRefusal("pwsh", [flag, "SQBFAFgA"]), flag).toContain("-EncodedCommand");
      expect(encodedCommandRefusal("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", [flag, "SQBFAFgA"]), flag).toContain(
        "-EncodedCommand",
      );
    }
    expect(encodedCommandRefusal("pwsh", ["-Command", "Get-Location"])).toBeUndefined();
    expect(encodedCommandRefusal("node", ["-e", "console.log(1)"])).toBeUndefined();
  });

  it("accepts Windows project folders in --fs-root and refuses drive roots and Windows system folders", () => {
    expect(readRootProblem("--fs-root", "C:\\projects\\demo")).toBeUndefined();
    expect(readRootProblem("--fs-root", "C:\\")).toContain("system folder");
    expect(readRootProblem("--fs-root", "C:\\Windows")).toContain("system folder");
    expect(readRootProblem("--fs-root", "C:\\Windows\\System32")).toContain("inside the system folder");
    expect(readRootProblem("--fs-root", "relative\\dir")).toContain("must be an absolute path");
  });
});

describe("PowerShell approval assessment", () => {
  it("uses pwsh: subjects so bash allow rules never match PowerShell scripts", () => {
    const assessment = assessSandboxRun({
      command: "pwsh.exe",
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "git status; npm test"],
    });
    expect(assessment.subjects).toEqual(["pwsh:git status", "pwsh:npm test"]);

    const gate = evaluateGate({
      toolId: "sandbox.run",
      effect: "external",
      assessment,
      rules: [
        {
          ruleId: "allow-bash-git",
          workspaceId: "default",
          toolPattern: "sandbox.run",
          argMatcher: "git *",
          decision: "allow",
          source: "operator",
          createdBy: "cli",
          createdVia: "cli",
          createdAt: "2026-10-31T00:00:00.000Z",
        },
        {
          ruleId: "allow-bash-npm",
          workspaceId: "default",
          toolPattern: "sandbox.run",
          argMatcher: "npm *",
          decision: "allow",
          source: "operator",
          createdBy: "cli",
          createdVia: "cli",
          createdAt: "2026-10-31T00:00:00.000Z",
        },
      ],
      sessionGrants: [],
      gatedEffects: new Set(["external"]),
      tainted: false,
    });
    expect(gate.decision).toBe("ask");
  });

  it("hard-denies PowerShell -EncodedCommand", () => {
    const assessment = assessSandboxRun({
      command: "powershell.exe",
      args: ["-NoProfile", "-enc", "SQBFAFgA"],
    });
    expect(assessment.hardDeny).toContain("-EncodedCommand");
  });

  it("marks opaque PowerShell constructs as high risk", () => {
    for (const script of [
      "iex 'rm -rf build'",
      "Invoke-Expression $cmd",
      "& $bin --flag",
      "git --% status",
      "echo $env:SECRET",
      "Get-ChildItem $(whoami)",
    ]) {
      const assessment = assessSandboxRun({
        command: "pwsh",
        args: ["-NoProfile", "-Command", script],
      });
      expect(assessment.risk, script).toBe("high");
    }
  });

  it("flags Windows and PowerShell risky commands and provider paths", () => {
    const rm = assessSandboxRun({
      command: "pwsh",
      args: ["-NoProfile", "-Command", "Remove-Item -Recurse -Force build"],
    });
    expect(rm.risk).toBe("high");
    expect(rm.reasons).toContain("deletes files");

    const iwr = assessSandboxRun({
      command: "pwsh",
      args: ["-NoProfile", "-Command", "Invoke-WebRequest https://example.com"],
    });
    expect(iwr.risk).toBe("high");
    expect(iwr.reasons).toContain("reaches the network");

    const envPath = assessSandboxRun({
      command: "cat",
      args: ["Env:OPENAI_API_KEY"],
    });
    expect(envPath.readOnly).toBeUndefined();

    const psEnvPath = assessSandboxRun({
      command: "pwsh",
      args: ["-NoProfile", "-Command", "Get-Content Env:OPENAI_API_KEY"],
    });
    expect(psEnvPath.readOnly).toBeUndefined();

    const reg = assessSandboxRun({
      command: "reg.exe",
      args: ["query", "HKCU:\\Software"],
    });
    expect(reg.risk).toBe("high");
    expect(reg.reasons).toContain("runs a privileged or shell Windows utility");

    // Full Windows paths and module-qualified cmdlets are normalized for RISKY checks.
    const fullReg = assessSandboxRun({
      command: "C:\\Windows\\System32\\reg.exe",
      args: ["query", "HKCU:\\Software"],
    });
    expect(fullReg.risk).toBe("high");
    expect(fullReg.reasons).toContain("runs a privileged or shell Windows utility");

    const fullGit = assessSandboxRun({
      command: "C:\\Program Files\\Git\\cmd\\git.exe",
      args: ["reset", "--hard"],
    });
    expect(fullGit.risk).toBe("high");

    const modRemove = assessSandboxRun({
      command: "pwsh",
      args: ["-NoProfile", "-Command", "Microsoft.PowerShell.Management\\Remove-Item -Recurse -Force build"],
    });
    expect(modRemove.risk).toBe("high");
    expect(modRemove.reasons).toContain("deletes files");

    // Multi-arg PowerShell -Command joins all trailing arguments, and `-Command -` is opaque.
    const multiArg = assessSandboxRun({
      command: "pwsh",
      args: ["-NoProfile", "-Command", "git status", "; Remove-Item -Recurse -Force build"],
    });
    expect(multiArg.subjects).toEqual(["pwsh:git status", "pwsh:Remove-Item -Recurse -Force build"]);
    expect(multiArg.risk).toBe("high");
    expect(multiArg.reasons).toContain("deletes files");

    const stdinCmd = assessSandboxRun({
      command: "pwsh",
      args: ["-NoProfile", "-Command", "-"],
    });
    expect(stdinCmd.risk).toBe("high");
    expect(stdinCmd.onceOnly).toBe(true);

    // Benign POSIX colon arguments keep readOnly: true.
    const gitShow = assessSandboxRun({
      command: "git",
      args: ["show", "HEAD:package.json"],
    });
    expect(gitShow.readOnly).toBe(true);

    // Single-string `pwsh -enc ...` is split by sandboxArgv and caught by encodedCommandRefusal.
    const singleString = sandboxArgv("pwsh -enc SQBFAFgA", undefined, "win32");
    expect(encodedCommandRefusal(singleString.command, singleString.args)).toContain("-EncodedCommand");
  });

  it.runIf(process.platform === "win32")(
    "agrees with PowerShell's own AST parser on literal commands",
    () => {
      const literals = ["git status --short", "Get-ChildItem src", "node -v", "Get-Content 'README.md'"];
      for (const line of literals) {
        const reading = readPowerShellScript(line);
        expect(reading.opaque).toEqual([]);
        const psScript = `
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseInput(${JSON.stringify(line)}, [ref]$null, [ref]$errors)
if ($errors.Count -gt 0) { exit 2 }
$cmds = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] }, $true)
$out = @($cmds | ForEach-Object { ,@($_.CommandElements | ForEach-Object { $_.Extent.Text.Trim("'") }) })
ConvertTo-Json -Compress -Depth 4 $out
`;
        const raw = execFileSync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", psScript], {
          encoding: "utf8",
        }).trim();
        const parsed = JSON.parse(raw) as string[] | string[][];
        const expected = Array.isArray(parsed[0]) ? (parsed as string[][]) : [parsed as string[]];
        expect(reading.commands).toEqual(expected);
      }
    },
    30_000,
  );
});
