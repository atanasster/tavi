import { readFileSync } from "node:fs";
import { join } from "node:path";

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
export const SpeechFilesSchema = z.strictObject({
  /** `weights`: what the encoder opens beside itself, for one that is in two files. */
  recogniser: z.strictObject({ encoder: file, weights: file.optional(), decoder: file, joiner: file, tokens: file }),
  detector: file,
  voices: z.strictObject({ bg: VoiceSchema.optional(), en: VoiceSchema.optional() }),
  /** espeak-ng, where it is not found by itself, and its data when that is not where it was built for. */
  phonemiser: z.strictObject({ program: z.string().startsWith("/"), data: z.string().startsWith("/").optional() }).optional(),
  threads: z.number().int().min(1).max(16).default(2),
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

/** Why something that was read is not what it should be, in a line. */
export function whyNot(error: unknown): string {
  const issue = error instanceof z.ZodError ? error.issues[0] : undefined;
  return issue === undefined ? errorMessage(error) : `${issue.path.join(".")} ${issue.message}`.trim();
}
