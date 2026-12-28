import { CHAT_PERMITS, ChatHandleSchema, DEFAULT_WORKSPACE_ID, type ChatsPayload } from "@tavi/contracts";

import { UsageError, choicesFlag, dataDirectoryFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";
import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";

const CHATS_ACTIONS = ["list", "name", "permit"] as const;

export const CHATS_USAGE = `tavi chats <action> [options]

Your chats, as they reach each other. A chat you give a short name can be sent
a message, or asked something, by another of yours. Your Home is always called
home. Nothing reaches a chat with no name. A device that answers or
measures something (tavi device list) has a chat of its own, reached by the
device's handle. What it answers there is said or shown at the device too, if
it can.

Actions:
  list                  The chats that can be reached, and which may write to
                        which without asking you
  name <chat> <name>    Give a chat a short name: small letters and digits, with
                        hyphens between, 24 at most. A chat is named by its task
                        id (tavi tasks) or by the name it has
  name <chat> --none    Take its name back: nothing reaches it any more
  permit <from> <to> --can send,wake,ask|none
                        Say what one of your chats may do with another without
                        asking you each time: leave it a message that it reads
                        at its next turn (send), have its message begin that
                        turn at once (wake), or ask it something (ask). One way
                        only: the other needs a permit of its own.
                        Either may be a device, by its handle. A device writes
                        only to what you let it: nobody is there to be asked

Options:
  --workspace <id>      The chats' workspace (default: ${DEFAULT_WORKSPACE_ID})
  --format <text|json>  Output format (default: text)
  --data-dir <path>     Data directory (${DATA_DIR_DEFAULT_HELP})
  -h, --help            Show this help
`;

export interface ChatsCommandOptions {
  /** What the owner is asked. */
  readonly asks: ChatsPayload;
  readonly format: "text" | "json";
  /** Raw `--data-dir`; `main.ts` applies the single resolution order. */
  readonly dataDirectory?: string;
}

export function parseChats(argv: readonly string[]): ParsedCommand {
  const [typed, ...rest] = argv;
  if (typed === "-h" || typed === "--help") return { command: "help", usage: CHATS_USAGE };
  const action = CHATS_ACTIONS.find((one) => one === typed);
  if (action === undefined) {
    const said = typed === undefined ? "chats needs an action" : `Unknown chats action ${JSON.stringify(typed)}`;
    throw new UsageError(`${said}; expected one of ${CHATS_ACTIONS.join(", ")}`, CHATS_USAGE);
  }
  const args = parseFlags(rest, {
    usage: CHATS_USAGE,
    valued: ["--workspace", "--format", "--data-dir", ...(action === "permit" ? ["--can"] : [])],
    switches: action === "name" ? ["--none"] : [],
    unknown: (name) => `chats ${action} does not accept ${name}`,
  });
  if (args === "help") return { command: "help", usage: CHATS_USAGE };
  const { flags, switches, positionals } = args;
  const workspaceId = flags.get("--workspace") ?? DEFAULT_WORKSPACE_ID;
  const parsed = (asks: ChatsPayload): ParsedCommand => ({
    command: "chats",
    chats: { asks, format: flags.get("--format") === "json" ? "json" : "text", ...dataDirectoryFlag(flags) },
  });
  const [first, second, ...more] = positionals;
  const wrong = (what: string): UsageError => new UsageError(`chats ${action} takes ${what}`, CHATS_USAGE);
  switch (action) {
    case "list":
      if (first !== undefined) throw wrong("nothing more");
      return parsed({ action, workspaceId });
    case "name": {
      if (first === undefined || more.length > 0 || (second === undefined) !== switches.has("--none"))
        throw wrong("a chat and its short name, or a chat and --none");
      const handle = second === undefined ? null : ChatHandleSchema.safeParse(second);
      if (handle !== null && !handle.success) throw new UsageError(handle.error.issues[0]?.message ?? "not a short name", CHATS_USAGE);
      return parsed({ action, workspaceId, chat: first, handle: handle === null ? null : handle.data });
    }
    case "permit": {
      const can = choicesFlag(flags, "--can", CHAT_PERMITS, CHATS_USAGE);
      if (first === undefined || second === undefined || more.length > 0 || can === undefined)
        throw wrong("the chat that writes, the chat it writes to, and --can");
      return parsed({ action, workspaceId, from: first, to: second, can: [...can] });
    }
  }
}
