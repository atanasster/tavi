import { EXIT, reportCommandFailure } from "../../cli/exit.js";
import { TaviError } from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import {
  DEFAULT_DEVICE_ACCOUNT,
  DEFAULT_DEVICE_DIRECTORY,
  DEFAULT_DISPLAY_ACCOUNT,
  renderDeviceSidecarUnit,
  renderDisplayUnit,
  renderModelServerUnit,
  DEFAULT_MODEL_ACCOUNT,
  MODEL_SERVER_DEFAULTS,
} from "./device-unit.js";
import {
  foreignHomeWarnings,
  renderServiceUnit,
  runsAsDevice,
  SERVICE_LOG_FILES,
  installStepsOf,
  serviceUnitFilename,
  NO_TASK_LOGS,
  type SystemdServiceOptions,
} from "./unit.js";
import { BESIDE, noTaskLogs, renderBesideUnit } from "./beside-unit.js";
import { chmodSync, closeSync, fchmodSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { hostname, userInfo } from "node:os";
import { join, resolve } from "node:path";
import type { ServiceCommandOptions } from "./parse.js";
import type { CliIo } from "../../cli/io.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import { credentialKeyItemOf } from "../credentials/store.js";
import { openNoFollowSync, WSL1_UNSUPPORTED, wslVersion, type WslVersion } from "@tavi/node-kit";
import { wslKeepRunningHint } from "../sandbox/wsl-keep-running.js";
import { assertLocalFilesystem } from "@tavi/runtime";

/**
 * Say so when the unit has no way to deliver the brief.
 *
 * A unit whose `serve` invocation names no destination starts, fires the
 * schedule, collects, renders — and then cannot send anything, silently, because
 * `messagingAllowedDestinations` defaults to empty. (Channels themselves are the
 * ones saved in Settings → Channels; this command does not open the database to
 * look.) Printing the unit without a word about it is
 * how an operator ends up with a service that looks armed and never delivers.
 */
function noteUndeliverableUnit(serveArgs: readonly string[], io: CliIo): void {
  const hasDestination = hasFlag(serveArgs, "--messaging-allow-destination");
  // Not needed for connector traffic, but every `http.request` is denied without
  // it, so a collector pipeline that uses HTTP tools collects nothing.
  const hasHttpEgress = hasFlag(serveArgs, "--http-allow-host");
  // The model credential has no durable fallback and the unit sets no environment,
  // so a deployment whose interactive `serve` works because TAVI_API_KEY_FILE is
  // exported in the shell produces a unit that cannot reach a model at all.
  const hasModelKey = hasFlag(serveArgs, "--api-key-file");
  const missing = [
    hasDestination ? undefined : "`messaging.send_to` destinations (--messaging-allow-destination)",
    hasHttpEgress ? undefined : "any allowed HTTP host (--http-allow-host)",
    hasModelKey ? undefined : "an explicit model credential (--api-key-file)",
  ].filter((entry): entry is string => entry !== undefined);
  if (missing.length === 0) return;
  io.stderr(
    `\nwarning: this unit starts serve without ${missing.join(", ")}. ` +
      "A scheduled run will fire and render, then fail to deliver or collect nothing, and the failure alert cannot be sent either. " +
      "Pass them with --serve-arg (see `tavi service unit --help`). " +
      "A service inherits no shell environment: TAVI_* fallbacks such as TAVI_API_KEY_FILE are not read by the unit.\n",
  );
}

/**
 * Say so when the credential key is kept in the OS keychain, which the unit
 * may not reach. A system unit, and a launchd daemon, have no login session:
 * no Secret Service on a session bus, no login keychain — and a user unit
 * left running by `enable-linger` finds the keyring locked until someone logs
 * in, past the few seconds a keychain lookup is given. Encrypted credentials
 * would then be unreadable with UNAVAILABLE, so the warning names the command
 * that moves the key into `credentials.key`.
 */
async function noteKeychainKey(options: ResolvedDataDirectory<ServiceCommandOptions>, io: CliIo): Promise<void> {
  // A logon task runs in the account's own logon session, where Credential Manager holds the key.
  if (options.kind === "task") return;
  const item = await credentialKeyItemOf(options.dataDirectory);
  if (item === undefined) return;
  const where =
    options.kind === "systemd" && options.scope !== "user"
      ? "A system unit has no login session, so it cannot read it"
      : options.kind === "systemd"
        ? "A user unit kept running with loginctl enable-linger finds the keyring locked until you log in, and cannot read it then"
        : "A LaunchAgent reads it once you are logged in; a LaunchDaemon, or an agent running before login, cannot";
  io.stderr(
    `\nwarning: the credential key for ${options.dataDirectory} is kept in the OS keychain (credentials.key only refers to it). ` +
      `${where}, and every encrypted credential fails as UNAVAILABLE. ` +
      `Move the key into the 0600 file first, as the account that owns the keychain item: tavi credentials key --to-file --data-dir ${shellWord(options.dataDirectory)}` +
      (options.kind === "systemd" && options.scope !== "user"
        ? "; then, to keep it off the disk in the clear, encrypt it into a systemd credential (`tavi credentials key --to-systemd`)\n"
        : "\n"),
  );
}

/** What the host the command runs on says of a unit; tests replace both. */
export interface ServiceHost {
  readonly wsl?: WslVersion;
  /** Throws when `serve` would refuse the data directory's filesystem (`assertLocalFilesystem`). */
  readonly localFilesystem?: (dataDirectory: string) => void;
  /** The account a Windows logon task is for (`DOMAIN\\user`): this one. */
  readonly windowsUser?: string;
  /** The effective user id (root is 0); undefined off POSIX. A normal user's systemd unit is a user unit by default. */
  readonly euid?: number;
  /** On WSL2, what keeps it running, or undefined when `.wslconfig` already says it (`wslKeepRunningHint`). */
  readonly wslKeepRunning?: () => string | undefined;
  /** What `--model-server` says of its port when something already listens there (`modelServerPortNote`). */
  readonly modelServerPort?: (port: number, server: string) => Promise<string | undefined>;
}

function thisHost(): ServiceHost {
  const wsl = wslVersion();
  const user = process.env["USERNAME"] ?? userInfo().username;
  const euid = process.getuid?.();
  return {
    ...(wsl === undefined ? {} : { wsl }),
    windowsUser: `${process.env["USERDOMAIN"] ?? hostname()}\\${user}`,
    ...(euid === undefined ? {} : { euid }),
  };
}

/**
 * Say what the host needs of a unit. A data directory on a 9p mount (on WSL,
 * a Windows drive) is refused by `serve`, so the unit would only restart in a
 * loop. A systemd unit made on WSL: WSL1 cannot confine Tavi's tools at all,
 * and WSL2 stops the distribution, the unit with it, once nothing uses it.
 */
function noteHost(options: ResolvedDataDirectory<ServiceCommandOptions>, host: ServiceHost, io: CliIo): void {
  if (options.kind === "systemd" && host.wsl !== undefined) {
    const advice = host.wsl === 1 ? WSL1_UNSUPPORTED : (host.wslKeepRunning ?? wslKeepRunningHint)();
    if (advice !== undefined) io.stderr(`\nwarning: ${advice}\n`);
  }
  try {
    (host.localFilesystem ?? assertLocalFilesystem)(resolve(options.dataDirectory));
  } catch (error) {
    io.stderr(`\nwarning: ${errorMessage(error)}\n`);
  }
}

/** `word` as one shell word, for a command the operator copies. */
function shellWord(word: string): string {
  return /^[A-Za-z0-9_./~:@%+=-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}

/** The values a `serve` argument list gives `flag`, in either the spaced or `=` form. */
function flagValues(args: readonly string[], flag: string): string[] {
  const values: string[] = [];
  args.forEach((arg, index) => {
    if (arg.startsWith(`${flag}=`)) values.push(arg.slice(flag.length + 1));
    else if (arg === flag && args[index + 1] !== undefined) values.push(args[index + 1] as string);
  });
  return values;
}

/**
 * Whether a systemd unit nobody named a scope for is a user unit: when a normal
 * user (not root, not under `sudo`) renders it with nothing only a system unit
 * carries (`--user`, `--group`, `--allow-root`, `--credential`, a device
 * folder, `--after-unit`). A system unit would run as a `tavi` account to
 * create, which cannot read the paths in this user's home it names, and whose
 * set-up comment would hand this user's data directory to that account.
 */
function userScopeByDefault(options: ServiceCommandOptions, host: Pick<ServiceHost, "euid">): boolean {
  if (options.kind !== "systemd" || options.scope !== undefined) return false;
  const sudoUser = process.env["SUDO_USER"];
  if ((sudoUser !== undefined && sudoUser !== "") || host.euid === 0) return false;
  return (
    options.user === undefined &&
    options.group === undefined &&
    options.allowRoot !== true &&
    (options.credentials ?? []).length === 0 &&
    options.deviceDirectory === undefined &&
    options.deviceGroup === undefined &&
    (options.afterUnits ?? []).length === 0
  );
}

/** Whether a normal user's systemd unit is a system one only for its device folder (`userScopeByDefault`'s exception). */
function deviceSystemUnitByDefault(options: ServiceCommandOptions, host: Pick<ServiceHost, "euid">): boolean {
  if (options.kind !== "systemd" || options.scope !== undefined || options.user !== undefined || options.allowRoot === true) return false;
  const sudoUser = process.env["SUDO_USER"];
  if ((sudoUser !== undefined && sudoUser !== "") || host.euid === 0) return false;
  return options.deviceDirectory !== undefined;
}

/**
 * Who a systemd unit runs as: `--user`, else the
 * account that ran `sudo`, else a `tavi` system account the unit says how to
 * create — never root unless `--allow-root`. Every `--fs-root` the unit's
 * `serve` is given is a path it writes.
 */
function systemdOptionsOf(options: ServiceCommandOptions): SystemdServiceOptions {
  const sudoUser = process.env["SUDO_USER"];
  const user = options.user ?? (sudoUser !== undefined && sudoUser !== "" && sudoUser !== "root" ? sudoUser : undefined);
  return {
    ...(options.scope === undefined ? {} : { scope: options.scope }),
    ...(options.scope === "user"
      ? {}
      : {
          user: user ?? (options.allowRoot === true ? "root" : "tavi"),
          ...(user === undefined && options.allowRoot !== true ? { createUser: true } : {}),
        }),
    ...(options.group === undefined ? {} : { group: options.group }),
    ...(options.allowRoot === true ? { allowRoot: true } : {}),
    writablePaths: flagValues(options.serveArgs ?? [], "--fs-root").map((path) => resolve(path)),
    ...definedOnly({
      credentials: options.credentials,
      memoryHigh: options.memoryHigh,
      memoryMax: options.memoryMax,
      afterUnits: options.afterUnits,
    }),
    ...(options.deviceDirectory === undefined && options.deviceGroup === undefined
      ? {}
      : {
          device: {
            directory: options.deviceDirectory ?? DEFAULT_DEVICE_DIRECTORY,
            group: options.deviceGroup ?? DEFAULT_DEVICE_ACCOUNT,
          },
        }),
  };
}

/** A spoken device's owner runs `serve --profile device`: added unless its `--serve-arg`s name a profile. */
function serveArgsOf(options: ServiceCommandOptions): readonly string[] | undefined {
  const args = options.serveArgs ?? [];
  const device = options.deviceDirectory !== undefined || options.deviceGroup !== undefined;
  if (!device || hasFlag(args, "--profile")) return options.serveArgs;
  return [...args, "--profile", "device"];
}

/** `tavi service unit --device`: the sidecar's unit, printed or written as the owner's is. */
function deviceSidecarUnit(options: ServiceCommandOptions, device: NonNullable<ServiceCommandOptions["device"]>, io: CliIo): number {
  const unit = renderDeviceSidecarUnit({
    label: options.label,
    ownerLabel: device.ownerLabel,
    sidecarPath: device.sidecarPath,
    deviceDirectory: options.deviceDirectory ?? DEFAULT_DEVICE_DIRECTORY,
    user: options.user ?? DEFAULT_DEVICE_ACCOUNT,
    group: options.deviceGroup ?? options.group ?? DEFAULT_DEVICE_ACCOUNT,
    ...(device.gpio === true ? { gpio: true } : {}),
    ...(device.usbArray === undefined ? {} : { usbArray: device.usbArray }),
  });
  return printOrWriteUnit(options, unit, io);
}

/** `tavi service unit --display`: the screen's unit, printed or written as the owner's is. */
function displayUnit(options: ServiceCommandOptions, display: NonNullable<ServiceCommandOptions["display"]>, io: CliIo): number {
  const unit = renderDisplayUnit({
    label: options.label,
    ownerLabel: display.ownerLabel,
    rendererPath: display.rendererPath,
    deviceDirectory: options.deviceDirectory ?? DEFAULT_DEVICE_DIRECTORY,
    user: options.user ?? DEFAULT_DISPLAY_ACCOUNT,
    deviceGroup: options.deviceGroup ?? options.group ?? DEFAULT_DEVICE_ACCOUNT,
  });
  return printOrWriteUnit(options, unit, io);
}

/**
 * What `service unit --model-server` says when something on this computer already listens where the unit's server
 * would: started, it fails to bind and restarts again and again (SER8 DEV-19: llama-swap held 9931). Undefined when the
 * port is free, or was not answered within a moment.
 */
export async function modelServerPortNote(port: number, server: string): Promise<string | undefined> {
  const listening = await new Promise<boolean>((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    const done = (answer: boolean) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(500, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
  return listening
    ? `something on this computer already listens on 127.0.0.1:${String(port)}, where this unit's ${server} server would: it would fail to start and restart again and again. Stop what holds the port first, or run this server by hand.`
    : undefined;
}

/** `tavi service unit --model-server`: the model server's unit, printed or written as the owner's is. */
async function modelServerUnit(
  options: ServiceCommandOptions,
  modelServer: NonNullable<ServiceCommandOptions["modelServer"]>,
  io: CliIo,
  host: ServiceHost,
): Promise<number> {
  const unit = renderModelServerUnit({
    server: modelServer.server,
    label: options.label,
    ownerLabel: modelServer.ownerLabel,
    serverPath: modelServer.serverPath,
    user: options.user ?? DEFAULT_MODEL_ACCOUNT,
    ...(modelServer.modelFile === undefined ? {} : { modelFile: modelServer.modelFile }),
    ...(modelServer.serverArgs === undefined ? {} : { serverArgs: modelServer.serverArgs }),
  });
  // Only for a unit that rendered: a refused command says nothing of the port.
  const taken = await (host.modelServerPort ?? modelServerPortNote)(MODEL_SERVER_DEFAULTS[modelServer.server].port, modelServer.server);
  if (taken !== undefined) io.stderr(`warning: ${taken}\n`);
  return printOrWriteUnit(options, unit, io);
}

/** A unit of the board's, written to `--out` or printed with how to install it. */
function printOrWriteUnit(options: ServiceCommandOptions, unit: string, io: CliIo): number {
  writeUnit(options, unit, io);
  if (options.out === undefined) sayInstall(options, unit, io);
  return EXIT.ok;
}

/** The unit, at `--out` or on stdout. */
function writeUnit({ out, kind }: ServiceCommandOptions, unit: string, io: CliIo): void {
  if (out === undefined) {
    io.stdout(unit);
    return;
  }
  // schtasks reads a task's XML as UTF-16, as it writes one; a byte order mark says which.
  if (kind === "task") writeFileSync(out, `\ufeff${unit}`, { encoding: "utf16le", mode: 0o644 });
  else writeFileSync(out, unit, { mode: 0o644 });
  io.stdout(`${out}\n`);
}

/** How to install a unit that was printed: the operator still has to place it, so the steps are said rather than left to guess. */
function sayInstall({ kind, label }: ServiceCommandOptions, unit: string, io: CliIo, last = ""): void {
  const file = serviceUnitFilename(kind, label);
  // schtasks reads a task as UTF-16: a copy of the printed text saved by hand would be UTF-8, and refused.
  const save = kind === "task" ? `write it as UTF-16 with --out ${file}` : `save it as ${file}`;
  io.stderr(
    `\nReview the unit above, ${save}, then install it:\n${installStepsOf(unit)
      .map((command) => `  ${command}`)
      .join("\n")}\n${last}`,
  );
}

/**
 * What a systemd unit's scope leaves undone: a user unit's `--after-unit` names
 * units of the user's own manager, never a system unit such as the model
 * server's; a system unit's account may not reach paths in another account's home.
 */
function scopeWarnings(options: ResolvedDataDirectory<ServiceCommandOptions>, executablePath: string): string[] {
  const systemd = systemdOptionsOf(options);
  if (systemd.scope === "user")
    return (options.afterUnits ?? []).length === 0
      ? []
      : [
          "warning: a user unit's --after-unit orders it only against units of your own user manager: a system unit, such as the model server's from --model-server, is neither waited for nor started by it. Render a system unit (--scope system --user <name>) to start after it.",
        ];
  const user = systemd.user;
  if (user === undefined || user === "root") return [];
  return foreignHomeWarnings(user, {
    dataDirectory: resolve(options.dataDirectory),
    executablePath,
    nodePath: resolve(options.nodePath),
  }).map((warning) => `warning: ${warning}`);
}

/** Whether a `serve` argument list names `flag`, in either the spaced or `=` form. */
function hasFlag(args: readonly string[], flag: string): boolean {
  return args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
}

/** Said of a unit a normal user rendered with no `--user`. */
const USER_SCOPE_NOTE =
  "note: this is a user unit (systemctl --user) that runs as you, because you are not root and named no --user. For a system unit, pass --scope system with --user <name>, or render it under sudo.";
const PATHS_NOTE = "Adjust the paths first if `tavi` is not where this unit says it is.\n";

/** The log directory, resolved and made, with the log files `files` in it; undefined without `--log-dir`. */
function preparedLogs(options: ServiceCommandOptions, files: readonly string[]): string | undefined {
  if (options.logDirectory === undefined) return undefined;
  const logDirectory = resolve(options.logDirectory);
  // The unit points stdout/stderr at `<log-dir>/…`; nothing else creates it, and
  // systemd fails a service whose `append:` directory is missing while launchd
  // fails to open the path. Checking it here — before rendering, and after the
  // write below — is what makes the unit start at all.
  const existing = statSync(logDirectory, { throwIfNoEntry: false });
  if (existing !== undefined && !existing.isDirectory()) {
    throw new TaviError("INVALID_INPUT", `--log-dir ${logDirectory} exists and is not a directory`);
  }
  try {
    mkdirSync(logDirectory, { recursive: true, mode: 0o700 });
  } catch (error) {
    // A path the operator cannot create is their input, not an internal
    // failure: exit 70 would send them looking for a broken tool.
    throw new TaviError("INVALID_INPUT", `could not create --log-dir ${logDirectory}: ${(error as Error).message}`, {
      cause: error,
    });
  }
  // `mkdirSync` ignores `mode` for a directory that already exists, so the
  // 0o700 intent is applied explicitly — but only to one this run created,
  // since tightening someone else's directory is not this command's business.
  if (existing === undefined) chmodSync(logDirectory, 0o700);
  // systemd and launchd create a missing log file with the umask (often
  // 0644); made here first, it is the owner's alone in any directory. A
  // file an earlier unit left readable is tightened too: it is Tavi's own log.
  for (const name of files) {
    const path = join(logDirectory, name);
    try {
      // Never through a link another account planted in a shared directory.
      const descriptor = openNoFollowSync(path, "append", { mode: 0o600 });
      try {
        fchmodSync(descriptor, 0o600);
      } finally {
        closeSync(descriptor);
      }
    } catch (error) {
      throw new TaviError("INVALID_INPUT", `could not create the log file ${path}: ${(error as Error).message}`, { cause: error });
    }
  }
  return logDirectory;
}

/**
 * `tavi service unit`.
 *
 * Prints the unit; writes it only when `--out` says where. Installing needs root
 * and is the operator's decision — a CLI that quietly added a background service
 * would be doing something nobody asked it to do.
 */
export async function serviceCommand(
  requested: ResolvedDataDirectory<ServiceCommandOptions>,
  io: CliIo,
  host: ServiceHost = thisHost(),
): Promise<number> {
  // A normal user's unit runs as them, under their own manager, unless they asked for a system one.
  const userScope = userScopeByDefault(requested, host);
  const options: ResolvedDataDirectory<ServiceCommandOptions> = userScope ? { ...requested, scope: "user" } : requested;
  try {
    if (options.device !== undefined) return deviceSidecarUnit(options, options.device, io);
    if (options.display !== undefined) return displayUnit(options, options.display, io);
    if (options.modelServer !== undefined) return await modelServerUnit(options, options.modelServer, io, host);
    // `process.argv[1]` is the entry point the operator actually ran, which is
    // what a service must re-run; falling back to it rather than to a hardcoded
    // path keeps a globally-installed `tavi` working.
    const executablePath = options.executablePath === "" ? (process.argv[1] ?? "") : options.executablePath;
    if (executablePath === "") {
      io.stderr("could not determine tavi's executable path; pass --executable <path>\n");
      return EXIT.usage;
    }
    const { beside } = options;
    if (options.kind === "task" && options.logDirectory !== undefined) {
      io.stderr(`${beside === undefined ? NO_TASK_LOGS : noTaskLogs(beside.which)}\n`);
      return EXIT.usage;
    }
    const logDirectory = preparedLogs(options, beside === undefined ? SERVICE_LOG_FILES : BESIDE[beside.which].logFiles);
    const program = {
      kind: options.kind,
      // Resolved like `executablePath`: both are exec targets and both formats
      // require an absolute path, so `--node node` must not reach the unit.
      nodePath: resolve(options.nodePath),
      executablePath: resolve(executablePath),
      dataDirectory: resolve(options.dataDirectory),
      label: options.label,
      ...definedOnly({ logDirectory, windowsUser: options.kind === "task" ? host.windowsUser : undefined }),
    };
    if (beside !== undefined) {
      const unit = renderBesideUnit({
        ...program,
        ...beside,
        ...definedOnly({ lowMemory: options.lowMemory }),
        ...(options.kind === "systemd" ? { systemd: systemdOptionsOf(options) } : {}),
      });
      writeUnit(options, unit, io);
      const notes = [
        ...(userScope ? [USER_SCOPE_NOTE] : []),
        ...(options.kind === "systemd" ? scopeWarnings(options, resolve(executablePath)) : []),
      ];
      for (const note of notes) io.stderr(`\n${note}\n`);
      noteHost(options, host, io);
      if (options.out === undefined) sayInstall(options, unit, io, PATHS_NOTE);
      return EXIT.ok;
    }
    const unit = renderServiceUnit({
      ...program,
      ...definedOnly({ serveArgs: serveArgsOf(options) }),
      ...(options.lowMemory === true || runsAsDevice(serveArgsOf(options) ?? []) ? { lowMemory: true } : {}),
      ...(options.kind === "systemd" ? { systemd: systemdOptionsOf(options) } : {}),
    });
    const notes = [
      ...(userScope ? [USER_SCOPE_NOTE] : []),
      // A device's owner is a system unit even for a normal user who named no --user: said, with why (SER8 DEV-19).
      ...(deviceSystemUnitByDefault(options, host)
        ? [
            "note: this is a system unit that runs as the tavi account, although you are not root and named no --user: the device folder (--device-dir) is made by the system's service manager, which a user unit cannot ask. Name the account with --user <name>, or render it under sudo.",
          ]
        : []),
      ...(options.kind === "systemd" ? scopeWarnings(options, resolve(executablePath)) : []),
    ];
    writeUnit(options, unit, io);
    for (const note of notes) io.stderr(`\n${note}\n`);
    noteUndeliverableUnit(options.serveArgs ?? [], io);
    await noteKeychainKey(options, io);
    noteHost(options, host, io);
    // Last, so it is what the terminal ends on.
    if (options.out === undefined) sayInstall(options, unit, io, PATHS_NOTE);
    return EXIT.ok;
  } catch (error) {
    return reportCommandFailure(error, io, "service command failed");
  }
}
