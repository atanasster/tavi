import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { keyedError } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";

import { EXIT, refusalExit } from "./cli/exit.js";
import { BUILD_ID } from "./build-id.js";
import { isUsageError } from "./cli/argv.js";
import type { ParsedCommand } from "./cli/parse.js";
import { fittedText, pageWidth } from "./shared/terminal-text.js";
import { resolveDataDirectory } from "./shared/data-directory.js";
import { loadTerminalUi } from "./shared/terminal-ui.js";
import { MIN_NODE_VERSION, nodeVersionReport } from "./shared/node-version.js";
import { checkoutRevision } from "./cli/checkout-revision.js";
import { type CliIo, DEFAULT_IO } from "./cli/io.js";
import { markTextOutput } from "./cli/output.js";
import { defaultRuntimeFactory, type RuntimeFactory } from "./cli/runtime-options.js";
import { resolveCommand } from "./cli/store.js";
import type { OnboardIo } from "./features/onboard/client.js";
import { offerFirstRun } from "./features/onboard/first-run.js";
import { parseServe } from "./server/parse.js";
export type { CliIo } from "./cli/io.js";
export { type RuntimeFactory, runtimeOptionsForTarget, runtimeOptionsFor } from "./cli/runtime-options.js";
export { type ResolvedModelConnection, resolveModelTarget, type ResolvedRunTarget } from "./cli/run-target.js";
export type { OnboardIo } from "./features/onboard/client.js";
// The first-run check alone: the onboarding flow it offers is loaded only when the offer is made.
export { offerFirstRun };
export { EVAL_OWNER_OFF } from "./server/eval-owner.js";
export { ownerWorkspacePrincipal } from "./cli/owner.js";

export interface MainOptions {
  readonly io?: CliIo;
  readonly runtimeFactory?: RuntimeFactory;
  /**
   * What `tavi onboard` and `tavi setup` read besides argv: the input their
   * prompts take (scripted in tests), the environment detection reads, the
   * fetch its loopback probes use, and the wait before a retried verify.
   */
  readonly onboard?: OnboardIo;
  /** The Node.js version the start-up check reads: `process.versions.node` unless a test plays an older one. */
  readonly nodeVersion?: string;
  /** Reads the working folder: `process.cwd` unless a test plays one that is gone or unreadable. */
  readonly cwd?: () => string;
}

/** The commands that answer without reading the working folder: help and the version. */
const CWD_FREE_COMMANDS: ReadonlySet<ParsedCommand["command"]> = new Set(["help", "version"]);

/**
 * Why the working folder cannot be read, or undefined when it can. A shell left
 * in a folder that was moved to the Trash or deleted fails here (EPERM or
 * ENOENT from `uv_cwd`), and every relative path after it would fail with an
 * error that names something else, such as the model target.
 */
function unreadableWorkingFolder(cwd: () => string): string | undefined {
  try {
    cwd();
    return undefined;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" ? "it no longer exists" : code === "EPERM" || code === "EACCES" ? "it cannot be read" : errorMessage(error);
  }
}

/** The commands that start a runtime: each refuses a Node.js older than `engines.node` before it starts. */
const NODE_CHECKED_COMMANDS: ReadonlySet<ParsedCommand["command"]> = new Set(["serve", "run", "chat", "ui", "start"]);

export { BUILD_ID };
export { EXIT };

/** Commands that print their text form at a terminal when no `--format` is given: a script piping them still gets JSON. */
const TEXT_AT_A_TERMINAL: ReadonlySet<string> = new Set(["tasks", "doctor"]);

/**
 * What `argv` asks for. An owner reads its own options alone: every other command's, with the help pages, are half a
 * megabyte that it would hold for as long as it runs. `--format` is every command's, and refused of this one there.
 */
async function parsedOf(argv: readonly string[]): Promise<ParsedCommand> {
  const [command, ...rest] = argv;
  if (command === "serve" && !rest.some((token) => token.startsWith("--format"))) return parseServe(rest);
  const { parseArgs } = await import("./cli/parse.js");
  return parseArgs(argv);
}

export async function main(argv: readonly string[], options: MainOptions = {}): Promise<number> {
  const io = options.io ?? DEFAULT_IO;
  const runtimeFactory = options.runtimeFactory ?? defaultRuntimeFactory;
  let parsed: ParsedCommand;
  try {
    parsed = await parsedOf(argv);
    // `--format text` holds for every command: a JSON-only answer is printed as text.
    // At a terminal, a command whose JSON is long and a person's to read prints text unless `--format json` asks.
    if (parsed.format === "text" || (parsed.format === undefined && io.isTty && TEXT_AT_A_TERMINAL.has(parsed.command))) markTextOutput(io);
  } catch (error) {
    if (isUsageError(error)) {
      // One line: what was wrong, the nearest valid name, and the help page; `--help` prints the page.
      const { usageErrorLine } = await import("./cli/usage-error.js");
      io.stderr(usageErrorLine(error, argv));
      return EXIT.usage;
    }
    throw error;
  }

  if (!CWD_FREE_COMMANDS.has(parsed.command)) {
    const reason = unreadableWorkingFolder(options.cwd ?? process.cwd);
    if (reason !== undefined) {
      io.stderr(
        `tavi ${parsed.command} cannot start in this folder: ${reason} (it may have been moved to the Trash or deleted). ` +
          "Change to another folder, for example `cd ~`, and run it again.\n",
      );
      return EXIT.unavailable;
    }
  }

  // Under the test runner (and the executables its tests spawn, which inherit
  // `VITEST`) the check runs only when a test names the version: the suite
  // runs on whatever Node the developer has.
  if (NODE_CHECKED_COMMANDS.has(parsed.command) && (options.nodeVersion !== undefined || process.env["VITEST"] === undefined)) {
    const node = nodeVersionReport(options.nodeVersion);
    if (!node.ok) {
      io.stderr(
        `tavi ${parsed.command} needs Node.js ${MIN_NODE_VERSION} or later; this is Node.js ${node.version}. Upgrade Node.js and run it again.\n`,
      );
      return EXIT.unavailable;
    }
  }

  // Each command's handler is loaded when it runs, never at start-up: `--version`,
  // `--help` and an attached command do not pay for the owner runtime, the
  // workflow, or a plugin that another command needs.
  switch (parsed.command) {
    case "help": {
      const { formatHelp } = await import("./cli/help.js");
      // A page fits the terminal, as `/help` does; 80 in a pipe.
      io.stdout(fittedText(parsed.usage ?? formatHelp(), pageWidth(io.columns)));
      return EXIT.ok;
    }
    case "version": {
      const { formatVersion } = await import("./cli/help.js");
      io.stdout(`${formatVersion(BUILD_ID, checkoutRevision())}\n`);
      return EXIT.ok;
    }
    case "doctor": {
      const { doctor } = await import("./features/doctor/client.js");
      return doctor(io, runtimeFactory, parsed.dataDirectory, { deep: parsed.deep === true });
    }
    case "tasks": {
      if (parsed.taskFolder !== undefined || parsed.taskFoldersPrune !== undefined) {
        const { taskFolderCli, taskFoldersPruneCli } = await import("./features/folders/client.js");
        if (parsed.taskFolder !== undefined)
          return taskFolderCli(io, resolveDataDirectory(parsed.dataDirectory), parsed.taskFolder, parsed.format);
        if (parsed.taskFoldersPrune !== undefined)
          return taskFoldersPruneCli(io, resolveDataDirectory(parsed.dataDirectory), parsed.taskFoldersPrune);
      }
      if (parsed.taskDelete !== undefined) {
        const { taskDeleteCli } = await import("./features/tasks/delete-client.js");
        return taskDeleteCli(io, resolveDataDirectory(parsed.dataDirectory), parsed.taskDelete, parsed.format);
      }
      const { listTasks, taskHistoryCli, taskInstructionsCli } = await import("./features/tasks/client.js");
      if (parsed.taskInstructions !== undefined)
        return taskInstructionsCli(io, resolveDataDirectory(parsed.dataDirectory), parsed.taskInstructions);
      if (parsed.taskHistory !== undefined) return taskHistoryCli(io, resolveDataDirectory(parsed.dataDirectory), parsed.taskHistory);
      return listTasks(io, parsed.dataDirectory, parsed.taskId);
    }
    case "router": {
      const { routerCliCommand } = await import("./features/router/client.js");
      if (parsed.router === undefined) return EXIT.usage;
      return routerCliCommand(resolveCommand(parsed.router), io);
    }
    case "models": {
      const { modelsCommand } = await import("./features/models/client.js");
      if (parsed.models === undefined) {
        io.stderr("models requires an action\n");
        return EXIT.usage;
      }
      return modelsCommand(resolveCommand(parsed.models), io, runtimeFactory);
    }
    case "memory": {
      const { memoryCommand } = await import("./features/memory/client.js");
      if (parsed.memory === undefined) {
        io.stderr("memory requires an action\n");
        return EXIT.usage;
      }
      return memoryCommand(resolveCommand(parsed.memory), io);
    }
    case "skills": {
      const { skillsCommand } = await import("./features/skills/client.js");
      if (parsed.skills === undefined) {
        io.stderr("skills requires an action\n");
        return EXIT.usage;
      }
      return skillsCommand(resolveCommand(parsed.skills), io);
    }
    case "bindings": {
      const { bindingsCommand } = await import("./features/bindings/client.js");
      if (parsed.bindings === undefined) {
        io.stderr("bindings requires an action\n");
        return EXIT.usage;
      }
      return bindingsCommand(resolveCommand(parsed.bindings), io);
    }
    case "channels": {
      const { channelsCliCommand } = await import("./features/channels/client.js");
      if (parsed.channels === undefined) {
        io.stderr("channels requires an action\n");
        return EXIT.usage;
      }
      return channelsCliCommand(resolveCommand(parsed.channels), io);
    }
    case "artifacts": {
      const { artifactsCommand } = await import("./features/artifacts/client.js");
      if (parsed.artifacts === undefined) {
        io.stderr("artifacts requires an action\n");
        return EXIT.usage;
      }
      return artifactsCommand(resolveCommand(parsed.artifacts), io, runtimeFactory);
    }
    case "approvals": {
      const { approvalsCommand } = await import("./features/approvals/client.js");
      if (parsed.approvals === undefined) {
        io.stderr("approvals requires an action\n");
        return EXIT.usage;
      }
      return approvalsCommand(resolveCommand(parsed.approvals), io, runtimeFactory);
    }
    case "reports": {
      const { reportsCommand } = await import("./features/reports/client.js");
      if (parsed.reports === undefined) {
        io.stderr("reports requires an action\n");
        return EXIT.usage;
      }
      return reportsCommand(resolveCommand(parsed.reports), io);
    }
    case "credentials": {
      const { credentialsCommand } = await import("./features/credentials/client.js");
      if (parsed.credentials === undefined) {
        io.stderr("credentials requires an action\n");
        return EXIT.usage;
      }
      return credentialsCommand(resolveCommand(parsed.credentials), io);
    }
    case "schedules": {
      const { schedulesCommand } = await import("./features/schedules/client.js");
      if (parsed.schedules === undefined) {
        io.stderr("schedules requires an action\n");
        return EXIT.usage;
      }
      return schedulesCommand(resolveCommand(parsed.schedules), io);
    }
    case "heartbeat": {
      const { heartbeatCliCommand } = await import("./features/heartbeat/client.js");
      if (parsed.heartbeat === undefined) {
        io.stderr("heartbeat requires an action\n");
        return EXIT.usage;
      }
      return heartbeatCliCommand(resolveCommand(parsed.heartbeat), io);
    }
    case "reminders": {
      const { remindersCliCommand } = await import("./features/reminders/client.js");
      if (parsed.reminders === undefined) {
        io.stderr("reminders requires an action\n");
        return EXIT.usage;
      }
      return remindersCliCommand(resolveCommand(parsed.reminders), io);
    }
    case "todos": {
      const { todosCliCommand } = await import("./features/todos/client.js");
      if (parsed.todos === undefined) {
        io.stderr("todos requires an action\n");
        return EXIT.usage;
      }
      return todosCliCommand(resolveCommand(parsed.todos), io);
    }
    case "onboard":
    case "setup": {
      const { onboardCliCommand } = await import("./features/onboard/client.js");
      if (parsed.onboard === undefined) {
        io.stderr(`${parsed.command} needs its options\n`);
        return EXIT.usage;
      }
      return onboardCliCommand(resolveCommand(parsed.onboard), io, options.onboard ?? {});
    }
    case "ideas": {
      const { ideasCliCommand } = await import("./features/ideas/client.js");
      if (parsed.ideas === undefined) {
        io.stderr("ideas requires an action\n");
        return EXIT.usage;
      }
      return ideasCliCommand(resolveCommand(parsed.ideas), io);
    }
    case "browser": {
      const {
        browserClearProfileCommand,
        browserCliCommand,
        browserCloseCommand,
        browserLiveCommand,
        browserRecipesCommand,
        browserSiteNotesCommand,
      } = await import("./features/browser/client.js");
      if (parsed.browser === undefined) {
        io.stderr("browser requires an action\n");
        return EXIT.usage;
      }
      return parsed.browser.action === "live"
        ? browserLiveCommand(resolveCommand(parsed.browser), io)
        : parsed.browser.action === "close"
          ? browserCloseCommand(resolveCommand(parsed.browser), io)
          : parsed.browser.action === "clear-profile"
            ? browserClearProfileCommand(resolveCommand(parsed.browser), io)
            : parsed.browser.action === "recipes"
              ? browserRecipesCommand(resolveCommand(parsed.browser), io)
              : parsed.browser.action === "site-notes"
                ? browserSiteNotesCommand(resolveCommand(parsed.browser), io)
                : browserCliCommand(resolveCommand(parsed.browser), io);
    }
    case "agents": {
      const { agentsCommand } = await import("./features/agents/client.js");
      if (parsed.agents === undefined) {
        io.stderr("agents requires an action\n");
        return EXIT.usage;
      }
      return agentsCommand(resolveCommand(parsed.agents), io);
    }
    case "projects": {
      const { projectsCommand } = await import("./features/projects/client.js");
      if (parsed.projects === undefined) {
        io.stderr("projects requires an action\n");
        return EXIT.usage;
      }
      return projectsCommand(resolveCommand(parsed.projects), io);
    }
    case "hub": {
      const { hubCliCommand } = await import("./features/hub/client.js");
      if (parsed.hub === undefined) {
        io.stderr("hub requires an action\n");
        return EXIT.usage;
      }
      return hubCliCommand(resolveCommand(parsed.hub), io);
    }
    case "chats": {
      const { chatsCliCommand } = await import("./features/chats/client.js");
      if (parsed.chats === undefined) {
        io.stderr("chats requires an action\n");
        return EXIT.usage;
      }
      return chatsCliCommand(resolveCommand(parsed.chats), io);
    }
    case "door": {
      const { doorCliCommand } = await import("./features/door/client.js");
      if (parsed.door === undefined) {
        io.stderr("door requires an action\n");
        return EXIT.usage;
      }
      return doorCliCommand(resolveCommand(parsed.door), io);
    }
    case "matter": {
      const { matterCommand } = await import("./features/matter/client.js");
      return matterCommand(resolveCommand(parsed.matter ?? {}), io);
    }
    case "people": {
      const { peopleCliCommand } = await import("./features/people/client.js");
      if (parsed.people === undefined) {
        io.stderr("people requires an action\n");
        return EXIT.usage;
      }
      return peopleCliCommand(resolveCommand(parsed.people), io);
    }
    case "search": {
      const { searchCommand } = await import("./features/search/client.js");
      if (parsed.search === undefined) {
        io.stderr("search requires an action\n");
        return EXIT.usage;
      }
      return searchCommand(resolveCommand(parsed.search), io);
    }
    case "plugins": {
      const { pluginsCommand, pluginsUiCommand } = await import("./features/plugins/client.js");
      if (parsed.pluginsUi !== undefined) return pluginsUiCommand(resolveCommand(parsed.pluginsUi), io);
      if (parsed.plugins === undefined) {
        io.stderr("plugins requires an action\n");
        return EXIT.usage;
      }
      return pluginsCommand(resolveCommand(parsed.plugins), io);
    }
    case "mcp": {
      const { mcpCommand } = await import("./features/mcp/cli-command.js");
      if (parsed.mcp === undefined) {
        io.stderr("mcp requires an action\n");
        return EXIT.usage;
      }
      return mcpCommand({ ...parsed.mcp, dataDirectory: resolveCommand(parsed.mcp).dataDirectory }, io, (entryArgv, entryIo) =>
        main(entryArgv, { io: entryIo }),
      );
    }
    case "apps": {
      const { appsCli } = await import("./features/apps/client.js");
      if (parsed.apps === undefined) {
        io.stderr("apps requires an action\n");
        return EXIT.usage;
      }
      return appsCli({ ...parsed.apps, dataDirectory: resolveCommand(parsed.apps).dataDirectory }, io);
    }
    case "permissions": {
      const { permissionsCli } = await import("./features/permissions/client.js");
      if (parsed.permissions === undefined) {
        io.stderr("permissions requires an action\n");
        return EXIT.usage;
      }
      return permissionsCli(resolveCommand(parsed.permissions), io);
    }
    case "system-prompt": {
      const { systemPromptCommand } = await import("./features/system-prompt/client.js");
      if (parsed.systemPrompt === undefined) {
        io.stderr("system-prompt requires an action\n");
        return EXIT.usage;
      }
      return systemPromptCommand(resolveCommand(parsed.systemPrompt), io);
    }
    case "config": {
      const { configCommand } = await import("./features/config/client.js");
      if (parsed.config === undefined) {
        io.stderr("config requires an action\n");
        return EXIT.usage;
      }
      return configCommand(resolveCommand(parsed.config), io);
    }
    case "remote": {
      if (parsed.remote === undefined) {
        io.stderr("remote requires an action\n");
        return EXIT.usage;
      }
      const { remoteConnect } = await import("./features/remote/connect.js");
      const { onInterrupt } = await import("./shared/interrupt.js");
      let stop = (): void => undefined;
      const stopped = new Promise<void>((resolveStop) => {
        stop = resolveStop;
      });
      const off = onInterrupt(stop);
      try {
        return await remoteConnect(parsed.remote, io, { ok: EXIT.ok, usage: EXIT.usage, unavailable: EXIT.unavailable }, { stopped });
      } finally {
        off();
      }
    }
    case "service": {
      const { serviceCommand } = await import("./features/service/client.js");
      if (parsed.service === undefined) {
        io.stderr("service requires an action\n");
        return EXIT.usage;
      }
      return serviceCommand(resolveCommand(parsed.service), io);
    }
    case "device": {
      const { deviceCliCommand } = await import("./features/device/client.js");
      if (parsed.device === undefined) {
        io.stderr("device requires an action\n");
        return EXIT.usage;
      }
      return await deviceCliCommand(resolveCommand(parsed.device), io);
    }
    case "sensor": {
      const { sensorCliCommand } = await import("./features/sensor/client.js");
      if (parsed.sensor === undefined) {
        io.stderr("sensor requires an action\n");
        return EXIT.usage;
      }
      return await sensorCliCommand(resolveCommand(parsed.sensor), io);
    }
    case "home": {
      const { homeCliCommand } = await import("./features/things/client.js");
      if (parsed.home === undefined) {
        io.stderr("home requires an action\n");
        return EXIT.usage;
      }
      return await homeCliCommand(resolveCommand(parsed.home), io);
    }
    case "camera": {
      const { cameraCliCommand } = await import("./features/camera/client.js");
      if (parsed.camera === undefined) {
        io.stderr("camera requires an action\n");
        return EXIT.usage;
      }
      return await cameraCliCommand(resolveCommand(parsed.camera), io);
    }
    case "display": {
      const { displayCliCommand } = await import("./features/display/client.js");
      if (parsed.display === undefined) {
        io.stderr("display requires an action\n");
        return EXIT.usage;
      }
      return await displayCliCommand(resolveCommand(parsed.display), io);
    }
    case "sandbox": {
      const { sandboxCommand } = await import("./features/sandbox/client.js");
      if (parsed.sandbox === undefined) {
        io.stderr("sandbox requires an action\n");
        return EXIT.usage;
      }
      return sandboxCommand(resolveCommand(parsed.sandbox), io);
    }
    case "serve": {
      const { serveCommand } = await import("./server/command.js");
      if (parsed.serve === undefined) {
        io.stderr("serve requires options\n");
        return EXIT.usage;
      }
      {
        // A mirror of another computer's owner (`tavi remote connect`) is never served here: said first, before
        // the first-run check (which would reach that owner) or a model target is resolved.
        const dataDirectory = resolveCommand(parsed.serve).dataDirectory;
        const { readRemoteMirror } = await import("@tavi/runtime/owner-attach");
        let mirror;
        try {
          mirror = readRemoteMirror(dataDirectory);
        } catch (error) {
          io.stderr(`tavi serve: ${errorMessage(error)}\n`);
          return EXIT.unavailable;
        }
        if (mirror !== undefined) {
          io.stderr(
            `tavi serve: ${dataDirectory} mirrors the owner on ${mirror.target}, which serves it there; ` +
              "to run an owner on this computer, give it a data directory of its own (--data-dir)\n",
          );
          return EXIT.unavailable;
        }
      }
      {
        const stopped = await offerFirstRun(resolveCommand(parsed.serve).dataDirectory, io, options.onboard ?? {}, "serve");
        if (stopped !== undefined) return stopped;
      }
      return serveCommand(resolveCommand(parsed.serve), io);
    }
    case "logs": {
      const { logsCommand } = await import("./features/maintenance/client.js");
      if (parsed.logs === undefined) {
        io.stderr("logs needs its options\n");
        return EXIT.usage;
      }
      return logsCommand(parsed.logs, io);
    }
    case "inspect": {
      const { inspectCommand } = await import("./features/inspect/client.js");
      if (parsed.inspect === undefined) {
        io.stderr("inspect needs its options\n");
        return EXIT.usage;
      }
      return inspectCommand(parsed.inspect, io);
    }
    case "inbox": {
      const { inboxListCommand, inboxReplayCommand } = await import("./features/inbox/client.js");
      if (parsed.inbox === undefined) {
        io.stderr("inbox needs its options\n");
        return EXIT.usage;
      }
      return parsed.inbox.action === "list" ? inboxListCommand(parsed.inbox, io) : inboxReplayCommand(parsed.inbox, io);
    }
    case "prune": {
      const { pruneCommand } = await import("./features/maintenance/client.js");
      if (parsed.prune === undefined) {
        io.stderr("prune needs its options\n");
        return EXIT.usage;
      }
      return pruneCommand(parsed.prune, io);
    }
    case "backup":
    case "export":
    case "restore": {
      const { maintenanceCommand } = await import("./features/maintenance/client.js");
      if (parsed.maintenance === undefined) {
        io.stderr(`${parsed.command} needs its options\n`);
        return EXIT.usage;
      }
      return maintenanceCommand(parsed.maintenance, io);
    }
    case "reset": {
      const { resetCommand } = await import("./features/maintenance/reset.js");
      if (parsed.reset === undefined) {
        io.stderr("reset needs its options\n");
        return EXIT.usage;
      }
      return resetCommand(parsed.reset, io);
    }
    case "cancel": {
      const { cancelTask } = await import("./features/tasks/client.js");
      if (parsed.cancel === undefined) {
        io.stderr("cancel requires options\n");
        return EXIT.usage;
      }
      return cancelTask(resolveCommand(parsed.cancel), io);
    }
    case "recover": {
      const { recoverTask } = await import("./features/tasks/client.js");
      if (parsed.recover === undefined) {
        io.stderr("recover requires options\n");
        return EXIT.usage;
      }
      return recoverTask(resolveCommand(parsed.recover), io);
    }
    case "run": {
      const { runTask } = await import("./features/run/client.js");
      if (parsed.options === undefined) {
        io.stderr("run requires options\n");
        return EXIT.usage;
      }
      {
        const stopped = await offerFirstRun(resolveCommand(parsed.options).dataDirectory, io, options.onboard ?? {}, "run");
        if (stopped !== undefined) return stopped;
      }
      return runTask(resolveCommand(parsed.options), io, runtimeFactory);
    }
    case "chat": {
      if (parsed.chat === undefined) {
        io.stderr("chat requires options\n");
        return EXIT.usage;
      }
      // Refused before the TUI is loaded: a pipeline pays for none of it.
      if (process.stdout.isTTY !== true || process.stdin.isTTY !== true) {
        io.stderr("tavi chat needs a terminal; use `tavi run` in scripts and pipelines\n");
        return EXIT.usage;
      }
      // React picks its build when it is first imported: production, whatever
      // the environment says. The development reconciler retains memory for its
      // profiling marks (~148 MiB), which a long conversation accumulates, and a
      // `NODE_ENV` left over in a shell is not a choice to pay that.
      process.env["NODE_ENV"] = "production";
      // Loaded for this command alone: no other command pays for React, Ink and Yoga. They are the `terminal-ui`
      // pack's, and an install without it says how to add it before any setup is offered.
      const terminalUi = await loadTerminalUi();
      if (terminalUi === undefined) return refusalExit(io, keyedError("UNAVAILABLE", "error.plugin.terminalUiNotInstalled"));
      // A replay plays a recording and calls no model, so it is never offered setup.
      if (parsed.chat.replay === undefined) {
        const stopped = await offerFirstRun(resolveCommand(parsed.chat).dataDirectory, io, options.onboard ?? {}, "chat");
        if (stopped !== undefined) return stopped;
      }
      const { runChat } = terminalUi;
      return runChat(
        resolveCommand(parsed.chat),
        { stdout: process.stdout, stdin: process.stdin, stderr: io.stderr },
        { ok: EXIT.ok, usage: EXIT.usage, unavailable: EXIT.unavailable, detached: EXIT.detached },
      );
    }
    case "ui": {
      if (parsed.ui === undefined) {
        io.stderr("ui requires options\n");
        return EXIT.usage;
      }
      const { builtCanvasDirectory, runUi, runUiWindowless } = await import("./features/ui/client.js");
      if (parsed.ui.windowless === true) return await runUiWindowless(io);
      // The canvas is the `web-ui` pack's: an install without it says how to add it, owner or not.
      if (builtCanvasDirectory() === undefined) return refusalExit(io, keyedError("UNAVAILABLE", "error.plugin.webUiNotInstalled"));
      return runUi(
        resolveCommand(parsed.ui),
        { stdout: io.stdout, stderr: io.stderr, ...(process.stdin.isTTY === true ? { input: process.stdin } : {}) },
        { ok: EXIT.ok, unavailable: EXIT.unavailable },
      );
    }
    case "start": {
      const [{ startCommand }, { builtCanvasDirectory }] = await Promise.all([
        import("./features/start/client.js"),
        import("./canvas-directory.js"),
      ]);
      if (parsed.start === undefined) {
        io.stderr("start requires options\n");
        return EXIT.usage;
      }
      if (builtCanvasDirectory() === undefined) return refusalExit(io, keyedError("UNAVAILABLE", "error.plugin.webUiNotInstalled"));
      return await startCommand(resolveCommand(parsed.start), io);
    }
    case "stop": {
      const { stopCommand } = await import("./features/start/client.js");
      if (parsed.stop === undefined) {
        io.stderr("stop requires options\n");
        return EXIT.usage;
      }
      return await stopCommand(resolveCommand(parsed.stop), io);
    }
    case "uninstall": {
      const { uninstallCommand } = await import("./features/uninstall/client.js");
      if (parsed.uninstall === undefined) {
        io.stderr("uninstall requires options\n");
        return EXIT.usage;
      }
      return await uninstallCommand(resolveCommand(parsed.uninstall), io);
    }
    case "abort": {
      const { abortTask } = await import("./features/run/client.js");
      if (parsed.abort === undefined) {
        io.stderr("abort requires options\n");
        return EXIT.usage;
      }
      return abortTask(resolveCommand(parsed.abort), io);
    }
    default:
      io.stderr("Unsupported command\n");
      return EXIT.usage;
  }
}

/** Whether Node was started on this module itself (not on a module that imports it), by its real path on any platform. */
function startedHere(entrypoint: string | undefined): boolean {
  if (entrypoint === undefined) return false;
  try {
    return realpathSync(entrypoint) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

const invokedDirectly = startedHere(process.argv[1]);

if (invokedDirectly) {
  process.exitCode = await main(process.argv.slice(2));
}
