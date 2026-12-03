import { SENSOR_EVENTS } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";
import { UsageError, dataDirectoryFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";
import { sensorOf } from "./sensors.js";

/** `tavi device setup|test-mic|test-speaker|status|simulate|simulate-controller`: a spoken device's own checks, run on the device. */
const DEVICE_ACTIONS = ["setup", "test-mic", "test-speaker", "status", "simulate", "simulate-controller"] as const;
export type DeviceAction = (typeof DEVICE_ACTIONS)[number];

/** How long `test-mic` listens by default, and at most, in seconds. */
export const DEFAULT_MIC_TEST_SECONDS = 3;
const MAX_MIC_TEST_SECONDS = 30;
/** The most WAV files one `simulate` takes. */
const MAX_SIMULATED_UTTERANCES = 50;
const APPROVALS = ["button", "voice", "no"] as const;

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
  simulate <wav>...          Talk to the owner as the sidecar would, with no
                             microphone, speaker or models: each WAV is heard
                             by the transcript beside it (hello.wav: hello.txt)
                             and the device's replies are written as WAVs. A
                             sensor:<event> among them (sensor:person.appeared,
                             sensor:person.left, sensor:gesture.wave,
                             sensor:mute.on, sensor:mute.off) is what the
                             device's camera or mute switch reports, in its place
  simulate-controller        Stand in for the device's actuator controller on a
                             socket, until stopped (Ctrl-C): tavi serve
                             --motion-controller <socket> moves it, and it says
                             each goal and how it ended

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
  --out <path>               (simulate) Where the device's speech is written
  --approve <button|voice|no>
                             (simulate) How an approval is answered: the
                             confirm button, a spoken yes (only what voice may
                             approve), or no (default: no)
  --interrupt-after <n>      (simulate) Speak the next WAV over a reply once it
                             has said n chunks (barge-in)
  --camera <picture>         (simulate) A JPEG or PNG the device's camera "sees":
                             what camera.look is answered with
  --listen <socket>          (simulate-controller) The socket to listen on
  --block-after-cm <n>       (simulate-controller) Block a move longer than n cm
                             halfway, as something in the way would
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
  /** (simulate) The WAV files, in order. */
  readonly utterances?: readonly string[];
  readonly outDirectory?: string;
  readonly approve?: (typeof APPROVALS)[number];
  readonly interruptAfter?: number;
  /** (simulate) The picture the simulated camera sees. */
  readonly camera?: string;
  /** (simulate-controller) The socket it listens on. */
  readonly listen?: string;
  /** (simulate-controller) A move longer than this is blocked halfway. */
  readonly blockAfterCm?: number;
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
    simulate: ["--device-dir", "--out", "--approve", "--interrupt-after", "--camera", "--format", "--data-dir"],
    "simulate-controller": ["--listen", "--block-after-cm"],
  };
  const args = parseFlags(rest, {
    usage: DEVICE_USAGE,
    valued: [...valued[action as DeviceAction]],
    switches: [],
    unknown: (name) => `device ${action} does not accept ${name}`,
    positional: (token, taken) =>
      action !== "simulate"
        ? `device ${action} takes no positional arguments`
        : taken.length >= MAX_SIMULATED_UTTERANCES
          ? `device simulate takes at most ${String(MAX_SIMULATED_UTTERANCES)} WAV files`
          : /\.wav$/i.test(token) || sensorOf(token) !== undefined
            ? undefined
            : `device simulate takes WAV files and sensor:<event> (${SENSOR_EVENTS.join(", ")}), received ${JSON.stringify(token)}`,
  });
  if (args === "help") return { command: "help", usage: DEVICE_USAGE };
  const { flags, positionals } = args;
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
  const approve = flags.get("--approve");
  if (approve !== undefined && !(APPROVALS as readonly string[]).includes(approve))
    throw new UsageError("--approve must be button, voice or no", DEVICE_USAGE);
  const interruptFlag = flags.get("--interrupt-after");
  if (interruptFlag !== undefined && !/^[1-9]\d{0,2}$/.test(interruptFlag))
    throw new UsageError("--interrupt-after must be a whole number of chunks from 1 to 999", DEVICE_USAGE);
  const listen = flags.get("--listen");
  if (action === "simulate-controller" && (listen === undefined || listen === ""))
    throw new UsageError("device simulate-controller needs --listen <socket>", DEVICE_USAGE);
  const blockFlag = flags.get("--block-after-cm");
  if (blockFlag !== undefined && !/^[1-9]\d{0,2}$/.test(blockFlag))
    throw new UsageError("--block-after-cm must be a whole number of centimetres from 1 to 999", DEVICE_USAGE);
  const outDirectory = flags.get("--out");
  if (action === "simulate" && (positionals.length === 0 || outDirectory === undefined))
    throw new UsageError("device simulate needs WAV files and --out <path>", DEVICE_USAGE);
  return {
    command: "device",
    device: {
      action: action as DeviceAction,
      ...definedOnly({
        deviceDirectory: flags.get("--device-dir"),
        group,
        manifest: flags.get("--manifest"),
        modelsDirectory: flags.get("--models"),
        seconds,
        alsaDevice,
        utterances: action === "simulate" ? positionals : undefined,
        outDirectory,
        approve: approve as (typeof APPROVALS)[number] | undefined,
        interruptAfter: interruptFlag === undefined ? undefined : Number(interruptFlag),
        camera: flags.get("--camera"),
        listen,
        blockAfterCm: blockFlag === undefined ? undefined : Number(blockFlag),
        format: format as "text" | "json" | undefined,
      }),
      ...dataDirectoryFlag(flags),
    },
  };
}
