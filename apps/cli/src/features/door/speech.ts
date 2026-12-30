import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ConfinementPort, SandboxStatus } from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import { systemChildEnv } from "@tavi/node-kit";
import type { Speech, SpeechOptions, SpeechSetup } from "@tavi/speech";

import { optionalImport, packInstalled } from "../../shared/optional-import.js";
import { createOwnerSandboxHost, offlineOwnerConfinement } from "../sandbox/host.js";
import { type Espeak, espeakInstall, espeakOf, findEspeak } from "./espeak.js";
import { readSpeechFiles, SPEECH_SETUP_FILE, speechDirectory, whyNot } from "./speech-files.js";

/**
 * Speech for the boards at the door: `@tavi/speech` when it is installed, on the models in the data directory, in a
 * confined child of the door's own. The owner has no part in it: it is told words, and says words.
 */

/** What the engine is started with, by what `speech.json` names; undefined when nothing was set up. Throws for one that cannot be read. */
export function readSpeechSetup(directory: string): SpeechSetup | undefined {
  const files = readSpeechFiles(directory);
  if (files === undefined) return undefined;
  const { recogniser, detector, voices, moreVoices = {}, phonemiser, threads } = files;
  const at = (name: string): string => join(directory, name);
  const voice = (of: NonNullable<typeof voices.bg>) => definedOnly({ ...of, model: at(of.model), tokens: at(of.tokens) });
  return {
    ...(recogniser === undefined || detector === undefined
      ? {}
      : {
          recogniser: definedOnly({
            encoder: at(recogniser.encoder),
            weights: recogniser.weights === undefined ? undefined : at(recogniser.weights),
            decoder: at(recogniser.decoder),
            joiner: at(recogniser.joiner),
            tokens: at(recogniser.tokens),
          }),
          detector: at(detector),
        }),
    voices: {
      ...(voices.bg === undefined ? {} : { bg: voice(voices.bg) }),
      ...(voices.en === undefined ? {} : { en: voice(voices.en) }),
    },
    moreVoices: Object.fromEntries(Object.entries(moreVoices).map(([name, { lang, ...of }]) => [name, { ...voice(of), lang }])),
    ...(phonemiser === undefined ? {} : { phonemiser: definedOnly(phonemiser) }),
    threads,
  };
}

/** What makes the words of a turn of its sound. */
export type Hearing = Pick<Speech, "hear">;
/** What makes the sound of words. */
export type Speaking = Pick<Speech, "say">;
/** What the door has of speech: it may hear and not speak, where nothing makes phonemes or no voice was set up. */
export type DoorSpeech = Hearing & Partial<Speaking>;
export const canSpeak = (speech: DoorSpeech): speech is Hearing & Speaking => speech.say !== undefined;
/** One engine. */
type Opened = DoorSpeech & Pick<Speech, "close">;

export interface DoorSpeechOptions {
  readonly dataDirectory: string;
  readonly log: (line: string) => void;
  /** The door stops: nothing is started from then on. */
  readonly stopped?: AbortSignal;
  readonly platform?: NodeJS.Platform;
  readonly confinement?: ConfinementPort;
  /** Whether a sandbox runs on this computer. */
  readonly checkSandbox?: () => Promise<Pick<SandboxStatus, "tier" | "cause" | "fix">>;
  /** espeak-ng on this computer, for a `speech.json` that does not name it. */
  readonly espeak?: () => Espeak | undefined;
  /** Of the add-on (tests). */
  readonly engine?: SpeechOptions["engine"];
  readonly timing?: SpeechOptions["timing"];
}

/**
 * Starts speech, or says in the log why there is none: boards are served without it. Nothing is said when nobody set it
 * up. A child is never started unconfined: it reads what a microphone hears.
 */
export async function openDoorSpeech(options: DoorSpeechOptions): Promise<Opened | undefined> {
  const { dataDirectory, log, stopped, platform = process.platform, espeak = findEspeak } = options;
  const none = (why: string): undefined => void log(`door: no speech: ${why}`);
  let setup: SpeechSetup | undefined;
  try {
    setup = readSpeechSetup(speechDirectory(dataDirectory));
  } catch (error) {
    return none(`${join(speechDirectory(dataDirectory), SPEECH_SETUP_FILE)} cannot be read: ${whyNot(error)}`);
  }
  if (setup === undefined) return undefined;
  // A board is spoken to first: with voices alone there is nothing for the door to do.
  if (setup.recogniser === undefined)
    return none("only voices were set up, so no board can be heard (`tavi setup speech`, without --voices, lists what hears them)");
  if (platform !== "darwin" && platform !== "linux") return none("it runs on macOS and Linux only");
  if (!packInstalled("@tavi/speech")) return none("@tavi/speech is not installed (`tavi plugins install speech`)");
  const addOn = await optionalImport<typeof import("@tavi/speech")>(
    "@tavi/speech",
    "@tavi/speech",
    async () => await import("@tavi/speech"),
  );
  if (addOn === undefined) return none("@tavi/speech is not installed (`tavi plugins install speech`)");
  const { phonemiser: named, ...models } = setup;
  const { espeak: phonemiser, gone } = espeakOf(named, espeak);
  // Without it the engine starts all the same, and hears.
  setup = phonemiser === undefined ? models : { ...models, phonemiser };
  const speaks = phonemiser !== undefined && Object.keys({ ...models.voices, ...models.moreVoices }).length > 0;
  if (gone !== undefined) log(`door: ${gone}, which ${SPEECH_SETUP_FILE} names for espeak-ng, is not there`);
  if (phonemiser === undefined)
    log(`door: boards are heard and not answered aloud: espeak-ng is not installed (\`${espeakInstall(platform)}\`)`);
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
      hear: speech.hear,
      ...(speaks ? { say: speech.say } : {}),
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

/** How often it is looked whether speech was set up anew. */
const LOOK_EVERY_MS = 5_000;

export interface KeptSpeech {
  /** What there is now. */
  readonly now: () => DoorSpeech | undefined;
  readonly close: () => Promise<void>;
}

/**
 * Speech for as long as the door runs: opened, and opened again when `speech.json` or what it needs is another, so that a
 * person who sets it up starts nothing again. `onChange` hears that there is other speech, or none.
 */
export function keepDoorSpeech(options: DoorSpeechOptions & { readonly lookMs?: number; readonly onChange: () => void }): KeptSpeech {
  const { dataDirectory, log, lookMs = LOOK_EVERY_MS, espeak = findEspeak, onChange } = options;
  const directory = speechDirectory(dataDirectory);
  /** What the engine was opened on. */
  const basis = (): string => {
    try {
      const file = statSync(join(directory, SPEECH_SETUP_FILE), { throwIfNoEntry: false });
      if (file === undefined) return "";
      const phonemiser = espeakOf(readSpeechFiles(directory)?.phonemiser, espeak);
      return JSON.stringify([file.ino, file.size, file.mtimeMs, packInstalled("@tavi/speech"), phonemiser]);
    } catch (error) {
      // Opening it says so in the log, once for as long as it is so.
      return `unreadable: ${errorMessage(error)}`;
    }
  };
  /** Boards are served without speech: nothing that goes wrong here ends the door, or the looking. */
  const failed = (error: unknown): undefined => void log(`door: no speech: ${errorMessage(error)}`);
  const ended = new AbortController();
  const stopped = options.stopped === undefined ? ended.signal : AbortSignal.any([options.stopped, ended.signal]);
  let on: string | undefined;
  let opened: Opened | undefined;
  /** One after another: two engines at once are twice the memory. */
  let line: Promise<void> = Promise.resolve();
  const look = (): void => {
    const now = basis();
    if (now === on || stopped.aborted) return;
    on = now;
    line = line
      .then(async () => {
        const before = opened;
        opened = undefined;
        await before?.close().catch(failed);
        if (before !== undefined) onChange();
        if (stopped.aborted) return;
        opened = await openDoorSpeech({ ...options, stopped }).catch(failed);
        if (opened !== undefined) onChange();
      })
      .catch(failed);
  };
  look();
  const looks = setInterval(look, lookMs);
  looks.unref();
  return {
    now: () => opened,
    close: async () => {
      clearInterval(looks);
      ended.abort();
      await line;
      await opened?.close();
      opened = undefined;
    },
  };
}
