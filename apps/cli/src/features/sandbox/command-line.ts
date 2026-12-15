import { isEncodedCommandFlag, normalizeWindowsCommandName } from "@tavi/contracts";
import { findExecutable } from "@tavi/node-kit";

/**
 * A whole command line given as `sandbox.run`'s `command`. Models often pass `python3 -c "…"` as the program's name, which
 * failed with "command not found" (exit 127). Such a line is split into its
 * program and arguments — by this one function, which the call's approval
 * assessment reads too, so what is asked about is exactly what runs.
 *
 * Only a line a shell would run as one plain program is split: anything a
 * shell would expand or interpret — a pipe, a redirect, a sequence, a
 * substitution, a variable, a glob, `~`, braces, a comment, a leading
 * `NAME=value` — runs as `/bin/sh -c '<line>'` on POSIX, or PowerShell
 * (`pwsh.exe` else Windows PowerShell 5.1 with `-NoLogo -NoProfile -NonInteractive`)
 * on Windows.
 */

/** The shell a command line that needs one runs in on POSIX: by absolute path, so no folder on `PATH` can stand in for it. */
const SHELL = "/bin/sh";
const WINDOWS_POWERSHELL_FALLBACK = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const UTF8_PRELUDE = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ";

/** Resolve PowerShell on Windows by absolute path: `pwsh.exe` if installed, else built-in Windows PowerShell 5.1. */
export function resolveWindowsPowerShell(path: string = process.env["PATH"] ?? ""): string {
  return findExecutable("pwsh", { path, platform: "win32" }) ?? WINDOWS_POWERSHELL_FALLBACK;
}

/**
 * Refuse `-EncodedCommand` (and every unambiguous prefix `-e`, `-ec`, `-enc`, …)
 * when targeting PowerShell, so obfuscated payloads never bypass approval reading.
 */
export function encodedCommandRefusal(command: string, args: readonly string[] | undefined): string | undefined {
  const name = normalizeWindowsCommandName(command);
  if (name !== "pwsh" && name !== "powershell") return undefined;
  const list = args ?? [];
  for (const arg of list) {
    if (isEncodedCommandFlag(arg)) {
      return `PowerShell ${arg} (-EncodedCommand) is refused; pass a plain command instead`;
    }
  }
  return undefined;
}

/** Outside quotes, what only a shell reads. */
const SHELL_SYNTAX = /[|&;<>()$`\n*?[\]{}~#]/;
/** Inside double quotes, what a shell still expands. */
const DOUBLE_QUOTED_EXPANSION = /[$`]/;
/** Inside double quotes, the characters a backslash escapes (POSIX); before any other it stays a backslash. */
const DOUBLE_QUOTED_ESCAPES = new Set(['"', "\\", "$", "`"]);

/** `command` as a program and its arguments, or `undefined` when it is one word or needs a shell. */
export function splitCommandLine(command: string, platform: NodeJS.Platform = process.platform): readonly string[] | undefined {
  if (!/\s/.test(command.trim())) return undefined;
  const isWin = platform === "win32";
  const words: string[] = [];
  let current = "";
  let started = false;
  let quote: "'" | '"' | undefined;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] as string;
    if (quote === "'") {
      if (char === "'") quote = undefined;
      else current += char;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = undefined;
      // A backslash-newline joins lines in a shell, quoted or not: the line is the shell's to read.
      else if (!isWin && char === "\\" && command[index + 1] === "\n") return undefined;
      else if (!isWin && char === "\\" && index + 1 < command.length && DOUBLE_QUOTED_ESCAPES.has(command[index + 1] as string)) {
        current += command[index + 1];
        index += 1;
      } else if (DOUBLE_QUOTED_EXPANSION.test(char)) return undefined;
      else current += char;
      continue;
    }
    if (!isWin && char === "\\") {
      if (index + 1 >= command.length || command[index + 1] === "\n") return undefined;
      current += command[index + 1];
      started = true;
      index += 1;
      continue;
    }
    if (SHELL_SYNTAX.test(char)) return undefined;
    if (isWin && char === "@" && !started) return undefined;
    if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) words.push(current);
      current = "";
      started = false;
    } else {
      // `NAME=value program` sets a variable for the program: a shell's reading, not a program's name.
      if (char === "=" && words.length === 0) return undefined;
      current += char;
      started = true;
    }
  }
  if (quote !== undefined) return undefined;
  if (started) words.push(current);
  return words.length > 1 ? words : undefined;
}

/**
 * A program name holding spaces beside `args` would run as one long program
 * name, never as the line it reads as: refused, with how to pass it.
 */
export function spacedProgram(command: string, args: readonly string[] | undefined): string | undefined {
  if (args === undefined || args.length === 0 || !/\s/.test(command.trim())) return undefined;
  return "with args, command is the program alone: put the whole line in command (and no args), or its arguments in args";
}

/**
 * The program and arguments a `sandbox.run` call runs: `command` and `args` as
 * given, or — with no `args` — the split of a whole command line in `command`,
 * or that line run by `/bin/sh -c` (POSIX) or PowerShell (Windows) when it
 * needs a shell (`shell`).
 */
export function sandboxArgv(
  command: string,
  args: readonly string[] | undefined,
  platform: NodeJS.Platform = process.platform,
): {
  readonly command: string;
  readonly args: readonly string[];
  readonly split: boolean;
  readonly shell: boolean;
  readonly shellKind?: "sh" | "powershell";
} {
  if (args !== undefined && args.length > 0) return { command, args, split: false, shell: false };
  const split = splitCommandLine(command, platform);
  if (split !== undefined) return { command: split[0] as string, args: split.slice(1), split: true, shell: false };
  if (/\s/.test(command.trim()) || SHELL_SYNTAX.test(command)) {
    if (platform === "win32") {
      return {
        command: resolveWindowsPowerShell(),
        args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `${UTF8_PRELUDE}${command}`],
        split: false,
        shell: true,
        shellKind: "powershell",
      };
    }
    return { command: SHELL, args: ["-c", command], split: false, shell: true, shellKind: "sh" };
  }
  return { command, args: [], split: false, shell: false };
}
