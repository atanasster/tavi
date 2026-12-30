import type { ConfinementPort } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import type { Speech, SpeechLanguage, SpeechOptions, SpeechSetup } from "@tavi/speech";

import { packInstalled } from "../../shared/optional-import.js";
import { type Espeak, espeakInstall, espeakOf, findEspeak } from "../door/espeak.js";
import { readSpeechSetup } from "../door/speech.js";
import { SPEECH_SETUP_FILE, speechDirectory, whyNot } from "../door/speech-files.js";
import { loadSpeechAddOn, noSandbox, openSpeechEngine, type SandboxCheck, speechRunsOn } from "./engine.js";

/**
 * The owner's voice: text made into sound for a chat, by the voices `tavi setup speech` put in the data directory. Its
 * engine has no recogniser, whatever was set up: it starts when something is first to be said, says one text at a
 * time, and ends after a minute in which nothing was. A home that never has anything read aloud starts none.
 */

/** How long it stays once nothing is said. */
const QUIET_MS = 60_000;
/** The rate a clause has that names none (`SPEECH_RATE` of `@tavi/speech`, which is not loaded to ask). */
const BOARD_RATE = 16_000;

/** A voice that is set up: a language's own has no name. */
export interface InstalledVoice {
  readonly lang: SpeechLanguage;
  readonly name?: string;
}

/** What was said. */
export interface Said {
  /** One clause after another. */
  readonly clauses: readonly Int16Array[];
  /** Their samples in a second: the voice's own. */
  readonly rate: number;
}

export interface OwnerVoice {
  /** The voices that are set up; none where nothing was, or what was cannot be read. */
  readonly voices: () => readonly InstalledVoice[];
  /**
   * Everything that keeps `lang` from being spoken here, each with what mends it; nothing when it can be. `voice`: one
   * asked for by name, which must be set up and speak `lang`.
   */
  readonly missing: (lang: SpeechLanguage, voice?: string) => Promise<readonly string[]>;
  /** At most this many characters are said at once. */
  readonly mostAtOnce: () => Promise<number>;
  /** `text` as sound. Rejects once `signal` aborts, and what was being made is dropped. */
  readonly say: (
    text: string,
    lang: SpeechLanguage,
    options?: { readonly voice?: string | undefined; readonly signal?: AbortSignal | undefined },
  ) => Promise<Said>;
  readonly close: () => Promise<void>;
}

export interface OwnerVoiceOptions {
  readonly dataDirectory: string;
  readonly confinement: () => ConfinementPort;
  readonly log: (line: string) => void;
  readonly platform?: NodeJS.Platform;
  readonly checkSandbox?: SandboxCheck;
  /** espeak-ng on this computer, for a `speech.json` that does not name it. */
  readonly espeak?: () => Espeak | undefined;
  /** Whether the add-on is installed (tests). */
  readonly installed?: () => boolean;
  /** Of the add-on (tests). */
  readonly engine?: SpeechOptions["engine"];
  readonly timing?: SpeechOptions["timing"];
  readonly quietMs?: number;
}

export function createOwnerVoice(options: OwnerVoiceOptions): OwnerVoice {
  const { dataDirectory, log, platform = process.platform, espeak = findEspeak, quietMs = QUIET_MS } = options;
  const installed = options.installed ?? (() => packInstalled("@tavi/speech"));
  const directory = speechDirectory(dataDirectory);
  /** What was set up to speak with, never what hears; or why it cannot be read. */
  const voicesSetUp = (): { readonly setup?: SpeechSetup; readonly broken?: string } => {
    try {
      const all = readSpeechSetup(directory);
      if (all === undefined) return {};
      const { recogniser: _recogniser, detector: _detector, phonemiser: named, ...voices } = all;
      const { espeak: phonemiser } = espeakOf(named, espeak);
      return { setup: phonemiser === undefined ? voices : { ...voices, phonemiser } };
    } catch (error) {
      return { broken: `${directory}/${SPEECH_SETUP_FILE} cannot be read: ${whyNot(error)}` };
    }
  };
  const namesOf = (setup: SpeechSetup | undefined): readonly InstalledVoice[] => [
    ...(["bg", "en"] as const).flatMap((lang) => (setup?.voices[lang] === undefined ? [] : [{ lang }])),
    ...Object.entries(setup?.moreVoices ?? {}).map(([name, { lang }]) => ({ lang, name })),
  ];

  let closed = false;
  /** The engine that runs, and what it was opened on. */
  let opened: { readonly speech: Speech; readonly on: string } | undefined;
  let quiet: NodeJS.Timeout | undefined;
  /** One text after another: two at once are twice the memory, and the second is no sooner done. */
  let line: Promise<unknown> = Promise.resolve();

  const end = async (): Promise<void> => {
    clearTimeout(quiet);
    const before = opened;
    opened = undefined;
    await before?.speech.close().catch((error: unknown) => log(`voice: ${errorMessage(error)}`));
  };
  const engineFor = async (setup: SpeechSetup, signal: AbortSignal | undefined): Promise<Speech> => {
    const on = JSON.stringify(setup);
    if (opened?.on === on) return opened.speech;
    // Another voice was set up since: the one that runs knows nothing of it.
    await end();
    const addOn = await loadSpeechAddOn(platform);
    if ("refused" in addOn) throw new Error(addOn.refused);
    const speech = await openSpeechEngine(addOn, {
      setup,
      dataDirectory,
      confinement: options.confinement,
      log: (said) => log(`voice: ${said}`),
      name: "voice",
      stopped: signal,
      platform,
      checkSandbox: options.checkSandbox,
      ...(options.engine === undefined ? {} : { engine: options.engine }),
      ...(options.timing === undefined ? {} : { timing: options.timing }),
    });
    if (speech === undefined) {
      signal?.throwIfAborted();
      throw new Error("it was stopped");
    }
    if ("refused" in speech) throw new Error(speech.refused);
    if (closed) {
      await speech.close();
      throw new Error("speech is closed");
    }
    opened = { speech, on };
    return speech;
  };

  const sayNow = async (text: string, lang: SpeechLanguage, voice: string | undefined, signal: AbortSignal | undefined): Promise<Said> => {
    if (closed) throw new Error("speech is closed");
    signal?.throwIfAborted();
    clearTimeout(quiet);
    try {
      const { setup, broken } = voicesSetUp();
      if (setup === undefined) throw new Error(broken ?? "no voice is set up");
      const speech = await engineFor(setup, signal);
      signal?.throwIfAborted();
      const clauses: Int16Array[] = [];
      let rate: number | undefined;
      const saying = speech.say(
        text,
        lang,
        (sound) => {
          clauses.push(sound.samples);
          rate ??= sound.rate ?? BOARD_RATE;
        },
        { voice, ownRate: true },
      );
      // A turn that was stopped waits for nothing: what was being made is dropped at once.
      const stop = (): void => saying.drop();
      signal?.addEventListener("abort", stop, { once: true });
      try {
        await saying.done;
      } finally {
        signal?.removeEventListener("abort", stop);
      }
      signal?.throwIfAborted();
      return { clauses, rate: rate ?? BOARD_RATE };
    } finally {
      if (opened !== undefined && !closed) {
        quiet = setTimeout(() => void end(), quietMs);
        quiet.unref();
      }
    }
  };

  return {
    voices: () => namesOf(voicesSetUp().setup),
    missing: async (lang, voice) => {
      if (!speechRunsOn(platform)) return ["speech runs on macOS and Linux only, not on this computer"];
      const { setup, broken } = voicesSetUp();
      const names = namesOf(setup);
      const named = voice === undefined ? undefined : names.find((one) => one.name === voice);
      const spoken = lang === "bg" ? "Bulgarian" : "English";
      const others = names.flatMap((one) => (one.name === undefined || one.lang !== lang ? [] : [one.name]));
      const sandbox = await options.checkSandbox?.();
      return [
        ...(installed() ? [] : ["the speech add-on is not installed: `tavi plugins install speech`"]),
        ...(broken !== undefined
          ? [broken]
          : setup?.voices[lang] === undefined && others.length === 0
            ? [`no ${spoken} voice is set up: \`tavi setup speech --voices --yes\` fetches the voices (127 MB)`]
            : voice === undefined
              ? // A voice with a name speaks only when it is asked for by it.
                setup?.voices[lang] === undefined
                ? [`${spoken} has no voice of its own here, only ones with a name: pass \`voice\` as one of ${others.join(", ")}`]
                : []
              : named?.lang !== lang
                ? [
                    `there is no ${spoken} voice called ${JSON.stringify(voice)}: ${others.length === 0 ? "leave `voice` out for the language's own" : `the ${spoken} ones are ${others.join(", ")}, or leave \`voice\` out for the language's own`}`,
                  ]
                : []),
        ...(broken === undefined && setup?.phonemiser === undefined
          ? [`espeak-ng, which the voices need, is not installed: \`${espeakInstall(platform)}\``]
          : []),
        ...(sandbox === undefined || sandbox.tier === "full" ? [] : [noSandbox(sandbox)]),
      ];
    },
    mostAtOnce: async () => {
      const addOn = await loadSpeechAddOn(platform);
      if ("refused" in addOn) throw new Error(addOn.refused);
      return addOn.MAX_SAY_CHARS;
    },
    say: async (text, lang, { voice, signal } = {}) => {
      const mine = line.then(async () => await sayNow(text, lang, voice, signal));
      line = mine.catch(() => undefined);
      if (signal === undefined) return await mine;
      // One that waits its turn is stopped at once too: when its turn comes, nothing of it is said.
      let stop = (): void => undefined;
      const stopped = new Promise<never>((_, reject) => {
        stop = () => reject(signal.reason as Error);
        if (signal.aborted) stop();
        else signal.addEventListener("abort", stop, { once: true });
      });
      try {
        return await Promise.race([mine, stopped]);
      } finally {
        signal.removeEventListener("abort", stop);
      }
    },
    close: async () => {
      closed = true;
      await end();
    },
  };
}
