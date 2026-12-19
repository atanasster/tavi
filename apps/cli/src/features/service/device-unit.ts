import { TaviError } from "@tavi/contracts";

import { deviceFolderProblem, hasUnsafeUnitChar } from "./unit.js";

/**
 * The systemd unit for a spoken device's sidecar (`tavi-device`), which hears
 * and speaks for `tavi serve --profile device`. It runs as an account of its
 * own whose only devices are the sound and video ones, with no network at all
 * (it reaches the owner through the device folder's Unix socket), and nothing
 * it may write but its own state folder, where its models are kept. Two kinds
 * of hardware are opt-in: the GPIO chip (a button, an LED) and the USB control
 * interface of a microphone array, each given to the sidecar's group by a udev
 * rule the unit's header prints.
 */

export const DEFAULT_DEVICE_SIDECAR_LABEL = "dev.tavi.device";
export const DEFAULT_DEVICE_SIDECAR_PATH = "/usr/local/bin/tavi-device";
export const DEFAULT_DEVICE_DIRECTORY = "/run/tavi-device";
/** The sidecar's account and group, which the device folder is given. */
export const DEFAULT_DEVICE_ACCOUNT = "tavi-device";

export interface DeviceSidecarUnitInput {
  readonly label: string;
  /** The owner's unit, which the sidecar starts after and wants. */
  readonly ownerLabel: string;
  readonly sidecarPath: string;
  readonly deviceDirectory: string;
  readonly user: string;
  readonly group: string;
  /** `--gpio`: the GPIO chip's character devices (`/dev/gpiochip*`). */
  readonly gpio?: boolean;
  /** `--usb-array`: a microphone array's USB control interface, by its USB ids (four hex digits each). */
  readonly usbArray?: { readonly vendor: string; readonly product: string };
}

const USB_ID = /^[0-9a-f]{4}$/;

/** The udev rules that give the sidecar's group the hardware it opted into, one per line. */
function hardwareRules(input: DeviceSidecarUnitInput): readonly string[] {
  const rules: string[] = [];
  if (input.gpio === true) rules.push(`SUBSYSTEM=="gpio", KERNEL=="gpiochip*", GROUP:="${input.group}", MODE:="0660"`);
  if (input.usbArray !== undefined)
    rules.push(
      `SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="${input.usbArray.vendor}", ATTR{idProduct}=="${input.usbArray.product}", GROUP:="${input.group}", MODE:="0660"`,
    );
  return rules;
}

/** Why `value` is not a path systemd takes as one word (absolute, no whitespace, quote, escape or specifier); undefined when it is. */
export function unitPathProblem(value: string): string | undefined {
  if (!value.startsWith("/")) return "not absolute";
  if (hasUnsafeUnitChar(value) || /[\s%$"'\\]/.test(value)) return "a character systemd reads as more than itself";
  return undefined;
}

/** Whether `arg` is one word of a model server's `ExecStart=`: no whitespace, quotes, `%`, `$` or backslash. */
export const isServerArgWord = (arg: string): boolean => arg !== "" && !hasUnsafeUnitChar(arg) && !/[\s%$"'\\]/.test(arg);

/** A path systemd takes as one word: absolute, no whitespace, nothing that breaks a line. */
function unitPath(name: string, value: string): string {
  if (unitPathProblem(value) !== undefined)
    throw new TaviError(
      "INVALID_INPUT",
      `${name} must be an absolute path with no whitespace, quotes, %, $, backslash or control characters, received ${JSON.stringify(value)}`,
    );
  return value;
}

/**
 * What a device's unit of its own (the sidecar's, the screen's) checks of its input: the device folder, each name as
 * systemd takes it, and an account that is not root.
 */
function checkDeviceUnit(
  who: string,
  input: { readonly label: string; readonly ownerLabel: string; readonly user: string; readonly deviceDirectory: string },
  group: string,
): void {
  const problem = deviceFolderProblem(input.deviceDirectory);
  if (problem !== undefined) throw new TaviError("INVALID_INPUT", problem);
  for (const [name, value] of [
    ["--label", input.label],
    ["the owner's label", input.ownerLabel],
    ["--user", input.user],
    ["--device-group", group],
  ] as const)
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(value)) throw new TaviError("INVALID_INPUT", `${name} must match [A-Za-z0-9._-]{1,64}`);
  if (input.user === "root" || input.user === "0")
    throw new TaviError("INVALID_INPUT", `the ${who} never runs as root: --user names its own account`);
}

export function renderDeviceSidecarUnit(input: DeviceSidecarUnitInput): string {
  const sidecar = unitPath("--sidecar", input.sidecarPath);
  checkDeviceUnit("sidecar", input, input.group);
  const folder = input.deviceDirectory;
  if (input.usbArray !== undefined && !(USB_ID.test(input.usbArray.vendor) && USB_ID.test(input.usbArray.product)))
    throw new TaviError("INVALID_INPUT", "--usb-array takes <vendor>:<product>, four lowercase hex digits each");
  const rules = hardwareRules(input);
  const rulesHeader =
    rules.length === 0
      ? ""
      : `# The hardware it opted into is made its group's by udev. Save these lines, without their leading "#   ", as
# /etc/udev/rules.d/60-${input.label}.rules, then run: sudo udevadm control --reload && sudo udevadm trigger
${rules.map((rule) => `#   ${rule}`).join("\n")}
`;
  const hardwareAllow = [
    ...(input.gpio === true ? ["DeviceAllow=char-gpiochip rw"] : []),
    ...(input.usbArray !== undefined ? ["DeviceAllow=char-usb_device rw"] : []),
  ];
  return `# Generated by \`tavi service unit --device\`. Review before installing:
#   sudo useradd --system --no-create-home --shell /usr/sbin/nologin --user-group --groups audio,video ${input.user}
#   sudo cp ${input.label}.service /etc/systemd/system/${input.label}.service
#   sudo systemctl daemon-reload && sudo systemctl enable --now ${input.label}
# The owner's unit makes ${folder} for it: render that one with
#   tavi service unit --device-dir ${folder} --device-group ${input.group}
# so its user is in group ${input.group} and the owner opens its device endpoint there.
${rulesHeader}[Unit]
Description=Tavi device sidecar (hears and speaks for tavi serve)
After=${input.ownerLabel}.service sound.target
Wants=${input.ownerLabel}.service

[Service]
Type=simple
User=${input.user}
Group=${input.group}
SupplementaryGroups=audio video
ExecStart=${sidecar} --device-dir ${folder} --models /var/lib/tavi-device/models
Environment=TAVI_DEVICE_DIR=${folder}
Restart=always
RestartSec=2
# The audio path is the last thing the kernel kills under memory pressure, and runs first: the sidecar may give
# its audio thread real-time priority (SCHED_FIFO, at most 20) without being root.
OOMScoreAdjust=-900
CPUWeight=500
LimitRTPRIO=20
# Its models live here; nothing else is writable.
StateDirectory=tavi-device
StateDirectoryMode=0750
# No network: the owner is a Unix socket away. A USB array's control adds netlink, which libusb listens on for hotplug.
PrivateNetwork=yes
RestrictAddressFamilies=AF_UNIX${input.usbArray === undefined ? "" : " AF_NETLINK"}
# The sound and video devices, the hardware opted into with --gpio and --usb-array, and no others.
DevicePolicy=closed
DeviceAllow=char-alsa rw
DeviceAllow=char-video4linux rw
${hardwareAllow.map((line) => `${line}\n`).join("")}NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelModules=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LockPersonality=yes
SystemCallArchitectures=native

[Install]
WantedBy=multi-user.target
`;
}

export const DEFAULT_DISPLAY_LABEL = "dev.tavi.display";
export const DEFAULT_DISPLAY_RENDERER_PATH = "/usr/local/bin/tavi-display";
/** The display's account, and its own group, which the panel and the touch device are given. */
export const DEFAULT_DISPLAY_ACCOUNT = "tavi-display";

export interface DisplayUnitInput {
  readonly label: string;
  /** The owner's unit, which the display starts after and wants. */
  readonly ownerLabel: string;
  readonly rendererPath: string;
  readonly deviceDirectory: string;
  /** Its account; its own group, of the same name, is given the panel and the touch device. */
  readonly user: string;
  /** The device folder's group: the display reaches the owner's socket through it. */
  readonly deviceGroup: string;
}

/**
 * The systemd unit for a device's screen (`tavi-display`), a renderer that draws the scene the owner sends it. It
 * runs as an account of its own, in the device folder's group so it reaches the owner's socket, with the panel (DRM)
 * and the touch screen and nothing else: no sound, no camera (it is not in the video group, which on most boards
 * opens the cameras too), no network, nothing it may write. Its own group is given the panel and the touch screen by
 * the udev rules its header prints; the sidecar, in the device folder's group only, is not.
 */
export function renderDisplayUnit(input: DisplayUnitInput): string {
  const renderer = unitPath("--renderer", input.rendererPath);
  checkDeviceUnit("display", input, input.deviceGroup);
  const folder = input.deviceDirectory;
  if (input.user === input.deviceGroup)
    throw new TaviError("INVALID_INPUT", "the display's account needs a group of its own, apart from the device folder's (--device-group)");
  const own = input.user;
  return `# Generated by \`tavi service unit --display\`. Review before installing:
#   sudo useradd --system --no-create-home --shell /usr/sbin/nologin --user-group --groups ${input.deviceGroup} ${own}
#   sudo cp ${input.label}.service /etc/systemd/system/${input.label}.service
#   sudo systemctl daemon-reload && sudo systemctl enable --now ${input.label}
# The panel and the touch screen are made its group's by udev. Save these lines, without their leading "#   ", as
# /etc/udev/rules.d/70-${input.label}.rules (after 60-input-id.rules, which marks a touch screen), then run: sudo udevadm control --reload && sudo udevadm trigger
#   SUBSYSTEM=="drm", KERNEL=="card[0-9]*", GROUP:="${own}", MODE:="0660"
#   SUBSYSTEM=="input", KERNEL=="event*", ENV{ID_INPUT_TOUCHSCREEN}=="1", GROUP:="${own}", MODE:="0660"
# The owner's unit makes ${folder}: render that one with
#   tavi service unit --device-dir ${folder} --device-group ${input.deviceGroup}
[Unit]
Description=Tavi device screen (draws what tavi serve shows)
After=${input.ownerLabel}.service
Wants=${input.ownerLabel}.service

[Service]
Type=simple
User=${own}
Group=${input.deviceGroup}
SupplementaryGroups=${own}
ExecStart=${renderer} --device-dir ${folder}
Environment=TAVI_DEVICE_DIR=${folder}
Restart=always
RestartSec=2
# No network: the owner is a Unix socket away.
PrivateNetwork=yes
RestrictAddressFamilies=AF_UNIX
# The panel and the touch screen (by class: udev gives its group only the touch screen among the input devices), and
# no others: no sound, no camera. For a renderer that draws in software into the panel's own buffer, as the display's
# master (nothing else, no compositor or boot splash, holding the panel), and reads the touch screen's event device
# by its path: no GPU render node, and no udev monitor (which would need netlink).
DevicePolicy=closed
DeviceAllow=char-drm rw
DeviceAllow=char-input rw
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelModules=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LockPersonality=yes
SystemCallArchitectures=native

[Install]
WantedBy=multi-user.target
`;
}

/** The local model servers `tavi service unit --model-server` renders a unit for. */
export const MODEL_SERVERS = ["llama", "ollama"] as const;
export type ModelServer = (typeof MODEL_SERVERS)[number];

/** Each server's unit label, binary and account by default, and the loopback port the matching setup preset reads. */
export const MODEL_SERVER_DEFAULTS: Readonly<
  Record<ModelServer, { readonly label: string; readonly serverPath: string; readonly port: number; readonly preset: string }>
> = {
  llama: { label: "dev.tavi.llama", serverPath: "/usr/local/bin/llama-server", port: 9931, preset: "llamacpp" },
  ollama: { label: "dev.tavi.ollama", serverPath: "/usr/local/bin/ollama", port: 11434, preset: "ollama" },
};
export const DEFAULT_MODEL_ACCOUNT = "tavi-model";

export interface ModelServerUnitInput {
  readonly server: ModelServer;
  readonly label: string;
  /** The owner's unit, which this one starts before. */
  readonly ownerLabel: string;
  readonly serverPath: string;
  /** llama: the GGUF model, required. */
  readonly modelFile?: string;
  /** More of the server's own arguments (llama: `--mmproj …`, `-c 16384`), each one word. */
  readonly serverArgs?: readonly string[];
  readonly user: string;
}

/**
 * The systemd unit for the model server a device's owner talks to on this board: `llama-server`, or Ollama. It runs
 * as an account of its own, listening on loopback only at the port the matching `tavi setup` preset reads, restarted
 * whenever it stops (`Restart=always`), and ordered before the owner (`Before=`), whose own unit should name it in
 * `--after-unit` so the first turn after a boot finds the model loaded. It keeps the default OOM score (0): under
 * memory pressure the kernel kills it before the owner (`-500`) and the sidecar (`-900`), so a device that stops
 * thinking can still say so, and systemd starts it again.
 */
export function renderModelServerUnit(input: ModelServerUnitInput): string {
  const server = unitPath("--server", input.serverPath);
  const defaults = MODEL_SERVER_DEFAULTS[input.server];
  for (const [name, value] of [
    ["--label", input.label],
    ["--owner-label", input.ownerLabel],
  ] as const)
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(value)) throw new TaviError("INVALID_INPUT", `${name} must match [A-Za-z0-9._-]{1,64}`);
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,31}$/.test(input.user))
    throw new TaviError("INVALID_INPUT", "the model server's account must be an account name ([A-Za-z0-9_.-], at most 32)");
  if (input.user === "root" || input.user === "0")
    throw new TaviError("INVALID_INPUT", "the model server never runs as root: give it an account of its own (--user)");
  const extra = input.serverArgs ?? [];
  for (const arg of extra)
    if (!isServerArgWord(arg))
      throw new TaviError(
        "INVALID_INPUT",
        `--server-arg must be one word with no quotes, %, $ or backslash, received ${JSON.stringify(arg)}`,
      );
  // The unit says where the server listens, and the setup preset connects there: a port or host of the operator's would
  // override it on the command line while the comment, and the preset, kept the old one.
  const listen = extra.find((arg) => /^--(?:port|host)(?:=|$)/.test(arg));
  if (listen !== undefined)
    throw new TaviError(
      "INVALID_INPUT",
      `--server-arg ${listen.split("=")[0] ?? listen} is refused: the unit listens on 127.0.0.1:${String(defaults.port)}, where \`tavi setup --preset ${defaults.preset}\` connects. If another server holds that port, stop it, or run this one by hand`,
    );
  const state = `/var/lib/${input.label}`;
  let exec: string;
  let environment: string[];
  let network: string;
  if (input.server === "llama") {
    if (input.modelFile === undefined)
      throw new TaviError("INVALID_INPUT", "llama-server needs its model: --model-file <path to the .gguf>");
    const model = unitPath("--model-file", input.modelFile);
    exec = [server, "-m", model, "--host", "127.0.0.1", "--port", String(defaults.port), ...extra].join(" ");
    environment = [];
    // It serves on loopback, and reaches nothing else.
    network = "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6\nIPAddressAllow=localhost\nIPAddressDeny=any";
  } else {
    if (input.modelFile !== undefined)
      throw new TaviError("INVALID_INPUT", "--model-file is llama-server's: Ollama pulls its models (ollama pull)");
    exec = [server, "serve", ...extra].join(" ");
    environment = [
      `Environment=OLLAMA_HOST=127.0.0.1:${String(defaults.port)}`,
      `Environment=OLLAMA_MODELS=${state}/models`,
      `Environment=HOME=${state}`,
    ];
    // `ollama pull` downloads through the server: it needs the network.
    network = "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6";
  }
  const pull =
    input.server === "ollama" ? `\n# Then fetch a model with: OLLAMA_HOST=127.0.0.1:${String(defaults.port)} ollama pull <model>` : "";
  // ProtectHome=read-only, and a home usually closed to other accounts: a model there is one it cannot load.
  // A path given as `--flag=/home/…` (a projector, say) counts as one given apart.
  const inHome = [input.modelFile, ...extra]
    .map((argument) => (argument !== undefined && /^--?[^=/]+=/.test(argument) ? argument.slice(argument.indexOf("=") + 1) : argument))
    .filter((path): path is string => path !== undefined && (path.startsWith("/home/") || path.startsWith("/root/")));
  const llamaNotes =
    input.server === "llama"
      ? `${inHome
          .map(
            (path) =>
              `\n# WARNING: ${path} is in a home folder, which ${input.user} usually cannot read: move it under /var/lib or /opt, readable by ${input.user}.`,
          )
          .join("")}\n# A vision model also needs its projector: --server-arg=--mmproj --server-arg=<path to the mmproj .gguf>`
      : "";
  return `# Generated by \`tavi service unit --model-server ${input.server}\`. Review before installing:
#   sudo useradd --system --no-create-home --shell /usr/sbin/nologin --user-group ${input.user}
#   sudo cp ${input.label}.service /etc/systemd/system/${input.label}.service
#   sudo systemctl daemon-reload && sudo systemctl enable --now ${input.label}${pull}${llamaNotes}
# It listens on 127.0.0.1:${String(defaults.port)}, where \`tavi setup --preset ${defaults.preset}\` connects. Start the owner after it:
#   tavi service unit --after-unit ${input.label}.service …
[Unit]
Description=Model server for tavi serve (${input.server === "llama" ? "llama-server" : "Ollama"})
After=network.target
Before=${input.ownerLabel}.service
# A server that fails at every start (a missing model file, a model too big to load) stops after 5 tries in 10 minutes
# rather than restart forever, as the owner's does; \`systemctl reset-failed\` and a start starts it again.
StartLimitIntervalSec=600
StartLimitBurst=5

[Service]
Type=simple
User=${input.user}
Group=${input.user}
ExecStart=${exec}
${environment.length === 0 ? "" : `${environment.join("\n")}\n`}StateDirectory=${input.label}
StateDirectoryMode=0700
Restart=always
RestartSec=2
# The default score, said out loud: under memory pressure the kernel kills this before the owner and the sidecar.
OOMScoreAdjust=0
${network}
NoNewPrivileges=yes
PrivateTmp=yes
# No devices: a CPU build needs none. A build that runs on the GPU needs its device: drop this line, or allow it.
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=read-only
ProtectKernelModules=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LockPersonality=yes
SystemCallArchitectures=native

[Install]
WantedBy=multi-user.target
`;
}
