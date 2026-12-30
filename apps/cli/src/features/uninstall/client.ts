import { existsSync, rmSync, rmdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";

import { coreEnglish, type CoreT } from "@tavi/contracts/locales/core";

import { EXIT, reportCommandFailure } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import { withStore, type ResolvedDataDirectory } from "../../cli/store.js";
import { compileCacheDirectory } from "../../shared/compile-cache.js";
import { defaultDataDirectory } from "../../shared/data-directory.js";
import { terminalText } from "../../shared/terminal-text.js";
import { pageIn, storeWords } from "../../shared/terminal-words.js";
import { GLYPHS } from "../../tui/theme.js";
import { createTerminalPrompter, OnboardCancelled, type Prompter } from "../onboard/prompter.js";
import { unitNamesDataDirectory, unitRunsFrom } from "../onboard/facts.js";
import { defaultStepSystem, userScopeRunner, type StepSystem } from "../onboard/steps.js";
import { externalMemoryProvidersOf, resetDataDirectoryAndKey, resetSummary } from "../maintenance/reset.js";
import { PACK_EXITS } from "../plugins/client.js";
import { locateInstallation, PackError, servingFrom, takeInstallLock, type Installation } from "../plugins/packs-install.js";
import { TAVI_BWRAP } from "../sandbox/host.js";
import { REMOVE_SCRIPT } from "../sandbox/setup.js";
import { askOwner, isAnswer, remoteOwner, stopCommand, type StartHooks } from "../start/client.js";
import { serviceManager, type ServiceManager } from "../start/manager.js";
import { labelOf, PARTS } from "../start/units.js";
import type { UninstallCommandOptions } from "./parse.js";
import { commandsOf, installedIn, removeBrowser, removeCommands, removeProgram, thisSystem, type ProgramSystem } from "./program.js";

/** What `tavi uninstall` reads and does beside the files, injectable for tests. */
export interface UninstallHooks extends StartHooks {
  readonly installation?: Installation;
  readonly program?: ProgramSystem;
  /** Where Node.js keeps the program's compiled form; a folder that the person named for it is every program's. */
  readonly compiled?: string;
  /** What still runs from the install in this folder. */
  readonly running?: (home: string) => Promise<readonly { readonly pid: number }[]>;
}

export async function uninstallCommand(
  options: ResolvedDataDirectory<UninstallCommandOptions>,
  io: CliIo,
  hooks: UninstallHooks = {},
): Promise<number> {
  const { dataDirectory, deleteData } = options;
  try {
    const t = await wordsNow(dataDirectory, hooks);
    const say = (text: string): void => io.stdout(`${pageIn(t, text, io.columns)}\n`);
    const fail = (text: string): number => {
      io.stderr(`${pageIn(t, text, io.columns)}\n`);
      return EXIT.unavailable;
    };
    const installation = hooks.installation ?? locateInstallation();
    if (installation.kind === "source") return fail(t("cli.uninstall.source", { path: terminalText(installation.cliPackage) }));
    if (installation.kind === "package-manager") return fail(t("cli.uninstall.package"));
    // Anybody's folder can be called `app`; only the installer's mark says that what is beside it is Tavi's.
    if (installation.kind === "unmarked") return fail(t("cli.uninstall.unmarked", { path: terminalText(installation.home) }));
    const { home } = installation;
    const target = await (hooks.remoteOwner ?? (async () => await remoteOwner(dataDirectory)))();
    if (target !== undefined)
      return fail(
        t("cli.uninstall.elsewhere", {
          path: terminalText(dataDirectory),
          target: terminalText(target),
          own: terminalText(defaultDataDirectory()),
        }),
      );
    const system = hooks.system ?? defaultStepSystem(dataDirectory, userScopeRunner);
    const manager = serviceManager(system);
    const byRoot = await rootsOwn(home, manager, system);
    if (byRoot !== undefined) return fail(t("cli.uninstall.system", { command: byRoot }));
    const others = manager === undefined ? [] : await otherServices(home, manager, system);
    if (others.length > 0) return fail(t("cli.uninstall.others", { files: others.map((path) => `  ${terminalText(path)}`).join("\n") }));
    const program = hooks.program ?? thisSystem(homedir());
    const goes = installedIn(home);
    if (!deleteData && goes.some((path) => `${dataDirectory}${sep}`.startsWith(`${path}${sep}`)))
      return fail(t("cli.uninstall.dataInside", { path: terminalText(dataDirectory) }));
    const commands = commandsOf(home, program);

    say(t("cli.uninstall.goes", { files: [home, ...commands].map((path) => `  ${terminalText(path)}`).join("\n") }));
    say(t(deleteData ? "cli.uninstall.dataGoes" : "cli.uninstall.dataStays", { path: terminalText(dataDirectory) }));
    if (program.platform === "linux" && existsSync(TAVI_BWRAP))
      say(t("cli.uninstall.sandbox", { command: `sudo sh -c '${REMOVE_SCRIPT}'` }));
    if (!options.yes) {
      if (hooks.prompter === undefined && (!io.isTty || process.stdin.isTTY !== true)) {
        io.stderr(`${pageIn(t, t("cli.uninstall.needsYes"), io.columns)}\n`);
        return EXIT.usage;
      }
      if (!(await agreed(deleteData, io, t, hooks.prompter))) return EXIT.ok;
    }

    await takeInstallLock(home, say);
    // Once the program goes, the lock goes with it: on Windows only after this has ended.
    let ours = true;
    try {
      const stopped = await stopCommand({ dataDirectory, forget: true }, io, { ...hooks, system }, home);
      if (stopped !== EXIT.ok) return stopped;
      // One started by hand on other data, or a page: its program is not taken from under it.
      const running = await (hooks.running ?? (async (folder) => await servingFrom(folder, undefined, PARTS)))(home);
      if (running.length > 0) return fail(t("cli.uninstall.running", { pids: running.map(({ pid }) => String(pid)).join(", ") }));
      // A later install asks again whether it starts at login.
      const service = join(dataDirectory, "service");
      rmSync(join(service, "start.json"), { force: true });
      removeEmpty(service);
      if (deleteData)
        io.stdout(
          resetSummary(dataDirectory, await resetDataDirectoryAndKey(dataDirectory, await externalMemoryProvidersOf(dataDirectory))),
        );
      const left = [...(await removeBrowser(home, program))];
      const shells = removeCommands(commands, home, program);
      if (manager?.kind === "task") removeEmpty(dirname(manager.path(labelOf("serve"), true)));
      ours = false;
      left.push(
        ...shells.left,
        ...(await removeProgram(
          home,
          commands,
          hooks.compiled ?? compileCacheDirectory({ ...process.env, NODE_COMPILE_CACHE: "" }),
          program,
        )),
      );
      if (shells.changed.length > 0) say(t("cli.uninstall.shells", { files: shells.changed.map(terminalText).join(", ") }));
      if (left.length > 0) return fail(t("cli.uninstall.left", { files: left.map((path) => `  ${terminalText(path)}`).join("\n") }));
      say(
        `${GLYPHS.done} ${deleteData ? t("cli.uninstall.doneWithData") : t("cli.uninstall.done", { path: terminalText(dataDirectory) })}`,
      );
      return EXIT.ok;
    } finally {
      if (ours) rmSync(join(home, ".install.lock"), { recursive: true, force: true });
    }
  } catch (error) {
    if (!(error instanceof PackError)) return reportCommandFailure(error, io, "uninstall failed");
    io.stderr(`${terminalText(error.message)}\n`);
    return PACK_EXITS[error.exit];
  }
}

/** Windows keeps the files of its tasks in a folder of their own, which goes with the last of them. */
function removeEmpty(folder: string): void {
  try {
    rmdirSync(folder);
  } catch {
    // Something else's is in it, or it is not there.
  }
}

/** The person's language, from a running owner or from the data itself. */
async function wordsNow(dataDirectory: string, hooks: UninstallHooks): Promise<CoreT> {
  const owner = await (hooks.ownerSays ?? (async () => await askOwner(dataDirectory)))();
  if (isAnswer(owner)) return owner.words;
  if (owner !== undefined || !existsSync(join(dataDirectory, "tavi.sqlite"))) return coreEnglish;
  return await withStore(dataDirectory, storeWords).catch(() => coreEnglish);
}

async function agreed(deleteData: boolean, io: CliIo, t: CoreT, open: UninstallHooks["prompter"]): Promise<boolean> {
  const prompter: Prompter = await (open?.() ?? createTerminalPrompter({ input: process.stdin, write: io.stdout }));
  prompter.useWords?.(t);
  try {
    if (await prompter.confirm({ label: t(deleteData ? "cli.uninstall.askWithData" : "cli.uninstall.ask"), default: !deleteData }))
      return true;
  } catch (error) {
    if (!(error instanceof OnboardCancelled)) throw error;
  } finally {
    prompter.close();
  }
  io.stdout(`${pageIn(t, t("cli.uninstall.nothing"), io.columns)}\n`);
  return false;
}

/** This account's services that run this program on another data directory, by their files. */
async function otherServices(home: string, manager: ServiceManager, system: StepSystem): Promise<readonly string[]> {
  const files: string[] = [];
  for (const part of PARTS) {
    const path = manager.path(labelOf(part), true);
    const text = await system.readText(path);
    if (text !== undefined && unitRunsFrom(text, home) && !unitNamesDataDirectory(text, system.dataDirectory)) files.push(path);
  }
  return files;
}

/** What takes out a service of this program that an administrator put in, which this account cannot; undefined where there is none. */
async function rootsOwn(home: string, manager: ServiceManager | undefined, system: StepSystem): Promise<string | undefined> {
  const commands: string[] = [];
  for (const label of manager === undefined ? [] : PARTS.map(labelOf)) {
    const path = manager?.systemPath(label);
    const text = path === undefined ? undefined : await system.readText(path);
    if (path === undefined || text === undefined || !unitRunsFrom(text, home)) continue;
    const stop = manager?.kind === "launchd" ? `launchctl bootout system/${label}` : `systemctl disable --now ${label}`;
    commands.push(`sudo ${stop}; sudo rm ${path}`);
  }
  return commands.length === 0 ? undefined : commands.join("\n");
}
