import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ConfinementPort, SandboxStatus } from "@tavi/contracts";
import { systemChildEnv } from "@tavi/node-kit";
import type { Speech, SpeechOptions, SpeechSetup } from "@tavi/speech";

import { optionalImport, packInstalled } from "../../shared/optional-import.js";
import { createOwnerSandboxHost } from "../sandbox/host.js";

/**
 * The speech engine, opened for whoever speaks or hears with it: the door, for its boards, and the owner, for a chat
 * that reads text into a file. `@tavi/speech` when it is installed, in a confined child that reads the engine and its
 * models, writes nothing and reaches no network. A child is never started unconfined.
 */

type SpeechAddOn = typeof import("@tavi/speech");
/** For whoever has it opened: the package itself is this module's and the door's to name. */
export type { Speech, SpeechLanguage, SpeechOptions, SpeechSetup } from "@tavi/speech";

/** Where it runs. */
export const speechRunsOn = (platform: NodeJS.Platform): boolean => platform === "darwin" || platform === "linux";
export const SPEECH_PLATFORMS = "it runs on macOS and Linux only";
export const SPEECH_ADD_ON_MISSING = "@tavi/speech is not installed (`tavi plugins install speech`)";

/** The add-on, or why there is none here. */
export async function loadSpeechAddOn(platform: NodeJS.Platform): Promise<SpeechAddOn | { readonly refused: string }> {
  if (!speechRunsOn(platform)) return { refused: SPEECH_PLATFORMS };
  if (!packInstalled("@tavi/speech")) return { refused: SPEECH_ADD_ON_MISSING };
  const addOn = await optionalImport<SpeechAddOn>("@tavi/speech", "@tavi/speech", async () => await import("@tavi/speech"));
  return addOn ?? { refused: SPEECH_ADD_ON_MISSING };
}

/** Whether a sandbox runs on this computer, and why not. */
export type SandboxCheck = () => Promise<Pick<SandboxStatus, "tier" | "cause" | "fix">>;

/** Why a sandbox that is not whole keeps the engine from starting. */
export const noSandbox = ({ cause, fix }: Pick<SandboxStatus, "cause" | "fix">): string =>
  `the sandbox does not run here: ${cause ?? "it did not work"}${fix === undefined ? "" : ` (fix: ${fix})`}`;

export interface SpeechEngineOptions {
  readonly setup: SpeechSetup;
  /** What the child may not read, but for its models. */
  readonly dataDirectory: string;
  /** What its child is wrapped in, asked at each start: what is kept from children may have grown since the last. */
  readonly confinement: () => ConfinementPort;
  /** What happened to the child: never a word heard or said. */
  readonly log: (line: string) => void;
  /** Whoever opens it, in the name of the folder its sandbox policy is kept in. */
  readonly name: string;
  /** Nothing is started once this aborts. */
  readonly stopped?: AbortSignal | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly checkSandbox?: SandboxCheck | undefined;
  /** Of the add-on (tests). */
  readonly engine?: SpeechOptions["engine"];
  readonly timing?: SpeechOptions["timing"];
}

/**
 * Starts the engine on `setup`: the engine, why it may not start, or nothing when `stopped` came first. `close` ends its
 * child and takes away what the sandbox was told of it.
 */
export async function openSpeechEngine(
  addOn: SpeechAddOn,
  options: SpeechEngineOptions,
): Promise<Speech | { readonly refused: string } | undefined> {
  const { setup, dataDirectory, confinement, log, name, stopped, platform = process.platform } = options;
  // Nobody may write elsewhere: what the sandbox is told of the child is there while it runs.
  const policies = mkdtempSync(join(tmpdir(), `tavi-${name}-`));
  const letGo = (): void => rmSync(policies, { recursive: true, force: true });
  try {
    // macOS always has its sandbox, and Linux when bubblewrap works there.
    const host: SandboxCheck =
      options.checkSandbox ??
      (platform === "darwin"
        ? async () => ({ tier: "full" })
        : async () => await createOwnerSandboxHost({ dataDirectory: policies }).check());
    const checked = await Promise.race([host(), ...(stopped === undefined ? [] : [once(stopped)])]);
    if (checked === undefined || stopped?.aborted === true) {
      letGo();
      return undefined;
    }
    if (checked.tier !== "full") {
      letGo();
      return { refused: noSandbox(checked) };
    }
    const speech = addOn.openSpeech({
      setup,
      log,
      confine: ({ argv, readRoots }) => {
        // What cleans the temporary folder may have taken it since the last start.
        mkdirSync(policies, { recursive: true, mode: 0o700 });
        return confinement().wrap({
          argv,
          env: systemChildEnv(),
          policyFile: join(policies, "speech.json"),
          policy: { denyRead: [dataDirectory], allowRead: readRoots, allowWrite: [], domains: [], nested: false },
        });
      },
      ...(options.engine === undefined ? {} : { engine: options.engine }),
      ...(options.timing === undefined ? {} : { timing: options.timing }),
    });
    return {
      ...speech,
      close: async () => {
        await speech.close();
        letGo();
      },
    };
  } catch (error) {
    letGo();
    throw error;
  }
}

const once = async (signal: AbortSignal): Promise<undefined> =>
  await new Promise((resolve) => {
    if (signal.aborted) resolve(undefined);
    else signal.addEventListener("abort", () => resolve(undefined), { once: true });
  });
