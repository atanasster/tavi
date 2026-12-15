/**
 * Fail-closed PowerShell command reader for approval assessment.
 *
 * Literal commands and literal arguments are split into argv tuples; any
 * dynamic, meta-syntactic, or ambiguous construct (variables, subexpressions,
 * splatting, stop-parsing `--%` [CVE-2026-19591], backtick escapes, script
 * blocks, `Invoke-Expression`/`iex`, `-EncodedCommand`, computed call/dot
 * operators, or nested `cmd`/`wsl`) marks the script opaque so Tavi always
 * prompts for approval instead of matching an allow rule.
 */

export interface PowerShellReading {
  readonly commands: readonly (readonly string[])[];
  readonly opaque: readonly string[];
}

const ENCODED_COMMAND_FULL = "encodedcommand";

/**
 * Whether `word` is PowerShell's `-EncodedCommand` parameter or any of its
 * unambiguous prefixes (`-e`, `-ec`, `-enc`, `-enco`, …, `-encodedcommand`),
 * with `-` or `/` prefix, case-insensitive.
 */
export function isEncodedCommandFlag(word: string): boolean {
  if (word.length < 2) return false;
  const lead = word[0];
  if (lead !== "-" && lead !== "/") return false;
  const rest = word.slice(1).toLowerCase();
  if (rest === "e" || rest === "ec") return true;
  return rest.length >= 2 && ENCODED_COMMAND_FULL.startsWith(rest);
}

/** Normalize a Windows/PowerShell command token to its bare lowercase name without `.exe`/`.cmd`/`.bat`/`.ps1`. */
export function normalizeWindowsCommandName(word: string | undefined): string {
  if (word === undefined) return "";
  const base = word.split(/[\\/]/).at(-1) ?? "";
  return base.toLowerCase().replace(/\.(exe|cmd|bat|ps1|com)$/, "");
}

const OPAQUE_COMMANDS = new Set(["invoke-expression", "iex", "cmd", "wsl"]);

/**
 * Read a PowerShell command line fail-closed into literal command argvs and
 * opaque reasons. Any non-empty `opaque` list means the line must never be
 * auto-approved by an allow rule.
 */
export function readPowerShellScript(script: string): PowerShellReading {
  const opaque = new Set<string>();
  const commands: string[][] = [];
  let currentCommand: string[] = [];
  let currentWord = "";
  let inWord = false;
  let quote: "'" | '"' | undefined;

  const flushWord = (): void => {
    if (!inWord) return;
    currentCommand.push(currentWord);
    currentWord = "";
    inWord = false;
  };

  const flushCommand = (): void => {
    flushWord();
    if (currentCommand.length > 0) {
      commands.push(currentCommand);
      currentCommand = [];
    }
  };

  for (let i = 0; i < script.length; i += 1) {
    const ch = script[i] as string;
    const next = script[i + 1];

    if (quote === "'") {
      if (ch === "'" && next === "'") {
        currentWord += "'";
        i += 1;
      } else if (ch === "'") {
        quote = undefined;
      } else {
        currentWord += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = undefined;
      } else if (ch === "$" || ch === "`") {
        opaque.add("double-quoted variable or backtick expansion");
        currentWord += ch;
      } else {
        currentWord += ch;
      }
      continue;
    }

    // Comment to end of line (LF, CR, or Unicode line break)
    if (ch === "#" && !inWord) {
      while (i < script.length && !/[\n\r\u0085\u2028\u2029]/.test(script[i] ?? "")) i += 1;
      flushCommand();
      continue;
    }

    // PowerShell treats Unicode smart quotes and en/em dashes as quotes/dashes
    if (/[\u2018-\u201b\u201c-\u201e\u2013-\u2015]/.test(ch)) {
      opaque.add("unicode quote or dash");
      inWord = true;
      currentWord += ch;
      continue;
    }

    // Dot-sourcing immediately before a quote (`.'iex'`, `."cmd"`)
    if (ch === "." && !inWord && currentCommand.length === 0 && (next === "'" || next === '"')) {
      opaque.add("dot-sourcing operator (.)");
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inWord = true;
      continue;
    }

    if (ch === "`") {
      opaque.add("backtick escape");
      if (i + 1 < script.length) i += 1;
      continue;
    }

    if (ch === "$") {
      opaque.add(next === "(" ? "subexpression" : "variable expansion");
      inWord = true;
      currentWord += ch;
      continue;
    }

    if (ch === "@" && !inWord) {
      opaque.add(next === "(" ? "array subexpression" : "splatting");
      inWord = true;
      currentWord += ch;
      continue;
    }

    if (ch === "{" || ch === "}") {
      opaque.add("script block");
      flushCommand();
      continue;
    }

    if (ch === "(" || ch === ")") {
      opaque.add("grouping or subexpression");
      flushCommand();
      continue;
    }

    if (ch === ">" || ch === "<") {
      opaque.add("redirection");
      flushCommand();
      continue;
    }

    if (ch === ";" || ch === "\n" || ch === "\r" || ch === "\u0085" || ch === "\u2028" || ch === "\u2029") {
      flushCommand();
      continue;
    }

    if (ch === "|") {
      if (next === "|") i += 1;
      flushCommand();
      continue;
    }

    if (ch === "&") {
      if (next === "&") {
        i += 1;
        flushCommand();
      } else if (!inWord && currentCommand.length === 0) {
        opaque.add("call operator (&)");
      } else {
        opaque.add("background or call operator (&)");
        flushCommand();
      }
      continue;
    }

    if (/\s/.test(ch)) {
      flushWord();
      continue;
    }

    inWord = true;
    currentWord += ch;
  }

  if (quote !== undefined) {
    opaque.add("unclosed quote");
  }
  flushCommand();

  for (const argv of commands) {
    const first = argv[0];
    if (first === ".") {
      opaque.add("dot-sourcing operator (.)");
    }
    const name = normalizeWindowsCommandName(first);
    if (OPAQUE_COMMANDS.has(name)) {
      opaque.add(`opaque command (${name})`);
    }
    for (const token of argv) {
      if (token === "--%") {
        opaque.add("stop-parsing token (--%)");
      }
      if ((name === "pwsh" || name === "powershell") && isEncodedCommandFlag(token)) {
        opaque.add("encoded PowerShell command");
      }
    }
  }

  return { commands, opaque: [...opaque] };
}
