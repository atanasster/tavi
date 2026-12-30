import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DeviceVoiceSchema, type NamedVoice } from "@tavi/contracts";
import { SUPPORTED_LOCALES } from "@tavi/contracts/i18n";
import { errorMessage } from "@tavi/contracts/util";
import { z } from "zod";

/** The speech folder in the data directory: the models, and `speech.json`, which says what each is. `tavi setup speech` writes it. */

export const speechDirectory = (dataDirectory: string): string => join(dataDirectory, "speech");
export const SPEECH_SETUP_FILE = "speech.json";

/** A file in the folder, by its name alone. */
const file = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,199}$/u, "a plain file name");
/** How a voice is said: espeak-ng's name for the one it was trained on, and how it is sampled. */
export const VOICE_SETTINGS = {
  phonemes: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u, "a voice of espeak-ng"),
  noiseScale: z.number().min(0).max(2),
  noiseScaleW: z.number().min(0).max(2),
  lengthScale: z.number().min(0.25).max(4),
};
const VoiceSchema = z.strictObject({ model: file, tokens: file, ...z.object(VOICE_SETTINGS).partial().shape });
/** The most voices beside each language's own. */
const NAMED_VOICES_MAX = 8;
/** Voices beside each language's own, by the names devices are given them by. */
export const namedVoices = <Voice extends z.core.$ZodType>(voice: Voice) =>
  z
    .record(DeviceVoiceSchema, voice)
    .refine((voices) => Object.keys(voices).length <= NAMED_VOICES_MAX, `at most ${String(NAMED_VOICES_MAX)} voices of a name`)
    // `tavi device speech --voice home` is no voice's name.
    .refine((voices) => !Object.hasOwn(voices, "home"), "a voice cannot be called home");

export const SpeechFilesSchema = z
  .strictObject({
    /**
     * What is heard with, and `detector` with it. Neither, where only voices were set up (`tavi setup speech --voices`):
     * no board is heard then. `weights`: what the encoder opens beside itself, for one that
     * is in two files.
     */
    recogniser: z.strictObject({ encoder: file, weights: file.optional(), decoder: file, joiner: file, tokens: file }).optional(),
    detector: file.optional(),
    voices: z.strictObject({ bg: VoiceSchema.optional(), en: VoiceSchema.optional() }),
    moreVoices: namedVoices(VoiceSchema.extend({ lang: z.enum(SUPPORTED_LOCALES) })).optional(),
    /** espeak-ng, where it is not found by itself, and its data when that is not where it was built for. */
    phonemiser: z.strictObject({ program: z.string().startsWith("/"), data: z.string().startsWith("/").optional() }).optional(),
    threads: z.number().int().min(1).max(16).default(2),
  })
  .refine(({ recogniser, detector }) => (recogniser === undefined) === (detector === undefined), {
    path: ["recogniser"],
    error: "and detector go together: one is named without the other",
  });
export type SpeechFiles = z.input<typeof SpeechFilesSchema>;

/** What `speech.json` in `directory` says there is, or undefined when nothing was set up; throws for one that cannot be read. */
export function readSpeechFiles(directory: string): z.output<typeof SpeechFilesSchema> | undefined {
  let text: string;
  try {
    text = readFileSync(join(directory, SPEECH_SETUP_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return SpeechFilesSchema.parse(JSON.parse(text));
}

/** The voices a device can be given here; none where nothing was set up, or what was cannot be read. */
export function voicesSetUp(dataDirectory: string): readonly NamedVoice[] {
  try {
    return Object.entries(readSpeechFiles(speechDirectory(dataDirectory))?.moreVoices ?? {}).map(([name, { lang }]) => ({ name, lang }));
  } catch {
    // The door says why in its log, and so does `tavi setup speech`.
    return [];
  }
}

/** Why something that was read is not what it should be, in a line. */
export function whyNot(error: unknown): string {
  const issue = error instanceof z.ZodError ? error.issues[0] : undefined;
  return issue === undefined ? errorMessage(error) : `${issue.path.join(".")} ${issue.message}`.trim();
}
