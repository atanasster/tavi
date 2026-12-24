import { OPERATOR_NAME_MAX, PERSON_ROLES, PersonNameSchema, type PersonRole } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { UsageError, dataDirectoryFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";
import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";

export const PEOPLE_USAGE = `tavi people <action> [options]

The people who sign in to this Tavi (tavi hub).

Actions:
  list                  Everyone, the devices each is signed in on, and the
                        invites not answered yet
  invite <name>         A link that makes an account, once, for 7 days; whoever
                        opens it chooses their own password
  cancel-invite <name>  Withdraw an invite not answered yet
  role <name> <admin|member>
                        Give someone another role; it signs them out on every
                        device
  reset-link <name>     A link to choose a new password with, once, for an hour
  remove <name>         Take someone out: it signs them out on every device, and
                        no channel knows them any more. Their chats and memory
                        are erased after 30 days
  export <name> --out <dir>
                        Copy one person's chats, memory and files into a folder,
                        for them; somebody removed too, until they are erased
  password <name>       Give someone a new password, your own included, when
                        it was forgotten; it signs them out on every device

Options:
  --role <admin|member> invite: their role (default: member)
  --out <dir>           export: a new or empty folder for the copy
  --force               export: replace an earlier copy in the folder
  --yes                 remove: do not ask first
  --password-stdin      password: read it from standard input, one line
  --format <text|json>  Output format (default: text)
  --data-dir <path>     Data directory (${DATA_DIR_DEFAULT_HELP})
  -h, --help            Show this help
`;

const PEOPLE_ACTIONS = ["list", "invite", "cancel-invite", "role", "reset-link", "remove", "export", "password"] as const;
type PeopleCommandAction = (typeof PEOPLE_ACTIONS)[number];

export interface PeopleCommandOptions {
  readonly action: PeopleCommandAction;
  /** Whom it is about; empty for `list`. */
  readonly name: string;
  /** `invite` and `role`. */
  readonly role?: PersonRole;
  /** `export`: the folder to write to, and whether what an earlier one left there may go. */
  readonly out?: string;
  readonly force?: boolean;
  readonly yes?: boolean;
  readonly passwordStdin?: boolean;
  readonly format: "text" | "json";
  /** Raw `--data-dir`; `main.ts` applies the single resolution order. */
  readonly dataDirectory?: string;
}

const OWN_FLAGS: { readonly [A in PeopleCommandAction]?: { readonly valued?: readonly string[]; readonly switches?: readonly string[] } } =
  {
    invite: { valued: ["--role"] },
    remove: { switches: ["--yes"] },
    export: { valued: ["--out"], switches: ["--force"] },
    password: { switches: ["--password-stdin"] },
  };

const isOneOf = <T extends string>(values: readonly T[], value: string | undefined): value is T =>
  (values as readonly (string | undefined)[]).includes(value);

export function parsePeople(argv: readonly string[]): ParsedCommand {
  const [action, ...rest] = argv;
  if (action === "-h" || action === "--help") return { command: "help", usage: PEOPLE_USAGE };
  if (!isOneOf(PEOPLE_ACTIONS, action)) {
    const said = action === undefined ? "people needs an action" : `Unknown people action ${JSON.stringify(action)}`;
    throw new UsageError(`${said}; expected ${PEOPLE_ACTIONS.join(", ")}`, PEOPLE_USAGE);
  }
  const own = OWN_FLAGS[action];
  const args = parseFlags(rest, {
    usage: PEOPLE_USAGE,
    valued: ["--format", "--data-dir", ...(own?.valued ?? [])],
    switches: own?.switches ?? [],
    unknown: (flag) => `people ${action} does not accept ${flag}`,
  });
  if (args === "help") return { command: "help", usage: PEOPLE_USAGE };
  const words = [...args.positionals];
  const role = action === "role" ? words.splice(1, 1)[0] : (args.flags.get("--role") ?? (action === "invite" ? "member" : undefined));
  if ((action === "role" || role !== undefined) && !isOneOf(PERSON_ROLES, role))
    throw new UsageError(`people ${action} needs a role: ${PERSON_ROLES.join(" or ")}`, PEOPLE_USAGE);
  const [name = "", ...more] = words;
  if (action === "list" ? words.length > 0 : name === "" || more.length > 0)
    throw new UsageError(
      action === "list" ? "people list takes no name" : `people ${action} needs one name; quote a name with spaces`,
      PEOPLE_USAGE,
    );
  if (action !== "list" && !PersonNameSchema.safeParse(name).success)
    throw new UsageError(`a name has up to ${String(OPERATOR_NAME_MAX)} characters, on one line`, PEOPLE_USAGE);
  const out = args.flags.get("--out");
  if (action === "export" && out === undefined) throw new UsageError("people export needs --out <dir>", PEOPLE_USAGE);
  return {
    command: "people",
    people: {
      action,
      name,
      ...definedOnly({ role: isOneOf(PERSON_ROLES, role) ? role : undefined }),
      ...definedOnly({ out }),
      ...(args.switches.has("--force") ? { force: true } : {}),
      ...(args.switches.has("--yes") ? { yes: true } : {}),
      ...(args.switches.has("--password-stdin") ? { passwordStdin: true } : {}),
      format: args.flags.get("--format") === "json" ? "json" : "text",
      ...dataDirectoryFlag(args.flags),
    },
  };
}
