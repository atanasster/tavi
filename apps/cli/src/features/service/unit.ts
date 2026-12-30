import { spawnSync } from "node:child_process";
import { hostname, userInfo } from "node:os";
import { posix, win32 } from "node:path";

import { TaviError } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

/**
 * The systemd credential the credential key is kept as (`@tavi/runtime`'s
 * `SYSTEMD_CREDENTIAL_KEY_NAME`; a test holds the two equal). Spelled here so
 * `--help`, which loads this module, does not load the owner's runtime.
 */
const SYSTEMD_CREDENTIAL_KEY_NAME = "tavi-credential-key";

/**
 * Service units for `tavi serve`: what keeps it running when no one started it.
 *
 * A launchd/systemd unit is part of the unattended story, and its absence is
 * not cosmetic: the whole scheduler lives inside `tavi serve` (`serve` owns
 * the data directory exclusively), and the missed-run policy
 * can only catch a fire up if *something starts the process*. A reboot with no
 * unit means the 07:00 brief silently does not happen, and the catch-up logic
 * never runs to say so.
 *
 * Generated as text rather than installed. Writing to `/Library/LaunchDaemons`
 * or `/etc/systemd/system` needs root, and a coding agent that silently escalates
 * to install a background service on someone's machine is doing something the
 * operator did not ask for. `--out` writes the file to a path the operator can
 * review and place themselves; without it the unit is printed.
 */

/** The V8 flags a low-memory unit runs the owner with: the heap cap, and the young generation held to 2 MB semi-spaces. */
export const LOW_MEMORY_NODE_OPTIONS = ["--max-old-space-size=192", "--max-semi-space-size=2"] as const;

export const SERVICE_UNIT_KINDS = ["launchd", "systemd", "task"] as const;
export type ServiceUnitKind = (typeof SERVICE_UNIT_KINDS)[number];

/** Default launchd label; also the plist filename stem. */
export const DEFAULT_SERVICE_LABEL = "dev.tavi.serve";

export interface RenderServiceUnitInput {
  readonly kind: ServiceUnitKind;
  /** Absolute path to the `node` binary to run. */
  readonly nodePath: string;
  /** Absolute path to `dist/executable.mjs` (or whatever wrapper the operator uses). */
  readonly executablePath: string;
  /** Absolute data directory, passed through as `--data-dir`. */
  readonly dataDirectory: string;
  /** launchd label / systemd unit name stem. */
  readonly label: string;
  /**
   * Optional absolute log directory. A service's stdout and stderr are its only
   * diagnostic channel — an unattended run that fails at 07:00 leaves its reason
   * here and nowhere else — so both formats point them at real files rather than
   * discarding them.
   *
   * The caller must have created it: systemd fails a service whose `append:`
   * target directory is missing, and launchd fails to open the path, so a unit
   * pointed at a directory that does not exist dies at start.
   */
  readonly logDirectory?: string;
  /**
   * Flags to append to `serve`, exactly as the operator would type them.
   *
   * Without these the unit starts `serve --data-dir <dir>` and **nothing else**,
   * which is not the command the operator ran interactively: an empty `messagingAllowedDestinations`
   * means `messaging.send_to` refuses every destination — so the brief fires,
   * collects, renders, and is never delivered.
   *
   * A pass-through rather than a parallel vocabulary of `--api-key-file`
   * and friends: the operator already has the command line that works, and a
   * second spelling of every `serve` flag is a second thing to keep in sync.
   */
  readonly serveArgs?: readonly string[];
  /** `--low-memory`: emit low-memory runtime env (`NODE_OPTIONS`, `UV_THREADPOOL_SIZE`), `--low-memory` serve arg, and systemd memory limits. */
  readonly lowMemory?: boolean;
  /** systemd only: who runs it, where, and what it may write. */
  readonly systemd?: SystemdServiceOptions;
  /** task only: the account (`DOMAIN\\user`) whose logon starts it, and whose it runs as. */
  readonly windowsUser?: string;
  /** task only: `false` for one that no logon starts, only whoever runs it. */
  readonly atLogon?: boolean;
}

export const SYSTEMD_SCOPES = ["system", "user"] as const;
export type SystemdScope = (typeof SYSTEMD_SCOPES)[number];

export interface SystemdServiceOptions {
  /** `system` (the default): a system unit with `User=`; `user`: a `systemctl --user` unit, which needs `loginctl enable-linger`. */
  readonly scope?: SystemdScope;
  /** The account `serve` runs as, for a system unit; `root` is refused unless `allowRoot`. */
  readonly user?: string;
  readonly group?: string;
  /** Render a root unit anyway, with a warning header. */
  readonly allowRoot?: boolean;
  /** What the owner writes besides its data directory: every `--fs-root` (`ProtectSystem=strict` makes the rest read-only). */
  readonly writablePaths?: readonly string[];
  /**
   * `LoadCredential=<name>:<path>` lines: secrets systemd hands the unit as
   * files at `/run/credentials/<unit>/<name>`, where a `serve` flag that takes
   * a file (`--api-key-file`, …) reads them; the
   * header names each path. `encrypted`: `LoadCredentialEncrypted=`, for a
   * file `systemd-creds encrypt` wrote (the credential key's home,
   * `tavi-credential-key`). System units only.
   */
  readonly credentials?: readonly { readonly name: string; readonly path: string; readonly encrypted?: boolean }[];
  /** Whether the account was named for this unit to create: the header says how. */
  readonly createUser?: boolean;
  /** `MemoryHigh=`: systemd throttles the unit's cgroup (the owner and its sandboxes) past it. `320M` under `lowMemory`. */
  readonly memoryHigh?: string;
  /** `MemoryMax=`: the cgroup is killed past it, and `Restart=` starts it again. `512M` under `lowMemory`. */
  readonly memoryMax?: string;
  /**
   * A spoken device's owner: the device folder its endpoint lives in, made
   * before each start (`0750`, the owner's, given the sidecar's group), and
   * that group, which the owner joins (`SupplementaryGroups=`) so it may give
   * its files the folder's group. System units only.
   */
  readonly device?: { readonly directory: string; readonly group: string };
  /** Units the owner starts after and wants (`After=`, `Wants=`): a local model server's, so the first turn finds it. */
  readonly afterUnits?: readonly string[];
}

/** A unit name `--after-unit` takes: a plain name of a service, socket, target or mount. */
export const AFTER_UNIT_NAME = /^[A-Za-z0-9:_.@-]{1,200}\.(?:service|socket|target|mount)$/;

/**
 * Whether `serve` runs with `--profile device`, which implies `--low-memory`:
 * its unit takes the same heap cap and cgroup limits.
 */
export function runsAsDevice(args: readonly string[]): boolean {
  return args.some((arg, index) => arg === "--profile=device" || (arg === "--profile" && args[index + 1] === "device"));
}

/** Folders a device folder may never be: root makes it, owned by the owner, before each start. */
const SYSTEM_FOLDERS = new Set([
  "/run",
  "/var",
  "/var/lib",
  "/var/run",
  "/tmp",
  "/home",
  "/root",
  "/etc",
  "/usr",
  "/opt",
  "/srv",
  "/boot",
  "/dev",
  "/proc",
  "/sys",
  "/mnt",
  "/media",
]);

/**
 * Why `path` cannot be a spoken device's folder, or undefined when it can be:
 * root makes it the owner's before each start (`install -d -o`), so it must
 * be a folder of its own — absolute and already normal (no `..`), below a
 * system folder rather than one, nowhere near the data directory, outside a
 * home (the sidecar's unit hides `/home`), and plain text to systemd (no
 * whitespace, `%` or `$`, which it would expand).
 */
export function deviceFolderProblem(path: string, dataDirectory?: string): string | undefined {
  if (!path.startsWith("/") || posix.normalize(path) !== path || path.endsWith("/"))
    return `the device folder must be an absolute, normal path (no .. or trailing /), received ${JSON.stringify(path)}`;
  if (hasUnsafeUnitChar(path) || /[\s%$]/.test(path)) return "the device folder must have no whitespace, %, $ or control characters";
  if (path.split("/").length < 3 || SYSTEM_FOLDERS.has(path))
    return `the device folder must be a folder of its own, such as /run/tavi-device, not ${path}`;
  if (path.startsWith("/home/") || path.startsWith("/root/"))
    return "the device folder must be outside a home folder: the sidecar's unit cannot see /home";
  const within = (inner: string, outer: string): boolean => inner === outer || inner.startsWith(`${outer}/`);
  if (dataDirectory !== undefined && (within(path, dataDirectory) || within(dataDirectory, path)))
    return "the device folder must be apart from the data directory: its group is the sidecar's";
  return undefined;
}

/** The home `path` is in, as the account it belongs to (`/home/<name>/…`, `/root/…`), or undefined outside one. */
function homeOwnerOf(path: string): string | undefined {
  if (path === "/root" || path.startsWith("/root/")) return "root";
  return /^\/home\/([^/]+)(?:\/|$)/.exec(path)?.[1];
}

/**
 * What a system unit that runs as `user` cannot do with paths in another
 * account's home: read the program it runs (a home is often `drwxr-x---`), or
 * take the data directory without taking that account's database and
 * credentials from it. One sentence each, for the unit's header and the terminal.
 */
export function foreignHomeWarnings(
  user: string,
  paths: { readonly dataDirectory: string; readonly executablePath: string; readonly nodePath: string },
): string[] {
  const foreign = (path: string): string | undefined => {
    const owner = homeOwnerOf(path);
    return owner === undefined || owner === user ? undefined : owner;
  };
  const warnings: string[] = [];
  const dataOwner = foreign(paths.dataDirectory);
  if (dataOwner !== undefined)
    warnings.push(
      `the data directory ${paths.dataDirectory} is in ${dataOwner}'s home: ${user} may not reach it, and making it ${user}'s would hand ${dataOwner}'s database and credentials to ${user}. Give ${user} a data directory of its own (--data-dir /var/lib/${user}/data), or render a user unit (--scope user) to run as ${dataOwner}`,
    );
  for (const path of [paths.nodePath, paths.executablePath]) {
    const owner = foreign(path);
    if (owner !== undefined)
      warnings.push(
        `${path} is in ${owner}'s home, where ${user} usually cannot read it: install Node.js and tavi where ${user} can (/usr/local, /opt), or pass --node and --executable`,
      );
  }
  return warnings;
}

/**
 * The hardening tested compatible with bubblewrap and V8, and what is
 * left out, each with why. Directives inherited by every
 * child, so they cover `sandbox.run`, MCP servers, the PDF children, workers
 * and the browser at once.
 */
const SYSTEMD_NEVER = [
  "# Left out on purpose:",
  "#   RestrictNamespaces=      bubblewrap needs user, mount, PID and network namespaces",
  "#   PrivateUsers=            a user namespace of its own leaves bubblewrap none to make",
  "#   MemoryDenyWriteExecute=  PR_SET_MDWE is inherited and breaks V8 in Node",
  "#   ProtectControlGroups=yes a read-only /sys/fs/cgroup defeats Delegate= (resource limits)",
  "#   SystemCallFilter=        it is easy to exclude what bubblewrap needs, and ~@aio without an errno kills Node",
  "#   ProtectKernelTunables= ProtectKernelLogs= ProtectProc= ProcSubset=  may stop bubblewrap mounting /proc (unproven)",
] as const;

/**
 * Render the unit text.
 *
 * Every path is quoted and passed as a discrete argument rather than through a
 * shell, because both formats exec the binary directly: `--data-dir` with a space
 * in it would otherwise split into two arguments, and the operator would be
 * debugging a service that reads the wrong directory.
 *
 * `KeepAlive`/`Restart=always` is deliberate. This process *is* the scheduler, so
 * a crash means no brief until someone notices — and the failure alert lives
 * inside the same process, so it cannot report its own death. Restarting is the
 * only mechanism that survives the failure mode it would otherwise have to
 * announce.
 */
/**
 * Whether a value can break the *structure* of a generated unit.
 *
 * A systemd unit is line-oriented, so a newline in any interpolated field ends
 * the directive and starts a new one — arranged with balanced quoting, the
 * injected line is a valid directive such as `ExecStartPre=`. In plist XML a
 * newline is legal content, but the rest of the C0 range is not, and `xmlEscape`
 * emits it verbatim, producing a plist that strict parsers reject. Neither format
 * survives any of these, so the one predicate covers both.
 *
 * Exported because the parser applies the same rule to the operator-facing flags
 * (so the failure is a usage error, not a rendered-but-broken unit) and must not
 * drift from this one.
 */
export function hasUnsafeUnitChar(value: string): boolean {
  return value === "" || /[\u0000-\u001f\u007f]/.test(value);
}

/** The files a unit with a log directory sends serve's stdout and stderr to, in that order. */
export const SERVICE_LOG_FILES = ["tavi-serve.log", "tavi-serve.err"] as const;

/**
 * Refuse a unit when a value it would name can break its structure: every field a renderer interpolates, since one
 * newline in any of them adds a directive to a unit the operator installs as root.
 */
export function assertUnitText(fields: Readonly<Record<string, string | undefined>>): void {
  for (const [field, value] of Object.entries(fields))
    if (value !== undefined && hasUnsafeUnitChar(value))
      throw new TaviError("INVALID_INPUT", `Refusing to render a unit containing an unsafe ${field}: ${JSON.stringify(value)}`);
}

export function renderServiceUnit(input: RenderServiceUnitInput): string {
  const extra = input.serveArgs ?? [];
  assertUnitText({
    nodePath: input.nodePath,
    executablePath: input.executablePath,
    dataDirectory: input.dataDirectory,
    label: input.label,
    logDirectory: input.logDirectory,
    ...Object.fromEntries(extra.map((arg, index) => [`serveArgs[${index}]`, arg])),
  });
  // An owner a service restarts unattended runs only approved plugins: `serve` refuses `--dev-plugin` under `TAVI_SERVICE=1`.
  if (extra.some((arg) => arg === "--dev-plugin" || arg.startsWith("--dev-plugin=")))
    throw new TaviError("INVALID_INPUT", "a service runs only approved plugins: --dev-plugin is for tavi serve in a terminal");
  // `--profile device` implies `--low-memory` in serve: the unit takes its caps without repeating the flag.
  const hasLowMemoryArg = extra.includes("--low-memory") || runsAsDevice(extra);
  const args = [
    "serve",
    "--data-dir",
    input.dataDirectory,
    ...extra,
    ...(input.lowMemory === true && !hasLowMemoryArg ? ["--low-memory"] : []),
  ];
  const logs = input.logDirectory;
  if (input.kind === "task") return renderLogonTask(input, args, "Tavi agent runtime (serve, with its scheduler)");
  if (input.kind === "launchd")
    return renderLaunchAgent({
      label: input.label,
      command: [input.nodePath, input.executablePath, ...args],
      environment: {
        TAVI_SERVICE: "1",
        ...(input.lowMemory === true ? { NODE_OPTIONS: LOW_MEMORY_NODE_OPTIONS.join(" "), UV_THREADPOOL_SIZE: "2" } : {}),
      },
      logDirectory: logs,
      logFiles: SERVICE_LOG_FILES,
    });
  return renderSystemdUnit(input, args, logs);
}

/** A launchd job that starts at login, or with the computer as a daemon, and again whenever its program ends. */
export function renderLaunchAgent({
  label,
  command,
  environment,
  logDirectory,
  logFiles,
}: {
  readonly label: string;
  readonly command: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
  readonly logDirectory: string | undefined;
  /** Its stdout's and its stderr's, in the log directory. */
  readonly logFiles: readonly [string, string];
}): string {
  const variables = Object.entries(environment).map(
    ([name, value]) => `    <key>${xmlEscape(name)}</key>\n    <string>${xmlEscape(value)}</string>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Generated by \`tavi service unit\`. Review before installing, then:
     cp ${label}.plist ~/Library/LaunchAgents/${label}.plist
     launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/${label}.plist
     # ...and to remove it: launchctl bootout gui/$(id -u)/${label}

     Put it in ~/Library/LaunchAgents, not ~/Library/LaunchDaemons: launchd
     never loads a file from the second one, and nothing says so. It starts
     Tavi when you log in; for a computer that restarts with nobody logged
     in, install it as a LaunchDaemon in /Library/LaunchDaemons (as root)
     and bootstrap it into system/ instead. -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(label)}</string>
  <key>ProgramArguments</key>
  <array>
${command.map((arg) => `    <string>${xmlEscape(arg)}</string>`).join("\n")}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>${
    variables.length === 0
      ? ""
      : `
  <key>EnvironmentVariables</key>
  <dict>
${variables.join("\n")}
  </dict>`
  }${
    logDirectory === undefined
      ? ""
      : `
  <key>StandardOutPath</key>
  <string>${xmlEscape(logDirectory)}/${logFiles[0]}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(logDirectory)}/${logFiles[1]}</string>`
  }
</dict>
</plist>
`;
}

/**
 * The account a Windows logon task is for: this one, by its security id. Its name is no safe way to say it: over SSH
 * `USERDOMAIN` is the workgroup, which Task Scheduler finds no account in, and `whoami` prints a name in the console's
 * code page.
 */
export function windowsAccount(): string {
  const named = `${process.env["USERDOMAIN"] ?? hostname()}\\${process.env["USERNAME"] ?? userInfo().username}`;
  if (process.platform !== "win32") return named;
  const whoami = win32.join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "whoami.exe");
  const { stdout } = spawnSync(whoami, ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", timeout: 5_000, windowsHide: true });
  return securityIdIn(stdout ?? "") ?? named;
}

/** The security id in what `whoami /user /fo csv` prints. */
export const securityIdIn = (output: string): string | undefined => /"(S-1-[\d-]+)"/u.exec(output)?.[1];

/** Why a task takes no `--log-dir`. */
export const NO_TASK_LOGS = "a Windows task has no output to send to --log-dir: the owner logs to its own log file (tavi logs)";

/**
 * The Windows logon task: started when the account logs on, as that account
 * with its least privilege (never elevated), no time limit, restarted after a
 * failure to start. Windows gives a console program a window, so the task
 * starts `serve` (or `ui`) with `--windowless`, which runs it again with none and
 * restarts it after an error exit (`windowless.ts`). A Windows
 * service is not used: it would run in session 0, with no logon session's
 * Credential Manager to hold the credential key.
 */
export function renderLogonTask(
  input: Omit<RenderServiceUnitInput, "serveArgs" | "systemd">,
  args: readonly string[],
  description: string,
): string {
  if (input.logDirectory !== undefined) throw new TaviError("INVALID_INPUT", NO_TASK_LOGS);
  // The label is named in the header, an XML comment, which "--" would end early.
  if (input.label.includes("--")) throw new TaviError("INVALID_INPUT", `Refusing to render a task labelled ${JSON.stringify(input.label)}`);
  const user = input.windowsUser;
  if (user === undefined || hasUnsafeUnitChar(user))
    throw new TaviError("INVALID_INPUT", `Refusing to render a task for the account ${JSON.stringify(user ?? "")}`);
  const file = serviceUnitFilename("task", input.label);
  return `<?xml version="1.0" encoding="UTF-16"?>
<!-- Generated by \`tavi service unit\`. Review before installing, then:
     schtasks /Create /TN "${xmlEscape(input.label)}" /XML "${xmlEscape(file)}"
     # ...and to remove it: schtasks /Delete /TN "${xmlEscape(input.label)}" /F

     Saved by tavi service unit's out option, the file is UTF-16, as
     schtasks reads it (an XML comment cannot name the option itself). Where
     a policy forbids your account to create tasks, put a shortcut to the
     same command in shell:startup instead (the Startup folder): it starts at
     logon too, but is not restarted after a failure. -->
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>${xmlEscape(description)}</Description>
  </RegistrationInfo>
  <Triggers>${
    input.atLogon === false
      ? ""
      : `
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${xmlEscape(user)}</UserId>
    </LogonTrigger>
  `
  }</Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${xmlEscape(user)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>999</Count>
    </RestartOnFailure>
    <AllowStartOnDemand>true</AllowStartOnDemand>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xmlEscape(input.nodePath)}</Command>
      <Arguments>${xmlEscape(
        windowsCommandLine([...(input.lowMemory === true ? LOW_MEMORY_NODE_OPTIONS : []), input.executablePath, ...args, "--windowless"]),
      )}</Arguments>
    </Exec>
  </Actions>
</Task>
`;
}

/**
 * Arguments as one Windows command line, each read back whole by the C
 * runtime's parsing (\`CommandLineToArgvW\`): quoted when it holds a space, a
 * tab or a quote, with a quote, and the backslashes before one, escaped.
 */
export function windowsCommandLine(args: readonly string[]): string {
  return args
    .map((arg) => {
      if (arg !== "" && !/[\s"]/.test(arg)) return arg;
      const escaped = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1");
      return `"${escaped}"`;
    })
    .join(" ");
}

/** A value a systemd directive takes whole: no whitespace or control character, so it cannot split or inject. */
export function systemdWord(field: string, value: string): string {
  if (!/^[^\s\u0000-\u001f\u007f]+$/.test(value))
    throw new TaviError("INVALID_INPUT", `Refusing to render a unit with ${field} ${JSON.stringify(value)}: it must be one word`);
  return value;
}

/**
 * The systemd unit: non-root by default and hardened. A root
 * account is refused unless `allowRoot`, which says so in a header; a user
 * unit runs under the operator's own manager. `Restart=always` for the same
 * reason as `KeepAlive` above; `WantedBy=multi-user.target` (system) so a
 * reboot starts it without a login.
 */
function renderSystemdUnit(input: RenderServiceUnitInput, args: readonly string[], logs: string | undefined): string {
  const options = input.systemd ?? {};
  const scope = options.scope ?? "system";
  const memoryHigh = options.memoryHigh ?? (input.lowMemory === true ? "320M" : undefined);
  const memoryMax = options.memoryMax ?? (input.lowMemory === true ? "512M" : undefined);
  const memoryLimits = systemdLimits(definedOnly({ memoryHigh, memoryMax }))
    .map((line) => `\n${line}`)
    .join("");
  const user = options.user === undefined ? undefined : systemdWord("User=", options.user);
  const group = options.group === undefined ? undefined : systemdWord("Group=", options.group);
  const root = scope === "system" && (user === undefined || user === "root" || user === "0");
  if (root && options.allowRoot !== true) {
    throw new TaviError(
      "INVALID_INPUT",
      "a root service is refused: srt as root needs CAP_SETFCAP and is weaker. Pass --user <name> (the account serve runs as), or --scope user for a systemctl --user unit; --allow-root renders it anyway",
    );
  }
  // A system unit's filesystem is read-only but for these (`ProtectSystem=strict`): its log directory among them.
  const device = options.device;
  if (device !== undefined && (scope !== "system" || user === undefined || root))
    throw new TaviError(
      "INVALID_INPUT",
      "--device-dir is for a system unit with its own --user: the device folder is made for that account before each start",
    );
  if (device !== undefined && !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,31}$/.test(device.group))
    throw new TaviError("INVALID_INPUT", "--device-group must be a group name");
  const deviceProblem = device === undefined ? undefined : deviceFolderProblem(device.directory, input.dataDirectory);
  if (deviceProblem !== undefined) throw new TaviError("INVALID_INPUT", deviceProblem);
  const writable = [
    input.dataDirectory,
    ...(options.writablePaths ?? []),
    ...(scope === "system" && logs !== undefined ? [logs] : []),
    ...(device === undefined ? [] : [device.directory]),
  ];
  // One word each: a space-separated list cannot carry a path with whitespace unambiguously.
  for (const path of writable)
    if (hasUnsafeUnitChar(path) || /\s/.test(path))
      throw new TaviError(
        "INVALID_INPUT",
        `Refusing to render a unit whose writable path ${JSON.stringify(path)} holds whitespace or a control character; move it to a path without`,
      );
  if (scope === "user" && (options.credentials ?? []).length > 0)
    throw new TaviError(
      "INVALID_INPUT",
      "--credential and --credential-encrypted are for a system unit; a user unit reads its secrets as the operator does",
    );
  const underHome = writable.some(isUnderHome);
  const credentials = (options.credentials ?? []).map(
    (credential) =>
      `${credential.encrypted === true ? "LoadCredentialEncrypted" : "LoadCredential"}=${systemdWord("a credential name", credential.name)}:${systemdPathEscape(systemdWord("a credential path", credential.path))}`,
  );
  // A system unit's account and paths in another account's home: said instead of the step that would chown them.
  const foreignHome =
    scope === "system" && user !== undefined && !root
      ? foreignHomeWarnings(user, { dataDirectory: input.dataDirectory, executablePath: input.executablePath, nodePath: input.nodePath })
      : [];
  const header =
    scope === "user"
      ? `# Generated by \`tavi service unit --scope user\`. Review before installing:
#   mkdir -p ~/.config/systemd/user && cp ${input.label}.service ~/.config/systemd/user/
#   systemctl --user daemon-reload && systemctl --user enable --now ${input.label}
#   loginctl enable-linger "$USER"   # so it runs without a login, and after a reboot`
      : `# Generated by \`tavi service unit\`. Review before installing:
#   sudo cp ${input.label}.service /etc/systemd/system/${input.label}.service
#   sudo systemctl daemon-reload && sudo systemctl enable --now ${input.label}${
          options.createUser === true && user !== undefined
            ? `
# It runs as ${user}, an account to create first, with its home where the unit may write it:
#   sudo useradd --system --home-dir /var/lib/${user} --create-home --shell /usr/sbin/nologin ${user}`
            : ""
        }${
          user !== undefined && !root && foreignHome.length === 0
            ? `
# Its data directory must be ${user}'s:
#   sudo install -d -o ${user} -m 0700 ${input.dataDirectory}`
            : ""
        }${foreignHome.map((warning) => `\n# WARNING: ${warning}.`).join("")}${(options.credentials ?? [])
          .map((credential) =>
            credential.name === SYSTEMD_CREDENTIAL_KEY_NAME && credential.encrypted === true
              ? `
# Credential ${credential.name} is the credential key: once the unit runs, \`tavi credentials key --to-systemd\` makes it the key's home`
              : `
# Credential ${credential.name} reaches serve as /run/credentials/${input.label}.service/${credential.name} (pass that path to the flag that reads it)`,
          )
          .join("")}${
          root
            ? `
# WARNING: this unit runs serve as root (--allow-root). srt as root needs CAP_SETFCAP and is
# weaker, and Tavi warns at every start; --user <name> is the supported way.`
            : ""
        }`;
  // In a user manager the mount and privilege directives need a user namespace of their own, which bubblewrap must not lose.
  const hardening =
    scope === "user"
      ? [
          "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK",
          "NoNewPrivileges=yes",
          "LockPersonality=yes",
          "SystemCallArchitectures=native",
        ]
      : [
          // Every descendant inherits it: AF_ALG, AF_PACKET, AF_VSOCK and the rest are closed to every sandbox.
          "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK",
          "NoNewPrivileges=yes",
          "PrivateTmp=yes",
          "ProtectSystem=strict",
          // The created account's home is writable for its caches; `-` because it may not exist yet.
          `ReadWritePaths=${[...writable, ...(options.createUser === true && user !== undefined ? [`-/var/lib/${user}`] : [])].map(systemdPathEscape).join(" ")}`,
          ...(underHome ? ["# ProtectHome= is left out: a folder serve writes is under /home"] : ["ProtectHome=read-only"]),
          "ProtectKernelModules=yes",
          "RestrictSUIDSGID=yes",
          "LockPersonality=yes",
          "SystemCallArchitectures=native",
          // Resource limits: the unit's cgroup handed to serve, which keeps itself in owner/ and every sandbox under sbx/.
          "Delegate=memory pids cpu",
          // systemd 254+; older systemd ignores it with a warning, and serve moves itself into owner/.
          "DelegateSubgroup=owner",
          // The srt host processes' sockets live here, outside the denied temporary directory.
          "RuntimeDirectory=tavi",
          "RuntimeDirectoryMode=0700",
        ];
  const afterUnits = options.afterUnits ?? [];
  for (const unit of afterUnits)
    if (!AFTER_UNIT_NAME.test(unit)) throw new TaviError("INVALID_INPUT", `--after-unit must be a unit name, such as llama-server.service`);
  // A device's owner says when it is ready, and pings a watchdog: one stuck for 30 s is restarted.
  const notify = runsAsDevice(args);
  // A user manager has no network-online.target to wait for: the line would do nothing there.
  const after = [...(scope === "system" ? ["network-online.target"] : []), ...afterUnits];
  return `${header}
[Unit]
Description=Tavi agent runtime (serve, with its scheduler)
${after.length === 0 ? "" : `After=${after.join(" ")}\n`}${afterUnits.length === 0 ? "" : `Wants=${afterUnits.join(" ")}\n`}# A release that fails at every start stops after 5 tries in 10 minutes rather than restart (and write its log) forever;
# \`systemctl reset-failed\` and a start, or going back to the release before, starts it again.
StartLimitIntervalSec=${String(START_LIMIT_INTERVAL_SEC)}
StartLimitBurst=${String(START_LIMIT_BURST)}

[Service]
${
  notify
    ? `# The owner says READY=1 once it serves and WATCHDOG=1 every 15 s, through systemd-notify (hence NotifyAccess=all).
Type=notify
NotifyAccess=all
WatchdogSec=30
# READY=1 comes after the database check and migrations: room for a slow first start on an SD card.
TimeoutStartSec=5min`
    : "Type=simple"
}
${scope === "system" && user !== undefined && !root ? `User=${user}\n` : ""}${scope === "system" && group !== undefined ? `Group=${group}\n` : ""}${
  device === undefined || user === undefined
    ? ""
    : `SupplementaryGroups=${device.group}
# The device folder, made before each start as the owner's and the sidecar's group's (+: as root).
ExecStartPre=+/usr/bin/install -d -o ${user} -g ${device.group} -m 0750 ${systemdPathEscape(device.directory)}
Environment=TAVI_DEVICE_DIR=${systemdPathEscape(device.directory)}
`
}ExecStart=${systemdCommand([input.nodePath, input.executablePath, ...args])}
Environment=TAVI_SERVICE=1${
    input.lowMemory === true
      ? `
Environment="NODE_OPTIONS=${LOW_MEMORY_NODE_OPTIONS.join(" ")}"
Environment=UV_THREADPOOL_SIZE=2
# glibc's allocator keeps one arena per allocating thread; two hold the owner's native memory closer.
Environment=MALLOC_ARENA_MAX=2`
      : ""
  }${memoryLimits}${
    device === undefined
      ? ""
      : `
# Under memory pressure the kernel kills the vision detector, the web UI and the model server before the owner (and
# what it starts, which shares its score), and the sidecar last of all; the owner gets more CPU than background work.
OOMScoreAdjust=-500
CPUWeight=200`
  }
Restart=always
RestartSec=5${systemdLogs(logs, SERVICE_LOG_FILES)
    .map((line) => `\n${line}`)
    .join("")}
${[...hardening, ...credentials].join("\n")}
${SYSTEMD_NEVER.join("\n")}

[Install]
WantedBy=${scope === "user" ? "default.target" : "multi-user.target"}
`;
}

/** A unit's memory limits, one directive each. */
export function systemdLimits({ memoryHigh, memoryMax }: Pick<SystemdServiceOptions, "memoryHigh" | "memoryMax">): readonly string[] {
  return [
    ...(memoryHigh === undefined ? [] : [`MemoryHigh=${systemdWord("MemoryHigh=", memoryHigh)}`]),
    ...(memoryMax === undefined ? [] : [`MemoryMax=${systemdWord("MemoryMax=", memoryMax)}`]),
  ];
}

/** Where a unit's stdout and stderr go, when it has a log directory. */
export function systemdLogs(directory: string | undefined, files: readonly [string, string]): readonly string[] {
  if (directory === undefined) return [];
  return [
    `StandardOutput=append:${systemdPathEscape(`${directory}/${files[0]}`)}`,
    `StandardError=append:${systemdPathEscape(`${directory}/${files[1]}`)}`,
  ];
}

/** How many starts systemd allows the owner's unit within how many seconds before it stops restarting it. */
const START_LIMIT_BURST = 5;
const START_LIMIT_INTERVAL_SEC = 600;

/** The filename an operator should save the unit under. */
export function serviceUnitFilename(kind: ServiceUnitKind, label: string): string {
  return kind === "launchd" ? `${label}.plist` : kind === "task" ? `${label}.xml` : `${label}.service`;
}

/**
 * The steps a rendered unit's own header gives for installing it, one command
 * a line: what follows "then install it:" when the unit is printed, so the
 * two never say different things.
 */
export function installStepsOf(unit: string): readonly string[] {
  const steps: string[] = [];
  for (const line of unit.split("\n")) {
    // systemd: `#   <command>`; launchd: the indented commands in the opening comment, up to its first blank line.
    const command = /^#\s{3}(\S.*)$/.exec(line)?.[1] ?? /^\s{5}(\S.*)$/.exec(line)?.[1];
    // A comment within it (how to remove it) is not a step.
    if (command !== undefined && !command.startsWith("#")) steps.push(command);
    else if (command !== undefined) continue;
    else if (steps.length > 0) break;
  }
  return steps;
}

function xmlEscape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/**
 * systemd's `ExecStart` is a command *line*, not an argv array, so each argument
 * is quoted and internal quotes escaped per systemd's own rules — which are not
 * shell rules, and are stricter about what may be unquoted.
 */
export function systemdCommand(args: readonly string[]): string {
  return args.map((arg) => `"${systemdCommandEscape(arg)}"`).join(" ");
}

/**
 * Escape a *command line* value: quoting, plus the two substitutions systemd
 * performs on `ExecStart` — specifiers (`%%`) and environment variables (`$$`).
 */
function systemdCommandEscape(value: string): string {
  return systemdValueEscape(value);
}

/**
 * Escape a *file path* value (`StandardOutput=append:…`).
 *
 * Only specifiers are expanded there — `config_parse_exec_output` runs the value
 * through `unit_path_printf` and nothing else — so `$` is literal and doubling it
 * would name a directory that does not exist. A single escaper for both contexts
 * silently broke `--log-dir` for any path containing `$`, which is the exact
 * "named a directory nothing created" failure this command was just fixed for.
 */
/** Whether `ProtectHome=read-only` would close a folder that is to be written. */
export const isUnderHome = (path: string): boolean => ["/home", "/root"].some((home) => path === home || path.startsWith(`${home}/`));

export function systemdPathEscape(value: string): string {
  return value.replace(/%/g, "%%");
}

/**
 * Escape a value for a context where systemd itself does substitution, not just
 * a shell.
 *
 * Quoting handles whitespace; it does **not** handle systemd's own two
 * expansions. `%` begins a specifier (`%y` and friends) and an unrecognized one
 * makes the unit fail to load — "Failed to resolve unit specifiers" — while
 * `$VAR` in `ExecStart` is expanded by systemd, so a data directory containing
 * `$HOME` silently becomes a *different* directory. Both are doubled to escape,
 * exactly as systemd's own documentation specifies. Quoting alone looked
 * sufficient and was not: the operator's path is arbitrary text.
 */
function systemdValueEscape(value: string): string {
  // `$$` in a `replace` *replacement* is itself an escape for a literal `$`, so
  // emitting two dollars needs four — writing `"$$"` produced one, which is
  // exactly the unescaped state the doubling exists to avoid. (Caught by the
  // test, not by reading it.)
  return (
    value
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      // Only `$$` is special in a replacement string; `%%` is not, so the two
      // characters need different spellings to both end up doubled.
      .replace(/%/g, "%%")
      .replace(/\$/g, "$$$$")
  );
}
