import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { refusedEarly, type RenderCapabilities } from "@tavi/contracts";
import type { Browser, BrowserContext, BrowserContextOptions, BrowserType, LaunchOptions } from "playwright";

/**
 * Playwright's Chromium, loaded on first use.
 *
 * Playwright is an **optional peer** of this package: the headless closure a
 * `tavi` install resolves must not carry a browser, and npm does
 * not install an optional peer. So nothing imports it statically — a static
 * import would fail the whole CLI at load when it is absent — and the browser
 * tools and the PDF renderer reach it here, when a session or a render first
 * needs it. Absent, or installed without its Chromium, that use fails with a
 * typed `CAPABILITY_MISSING` naming the remedy (typed like the model
 * resolver's, where the sandbox adapter reports `UNAVAILABLE`).
 */

/** The codes Node raises when an imported package is not installed. */
const NOT_INSTALLED = new Set(["ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND"]);

/** Node names the package it could not find only in the message. */
const MISSING_PLAYWRIGHT = /Cannot find (?:package|module) '(?:playwright)'(?![-\w/])/;

/** What Playwright says when its browser binary was never downloaded. */
const MISSING_BROWSER = /Executable doesn't exist/;

/** The Playwright this package is built against: its `peerDependencies` range, which a test holds to it. */
export const PLAYWRIGHT_RANGE = "^1.65.1";

export const PLAYWRIGHT_MISSING_MESSAGE =
  "browser tools and PDF report rendering need Playwright, which is not installed: install it where tavi is " +
  `installed (\`npm install --ignore-scripts playwright@${PLAYWRIGHT_RANGE}\`, or with -g for a global tavi), then ` +
  "`npx playwright install chromium` there";

export const chromiumMissingMessage = (command = playwrightCommand()): string =>
  `Playwright is installed but its Chromium is not: run \`${command} install chromium\``;

export const headlessShellMissingMessage = (command = playwrightCommand()): string =>
  `a confined browser without a nested sandbox runs Playwright's headless shell, which is not installed: run \`${command} install chromium\` (without --no-shell)`;

/**
 * Whether `error`, or an error it wraps, is Node's "not installed" for
 * Playwright itself. A loader or a test runner may wrap the resolution error,
 * so a few levels are followed; a package Playwright needs that is missing
 * (`playwright-core`) is a broken install, not an absent one, and passes
 * through.
 */
function playwrightNotInstalled(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && typeof current === "object" && current !== null; depth += 1) {
    const { code, message } = current as { readonly code?: unknown; readonly message?: unknown };
    if (typeof code === "string" && NOT_INSTALLED.has(code)) {
      return typeof message === "string" && MISSING_PLAYWRIGHT.test(message);
    }
    current = (current as { readonly cause?: unknown }).cause;
  }
  return false;
}

/** Chromium, from an installed Playwright; `CAPABILITY_MISSING` when there is none. */
export async function loadChromium(
  importPlaywright: () => Promise<{ readonly chromium: BrowserType }> = () => import("playwright"),
): Promise<BrowserType> {
  try {
    return (await importPlaywright()).chromium;
  } catch (error) {
    if (playwrightNotInstalled(error)) {
      // Tavi's own words, wrapping nothing: a call it ends read no page, so it leaves the chat untainted.
      throw refusedEarly("CAPABILITY_MISSING", PLAYWRIGHT_MISSING_MESSAGE, { capability: "playwright" });
    }
    throw error;
  }
}

/**
 * The adapters' default `launch`: Chromium, loaded on first use. A launch that
 * finds no browser binary — Playwright installed, `npx playwright install
 * chromium` never run — is `CAPABILITY_MISSING` too, naming the one command.
 */
export async function launchChromium(options: LaunchOptions, load: () => Promise<BrowserType> = () => loadChromium()): Promise<Browser> {
  const chromium = await load();
  try {
    return await chromium.launch(options);
  } catch (error) {
    throw await launchFailure(error, chromium);
  }
}

/**
 * Chromium with a profile kept in `userDataDir` (cookies, consent choices,
 * logins), loaded on first use; a missing binary is `CAPABILITY_MISSING`, as
 * for `launchChromium`.
 */
export async function launchPersistentChromium(
  userDataDir: string,
  options: LaunchOptions & BrowserContextOptions,
  load: () => Promise<BrowserType> = () => loadChromium(),
): Promise<BrowserContext> {
  const chromium = await load();
  try {
    return await chromium.launchPersistentContext(userDataDir, options);
  } catch (error) {
    throw await launchFailure(error, chromium);
  }
}

/** Why a launch failed, in the person's terms: no browser binary, or (Linux) system libraries it lacks. */
export async function launchFailure(
  error: unknown,
  chromium: Pick<BrowserType, "executablePath">,
  probe: (executable: string) => Promise<string[]> = chromiumMissingLibraries,
): Promise<unknown> {
  const typed = missingBrowser(error);
  if (typed !== error) return typed;
  // Any failure to ask is no answer: the launch's own error stands.
  const libraries = await missingLibrariesOf(() => chromium.executablePath(), probe);
  // Tavi's own words, wrapping nothing: no browser started, so no page was read.
  return libraries.length === 0
    ? error
    : refusedEarly("CAPABILITY_MISSING", missingLibrariesMessage(libraries), { capability: "chromium" });
}

/** A launch error, typed `CAPABILITY_MISSING` when it says the browser binary was never downloaded. */
function missingBrowser(error: unknown): unknown {
  if (error instanceof Error && MISSING_BROWSER.test(error.message)) {
    // Tavi's own words, wrapping nothing: no browser started, so no page was read and the chat stays untainted.
    return refusedEarly("CAPABILITY_MISSING", chromiumMissingMessage(), { capability: "chromium" });
  }
  return error;
}

/**
 * The system libraries Chromium needs that this Linux machine lacks (`libnss3.so`, `libnspr4.so`…), as `ldd` names them
 * for the browser and its headless shell; none elsewhere, or when `ldd` cannot say. A stock WSL Ubuntu lacks them, and
 * Chromium then closed at once with nothing to say why (SER8 AI-6).
 */
export async function chromiumMissingLibraries(
  executable: string,
  options: {
    readonly platform?: NodeJS.Platform;
    readonly ldd?: (binary: string) => Promise<string>;
    readonly list?: (directory: string) => readonly string[];
  } = {},
): Promise<string[]> {
  if ((options.platform ?? process.platform) !== "linux") return [];
  const ldd = options.ldd ?? lddOf;
  const binaries = [executable, headlessShellOf(executable, options.list)].filter((binary): binary is string => binary !== undefined);
  const missing = new Set<string>();
  for (const binary of binaries) {
    const output = await ldd(binary).catch(() => "");
    for (const match of output.matchAll(/^\s*(\S+)\s+=>\s+not found/gmu)) if (match[1] !== undefined) missing.add(match[1]);
  }
  return [...missing].sort();
}

/** `ldd`'s report on `binary`: its output, also on a non-zero exit (it says what it could not find). */
function lddOf(binary: string): Promise<string> {
  return new Promise((settle) => {
    execFile("ldd", [binary], { timeout: 10_000, windowsHide: true }, (_error, stdout) => settle(String(stdout)));
  });
}

/**
 * The libraries the Chromium at `executable` lacks, any failure to ask (no Playwright, no path, no `ldd`) being none:
 * the one probe doctor, the launchers and the confined launcher share.
 */
export async function missingLibrariesOf(
  executable: () => string | Promise<string>,
  probe: (executable: string) => Promise<string[]> = chromiumMissingLibraries,
): Promise<string[]> {
  try {
    return await probe(await executable());
  } catch {
    return [];
  }
}

/** The confined launcher's error once every mode failed: the missing libraries first, when that is the likely cause. */
export function confinedLaunchError(
  failures: readonly { readonly mode: string; readonly error: string }[],
  libraries: readonly string[],
): string {
  return `${libraries.length === 0 ? "" : `${missingLibrariesMessage(libraries)}. `}Chromium would not start confined: ${failures.map((failure) => `${failure.mode}: ${failure.error}`).join("; ")}`;
}

/** A path as one word of a shell. */
const shellWord = (path: string): string => (/^[\w@%+=:,./-]+$/u.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`);

/** Playwright's own command, where this Tavi has it. */
const playwrightCli = (specifier = "playwright"): string => join(dirname(fileURLToPath(import.meta.resolve(specifier))), "cli.js");

/**
 * That command as a person runs it: with the Node.js Tavi runs on, by its path, since an installed Tavi brings its own
 * and the computer may have no `npx`, or root may not find it.
 */
const playwrightCommand = (node = process.execPath, cli = playwrightCli()): string => `${shellWord(node)} ${shellWord(cli)}`;

/** What a person runs when Chromium's system libraries are missing. */
export function missingLibrariesMessage(
  libraries: readonly string[],
  [node, cli]: readonly [string, string] = [process.execPath, playwrightCli()],
): string {
  return `Chromium cannot start: this machine lacks the system libraries it needs (${libraries.join(", ")}). Install them as root: \`sudo ${playwrightCommand(node, cli)} install-deps chromium\` (on Debian or Ubuntu it runs apt for you)`;
}

/**
 * Whether Playwright itself resolves from here, without loading it: what a
 * `capabilities()` report can say cheaply. A resolvable but broken install
 * reads as installed; its first use says what is wrong.
 */
export function playwrightInstalled(resolve: (specifier: string) => string = (specifier) => import.meta.resolve(specifier)): boolean {
  try {
    resolve("playwright");
    return true;
  } catch {
    return false;
  }
}

/**
 * What the PDF renderer over the default Chromium reports it can do, without loading Playwright or the renderer:
 * the owner reads it at composition and loads the renderer at the first render.
 */
export function playwrightRenderCapabilities(installed: () => boolean = playwrightInstalled): RenderCapabilities {
  if (!installed()) return { available: false, provider: "playwright", detail: PLAYWRIGHT_MISSING_MESSAGE };
  return {
    available: true,
    provider: "playwright",
    detail: "headless Chromium; readiness is confirmed by the first render, not probed here",
  };
}

/** Run in a child process: it imports Playwright (its URL the one argument), prints where its Chromium is, and exits. */
const EXECUTABLE_PATH_SOURCE = `
import(process.argv[1]).then(
  ({ chromium }) => process.stdout.write(JSON.stringify({ path: chromium.executablePath() })),
  (error) => process.stdout.write(JSON.stringify({ error: String(error?.message ?? error) })),
);`;

/** How long the child that reads the path may take: loading Playwright on a small board is well under it. */
const EXECUTABLE_PATH_TIMEOUT_MS = 30_000;

/** Each Playwright's answer, by its URL: its Chromium's path does not change while it stays installed. */
const executablePaths = new Map<string, Promise<string>>();

/**
 * Where Playwright's Chromium is (or would be): read once per Playwright in a child process that exits after, so
 * Playwright's code is never kept in the owner only to answer whether a browser is installed (`tavi doctor`, the
 * browser tools' offer). Not a worker thread: its isolate's heap pages stay resident until V8's memory reducer runs,
 * and what it allocates stays in a glibc arena of the owner's (8 to 10 MB on Linux arm64). Rejects when Playwright
 * does not resolve or cannot be loaded, and that answer is not kept.
 */
export async function chromiumExecutablePath(
  resolve: (specifier: string) => string = (specifier) => import.meta.resolve(specifier),
): Promise<string> {
  const url = resolve("playwright");
  let answer = executablePaths.get(url);
  if (answer === undefined) {
    answer = executablePathOf(url);
    executablePaths.set(url, answer);
    answer.catch(() => executablePaths.delete(url));
  }
  return await answer;
}

function executablePathOf(url: string): Promise<string> {
  return new Promise<string>((settle, reject) => {
    const child = execFile(process.execPath, ["-e", EXECUTABLE_PATH_SOURCE, url], { windowsHide: true }, (error, stdout) => {
      clearTimeout(deadline);
      let answer: { readonly path?: string; readonly error?: string } | undefined;
      try {
        answer = JSON.parse(stdout) as { readonly path?: string; readonly error?: string };
      } catch {
        answer = undefined;
      }
      if (answer?.path !== undefined) settle(answer.path);
      else
        reject(
          new Error(
            answer?.error ?? (error === null ? "Playwright gave no Chromium path" : `the Chromium path check failed: ${error.message}`),
          ),
        );
    });
    // A check still running never holds the owner open: a stop goes ahead, and the child is left to exit on its own.
    const deadline = setTimeout(() => child.kill(), EXECUTABLE_PATH_TIMEOUT_MS);
    deadline.unref();
    child.unref();
    for (const stream of [child.stdin, child.stdout, child.stderr]) (stream as { unref?: () => void } | null)?.unref?.();
  });
}

/** How far a download of the browser is: of how many MB, as Playwright says it, a file at a time. */
export interface ChromiumProgress {
  readonly percent: number;
  readonly megabytes: number;
}

/** One line of Playwright's own progress, `|■■■■    |  40% of 170.4 MiB`; undefined for any other. */
export function chromiumProgressIn(line: string): ChromiumProgress | undefined {
  const [, percent, size] = /(\d{1,3})% of ([\d.]+) MiB/u.exec(line) ?? [];
  return percent === undefined || size === undefined
    ? undefined
    : { percent: Number(percent), megabytes: Math.round(Number(size) * 1.048_576) };
}

/**
 * Why Playwright's installer failed, from what it printed: the error of the network or the disk rather than the one it
 * ends with ("Download failure, code=1"), and never a frame of a stack.
 */
export function installFailure(output: string): string | undefined {
  const lines = output.split("\n").map((line) => line.trim());
  const errors = lines.filter((line) => /^(?:\w*Error|\w*error):/u.test(line)).map((line) => line.replace(/^\w+:\s*/u, ""));
  const why = errors.findLast((line) => !/^(?:Download failure|Failed to download)/u.test(line)) ?? errors.at(-1);
  return why ?? lines.findLast((line) => line !== "" && !/^(?:at\s|[|}{])/u.test(line));
}

/**
 * Downloads the Chromium that the installed Playwright is built for, and the headless shell beside it, with Playwright's
 * own installer in a child process. Rejects with the installer's last words. A download that a stop cut off is begun
 * again by the next: Playwright marks a browser complete last.
 */
export async function installChromium(
  onProgress: (progress: ChromiumProgress) => void = () => undefined,
  cli: string = playwrightCli(),
): Promise<void> {
  await new Promise<void>((settle, reject) => {
    const child = spawn(process.execPath, [cli, "install", "chromium"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let rest = "";
    let output = "";
    const read = (chunk: string): void => {
      const lines = (rest + chunk).split(/[\r\n]+/u);
      // A chunk may end inside a line.
      rest = lines.pop() ?? "";
      for (const line of lines) {
        const progress = chromiumProgressIn(line);
        if (progress === undefined) output = `${output}${line}\n`.slice(-20_000);
        else onProgress(progress);
      }
    };
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", read);
    child.once("error", reject);
    // A download still running never holds the owner open: a stop goes ahead.
    child.unref();
    for (const stream of [child.stdout, child.stderr]) (stream as { unref?: () => void }).unref?.();
    child.once("close", (code) =>
      code === 0 ? settle() : reject(new Error(installFailure(output + rest) ?? `it ended with ${String(code)}`)),
    );
  });
}

/** Playwright's folder of browsers, from one browser's executable (`…/ms-playwright/chromium-1243/…`). */
export function browsersRoot(executable: string): string {
  for (let directory = dirname(executable); directory !== dirname(directory); directory = dirname(directory)) {
    if (/^chromium(?:_headless_shell)?-\d+$/.test(basename(directory))) return dirname(directory);
  }
  return dirname(executable);
}

/**
 * Whether a browser is here to launch: Playwright resolves, and its Chromium
 * or the headless shell beside it was downloaded. What the owner reads before
 * offering the browser tools, so a model is not handed tools that can only
 * fail with `CAPABILITY_MISSING` (and a person asked to approve them). Read
 * afresh on each call (the owner rereads it at most every half minute):
 * `npx playwright install chromium` while the owner runs offers them soon after.
 */
export async function chromiumInstalled(
  load: () => Promise<Pick<BrowserType, "executablePath">> = async () => {
    const path = await chromiumExecutablePath();
    return { executablePath: () => path };
  },
  exists: (path: string) => boolean = existsSync,
  list?: (directory: string) => readonly string[],
): Promise<boolean> {
  let executable: string;
  try {
    executable = (await load()).executablePath();
  } catch {
    // Playwright not installed (or broken): nothing to launch.
    return false;
  }
  return exists(executable) || headlessShellOf(executable, ...(list === undefined ? [] : [list])) !== undefined;
}

/**
 * Whether both browsers that `installChromium` downloads are here whole: Playwright unpacks one in place and marks its
 * folder last, so the executable alone may be of a download that was cut off.
 */
export async function chromiumComplete(
  executablePath: () => Promise<string> = chromiumExecutablePath,
  exists: (path: string) => boolean = existsSync,
): Promise<boolean> {
  let executable: string;
  try {
    executable = await executablePath();
  } catch {
    return false;
  }
  const root = browsersRoot(executable);
  const revision = /[\\/]chromium(?:_headless_shell)?-(\d+)[\\/]/u.exec(executable)?.[1];
  if (revision === undefined) return exists(executable);
  return ["chromium", "chromium_headless_shell"].every((name) => exists(join(root, `${name}-${revision}`, "INSTALLATION_COMPLETE")));
}

/**
 * The headless shell beside a Chromium (`chromium_headless_shell-<rev>`), when
 * Playwright installed it: what a confined headless launch runs. The full
 * browser's process singleton needs `socket(AF_UNIX)`, which srt's Linux
 * filter refuses; the shell has none.
 */
export function headlessShellOf(
  executable: string,
  list: (directory: string) => readonly string[] = (directory) => readdirSync(directory),
): string | undefined {
  const root = browsersRoot(executable);
  const revision = /chromium-(\d+)/.exec(executable)?.[1];
  if (revision === undefined) return undefined;
  const folder = join(root, `chromium_headless_shell-${revision}`);
  const entries = (directory: string): readonly string[] => {
    try {
      return list(directory);
    } catch {
      // Not there, or a file (the install's own markers sit beside the platform folder).
      return [];
    }
  };
  const platform = entries(folder).find((entry) => entries(join(folder, entry)).includes("chrome-headless-shell"));
  return platform === undefined ? undefined : join(folder, platform, "chrome-headless-shell");
}
