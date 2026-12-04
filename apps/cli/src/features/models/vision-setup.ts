import { join } from "node:path";

import { VISION_MODELS, visionFileUrl, visionTierOf, type VisionModelChoice, type VisionModelFile, type VisionTier } from "@tavi/contracts";

/**
 * `tavi setup vision`: the small vision model for this machine's memory (`VISION_MODELS`), the commands that fetch it,
 * check it and serve it with `llama-server`, and how to connect it. Read from the machine alone: nothing is
 * downloaded or started here. Given a connection, the command then benches it (`tavi models bench --vision`), which
 * sizes a camera glance to what the model reads within the budget.
 */

export interface VisionSetupPlan {
  readonly tier: VisionTier;
  /** Whether the tier was read from the machine or named with `--tier`. */
  readonly tierFrom: "memory" | "flag";
  readonly memoryGiB: number;
  readonly platform: string;
  readonly choice: VisionModelChoice;
  /** Where the files go. */
  readonly directory: string;
  /** The context `llama-server` is started with. */
  readonly contextTokens: number;
  /** The shell commands (PowerShell on Windows), in order: fetch, check, serve, connect. */
  readonly commands: readonly string[];
}

/**
 * The `llama-server` context a tier's model is served with. A board of 2 or 4 GB runs the device profile, whose compact
 * tools and one picture fit 16K; a larger machine is offered Tavi's full tools, which need 48K or more.
 */
const VISION_CONTEXT_TOKENS: Readonly<Record<VisionTier, number>> = { "2gb": 16_384, "4gb": 16_384, "8gb": 65_536, "16gb": 65_536 };

/** A path or value as one shell word: single-quoted, a quote inside closed and escaped (POSIX), or doubled (PowerShell). */
const quoted = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
const quotedForPowerShell = (value: string): string => `'${value.replaceAll("'", "''")}'`;

/** The plan for a machine with `totalBytes` of memory, or for `tier` when one is named. */
export function visionSetupPlan(machine: {
  readonly totalBytes: number;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly dataDirectory: string;
  readonly tier?: VisionTier;
}): VisionSetupPlan {
  const tier = machine.tier ?? visionTierOf(machine.totalBytes);
  const choice = VISION_MODELS[tier];
  const directory = join(machine.dataDirectory, "vision", "models");
  const windows = machine.platform === "win32";
  const word = windows ? quotedForPowerShell : quoted;
  const path = (file: VisionModelFile): string => word(join(directory, file.name));
  // Each checks the file against the pinned sum: PowerShell's Get-FileHash on Windows, `shasum` on macOS and
  // `sha256sum` on Linux, the last two reading "<sum>  <path>" and saying OK or FAILED.
  const check = (file: VisionModelFile): string => {
    if (windows) return `if ((Get-FileHash -Algorithm SHA256 ${path(file)}).Hash -ne '${file.sha256}') { throw 'FAILED: ${file.name}' }`;
    const line = quoted(`${file.sha256}  ${join(directory, file.name)}`);
    return machine.platform === "darwin" ? `echo ${line} | shasum -a 256 -c -` : `echo ${line} | sha256sum -c -`;
  };
  const files = [choice.model, choice.projector];
  return {
    tier,
    tierFrom: machine.tier === undefined ? "memory" : "flag",
    memoryGiB: Math.round((machine.totalBytes / 1024 ** 3) * 10) / 10,
    platform: `${machine.platform}-${machine.arch}`,
    choice,
    directory,
    contextTokens: VISION_CONTEXT_TOKENS[tier],
    commands: [
      windows ? `New-Item -ItemType Directory -Force -Path ${word(directory)}` : `mkdir -p ${word(directory)}`,
      ...files.map((file) => `${windows ? "curl.exe" : "curl"} -fL -o ${path(file)} ${visionFileUrl(choice, file)}`),
      ...files.map(check),
      `llama-server -m ${path(choice.model)} --mmproj ${path(choice.projector)} -c ${String(VISION_CONTEXT_TOKENS[tier])}`,
      "tavi setup --non-interactive --preset llamacpp",
    ],
  };
}

const megabytes = (bytes: number): string => `${String(Math.round(bytes / 1_000_000))} MB`;

/** The plan in words, for the terminal. */
export function visionSetupLines(plan: VisionSetupPlan): readonly string[] {
  const { choice } = plan;
  return [
    `This machine: ${plan.platform}, ${String(plan.memoryGiB)} GiB of memory: the ${plan.tier} tier${plan.tierFrom === "flag" ? " (named with --tier)" : ""}.`,
    `Vision model: ${choice.label} (${choice.licence}), from ${choice.repository}: ${choice.model.name} (${megabytes(choice.model.bytes)}) and its projector ${choice.projector.name} (${megabytes(choice.projector.bytes)}).`,
    ...(choice.measured
      ? []
      : [
          "Provisional: not yet run on a board of this tier, so nothing is claimed about how fast it reads. `tavi models bench --vision` measures it on yours.",
        ]),
    "",
    `Fetch it, check it against its pinned SHA-256, serve it with a ${String(plan.contextTokens / 1024)}K context${plan.contextTokens < 49_152 ? " (enough for the compact tools of the device profile, not Tavi's full tools)" : ""}, and connect it:`,
    ...plan.commands.map((command) => `  ${command}`),
    "",
    "Then measure it: `tavi setup vision --connection <id>` (or `tavi models bench --vision <id>`), and a device's glance is sized to what it reads within camera.glanceBudgetMs.",
  ];
}
