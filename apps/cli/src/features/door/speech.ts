import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ConfinementPort, SandboxStatus } from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import { systemChildEnv } from "@tavi/node-kit";
import type { Speech, SpeechOptions, SpeechSetup } from "@tavi/speech";
import { z } from "zod";

import { optionalImport, packInstalled } from "../../shared/optional-import.js";
import { createOwnerSandboxHost, offlineOwnerConfinement } from "../sandbox/host.js";

/**
 * Speech for the boards at the door: `@tavi/speech` when it is installed, on the models in the data directory, in a
 * confined child of the door's own. The owner has no part in it: it is told words, and says words.
 */

/** Where the models are, and `speech.json`, which says what each is. */
export const speechDirectory = (dataDirectory: string): string => join(dataDirectory, "speech");
const SETUP_FILE = "speech.json";

/** A file in the folder, by its name alone. */
const file = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,199}$/u, "a plain file name");
const VoiceSchema = z.strictObject({
  model: file,
  tokens: file,
  noiseScale: z.number().min(0).max(2).optional(),
  noiseScaleW: z.number().min(0).max(2).optional(),
  lengthScale: z.number().min(0.25).max(4).optional(),
});
/** `speech.json`. */
const SpeechFilesSchema = z.strictObject({
  recogniser: z.strictObject({ encoder: file, decoder: file, joiner: file, tokens: file }),
  detector: file,
  voices: z.strictObject({ bg: VoiceSchema.optional(), en: VoiceSchema.optional() }),
  /** espeak-ng where the person installed it, and its data when that is not where it was built for. */
  phonemiser: z.strictObject({ program: z.string().startsWith("/"), data: z.string().startsWith("/").optional() }).optional(),
  threads: z.number().int().min(1).max(16).default(2),
});

/** What `speech.json` in `directory` says there is, or undefined when nothing was set up; throws for one that cannot be read. */
export function readSpeechSetup(directory: string): SpeechSetup | undefined {
  const path = join(directory, SETUP_FILE);
  if (!existsSync(path)) return undefined;
  const { recogniser, detector, voices, phonemiser, threads } = SpeechFilesSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  const at = (name: string): string => join(directory, name);
  const voice = (files: z.infer<typeof VoiceSchema> | undefined) =>
    files === undefined ? undefined : definedOnly({ ...files, model: at(files.model), tokens: at(files.tokens) });
  return {
    recogniser: {
      encoder: at(recogniser.encoder),
      decoder: at(recogniser.decoder),
      joiner: at(recogniser.joiner),
      tokens: at(recogniser.tokens),
    },
    detector: at(detector),
    voices: definedOnly({ bg: voice(voices.bg), en: voice(voices.en) }),
    ...(phonemiser === undefined ? {} : { phonemiser: definedOnly(phonemiser) }),
    threads,
  };
}

/** What makes the words of a turn of its sound. */
export type Hearing = Pick<Speech, "hear">;
/** What makes the sound of words. */
export type Speaking = Pick<Speech, "say">;

export interface DoorSpeechOptions {
  readonly dataDirectory: string;
  readonly log: (line: string) => void;
  /** The door stops: nothing is started from then on. */
  readonly stopped?: AbortSignal;
  readonly platform?: NodeJS.Platform;
  readonly confinement?: ConfinementPort;
  /** Whether a sandbox runs on this computer. */
  readonly checkSandbox?: () => Promise<Pick<SandboxStatus, "tier" | "cause" | "fix">>;
  /** Of the add-on (tests). */
  readonly engine?: SpeechOptions["engine"];
  readonly timing?: SpeechOptions["timing"];
}

/**
 * Starts speech, or says in the log why there is none: boards are served without it. Nothing is said when nobody set it
 * up. A child is never started unconfined: it reads what a microphone hears.
 */
export async function openDoorSpeech(options: DoorSpeechOptions): Promise<Speech | undefined> {
  const { dataDirectory, log, stopped, platform = process.platform } = options;
  const none = (why: string): undefined => void log(`door: no speech: ${why}`);
  let setup: SpeechSetup | undefined;
  try {
    setup = readSpeechSetup(speechDirectory(dataDirectory));
  } catch (error) {
    return none(`${join(speechDirectory(dataDirectory), SETUP_FILE)} cannot be read: ${errorMessage(error)}`);
  }
  if (setup === undefined) return undefined;
  if (platform !== "darwin" && platform !== "linux") return none("it runs on macOS and Linux only");
  if (!packInstalled("@tavi/speech")) return none("@tavi/speech is not installed (`tavi plugins install speech`)");
  const addOn = await optionalImport<typeof import("@tavi/speech")>(
    "@tavi/speech",
    "@tavi/speech",
    async () => await import("@tavi/speech"),
  );
  if (addOn === undefined) return none("@tavi/speech is not installed (`tavi plugins install speech`)");
  // The door may write nowhere else: what the sandbox is told of the child is there while it runs.
  const policies = mkdtempSync(join(tmpdir(), "tavi-door-"));
  const letGo = (): void => rmSync(policies, { recursive: true, force: true });
  try {
    // As on the owner: macOS always has its sandbox, and Linux when bubblewrap works there.
    const host: NonNullable<DoorSpeechOptions["checkSandbox"]> =
      options.checkSandbox ??
      (platform === "darwin"
        ? async () => ({ tier: "full" })
        : async () => await createOwnerSandboxHost({ dataDirectory: policies }).check());
    const checked = await Promise.race([host(), ...(stopped === undefined ? [] : [once(stopped)])]);
    if (checked === undefined || stopped?.aborted === true) {
      letGo();
      return undefined;
    }
    const { tier, cause, fix } = checked;
    if (tier !== "full") {
      letGo();
      return none(`the sandbox does not run here: ${cause ?? "it did not work"}${fix === undefined ? "" : ` (fix: ${fix})`}`);
    }
    const speech = addOn.openSpeech({
      setup,
      log: (line) => log(`door: ${line}`),
      confine: ({ argv, readRoots }) => {
        // What cleans the temporary folder may have taken it since the last start.
        mkdirSync(policies, { recursive: true, mode: 0o700 });
        // Made with each start: what the owner keeps from its children may have grown.
        return (options.confinement ?? offlineOwnerConfinement(dataDirectory)).wrap({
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
