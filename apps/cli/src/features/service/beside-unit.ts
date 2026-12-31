import { join } from "node:path/posix";

import { TaviError } from "@tavi/contracts";

import { NAMED_DEVICES_DIRECTORY } from "../device/named.js";
import { MATTER_FOLDER } from "../things/matter.js";
import {
  assertUnitText,
  isUnderHome,
  LOW_MEMORY_NODE_OPTIONS,
  renderLaunchAgent,
  renderLogonTask,
  systemdCommand,
  systemdLimits,
  systemdLogs,
  systemdPathEscape,
  systemdWord,
  type RenderServiceUnitInput,
  type SystemdServiceOptions,
} from "./unit.js";

/**
 * The units of what runs beside the owner, as the same account: the web UI (`tavi ui --service`), the door for the home's
 * boards (`tavi door serve`) and the server for its lights and plugs (`tavi matter serve`). The first two are clients of the
 * owner and read the owner's token in the data directory: the web UI writes nothing, and the door only when the timers of
 * the home's devices run out. The owner is a client of the third, which keeps the things' keys in a folder of its own.
 */

interface Beside {
  readonly label: string;
  /** What `tavi service unit` was asked for it with. */
  readonly flag: string;
  /** What a person calls it, and its unit's description. */
  readonly name: string;
  readonly description: string;
  readonly command: readonly string[];
  /** The files a unit with a log directory sends its stdout and stderr to. */
  readonly logFiles: readonly [string, string];
  /** What it writes, for whoever reads the unit. */
  readonly writes: string;
  /** The one folder of the data directory it writes in. */
  readonly writable?: string;
  /** Who may read it, where that is not the account and its group. */
  readonly folderMode?: string;
  /** What of this computer's devices a system unit lets it open. */
  readonly devices: readonly string[];
  /** What a system unit starts after and wants, besides the owner. */
  readonly after: readonly string[];
  /** What it and its children may hold at most, unless the person says otherwise, and what follows when one is ended for it. */
  readonly memory: readonly string[];
  readonly memoryMax?: string;
  /** The kernel's settings are read-only to it. */
  readonly tunables: readonly string[];
}

export const BESIDE = {
  ui: {
    label: "dev.tavi.ui",
    flag: "--ui",
    name: "web UI",
    description: "Tavi web UI",
    command: ["ui", "--service"],
    logFiles: ["tavi-ui.log", "tavi-ui.err"],
    writes: "It writes nothing: what a page changes, the owner does.",
    devices: ["PrivateDevices=yes"],
    after: [],
    memory: [],
    tunables: ["ProtectKernelTunables=yes"],
  },
  door: {
    label: "dev.tavi.door",
    flag: "--door",
    name: "door",
    description: "Tavi door for the home's boards",
    command: ["door", "serve"],
    logFiles: ["tavi-door.log", "tavi-door.err"],
    writes: "It writes only when the timers of the home's devices run out: what a board says, the owner keeps.",
    writable: NAMED_DEVICES_DIRECTORY,
    devices: [
      "# The serial ports that boards are plugged into, which its account reads as a member of their group (dialout, or uucp).",
      "DevicePolicy=closed",
      "DeviceAllow=char-ttyACM rw",
      "DeviceAllow=char-ttyUSB rw",
      "DeviceAllow=char-ttyS rw",
      "DeviceAllow=char-ttyAMA rw",
    ],
    // A kind of device whose driver is not loaded as the unit starts is left out of what it allows, and the first board
    // plugged in would load it too late.
    after: ["modprobe@cdc_acm.service", "modprobe@usbserial.service"],
    memory: [
      "# Its limit is its own, never the owner's: speech, where it is set up, holds up to 2 GB in a child, and only that",
      "# child ends when it holds too much.",
      "OOMPolicy=continue",
    ],
    memoryMax: "4G",
    tunables: ["# ProtectKernelTunables= is left out: it may stop bubblewrap, which confines that child, mounting /proc."],
  },
  matter: {
    label: "dev.tavi.matter",
    flag: "--matter",
    name: "Matter server",
    description: "Tavi's server for the home's lights and plugs",
    command: ["matter", "serve"],
    logFiles: ["tavi-matter.log", "tavi-matter.err"],
    writes: "It writes the keys of the home's things and what it knows of each.",
    writable: MATTER_FOLDER,
    // The keys in it are for no group.
    folderMode: "0700",
    // It reaches Bluetooth through the system's own service, and opens no device for it.
    devices: ["PrivateDevices=yes"],
    after: ["bluetooth.service"],
    memory: ["# Its limit is its own, never the owner's: it holds about 300 MB with a few things, and more with each."],
    memoryMax: "1G",
    tunables: ["ProtectKernelTunables=yes"],
  },
} as const satisfies Record<string, Beside>;
export type BesideKind = keyof typeof BESIDE;

/** Why the task of one of these takes no `--log-dir`. */
export const noTaskLogs = (which: BesideKind): string =>
  `a Windows task has no output to send to --log-dir: what the ${BESIDE[which].name} says there is not kept`;

export interface BesideUnitInput extends Omit<RenderServiceUnitInput, "serveArgs" | "systemd"> {
  readonly which: BesideKind;
  /** The owner's unit, which this one starts after, wants and is restarted with. */
  readonly ownerLabel: string;
  /** The web UI's port on this computer; without it the hub's, 8790 unless another is chosen. */
  readonly port?: number;
  /** Of the Matter server: it asks nothing of the internet. */
  readonly isOffline?: true;
  readonly systemd?: Pick<SystemdServiceOptions, "scope" | "user" | "group" | "allowRoot" | "memoryHigh" | "memoryMax">;
}

export function renderBesideUnit(input: BesideUnitInput): string {
  const { which, kind, label, nodePath, executablePath, dataDirectory, logDirectory, ownerLabel, port, isOffline, lowMemory } = input;
  const {
    flag,
    name,
    description,
    command,
    logFiles,
    writes,
    devices,
    after,
    memory,
    memoryMax,
    tunables,
    writable,
    folderMode = "0750",
  }: Beside = BESIDE[which];
  assertUnitText({ nodePath, executablePath, dataDirectory, label, ownerLabel, logDirectory });
  const args = [
    ...command,
    ...(isOffline === true ? ["--offline"] : []),
    ...["--data-dir", dataDirectory],
    ...(port === undefined ? [] : ["--port", String(port)]),
  ];
  if (kind === "task" && logDirectory !== undefined) throw new TaviError("INVALID_INPUT", noTaskLogs(which));
  if (kind === "task") return renderLogonTask(input, args, description);
  const environment = {
    TAVI_SERVICE: "1",
    ...(lowMemory === true ? { NODE_OPTIONS: LOW_MEMORY_NODE_OPTIONS.join(" "), UV_THREADPOOL_SIZE: "2" } : {}),
  };
  if (kind === "launchd")
    return renderLaunchAgent({ label, command: [nodePath, executablePath, ...args], environment, logDirectory, logFiles });

  const { scope = "system", user, group, allowRoot, ...limits } = input.systemd ?? {};
  const system = scope === "system";
  const root = system && (user === undefined || user === "root" || user === "0");
  if (root && allowRoot !== true)
    throw new TaviError(
      "INVALID_INPUT",
      `a root ${name} is refused: pass --user <name> (the account the owner's unit runs as), or --scope user for a systemctl --user unit; --allow-root renders it anyway`,
    );
  const header = system
    ? `# Generated by \`tavi service unit ${flag}\`. Review before installing:
#   sudo cp ${label}.service /etc/systemd/system/${label}.service
#   sudo systemctl daemon-reload && sudo systemctl enable --now ${label}
# It runs as the account of the owner's unit (${ownerLabel}): the data directory is that account's alone.`
    : `# Generated by \`tavi service unit ${flag} --scope user\`. Review before installing:
#   mkdir -p ~/.config/systemd/user && cp ${label}.service ~/.config/systemd/user/
#   systemctl --user daemon-reload && systemctl --user enable --now ${label}
#   loginctl enable-linger "$USER"   # so it runs without a login, and after a reboot`;
  const account = system
    ? [
        ...(root ? [] : [`User=${systemdWord("User=", user ?? "")}`]),
        ...(group === undefined ? [] : [`Group=${systemdWord("Group=", group)}`]),
      ]
    : [];
  const written = writable === undefined ? undefined : join(dataDirectory, writable);
  if (system && written !== undefined && /\s/u.test(written))
    throw new TaviError(
      "INVALID_INPUT",
      `a unit cannot name a folder to write with a space in it: move ${dataDirectory} to a path without`,
    );
  const opened =
    written === undefined
      ? ["ProtectHome=read-only"]
      : [
          // Made before it starts: a folder that is not there then stays closed to it.
          `ExecStartPre=-+/usr/bin/install -d ${root ? "" : `-o ${user ?? ""} `}${group === undefined ? "" : `-g ${group} `}-m ${folderMode} ${systemdPathEscape(written)}`,
          `ReadWritePaths=-${systemdPathEscape(written)}`,
          ...(isUnderHome(written) ? ["# ProtectHome= is left out: the folder it writes is under /home"] : ["ProtectHome=read-only"]),
        ];
  // A user manager's units cannot take the mount directives without a user namespace.
  const confined = system
    ? [
        "PrivateTmp=yes",
        ...devices,
        `# ${writes}`,
        "ProtectSystem=strict",
        ...opened,
        "ProtectKernelModules=yes",
        ...tunables,
        "ProtectControlGroups=yes",
        "RestrictSUIDSGID=yes",
      ]
    : [];
  return `${[
    header,
    "[Unit]",
    `Description=${description}`,
    `After=${[...(system ? ["network-online.target", ...after] : []), `${ownerLabel}.service`].join(" ")}`,
    `Wants=${[...(system ? after : []), `${ownerLabel}.service`].join(" ")}`,
    "# Stopped and restarted with the owner, so an upgrade reaches both.",
    `PartOf=${ownerLabel}.service`,
    "# Tried again for as long as it takes: its port may be another program's for a while.",
    "StartLimitIntervalSec=0",
    "",
    "[Service]",
    "Type=simple",
    ...account,
    `ExecStart=${systemdCommand([nodePath, executablePath, ...args])}`,
    ...Object.entries(environment).map(([name, value]) => `Environment="${name}=${value}"`),
    ...memory,
    ...systemdLimits({ ...(memoryMax === undefined ? {} : { memoryMax }), ...limits }),
    "Restart=always",
    "RestartSec=10",
    ...systemdLogs(logDirectory, logFiles),
    "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK",
    "NoNewPrivileges=yes",
    "LockPersonality=yes",
    "SystemCallArchitectures=native",
    ...confined,
    "",
    "[Install]",
    "# By the owner's unit too: started again after a stop, the owner brings this one back.",
    `WantedBy=${system ? "multi-user.target" : "default.target"} ${ownerLabel}.service`,
  ].join("\n")}\n`;
}
