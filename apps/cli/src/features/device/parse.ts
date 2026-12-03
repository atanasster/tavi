import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";
import { UsageError, dataDirectoryFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";

/** `tavi device setup|test-mic|test-speaker|status`: a spoken device's own checks, run on the device. */
const DEVICE_ACTIONS = ["setup", "test-mic", "test-speaker", "status"] as const;
export type DeviceAction = (typeof DEVICE_ACTIONS)[number];

/** How long `test-mic` listens by default, and at most, in seconds. */
export const DEFAULT_MIC_TEST_SECONDS = 3;
const MAX_MIC_TEST_SECONDS = 30;

/** @public Read through the module namespace by test/cli/usage-text.test.ts, which checks every command's usage. */
export const DEVICE_USAGE = `tavi device <action> [options]

A spoken device: a small board running tavi serve --profile device, with a
sidecar (tavi-device) that hears and speaks. Run these on the device.

Actions:
  setup                      Make the device folder the owner and the sidecar
                             share (0750, its group the sidecar's), and fetch
                             the speech models a manifest lists, each checked
                             against its SHA-256 before it is kept
  test-mic                   Listen for a few seconds and say how loud it was.
                             Nothing is written to disk
  test-speaker               Play a short tone
  status                     The device folder, its endpoint, whether the owner
                             answers on it and how it takes turns, and which
                             models are in place

Options:
  --device-dir <path>        The device folder (default: TAVI_DEVICE_DIR, else
                             <data-dir>/device)
  --group <name>             (setup) The sidecar's group, given the folder
  --manifest <file>          (setup, status) A JSON list of models:
                             {"models":[{"name","url","sha256","file"}]}
  --models <path>            (setup, status) Where the models are kept
                             (default: /var/lib/tavi-device/models)
  --seconds <n>              (test-mic) How long to listen, 1-${String(MAX_MIC_TEST_SECONDS)} (default: ${String(DEFAULT_MIC_TEST_SECONDS)})
  --alsa-device <name>       (test-mic, test-speaker) The ALSA device, such as
                             plughw:1,0 (default: the system's default)
  --format <text|json>       Output format (default: text)
  --data-dir <path>          Data directory (${DATA_DIR_DEFAULT_HELP})
  -h, --help                 Show this help

test-mic and test-speaker use ALSA's arecord and aplay (alsa-utils), on Linux.
`;

export interface DeviceCliOptions {
  readonly action: DeviceAction;
  readonly deviceDirectory?: string;
  readonly group?: string;
  readonly manifest?: string;
  readonly modelsDirectory?: string;
  readonly seconds?: number;
  readonly alsaDevice?: string;
  readonly format?: "text" | "json";
  readonly dataDirectory?: string;
}

/** An account or group name, as `useradd` takes one. */
const ACCOUNT_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,31}$/;
/** An ALSA device name: `default`, `plughw:1,0`, `hw:CARD=Device,DEV=0`. */
const ALSA_DEVICE = /^[A-Za-z0-9_:,.=-]{1,64}$/;

export function parseDevice(argv: readonly string[]): ParsedCommand {
  const [action, ...rest] = argv;
  if (action === "-h" || action === "--help") return { command: "help", usage: DEVICE_USAGE };
  if (action === undefined) throw new UsageError(`device needs an action; expected one of ${DEVICE_ACTIONS.join(", ")}`, DEVICE_USAGE);
  if (!(DEVICE_ACTIONS as readonly string[]).includes(action))
    throw new UsageError(`Unknown device action ${JSON.stringify(action)}; expected ${DEVICE_ACTIONS.join(", ")}`, DEVICE_USAGE);
  const valued: Record<DeviceAction, readonly string[]> = {
    setup: ["--device-dir", "--group", "--manifest", "--models", "--format", "--data-dir"],
    status: ["--device-dir", "--manifest", "--models", "--format", "--data-dir"],
    "test-mic": ["--seconds", "--alsa-device", "--format"],
    "test-speaker": ["--alsa-device", "--format"],
  };
  const args = parseFlags(rest, {
    usage: DEVICE_USAGE,
    valued: [...valued[action as DeviceAction]],
    switches: [],
    unknown: (name) => `device ${action} does not accept ${name}`,
    positional: () => `device ${action} takes no positional arguments`,
  });
  if (args === "help") return { command: "help", usage: DEVICE_USAGE };
  const { flags } = args;
  const format = flags.get("--format");
  if (format !== undefined && format !== "text" && format !== "json") throw new UsageError("--format must be text or json", DEVICE_USAGE);
  const group = flags.get("--group");
  if (group !== undefined && !ACCOUNT_NAME.test(group))
    throw new UsageError("--group must be a group name ([A-Za-z0-9_.-], at most 32)", DEVICE_USAGE);
  const alsaDevice = flags.get("--alsa-device");
  if (alsaDevice !== undefined && !ALSA_DEVICE.test(alsaDevice))
    throw new UsageError("--alsa-device must be an ALSA device name, such as plughw:1,0", DEVICE_USAGE);
  const secondsFlag = flags.get("--seconds");
  const seconds = secondsFlag === undefined ? undefined : Number(secondsFlag);
  if (seconds !== undefined && (!/^\d{1,2}$/.test(secondsFlag ?? "") || seconds < 1 || seconds > MAX_MIC_TEST_SECONDS))
    throw new UsageError(`--seconds must be a whole number from 1 to ${String(MAX_MIC_TEST_SECONDS)}`, DEVICE_USAGE);
  const deviceDirectory = flags.get("--device-dir");
  const manifest = flags.get("--manifest");
  const modelsDirectory = flags.get("--models");
  return {
    command: "device",
    device: {
      action: action as DeviceAction,
      ...(deviceDirectory === undefined ? {} : { deviceDirectory }),
      ...(group === undefined ? {} : { group }),
      ...(manifest === undefined ? {} : { manifest }),
      ...(modelsDirectory === undefined ? {} : { modelsDirectory }),
      ...(seconds === undefined ? {} : { seconds }),
      ...(alsaDevice === undefined ? {} : { alsaDevice }),
      ...(format === undefined ? {} : { format: format as "text" | "json" }),
      ...dataDirectoryFlag(flags),
    },
  };
}
