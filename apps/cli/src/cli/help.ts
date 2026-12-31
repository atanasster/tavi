import { APPROVALS_USAGE } from "../features/approvals/parse.js";
import { ARTIFACTS_USAGE } from "../features/artifacts/parse.js";
import { BINDINGS_USAGE } from "../features/bindings/parse.js";
import { BROWSER_USAGE } from "../features/browser/parse.js";
import { CONFIG_USAGE } from "../features/config/parse.js";
import { CREDENTIALS_USAGE } from "../features/credentials/parse.js";
import { INBOX_USAGE } from "../features/inbox/parse.js";
import { INSPECT_USAGE } from "../features/inspect/parse.js";
import { BACKUP_USAGE, EXPORT_USAGE, LOGS_USAGE, PRUNE_USAGE, RESET_USAGE, RESTORE_USAGE } from "../features/maintenance/parse.js";
import { MEMORY_USAGE } from "../features/memory/parse.js";
import { MODELS_USAGE } from "../features/models/parse.js";
import { PERMISSIONS_USAGE } from "../features/permissions/parse.js";
import { PLUGINS_USAGE } from "../features/plugins/parse.js";
import { PROJECTS_USAGE } from "../features/projects/parse.js";
import { REMINDERS_USAGE } from "../features/reminders/parse.js";
import { TODOS_USAGE } from "../features/todos/parse.js";
import { REPORTS_USAGE } from "../features/reports/parse.js";
import { ROUTER_USAGE } from "../features/router/parse.js";
import { ABORT_USAGE, RUN_USAGE } from "../features/run/parse.js";
import { SCHEDULES_USAGE } from "../features/schedules/parse.js";
import { SEARCH_USAGE } from "../features/search/parse.js";
import { SERVICE_USAGE } from "../features/service/parse.js";
import { CHATS_USAGE } from "../features/chats/parse.js";
import { DOOR_USAGE } from "../features/door/parse.js";
import { HUB_USAGE } from "../features/hub/parse.js";
import { PEOPLE_USAGE } from "../features/people/parse.js";
import { REMOTE_USAGE } from "../features/remote/parse.js";
import { START_USAGE, STOP_USAGE } from "../features/start/parse.js";
import { UNINSTALL_USAGE } from "../features/uninstall/parse.js";
import { SKILLS_USAGE } from "../features/skills/parse.js";
import { SYSTEM_PROMPT_USAGE } from "../features/system-prompt/parse.js";
import { CANCEL_USAGE, RECOVER_USAGE } from "../features/tasks/parse.js";
import { UI_USAGE } from "../features/ui/parse.js";
import { SERVE_USAGE } from "../server/parse.js";
import { CHAT_USAGE } from "../tui/parse.js";

/**
 * The command index: every family, one line each.
 *
 * Shared by `formatHelp()` (which appends each family's page — ~30 KB / 546
 * lines, right for `tavi help` on stdout) and by the errors that only need to
 * name the families, where a full manual under the message buries the mistake.
 */
export const COMMAND_INDEX = `tavi — local-first agent runtime

Terms (owner, principal, taint, …): docs/CONCEPTS.md#glossary
A [name] after a command is the pack it needs: install it with plugins install <name>

Usage:
  tavi start [options]          Start Tavi in the background, and open its page
  tavi stop [options]           Stop it
  tavi onboard [status]         Set up what is still open: a model first (about 2 minutes)
  tavi setup [<step>]           Go through every setup step, or one, keeping what is set
  tavi serve [options]          Start the owner: the background process other commands use
  tavi run [options] <prompt>   Run one task (here, or on the owner when it runs)
  tavi chat [options]           Chat in the terminal (needs the owner running) [terminal-ui]
  tavi ui [options]             Open the web canvas in a browser (needs the owner running) [web-ui]
  tavi tasks [task-id]          List runs, or show one task's full timeline
  tavi router <action>          Optional model routing: configure it, explain a task's route [router]
  tavi models <action>          Inspect and edit model configuration
  tavi memory <action>          Inspect and edit personal memory
  tavi skills <action>          Manage approved versioned skills
  tavi schedules <action>       Manage recurring unattended runs
  tavi reminders <action>       List, add, snooze, pause and cancel reminders
  tavi todos <action>           Your to-do list: list, add, tick off, remove, export
  tavi ideas <action>           What Tavi offers to do for you: list, try, dismiss, refresh, brief
  tavi heartbeat <action>       Turn the heartbeat on or off, tune it, check now, read its log
  tavi browser <action>         Browser sessions: history (30 days), live (watch), close [browser]
  tavi projects <action>        Manage the projects your reports collect data for
  tavi search <action>          Configure the web search providers web_search uses
  tavi plugins <action>         List, install, review, enable and configure plugins
  tavi mcp <action>             Add MCP servers (they are plugins: see tavi plugins) [mcp]
  tavi apps <action>            Every account and app, its health and its fix
  tavi permissions <action>     Tool rules, chat grants and the untrusted-content (taint) check
  tavi system-prompt <action>   Edit and preview the default system prompt
  tavi config <action>          Read and change workspace settings (timezone, summaries, browser thumbnails)
  tavi agents <action>          Manage named agent personas
  tavi service <action>         Generate a launchd/systemd unit that keeps serve alive
  tavi hub <action>             Let your household use Tavi from their own devices (on, off, status, url)
  tavi chats <action>           Name your chats, and say which may write to which
  tavi door <action>            Let your home's own boards and sensors reach Tavi (on, off, status, serve)
  tavi matter serve             The server for your home's lights and plugs, which Tavi starts by itself
  tavi people <action>          Invite people, and manage who signs in
  tavi remote connect <target>  Use the owner on another computer from this one, over SSH
  tavi sandbox <action>         Check the sandbox on this host, and set it up where it needs root once
  tavi device <action>          Set up and check a spoken device: its folder, models, microphone and speaker
  tavi home [<action>]          Your home's lights, plugs and switches: what is on, and switching them (list, on, off, set, undo, place, add)
  tavi sensor <action>          What the sensors learned (review), telling Tavi you are busy (report), home sensors (source)
  tavi camera <action>          The home's own cameras Tavi may look through when asked (add, list, remove)
  tavi display <action>         Screens on your network that show the device (pair, list, remove, set)
  tavi bindings <action>        Link a channel sender to a Tavi user (a principal)
  tavi channels <action>        Add, change, test and remove channel connections (each kind is a plugin pack)
  tavi artifacts <action>       Review tool output held back until you approve it
  tavi approvals <action>       Answer the approvals a task is suspended on
  tavi needs                    Everything waiting on you: questions, approvals, reviews
  tavi answer <task-id> <text>  Answer a task's open question
  tavi credentials <action>     Store, list and delete secrets the agent never sees
  tavi reports <action>         Inspect a brief; list the history and its trends
  tavi logs [--tail <n>]        Read the owner's log file
  tavi inspect [snapshot]       Watch what the owner does, as ids and numbers
  tavi prune [--older-than n]   Delete old, finished message-delivery records
  tavi inbox <action>           See and replay inbound messages that were held
  tavi backup --out <dir>       Snapshot a data directory (database, artifacts)
  tavi export --out <dir>       Write every application table to NDJSON
  tavi restore --from <dir>     Restore a snapshot into the data directory
  tavi reset --yes              Delete all data, as if tavi had just been installed
  tavi uninstall [options]      Remove Tavi from this computer, and keep your data
  tavi recover <task-id>        Free a task stuck on a process that died
  tavi cancel <task-id>         Cancel a task for good
  tavi abort <task-id>          Stop a task's running turn (it can be resumed)
  tavi doctor                   Check what is set up and what works
  tavi --version                Print the version`;

/** What `tavi` alone says: where to begin, and where the rest is. */
export const FIRST_LINES = `Tavi, an assistant that runs on your own computer

  tavi start    Start it in the background, and open its page
  tavi chat     Chat with it here in the terminal
  tavi doctor   Check what is set up and what works
  tavi help     Every command
  Docs          https://github.com/atanasster/tavi#readme
`;

/** The index alone — what a failed invocation needs, not the whole manual. */
export function formatCommandIndex(): string {
  return COMMAND_INDEX;
}

export function formatHelp(): string {
  return `${COMMAND_INDEX}

${START_USAGE}
${STOP_USAGE}
${SERVE_USAGE}
${MODELS_USAGE}
${ROUTER_USAGE}
${MEMORY_USAGE}
${SKILLS_USAGE}
${BINDINGS_USAGE}
${ARTIFACTS_USAGE}
${APPROVALS_USAGE}
${SCHEDULES_USAGE}
${REMINDERS_USAGE}
${TODOS_USAGE}
${BROWSER_USAGE}
${PROJECTS_USAGE}
${SEARCH_USAGE}
${PLUGINS_USAGE}
${PERMISSIONS_USAGE}
${SYSTEM_PROMPT_USAGE}
${CONFIG_USAGE}
${SERVICE_USAGE}
${HUB_USAGE}
${CHATS_USAGE}
${DOOR_USAGE}
${PEOPLE_USAGE}
${REMOTE_USAGE}
${CREDENTIALS_USAGE}
${REPORTS_USAGE}
${LOGS_USAGE}
${INSPECT_USAGE}
${PRUNE_USAGE}
${INBOX_USAGE}
${BACKUP_USAGE}
${EXPORT_USAGE}
${RESTORE_USAGE}
${RESET_USAGE}
${UNINSTALL_USAGE}
${CANCEL_USAGE}
${ABORT_USAGE}
${RECOVER_USAGE}
${RUN_USAGE}
${CHAT_USAGE}
${UI_USAGE}`;
}

/** `tavi --version`: the build id (the CLI package's version), and the commit of a source checkout. */
export function formatVersion(buildId: string, revision?: string): string {
  return revision === undefined ? `tavi ${buildId}` : `tavi ${buildId} (${revision})`;
}
