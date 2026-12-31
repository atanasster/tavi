import {
  AFTER_UNIT_NAME,
  DEFAULT_SERVICE_LABEL,
  SERVICE_UNIT_KINDS,
  SYSTEMD_SCOPES,
  hasUnsafeUnitChar,
  type ServiceUnitKind,
  type SystemdScope,
} from "./unit.js";
import {
  DEFAULT_DEVICE_SIDECAR_LABEL,
  DEFAULT_DEVICE_SIDECAR_PATH,
  DEFAULT_DISPLAY_LABEL,
  DEFAULT_DISPLAY_RENDERER_PATH,
  MODEL_SERVER_DEFAULTS,
  MODEL_SERVERS,
  isServerArgWord,
  type ModelServer,
  unitPathProblem,
} from "./device-unit.js";
import { BESIDE, type BesideKind } from "./beside-unit.js";
import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";
import { UsageError, dataDirectoryFlag, parseFlags, integerFlag } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";

/**
 * `tavi service unit` — generate the unit that keeps
 * `serve` running, and therefore keeps the 07:00 brief happening.
 *
 * Printed, never installed: writing a launchd/systemd unit needs root, and
 * silently installing a background service is not something an operator asked
 * for by running a CLI. `--out` writes the file for them to place.
 */
const SERVICE_ACTIONS = ["unit"] as const;
type ServiceAction = (typeof SERVICE_ACTIONS)[number];

export const SERVICE_USAGE = `tavi service <action> [options]

Generate the launchd/systemd unit that runs \`tavi serve\` — and with it the
scheduler — so a reboot does not silently end the morning brief. Nothing is
installed: the unit is printed for you to review and place.

Actions:
  unit                       Render the service unit

Options:
  --kind <launchd|systemd|task>
                             Which format to render (default: launchd on macOS,
                             task on Windows, systemd on Linux). task is a
                             Windows logon task (Task Scheduler XML)
  --label <id>               launchd label / systemd unit name / Windows task name
                             (default: dev.tavi.serve)
  --node <path>              Path to the node binary (default: the running one)
  --executable <path>        Path to tavi's executable entry point
  --log-dir <path>           Directory for the service's stdout/stderr (created if
                             missing)
  --serve-arg <arg>          Append this argument to the unit's \`serve\` invocation
                             (repeatable, order preserved). Pass the flags that make
                             delivery work — without them the unit starts serve
                             with no connector and no destination allowlist, so it
                             fires and never delivers
  --out <path>               Write the unit here instead of printing it
  --low-memory               Emit low-memory runtime env (NODE_OPTIONS,
                             UV_THREADPOOL_SIZE), --low-memory serve arg, and
                             systemd memory limits (MemoryHigh=320M, MemoryMax=512M)
  --data-dir <path>          Data directory (${DATA_DIR_DEFAULT_HELP})

The web UI (beside the owner's unit, as the same account):
  --ui                       Render the unit that keeps \`tavi ui --service\` running
                             instead, so the web UI answers after a reboot. --kind,
                             --label (default: dev.tavi.ui), --node, --executable,
                             --log-dir, --out, --data-dir, --low-memory, --user,
                             --group, --scope, --allow-root and the memory limits
                             apply; --owner-label names the owner's unit
  --port <n>                 Its port on this computer, 1024-65535 (default: the
                             hub's, 8790 unless \`tavi hub on --port\` chose another)

The door for the home's boards (beside the owner's unit, as the same account):
  --door                     Render the unit that keeps \`tavi door serve\` running
                             instead. It takes the flags --ui takes, but for
                             --port: \`tavi door on\` chooses that. --label
                             defaults to dev.tavi.door

The server for the home's lights and plugs (beside the owner's unit, as the same
account; systemd and launchd):
  --matter                   Render the unit that keeps \`tavi matter serve\` running
                             instead. It takes the flags --ui takes, but for
                             --port. --label defaults to dev.tavi.matter
  --offline                  It asks nothing of the internet; \`tavi matter --help\`
                             says what that costs

systemd only (a non-root, hardened unit):
  --user <name>              The account serve runs as (default: $SUDO_USER, else a
                             \`tavi\` system user the unit says how to create)
  --group <name>             Its group
  --scope <system|user>      A system unit (default), or a \`systemctl --user\` unit
  --allow-root               Render a root unit anyway (refused otherwise)
  --memory-high <size>       MemoryHigh= (a soft limit systemd throttles at): a
                             size such as 384M or 1G, or infinity. Default under
                             --low-memory: 320M; sandboxes count towards it
  --memory-max <size>        MemoryMax= (the hard limit; past it the owner is
                             killed and restarted). Default under --low-memory: 512M
  --credential <name=path>   A LoadCredential= line (repeatable)
  --credential-encrypted <name=path>
                             A LoadCredentialEncrypted= line, for a file
                             \`systemd-creds encrypt\` wrote (repeatable): the
                             credential key's home is tavi-credential-key
  --device-dir <path>        A spoken device's owner: make this folder before each
                             start for its device endpoint (0750, given
                             --device-group), put the owner in that group, and
                             start serve with --profile device
  --device-group <name>      The sidecar's group (default: tavi-device)
  --after-unit <unit>        Start after this unit and want it (After=, Wants=),
                             such as your model server's llama-server.service
                             (repeatable, systemd)
  -h, --help                 Show this help

A spoken device's sidecar (systemd, system scope):
  --device                   Render the sidecar's unit (tavi-device) instead:
                             its own account with the sound and video devices
                             only, no network, its models in /var/lib/tavi-device
  --sidecar <path>           The sidecar binary (default: /usr/local/bin/tavi-device)
                             With --device, --label defaults to dev.tavi.device,
                             --user to tavi-device and --device-dir to
                             /run/tavi-device; --owner-label names the owner's
                             unit (default: dev.tavi.serve)
  --owner-label <id>         The owner's unit the sidecar starts after
  --gpio                     Also give the sidecar the GPIO chip (a button, an
                             LED): the unit allows /dev/gpiochip* and prints the
                             udev rule that makes them its group's
  --usb-array <vendor:product>
                             Also give it a microphone array's USB control
                             interface, by its USB ids (lsusb shows them), with
                             the udev rule that makes that device its group's

A spoken device's screen (systemd, system scope):
  --display                  Render the screen's unit (tavi-display) instead:
                             its own account in the device folder's group, the
                             panel and the touch screen only (no sound, no
                             camera, no network), with the udev rules that make
                             them its group's
  --renderer <path>          The renderer binary (default: /usr/local/bin/tavi-display)
                             With --display, --label defaults to dev.tavi.display,
                             --user to tavi-display, --device-dir to
                             /run/tavi-device and --device-group to tavi-device;
                             --owner-label names the owner's unit

The board's model server (systemd, system scope):
  --model-server <llama|ollama>
                             Render the model server's unit instead: its own
                             account (tavi-model), on 127.0.0.1 at the port
                             the llamacpp or ollama setup preset reads (9931,
                             11434), restarted whenever it stops, and started
                             before the owner (--owner-label); render the
                             owner's unit with --after-unit <label>.service
  --server <path>            The server binary (default:
                             /usr/local/bin/llama-server or
                             /usr/local/bin/ollama)
  --model-file <path>        llama-server's model, the .gguf (llama needs it)
  --server-arg <arg>         One more of the server's own arguments, one word
                             each (repeatable): --server-arg=-c
                             --server-arg=16384
                             With --model-server, --label defaults to
                             dev.tavi.llama or dev.tavi.ollama

Every --fs-root among the --serve-arg flags becomes a ReadWritePaths= entry.

Examples:
  tavi service unit \\
    --serve-arg=--api-key-file --serve-arg=/etc/tavi/model.key \\
    --serve-arg=--messaging-allow-destination --serve-arg=8346819670 \\
    --log-dir ~/Library/Logs/tavi \\
    --out ~/Library/LaunchAgents/dev.tavi.serve.plist
`;

export interface ServiceCommandOptions {
  readonly action: ServiceAction;
  readonly kind: ServiceUnitKind;
  readonly label: string;
  readonly nodePath: string;
  readonly executablePath: string;
  readonly logDirectory?: string;
  /** Extra `serve` flags, in the order given; see `SERVICE_USAGE`. */
  readonly serveArgs?: readonly string[];
  readonly out?: string;
  readonly dataDirectory?: string;
  readonly user?: string;
  readonly group?: string;
  readonly scope?: SystemdScope;
  readonly allowRoot?: boolean;
  readonly lowMemory?: boolean;
  /** systemd only: `MemoryHigh=` (default `320M` under `--low-memory`). */
  readonly memoryHigh?: string;
  /** systemd only: `MemoryMax=` (default `512M` under `--low-memory`). */
  readonly memoryMax?: string;
  readonly credentials?: readonly { readonly name: string; readonly path: string; readonly encrypted?: boolean }[];
  /** A spoken device's owner: the device folder and the sidecar's group. */
  readonly deviceDirectory?: string;
  readonly deviceGroup?: string;
  /** systemd only: units the owner starts after and wants (`--after-unit`). */
  readonly afterUnits?: readonly string[];
  /** `--device`: render the sidecar's unit, from `sidecarPath`, started after `ownerLabel`, with the hardware it opted into. */
  readonly device?: {
    readonly sidecarPath: string;
    readonly ownerLabel: string;
    readonly gpio?: boolean;
    readonly usbArray?: { readonly vendor: string; readonly product: string };
  };
  /** `--display`: render the screen's unit, from `rendererPath`, started after `ownerLabel`. */
  readonly display?: { readonly rendererPath: string; readonly ownerLabel: string };
  /** `--ui`, `--door` or `--matter`: render the unit of what runs beside the owner, started after `ownerLabel`. */
  readonly beside?: { readonly which: BesideKind; readonly ownerLabel: string; readonly port?: number; readonly isOffline?: true };
  /** `--model-server`: render the model server's unit, started before `ownerLabel`. */
  readonly modelServer?: {
    readonly server: ModelServer;
    readonly serverPath: string;
    readonly ownerLabel: string;
    readonly modelFile?: string;
    readonly serverArgs?: readonly string[];
  };
}

/** A systemd memory size: bytes with an optional K/M/G/T suffix, or `infinity`. Percentages are left out on purpose. */
const SYSTEMD_MEMORY_SIZE = /^(?:[1-9]\d{0,12}[KMGT]?|infinity)$/;

export function parseService(argv: readonly string[]): ParsedCommand {
  const [action, ...rest] = argv;
  // `--help` is a request for this page; a missing action is not success
  if (action === "-h" || action === "--help") return { command: "help", usage: SERVICE_USAGE };
  if (action === undefined) {
    throw new UsageError(`service needs an action; expected one of ${SERVICE_ACTIONS.join(", ")}`, SERVICE_USAGE);
  }
  if (!(SERVICE_ACTIONS as readonly string[]).includes(action)) {
    throw new UsageError(`Unknown service action ${JSON.stringify(action)}; expected ${SERVICE_ACTIONS.join(", ")}`, SERVICE_USAGE);
  }
  const args = parseFlags(rest, {
    usage: SERVICE_USAGE,
    valued: [
      "--kind",
      "--label",
      "--node",
      "--executable",
      "--log-dir",
      "--out",
      "--data-dir",
      "--serve-arg",
      "--user",
      "--group",
      "--scope",
      "--credential",
      "--credential-encrypted",
      "--memory-high",
      "--memory-max",
      "--device-dir",
      "--device-group",
      "--after-unit",
      "--sidecar",
      "--owner-label",
      "--usb-array",
      "--renderer",
      "--model-server",
      "--server",
      "--model-file",
      "--server-arg",
      "--port",
    ],
    switches: ["--allow-root", "--low-memory", "--device", "--display", "--gpio", "--ui", "--door", "--matter", "--offline"],
    lists: ["--serve-arg", "--credential", "--credential-encrypted", "--after-unit", "--server-arg"],
    // The operator's own command line, repeatable with order preserved: every
    // argument an operator needs here *is* flag-shaped, so the value is taken
    // verbatim from the next token, past the guard that is sound for
    // `--data-dir` followed by `--model`.
    verbatim: ["--serve-arg", "--server-arg"],
    unknown: (name) => `service ${action} does not accept ${name}`,
    positional: () => `service ${action} takes no positional arguments`,
  });
  if (args === "help") return { command: "help", usage: SERVICE_USAGE };
  const { flags } = args;
  const allowRoot = args.switches.has("--allow-root");
  const lowMemory = args.switches.has("--low-memory");
  const serveArgs = args.lists.get("--serve-arg") ?? [];
  for (const raw of serveArgs)
    if (hasUnsafeUnitChar(raw)) throw new UsageError("--serve-arg must be non-empty and contain no control characters", SERVICE_USAGE);
  const credentialsOf = (flag: "--credential" | "--credential-encrypted") =>
    (args.lists.get(flag) ?? []).map((raw) => {
      const match = /^([A-Za-z0-9_.-]{1,64})=(\/\S+)$/.exec(raw);
      if (match === null) throw new UsageError(`${flag} takes <name>=<absolute path>, with no spaces`, SERVICE_USAGE);
      return { name: match[1] as string, path: match[2] as string, ...(flag === "--credential-encrypted" ? { encrypted: true } : {}) };
    });
  const credentials = [...credentialsOf("--credential"), ...credentialsOf("--credential-encrypted")];
  const scopeFlag = flags.get("--scope");
  if (scopeFlag !== undefined && !(SYSTEMD_SCOPES as readonly string[]).includes(scopeFlag)) {
    throw new UsageError(`--scope must be one of ${SYSTEMD_SCOPES.join(", ")}`, SERVICE_USAGE);
  }
  for (const name of ["--user", "--group"]) {
    const value = flags.get(name);
    if (value !== undefined && !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,31}$/.test(value))
      throw new UsageError(`${name} must be an account name ([A-Za-z0-9_.-], at most 32)`, SERVICE_USAGE);
  }
  const kindFlag = flags.get("--kind");
  if (kindFlag !== undefined && !(SERVICE_UNIT_KINDS as readonly string[]).includes(kindFlag)) {
    throw new UsageError(`--kind must be one of ${SERVICE_UNIT_KINDS.join(", ")}`, SERVICE_USAGE);
  }
  // Defaulting to this host's own init system is a convenience, not a guess: the
  // unit is printed for review either way, and `--kind` always wins. A spoken
  // device's units are systemd's wherever they are rendered: the board runs Linux.
  const deviceUnits =
    args.switches.has("--device") ||
    args.switches.has("--display") ||
    flags.has("--model-server") ||
    flags.has("--device-dir") ||
    flags.has("--device-group");
  const kind = (kindFlag ??
    (deviceUnits
      ? "systemd"
      : process.platform === "darwin"
        ? "launchd"
        : process.platform === "win32"
          ? "task"
          : "systemd")) as ServiceUnitKind;
  const label = flags.get("--label") ?? DEFAULT_SERVICE_LABEL;
  // The label becomes a filename, an XML comment and INI directives, so it is
  // restricted to characters that are inert in all three — a newline in it
  // injects real `[Unit]` directives into the generated unit. It is
  // self-inflicted rather than a privilege boundary, but unvalidated text is
  // still a security surface.
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(label)) {
    throw new UsageError(`--label must match [A-Za-z0-9._-]{1,64}, received ${JSON.stringify(label)}`, SERVICE_USAGE);
  }
  const memoryHigh = flags.get("--memory-high");
  const memoryMax = flags.get("--memory-max");
  for (const [name, value] of [
    ["--memory-high", memoryHigh],
    ["--memory-max", memoryMax],
  ] as const) {
    if (value === undefined) continue;
    if (kind !== "systemd") throw new UsageError(`${name} applies to a systemd unit (--kind systemd)`, SERVICE_USAGE);
    if (!SYSTEMD_MEMORY_SIZE.test(value))
      throw new UsageError(`${name} must be a size such as 384M or 1G, or infinity; received ${JSON.stringify(value)}`, SERVICE_USAGE);
  }
  const device = args.switches.has("--device");
  const display = args.switches.has("--display");
  const modelServerFlag = flags.get("--model-server");
  if (modelServerFlag !== undefined && !(MODEL_SERVERS as readonly string[]).includes(modelServerFlag))
    throw new UsageError(`--model-server must be one of ${MODEL_SERVERS.join(", ")}`, SERVICE_USAGE);
  const modelServer = modelServerFlag as ModelServer | undefined;
  const ui = args.switches.has("--ui");
  const door = args.switches.has("--door");
  const matter = args.switches.has("--matter");
  if (matter && kind === "task")
    throw new UsageError("the Matter server runs on macOS and Linux only, and has no Windows task", SERVICE_USAGE);
  if ([device, display, modelServer !== undefined, ui, door, matter].filter(Boolean).length > 1)
    throw new UsageError("--device, --display, --model-server, --ui, --door and --matter render different units: give one", SERVICE_USAGE);
  const isOffline = args.switches.has("--offline");
  if (isOffline && !matter) throw new UsageError("--offline is for the Matter server's unit (--matter)", SERVICE_USAGE);
  const beside: BesideKind | undefined = ui ? "ui" : door ? "door" : matter ? "matter" : undefined;
  const portFlag = flags.get("--port");
  if (portFlag !== undefined && !ui) throw new UsageError("--port is for the web UI's unit (--ui)", SERVICE_USAGE);
  // Below 1024 an ordinary account may not listen, and the unit would only restart in a loop.
  const port =
    portFlag === undefined
      ? undefined
      : integerFlag(portFlag, { min: 1024, max: 65_535 }, "--port must be a port number from 1024 to 65535", SERVICE_USAGE);
  const serverPath = flags.get("--server");
  const modelFile = flags.get("--model-file");
  const serverArgs = args.lists.get("--server-arg") ?? [];
  if (modelServer === undefined && (serverPath !== undefined || modelFile !== undefined || serverArgs.length > 0))
    throw new UsageError("--server, --model-file and --server-arg are for the model server's unit (--model-server)", SERVICE_USAGE);
  if (modelServer === "llama" && modelFile === undefined)
    throw new UsageError("--model-server llama needs its model: --model-file <path to the .gguf>", SERVICE_USAGE);
  if (modelServer === "ollama" && modelFile !== undefined)
    throw new UsageError("--model-file is llama-server's: Ollama pulls its models (ollama pull)", SERVICE_USAGE);
  for (const raw of serverArgs)
    if (!isServerArgWord(raw)) throw new UsageError("--server-arg must be one word with no quotes, %, $ or backslash", SERVICE_USAGE);
  for (const [name, value] of [
    ["--server", serverPath],
    ["--model-file", modelFile],
  ] as const)
    if (value !== undefined && unitPathProblem(value) !== undefined)
      throw new UsageError(`${name} must be an absolute path with no whitespace, quotes, %, $ or backslash`, SERVICE_USAGE);
  if (modelServer !== undefined && (flags.get("--user") === "root" || flags.get("--user") === "0"))
    throw new UsageError("the model server never runs as root: give it an account of its own (--user)", SERVICE_USAGE);
  const renderer = flags.get("--renderer");
  if (renderer !== undefined && !display) throw new UsageError("--renderer is for the screen's unit (--display)", SERVICE_USAGE);
  const deviceDirectory = flags.get("--device-dir");
  const deviceGroup = flags.get("--device-group");
  const sidecar = flags.get("--sidecar");
  const ownerLabel = flags.get("--owner-label");
  if (deviceGroup !== undefined && !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,31}$/.test(deviceGroup))
    throw new UsageError("--device-group must be a group name ([A-Za-z0-9_.-], at most 32)", SERVICE_USAGE);
  const afterUnits = args.lists.get("--after-unit") ?? [];
  for (const unit of afterUnits)
    if (!AFTER_UNIT_NAME.test(unit))
      throw new UsageError(
        `--after-unit must be a unit name, such as llama-server.service; received ${JSON.stringify(unit)}`,
        SERVICE_USAGE,
      );
  if (afterUnits.length > 0 && kind !== "systemd")
    throw new UsageError("--after-unit applies to a systemd unit (--kind systemd)", SERVICE_USAGE);
  if (ownerLabel !== undefined && !/^[A-Za-z0-9._-]{1,64}$/.test(ownerLabel))
    throw new UsageError("--owner-label must match [A-Za-z0-9._-]{1,64}", SERVICE_USAGE);
  for (const [name, value] of [
    ["--device-dir", deviceDirectory],
    ["--sidecar", sidecar],
    ["--renderer", renderer],
  ] as const)
    if (value !== undefined && (!value.startsWith("/") || hasUnsafeUnitChar(value) || /\s/.test(value)))
      throw new UsageError(`${name} must be an absolute path with no whitespace`, SERVICE_USAGE);
  if ((device || display || modelServer !== undefined || deviceDirectory !== undefined || deviceGroup !== undefined) && kind !== "systemd")
    throw new UsageError("a spoken device's units are systemd units (--kind systemd)", SERVICE_USAGE);
  const gpio = args.switches.has("--gpio");
  const usbArrayFlag = flags.get("--usb-array");
  if (!device && (sidecar !== undefined || gpio || usbArrayFlag !== undefined))
    throw new UsageError("--sidecar, --gpio and --usb-array are for the sidecar's unit (--device)", SERVICE_USAGE);
  if (!device && !display && modelServer === undefined && beside === undefined && ownerLabel !== undefined)
    throw new UsageError(
      "--owner-label is for the sidecar's unit (--device), the screen's (--display), the model server's (--model-server), the web UI's (--ui), the door's (--door) or the Matter server's (--matter)",
      SERVICE_USAGE,
    );
  if (modelServer !== undefined) {
    const unitOnly = [
      ["--device-dir", deviceDirectory !== undefined],
      ["--device-group", deviceGroup !== undefined],
      ["--group", flags.has("--group")],
    ].find(([, given]) => given === true);
    if (unitOnly !== undefined) throw new UsageError(`${String(unitOnly[0])} is not for the model server's unit`, SERVICE_USAGE);
  }
  if (beside !== undefined) {
    const ownerOnly = [
      ["--serve-arg", serveArgs.length > 0],
      ["--credential", credentials.length > 0],
      ["--after-unit", afterUnits.length > 0],
      ["--device-dir", deviceDirectory !== undefined],
      ["--device-group", deviceGroup !== undefined],
    ].find(([, given]) => given === true);
    if (ownerOnly !== undefined)
      throw new UsageError(
        `${String(ownerOnly[0])} is for the owner's unit, not the ${BESIDE[beside].name}'s (${BESIDE[beside].flag})`,
        SERVICE_USAGE,
      );
  }
  const usbIds = usbArrayFlag === undefined ? undefined : /^([0-9a-fA-F]{4}):([0-9a-fA-F]{4})$/.exec(usbArrayFlag);
  if (usbIds === null)
    throw new UsageError(
      `--usb-array takes <vendor>:<product> as lsusb shows them, four hex digits each; received ${JSON.stringify(usbArrayFlag)}`,
      SERVICE_USAGE,
    );
  const usbArray =
    usbIds === undefined ? undefined : { vendor: (usbIds[1] as string).toLowerCase(), product: (usbIds[2] as string).toLowerCase() };
  if (device || display || modelServer !== undefined) {
    const ownerOnly = [
      ["--serve-arg", serveArgs.length > 0],
      ["--log-dir", flags.has("--log-dir")],
      ["--low-memory", lowMemory],
      ["--allow-root", allowRoot],
      ["--scope", scopeFlag !== undefined],
      ["--credential", credentials.length > 0],
      ["--memory-high", memoryHigh !== undefined],
      ["--memory-max", memoryMax !== undefined],
      ["--node", flags.has("--node")],
      ["--executable", flags.has("--executable")],
      ["--after-unit", afterUnits.length > 0],
    ].find(([, given]) => given === true);
    if (ownerOnly !== undefined)
      throw new UsageError(
        `${String(ownerOnly[0])} is for the owner's unit, not the ${device ? "sidecar's (--device)" : display ? "screen's (--display)" : "model server's (--model-server)"}`,
        SERVICE_USAGE,
      );
  }
  const logDirectory = flags.get("--log-dir");
  const out = flags.get("--out");
  const nodePath = flags.get("--node") ?? process.execPath;
  const executablePath = flags.get("--executable");
  // These four are interpolated into a generated unit file, so a control
  // character (a newline above all) must be a usage error here rather than a
  // valid-looking unit with an injected directive. The renderer checks too, for
  // callers that do not come through this parser.
  for (const [name, value] of [
    ["--data-dir", dataDirectoryFlag(flags)?.dataDirectory],
    ["--log-dir", logDirectory],
    ["--node", nodePath],
    ["--executable", executablePath],
  ] as const) {
    if (value !== undefined && hasUnsafeUnitChar(value)) {
      throw new UsageError(`${name} must not contain control characters`, SERVICE_USAGE);
    }
  }

  // Each other unit has a label of its own unless one is given.
  let unitLabel = label;
  if (flags.get("--label") === undefined && beside !== undefined) unitLabel = BESIDE[beside].label;
  if (flags.get("--label") === undefined && device) unitLabel = DEFAULT_DEVICE_SIDECAR_LABEL;
  if (flags.get("--label") === undefined && display) unitLabel = DEFAULT_DISPLAY_LABEL;
  if (flags.get("--label") === undefined && modelServer !== undefined) unitLabel = MODEL_SERVER_DEFAULTS[modelServer].label;

  return {
    command: "service",
    service: {
      action: "unit",
      kind,
      label: unitLabel,
      nodePath,
      // Resolved in `serviceCommand`, where the CLI's own location is known.
      executablePath: executablePath ?? "",
      ...(logDirectory === undefined ? {} : { logDirectory }),
      ...(serveArgs.length === 0 ? {} : { serveArgs }),
      ...(out === undefined ? {} : { out }),
      ...dataDirectoryFlag(flags),
      ...(flags.get("--user") === undefined ? {} : { user: flags.get("--user") as string }),
      ...(flags.get("--group") === undefined ? {} : { group: flags.get("--group") as string }),
      ...(scopeFlag === undefined ? {} : { scope: scopeFlag as SystemdScope }),
      ...(allowRoot ? { allowRoot } : {}),
      ...(lowMemory ? { lowMemory } : {}),
      ...(memoryHigh === undefined ? {} : { memoryHigh }),
      ...(memoryMax === undefined ? {} : { memoryMax }),
      ...(credentials.length === 0 ? {} : { credentials }),
      ...(deviceDirectory === undefined ? {} : { deviceDirectory }),
      ...(deviceGroup === undefined ? {} : { deviceGroup }),
      ...(afterUnits.length === 0 ? {} : { afterUnits }),
      ...(device
        ? {
            device: {
              sidecarPath: sidecar ?? DEFAULT_DEVICE_SIDECAR_PATH,
              ownerLabel: ownerLabel ?? DEFAULT_SERVICE_LABEL,
              ...(gpio ? { gpio } : {}),
              ...(usbArray === undefined ? {} : { usbArray }),
            },
          }
        : {}),
      ...(display
        ? { display: { rendererPath: renderer ?? DEFAULT_DISPLAY_RENDERER_PATH, ownerLabel: ownerLabel ?? DEFAULT_SERVICE_LABEL } }
        : {}),
      ...(beside !== undefined
        ? {
            beside: {
              ...{ which: beside, ownerLabel: ownerLabel ?? DEFAULT_SERVICE_LABEL },
              ...(port === undefined ? {} : { port }),
              ...(isOffline ? { isOffline } : {}),
            },
          }
        : {}),
      ...(modelServer === undefined
        ? {}
        : {
            modelServer: {
              server: modelServer,
              serverPath: serverPath ?? MODEL_SERVER_DEFAULTS[modelServer].serverPath,
              ownerLabel: ownerLabel ?? DEFAULT_SERVICE_LABEL,
              ...(modelFile === undefined ? {} : { modelFile }),
              ...(serverArgs.length === 0 ? {} : { serverArgs }),
            },
          }),
    },
  };
}
