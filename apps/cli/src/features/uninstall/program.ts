import { spawn } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * What the installer put on this computer, found and taken away again. `install.sh` and `install.ps1` make each of these;
 * nothing else in the same folders is touched.
 */

/** What ends the line that `install.sh` adds to a shell's file. */
export const PATH_LINE_MARK = "# added by Tavi's installer";

export interface ProgramSystem {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
  /** Runs a program to its end; whether it went well. */
  readonly run: (program: string, args: readonly string[]) => Promise<boolean>;
  /** Runs a PowerShell script that goes on when this program has ended; whether it had `begun` before long. */
  readonly leave: (script: string, env: NodeJS.ProcessEnv, begun: () => boolean) => Promise<boolean>;
}

const isFile = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;

/** What an installer keeps in `cache`, which may be a folder that others share. */
const CACHED = /^(?:(?:SHA256SUMS|packs\.json|tavi-lock\.json|tavi-[^/\\]+\.tar\.gz)|[0-9a-f]{64}\.tgz)(?:\.tmp)?$/u;

/** What the installer put in an install's home, `$TAVI_HOME`, which may hold a person's own files too. */
export function installedIn(home: string): readonly string[] {
  const at = (name: string): string => join(home, name);
  const cache = at("cache");
  return [
    ...["app", "app.old", "app.new", ".install.download"].map(at).filter((path) => existsSync(path)),
    ...["node", "node.old"].map(at).filter((path) => existsSync(join(path, "bin", "node")) || existsSync(join(path, "node.exe"))),
    ...[at("tavi")].filter(isFile),
    ...(existsSync(cache) ? readdirSync(cache) : []).filter((name) => CACHED.test(name)).map((name) => join(cache, name)),
  ];
}

/** The `tavi` commands that start the program in `home`: on this account's PATH, or where the installer puts one. */
export function commandsOf(home: string, system: ProgramSystem): readonly string[] {
  const windows = system.platform === "win32";
  const usual = windows ? join(home, "bin") : join(system.home, ".local", "bin");
  const onPath = (system.env["PATH"] ?? system.env["Path"] ?? "").split(delimiter);
  // A terminal opened before the installer ran has no PATH with the folder it was told.
  const added = windows ? [] : shellFiles(system).flatMap((path) => pathLines(path, system.home).map(({ folder }) => folder));
  return [...new Set([usual, ...onPath, ...added])]
    .filter((folder) => folder !== "")
    .map((folder) => join(folder, windows ? "tavi.cmd" : "tavi"))
    .filter((file) => {
      try {
        if (windows) return readFileSync(file, "utf8").toLowerCase().includes(`${home.toLowerCase()}\\`);
        return lstatSync(file).isSymbolicLink() && realpathSync(file) === realpathSync(join(home, "tavi"));
      } catch {
        return false;
      }
    });
}

/** What was done to `changed` files, and what is `left` for somebody to do by hand. */
export interface Removed {
  readonly changed: readonly string[];
  readonly left: readonly string[];
}

/**
 * Removes the commands, and from the shells' files the line that names a folder nothing else is in. What this account may
 * not change is answered, not thrown: the program is to go all the same. On Windows both go with the program.
 */
export function removeCommands(files: readonly string[], home: string, system: ProgramSystem): Removed {
  const changed: string[] = [];
  const left: string[] = [];
  if (system.platform === "win32") return { changed, left };
  const attempt = (path: string, work: () => void): boolean => {
    try {
      work();
      return true;
    } catch {
      left.push(path);
      return false;
    }
  };
  for (const file of files) attempt(file, () => unlinkSync(file));
  // The install's own home may be the folder on PATH, whose `tavi` is the program's.
  const emptied = new Set(files.map((file) => dirname(file)).filter((folder) => isEmpty(folder))).add(home);
  for (const path of shellFiles(system)) {
    const gone = pathLines(path, system.home).filter(({ folder }) => emptied.has(folder));
    if (gone.length > 0 && attempt(path, () => withoutLines(path, new Set(gone.map(({ line }) => line))))) changed.push(path);
  }
  return { changed, left };
}

function isEmpty(folder: string): boolean {
  try {
    return readdirSync(folder).length === 0;
  } catch {
    return false;
  }
}

/** The files `install.sh` adds a line to, one a shell. */
export function shellFiles({ home, env }: Pick<ProgramSystem, "home" | "env">): readonly string[] {
  // Empty is unset, as it is to the installer.
  return [
    join(env["ZDOTDIR"] || home, ".zshrc"),
    join(home, ".bashrc"),
    join(home, ".bash_profile"),
    join(home, ".bash_login"),
    join(home, ".profile"),
    join(env["XDG_CONFIG_HOME"] || join(home, ".config"), "fish", "conf.d", "tavi.fish"),
  ];
}

/** A shell's file is read and written as bytes: it need not be UTF-8. */
const BYTES = "latin1";

/** The lines an installer added to a shell's file, and the folder each puts on PATH. */
function pathLines(path: string, home: string): readonly { readonly line: string; readonly folder: string }[] {
  let text: string;
  try {
    text = readFileSync(path, BYTES);
  } catch {
    return [];
  }
  return text.split("\n").flatMap((line) => {
    if (!line.trimEnd().endsWith(PATH_LINE_MARK)) return [];
    const named = /^(?:case ":\$PATH:" in \*":|contains ")([^":]+)[":]/u.exec(line)?.[1];
    if (named === undefined) return [];
    const folder = Buffer.from(named, BYTES).toString("utf8");
    return [{ line, folder: folder.startsWith("$HOME/") ? join(home, folder.slice("$HOME/".length)) : folder }];
  });
}

function withoutLines(path: string, lines: ReadonlySet<string>): void {
  // Where the file is a link to one kept elsewhere, it stays one.
  const file = realpathSync(path);
  const left = readFileSync(file, BYTES)
    .split("\n")
    .filter((line) => !lines.has(line))
    .join("\n");
  // The file for fish is the installer's own.
  if (left.trim() === "" && path.endsWith("tavi.fish")) return unlinkSync(path);
  const next = `${file}.tavi-${String(process.pid)}`;
  try {
    writeFileSync(next, left, { encoding: BYTES, mode: statSync(file).mode, flag: "wx" });
    renameSync(next, file);
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
}

const POWERSHELL = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
/** Encoded, so that no quoting on the way changes it. */
const encoded = (script: string): readonly string[] => [
  "-NoProfile",
  "-NonInteractive",
  "-EncodedCommand",
  Buffer.from(script, "utf16le").toString("base64"),
];

/** Where Playwright keeps its browsers. */
function browsersFolder({ platform, home, env }: ProgramSystem): string {
  if (env["PLAYWRIGHT_BROWSERS_PATH"]) return env["PLAYWRIGHT_BROWSERS_PATH"];
  if (platform === "win32") return join(env["LOCALAPPDATA"] ?? join(home, "AppData", "Local"), "ms-playwright");
  return platform === "darwin" ? join(home, "Library", "Caches", "ms-playwright") : join(home, ".cache", "ms-playwright");
}

/** Removes the browser that this install downloaded; Playwright keeps one that another program of its own uses. Answers what is left. */
export async function removeBrowser(home: string, system: ProgramSystem): Promise<readonly string[]> {
  const cli = join(home, "app", "node_modules", "playwright", "cli.js");
  const folder = browsersFolder(system);
  if (!existsSync(cli) || !existsSync(folder)) return [];
  return (await system.run(process.execPath, [cli, "uninstall"])) ? [] : [folder];
}

/**
 * Windows holds the files of a program that runs, and its shell reads `tavi.cmd` to the end, so all of it goes once this
 * process has ended. The install's lock is kept until then: an installer begun meanwhile would find half a program. The
 * PATH entry is written back unexpanded, as others left theirs.
 */
const REMOVE_AFTER = `
$lock = Join-Path $env:TAVI_HOME ".install.lock"
[IO.File]::WriteAllText((Join-Path $lock "pid"), "$PID")
Wait-Process -Id $env:TAVI_ENDING -Timeout 60 -ErrorAction SilentlyContinue
function Test-Empty([string]$Folder) { -not (Test-Path -LiteralPath $Folder) -or -not (Get-ChildItem -LiteralPath $Folder -Force | Select-Object -First 1) }
$left = @($env:TAVI_GONE.Split([char]'|'))
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 500
  $left | Where-Object { Test-Path -LiteralPath $_ } | ForEach-Object { Remove-Item -LiteralPath $_ -Recurse -Force -ErrorAction SilentlyContinue }
  if (-not ($left | Where-Object { Test-Path -LiteralPath $_ })) { break }
}
$emptied = @($env:TAVI_ON_PATH.Split([char]'|') | Where-Object { $_ -ne "" -and (Test-Empty $_) } | ForEach-Object { $_.TrimEnd([char]92) })
if ($emptied.Count -gt 0) {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Environment", $true)
  $old = $key.GetValue("Path", "", [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  $new = ($old -split ";" | Where-Object { $_ -ne "" -and $emptied -notcontains [Environment]::ExpandEnvironmentVariables($_).TrimEnd([char]92) }) -join ";"
  if ($new -ne $old) { $key.SetValue("Path", $new, $key.GetValueKind("Path")) }
  $key.Close()
}
Remove-Item -LiteralPath $lock -Recurse -Force -ErrorAction SilentlyContinue
foreach ($folder in $env:TAVI_EMPTIED.Split([char]'|')) {
  if ((Test-Path -LiteralPath $folder) -and (Test-Empty $folder)) { Remove-Item -LiteralPath $folder -Force }
}
`;

/**
 * Removes the program itself, which may be the one that runs this: nothing of it may be loaded afterwards. Whoever calls
 * has the install's lock, which goes with it, and names the folder where Node.js keeps its `compiled` form. Answers what is left.
 */
export async function removeProgram(
  home: string,
  commands: readonly string[],
  compiled: string,
  system: ProgramSystem,
): Promise<readonly string[]> {
  const files = [...installedIn(home), ...(existsSync(compiled) ? [compiled] : [])];
  const lock = join(home, ".install.lock");
  if (system.platform === "win32") {
    const taken = await system.leave(
      REMOVE_AFTER,
      {
        ...system.env,
        TAVI_ENDING: String(process.pid),
        TAVI_GONE: [...commands, ...files].join("|"),
        TAVI_ON_PATH: commands.map((file) => dirname(file)).join("|"),
        TAVI_EMPTIED: [join(home, "cache"), join(home, "bin"), home, dirname(compiled)].join("|"),
        TAVI_HOME: home,
      },
      () => readFileSync(join(lock, "pid"), "utf8").trim() !== String(process.pid),
    );
    if (taken) return [];
    rmSync(lock, { recursive: true, force: true });
    return [...commands, ...files];
  }
  const left = files.filter((file) => {
    try {
      rmSync(file, { recursive: true, force: true });
      return false;
    } catch {
      return true;
    }
  });
  rmSync(lock, { recursive: true, force: true });
  for (const folder of [join(home, "cache"), home, dirname(compiled)]) if (isEmpty(folder)) rmdirSync(folder);
  return left;
}

/** How long Windows may take to start what goes on after this. */
const BEGIN_MS = 20_000;

export const thisSystem = (home: string): ProgramSystem => ({
  platform: process.platform,
  home,
  env: process.env,
  run: async (program, args) =>
    await new Promise((settle) => {
      const child = spawn(program, [...args], { stdio: "ignore", windowsHide: true });
      child.once("error", () => settle(false));
      child.once("close", (code) => settle(code === 0));
    }),
  leave: async (script, env, begun) => {
    // Node.js ends its own children with it, and a detached PowerShell does nothing, having no console. So one starts
    // another. Both from a folder that stays: Windows removes none that a program is in.
    const start = `Start-Process -WindowStyle Hidden -FilePath "${POWERSHELL}" -ArgumentList "${encoded(script).join(" ")}"`;
    const child = spawn(POWERSHELL, encoded(start), { env, cwd: tmpdir(), stdio: "ignore", windowsHide: true });
    let failed = false;
    child.once("error", () => (failed = true));
    child.unref();
    for (let waited = 0; waited < BEGIN_MS && !failed; waited += 100) {
      if (begun()) return true;
      await sleep(100);
    }
    return false;
  },
});
