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
  /** The model's name as it is served (`--alias`) and connected. */
  readonly alias: string;
  /** Whether this is WSL, whose memory is its VM's, not the machine's. */
  readonly wsl: boolean;
  /** A 2 or 4 GB board's tier: its one model is made the default too, so Home reads the camera with it. */
  readonly board: boolean;
}

/**
 * The port the vision model is served on: not llama.cpp's own default, and not the `llamacpp` preset's 9931, which a
 * chat model's server (or llama-swap) may hold already (SER8 QA).
 */
export const VISION_PORT = 9941;
/** The connection the vision model is added as: its own, beside the chat model's, never the default. */
export const VISION_CONNECTION_ID = "vision";

/** A choice's served name: its label in lower case, words joined by hyphens (`Qwen3.5 2B` → `qwen3.5-2b`). */
export const visionAliasOf = (choice: VisionModelChoice): string => choice.label.toLowerCase().replaceAll(/\s+/g, "-");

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
  /** WSL: its memory is what the VM is given, so the tier read from it may be smaller than the machine's. */
  readonly wsl?: boolean;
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
  const alias = visionAliasOf(choice);
  // A 2 or 4 GB board runs one model, which is its chat's and Home's: the camera's frames go to Home's own model, never
  // through the `vision` role, so there the model is made the default as well.
  const board = tier === "2gb" || tier === "4gb";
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
      `llama-server -m ${path(choice.model)} --mmproj ${path(choice.projector)} -c ${String(VISION_CONTEXT_TOKENS[tier])} --port ${String(VISION_PORT)} --alias ${alias} --jinja`,
      // A connection of its own, and the `vision` role: above a board's tiers the chat model and the default stay as they are.
      `tavi models add ${VISION_CONNECTION_ID} --base-url http://127.0.0.1:${String(VISION_PORT)}/v1 --model ${alias} --local-only`,
      `tavi models set-role vision --connection ${VISION_CONNECTION_ID} --model ${alias}`,
      ...(board ? [`tavi models set-default --connection ${VISION_CONNECTION_ID} --model ${alias}`] : []),
    ],
    alias,
    board,
    wsl: machine.wsl === true,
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
    ...(plan.wsl
      ? [
          `This is WSL: it reads the memory WSL gives its VM (set in .wslconfig), not the machine's. Name the machine's tier with --tier, or run \`tavi setup vision\` where the model will run.`,
        ]
      : []),
    "",
    plan.board
      ? `Fetch it, check it against its pinned SHA-256, serve it on port ${String(VISION_PORT)} with a ${String(plan.contextTokens / 1024)}K context (enough for the compact tools of the device profile, not Tavi's full tools), and connect it as the board's one model: the vision role and the default, so Home reads the camera's pictures with it:`
      : `Fetch it, check it against its pinned SHA-256, serve it on port ${String(VISION_PORT)} with a ${String(plan.contextTokens / 1024)}K context, and connect it as a connection of its own, bound to the vision role, which describes pictures for a chat whose model reads none (your chat model and default stay as they are):`,
    ...plan.commands.map((command) => `  ${command}`),
    "",
    ...(plan.board
      ? [
          `Home keeps a model of its own once it has one: if \`tavi doctor\`'s Vision line names another, change Home's with \`/model ${VISION_CONNECTION_ID} ${plan.alias}\` in Home, which set-default does not touch.`,
        ]
      : [
          "If the chat model's server uses the same GPU, add `-ngl 0 --no-mmproj-offload` to llama-server to run the vision model on the CPU: two models loading into one GPU can run it out of memory.",
          "A device's camera shows its pictures to Home's own model, not the vision role: to look through a camera, Home's model must read images itself.",
        ]),
    "",
    `Then measure it: \`tavi setup vision --connection ${VISION_CONNECTION_ID}\` (or \`tavi models bench --vision ${VISION_CONNECTION_ID}\`); a device's glance is sized to what Home's model reads within camera.glanceBudgetMs.`,
  ];
}
