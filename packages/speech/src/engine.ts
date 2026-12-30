import { SPEECH_RATE, type SpeechLanguage } from "./frames.js";
import { floatsOf, resampled, wholeSamples } from "./sound.js";
import { clausesOf, languageOf } from "./text.js";

/** The recogniser and the voices, over sherpa-onnx's Node binding: the same models, set the same way, as a device that has its own speech. */

export interface VoiceFiles {
  readonly model: string;
  readonly tokens: string;
  /** The phonemiser's name for the voice it was trained on; the usual one for its language when it is not given. */
  readonly phonemes?: string;
  /** How it is sampled: a voice is trained for its own, and is less clear with another's. */
  readonly noiseScale?: number;
  readonly noiseScaleW?: number;
  readonly lengthScale?: number;
}

export interface SpeechSetup {
  /** What it hears with, and `detector` with it: an engine given neither speaks and does not hear. */
  readonly recogniser?: {
    readonly encoder: string;
    /** What the encoder opens beside itself, for one that is in two files. */
    readonly weights?: string;
    readonly decoder: string;
    readonly joiner: string;
    readonly tokens: string;
  };
  /** The voice detector's model. */
  readonly detector?: string;
  readonly voices: Partial<Record<SpeechLanguage, VoiceFiles>>;
  /** Voices beside those, each by a name of its own. */
  readonly moreVoices?: Readonly<Record<string, VoiceFiles & { readonly lang: SpeechLanguage }>>;
  /** espeak-ng, and its `espeak-ng-data` folder, when that is not where it was built for. */
  readonly phonemiser?: { readonly program: string; readonly data?: string };
  readonly threads: number;
}

interface Waveform {
  readonly samples: Float32Array;
  readonly sampleRate: number;
}
interface RecogniserLike {
  createStream(): { acceptWaveform(waveform: Waveform): void };
  decodeAsync(stream: unknown): Promise<{ readonly text: string }>;
}
interface VoiceLike {
  readonly sampleRate: number;
  generateAsync(request: Record<string, unknown>): Promise<Waveform>;
}
interface DetectorLike {
  acceptWaveform(samples: Float32Array): void;
  isDetected(): boolean;
  isEmpty(): boolean;
  pop(): void;
  reset(): void;
}
/** What of the engine is used. */
export interface EngineLike {
  readonly OfflineRecognizer: { createAsync(config: Record<string, unknown>): Promise<RecogniserLike> };
  readonly OfflineTts: { createAsync(config: Record<string, unknown>): Promise<VoiceLike> };
  readonly Vad: new (config: Record<string, unknown>, seconds: number) => DetectorLike;
}

/** The detector's window at `SPEECH_RATE`. */
const WINDOW = 512;
/** How many windows are looked at before anything else gets a turn. */
const WINDOWS_AT_ONCE = 64;
/** How much is kept of what came before the first voice: a word begins softer than it is found by. */
const BEFORE = (SPEECH_RATE * 600) / 1_000;
/** Silence before and after every turn: sound that stops on its last word, or opens in the middle of one, is heard as nothing. */
const LEAD = SPEECH_RATE / 4;
const TAIL = SPEECH_RATE / 2;

export interface EarsHeard {
  readonly text: string;
  readonly lang?: SpeechLanguage | undefined;
  /** How far into the sound the last voice was. */
  readonly voicedMs?: number | undefined;
}

export interface Ears {
  /** The words of a turn; none when nobody spoke in it. */
  hear(sound: Int16Array): Promise<EarsHeard>;
}

/** What an engine hears with: both, or it has no ears. */
export type EarsSetup = Pick<SpeechSetup, "threads"> & {
  readonly recogniser: NonNullable<SpeechSetup["recogniser"]>;
  readonly detector: string;
};

/** Whether `setup` names what an engine hears with. */
export const hasEars = (setup: SpeechSetup): setup is SpeechSetup & EarsSetup =>
  setup.recogniser !== undefined && setup.detector !== undefined;

export async function createEars(engine: EngineLike, setup: EarsSetup): Promise<Ears> {
  const { encoder, decoder, joiner, tokens } = setup.recogniser;
  const detector = new engine.Vad(
    {
      // Its own cutting into pieces is as short as it goes, and unread: only whether each window holds a voice is asked.
      sileroVad: {
        model: setup.detector,
        threshold: 0.5,
        minSilenceDuration: 0,
        minSpeechDuration: 0,
        windowSize: WINDOW,
        maxSpeechDuration: 30,
      },
      sampleRate: SPEECH_RATE,
      numThreads: 1,
      provider: "cpu",
    },
    60,
  );
  const recogniser = await engine.OfflineRecognizer.createAsync({
    featConfig: { sampleRate: SPEECH_RATE, featureDim: 80 },
    modelConfig: {
      transducer: { encoder, decoder, joiner },
      tokens,
      numThreads: setup.threads,
      provider: "cpu",
      modelType: "nemo_transducer",
    },
    // Greedy search with this encoder drops whole sentences after a pause; over four paths it does not.
    decodingMethod: "modified_beam_search",
    maxActivePaths: 4,
  });

  /** Where the first window that holds a voice begins, and the last one ends. */
  const voiced = async (sound: Float32Array): Promise<{ readonly from: number; readonly until: number } | undefined> => {
    detector.reset();
    let from: number | undefined;
    let until = 0;
    for (let at = 0, windows = 1; at < sound.length; at += WINDOW, windows += 1) {
      const window = new Float32Array(WINDOW);
      window.set(sound.subarray(at, at + WINDOW));
      detector.acceptWaveform(window);
      if (detector.isDetected()) {
        from ??= at;
        until = Math.min(sound.length, at + WINDOW);
      }
      while (!detector.isEmpty()) detector.pop();
      if (windows % WINDOWS_AT_ONCE === 0) await new Promise((resolve) => setImmediate(resolve));
    }
    return from === undefined ? undefined : { from, until };
  };

  return {
    hear: async (sound) => {
      const all = floatsOf(sound);
      const voice = await voiced(all);
      if (voice === undefined) return { text: "" };
      const said = all.subarray(Math.max(0, voice.from - BEFORE), voice.until);
      const samples = new Float32Array(LEAD + said.length + TAIL);
      samples.set(said, LEAD);
      const stream = recogniser.createStream();
      stream.acceptWaveform({ samples, sampleRate: SPEECH_RATE });
      const text = (await recogniser.decodeAsync(stream)).text.trim();
      return { text, lang: languageOf(text), voicedMs: Math.round((voice.until * 1_000) / SPEECH_RATE) };
    },
  };
}

interface SaidClause {
  readonly samples: Int16Array;
  /** How much of the text was said once it has sounded, in UTF-16 units. */
  readonly chars: number;
  readonly last: boolean;
  /** The samples' rate, when it is the voice's own. */
  readonly rate?: number;
}

/** The phonemiser's own names for the languages, as most voices were trained on. */
const PHONEMES_OF: Readonly<Record<SpeechLanguage, string>> = { bg: "bg", en: "en-us" };

export interface Voices {
  /**
   * `text` said, a clause at a time, each as soon as it is made: by the voice called `voice` when it speaks `lang`, else by
   * the language's own. `ownRate`: at the rate the voice makes, which each clause names, in place of the boards'.
   */
  say(text: string, lang: SpeechLanguage, voice?: string, ownRate?: boolean): AsyncGenerator<SaidClause>;
}

/** The voices, each loaded the first time it speaks: a home that speaks one language never holds the other's. */
export function createVoices(
  engine: EngineLike,
  setup: SpeechSetup,
  phonemesOf: (clause: string, voice: string) => Promise<string>,
): Voices {
  const loaded = new Map<VoiceFiles, Promise<VoiceLike>>();
  const filesOf = (lang: SpeechLanguage, name: string | undefined): VoiceFiles => {
    const named = name !== undefined && Object.hasOwn(setup.moreVoices ?? {}, name) ? setup.moreVoices?.[name] : undefined;
    const files = named?.lang === lang ? named : setup.voices[lang];
    if (files === undefined) throw new Error(`there is no voice for ${lang}`);
    return files;
  };
  const voiceOf = async (files: VoiceFiles): Promise<VoiceLike> => {
    const held = loaded.get(files);
    if (held !== undefined) return await held;
    const voice = engine.OfflineTts.createAsync({
      model: {
        vits: {
          model: files.model,
          tokens: files.tokens,
          noiseScale: files.noiseScale ?? 0.667,
          noiseScaleW: files.noiseScaleW ?? 0.8,
          lengthScale: files.lengthScale ?? 1,
        },
        numThreads: 2,
        provider: "cpu",
      },
      maxNumSentences: 1,
    });
    loaded.set(files, voice);
    // One that would not load is tried again the next time it is asked for.
    voice.catch(() => loaded.delete(files));
    return await voice;
  };
  return {
    async *say(text, lang, name, ownRate = false) {
      const clauses = clausesOf(text);
      if (clauses.length === 0) throw new Error("there is nothing to say in it");
      const files = filesOf(lang, name);
      const voice = await voiceOf(files);
      for (const [index, clause] of clauses.entries()) {
        const phonemes = `${await phonemesOf(clause.text, files.phonemes ?? PHONEMES_OF[lang])}${clause.mark}`;
        const { samples } = await voice.generateAsync({
          text: "",
          // Memory of the engine's own is not handed to Node, which could not tell when to give it back.
          enableExternalBuffer: false,
          generationConfig: { sid: 0, speed: 1, phonemeCodepoints: [Array.from(phonemes, (sign) => sign.codePointAt(0) ?? 0)] },
        });
        const last = index === clauses.length - 1;
        const chars = last ? text.length : clause.end;
        if (ownRate) yield { samples: wholeSamples(samples), chars, last, rate: voice.sampleRate };
        else yield { samples: resampled(samples, voice.sampleRate), chars, last };
      }
    },
  };
}
