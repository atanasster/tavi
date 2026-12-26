import { readFileSync } from "node:fs";

import { TaviError } from "@tavi/contracts";
import { SUPPORTED_LOCALES } from "@tavi/contracts/i18n";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import { z } from "zod";

import { namedVoices, whyNot } from "./speech-files.js";

/**
 * The models speech at the door runs on: where each file is published, how large it is and what it must be, and whose
 * work it is. Tavi ships the list, never the models. Each address names one version that does not change, and a file
 * that is not the one listed is not kept. A person may give a list of their own.
 */

const FileSchema = z.strictObject({
  url: z.url({ protocol: /^https$/, error: "a model is fetched over https" }),
  sha256: z.string().regex(/^[0-9a-f]{64}$/, "sha256 is 64 lower-case hex characters"),
  bytes: z
    .number()
    .int()
    .positive()
    .max(4 * 1024 ** 3),
});
export type SpeechFile = z.infer<typeof FileSchema>;

/** It is shown in a terminal before anything is fetched: nothing in it may change what stands there. */
const words = (most: number) =>
  z
    .string()
    .max(most)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u, "one line of plain text");
/** What it is, whose, and what its licence asks for. */
const CREDIT = { name: words(120), licence: words(120), credit: words(300) };
/** A voice as Piper publishes it: its model, and the settings and phonemes it was trained with. */
const VoiceSchema = z.strictObject({ ...CREDIT, model: FileSchema, config: FileSchema });

const SpeechListSchema = z.strictObject({
  recogniser: z.strictObject({
    ...CREDIT,
    encoder: FileSchema,
    /** A file the encoder opens beside itself, by the name it has inside it. */
    weights: FileSchema.extend({
      name: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}\.(weights|data|onnx_data|bin)$/, "a plain file name"),
    }).optional(),
    decoder: FileSchema,
    joiner: FileSchema,
    tokens: FileSchema,
  }),
  detector: z.strictObject({ ...CREDIT, model: FileSchema }),
  voices: z.strictObject({ bg: VoiceSchema.optional(), en: VoiceSchema.optional() }),
  /** Voices for some devices only, by the names they are given them by (`tavi device speech`). */
  moreVoices: namedVoices(VoiceSchema.extend({ lang: z.enum(SUPPORTED_LOCALES) })).optional(),
});
export type SpeechList = z.infer<typeof SpeechListSchema>;

/** A person's own list: what it does not name is as in Tavi's. */
export function readSpeechList(path: string): SpeechList {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new TaviError("INVALID_INPUT", `the list of models ${path} is not readable JSON: ${errorMessage(error)}`);
  }
  const parsed = SpeechListSchema.partial().safeParse(raw);
  if (parsed.success) return { ...SPEECH_LIST, ...definedOnly(parsed.data) };
  throw new TaviError("INVALID_INPUT", `the list of models ${path}: ${whyNot(parsed.error)}`);
}

const PARAKEET =
  "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8";
const PIPER = "https://huggingface.co/rhasspy/piper-voices/resolve/6f75de497640247e030d7607ac2a5fe335b6f8e9";

/** The recogniser hears English and Bulgarian, and says which it heard. Every one of these may be used and passed on. */
export const SPEECH_LIST: SpeechList = {
  recogniser: {
    name: "Parakeet TDT 0.6B v3",
    licence: "CC BY 4.0",
    credit: "NVIDIA; converted to ONNX, in 8 bits, by the sherpa-onnx project",
    encoder: {
      url: `${PARAKEET}/encoder.int8.onnx`,
      sha256: "1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479",
      bytes: 652_282_294,
    },
    decoder: {
      url: `${PARAKEET}/decoder.int8.onnx`,
      sha256: "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5",
      bytes: 11_845_274,
    },
    joiner: {
      url: `${PARAKEET}/joiner.int8.onnx`,
      sha256: "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98",
      bytes: 6_355_277,
    },
    tokens: {
      url: `${PARAKEET}/tokens.txt`,
      sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
      bytes: 93_939,
    },
  },
  detector: {
    name: "Silero VAD 6.3",
    licence: "MIT",
    credit: "Silero Team",
    model: {
      url: "https://raw.githubusercontent.com/snakers4/silero-vad/57053ec6ef95ab4704d380e3ff5b98c2f093586c/src/silero_vad/data/silero_vad.onnx",
      sha256: "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31",
      bytes: 2_204_103,
    },
  },
  voices: {
    bg: {
      name: "Piper bg_BG-dimitar-medium",
      licence: "CC0",
      credit: "the Piper project; recordings from the Open Home Foundation's voice datasets",
      model: {
        url: `${PIPER}/bg/bg_BG/dimitar/medium/bg_BG-dimitar-medium.onnx`,
        sha256: "2305bc55def71c799fbfc866d15415f57a3465097b7bf9be41a14a26574ad6f3",
        bytes: 63_221_984,
      },
      config: {
        url: `${PIPER}/bg/bg_BG/dimitar/medium/bg_BG-dimitar-medium.onnx.json`,
        sha256: "5e604812cfc68864643ae2b76bdfaea24142afb21f1830f099f2362a3280d514",
        bytes: 6_107,
      },
    },
    en: {
      name: "Piper en_US-ljspeech-medium",
      licence: "public domain",
      credit: "Bryce Beattie, for the Piper project; the LJ Speech recordings, by Linda Johnson and Keith Ito",
      model: {
        url: `${PIPER}/en/en_US/ljspeech/medium/en_US-ljspeech-medium.onnx`,
        sha256: "6f52a751e2349abe7a76735eb09dc1875298c77ea2342ffd2fef79ff81b87f22",
        bytes: 63_531_379,
      },
      config: {
        url: `${PIPER}/en/en_US/ljspeech/medium/en_US-ljspeech-medium.onnx.json`,
        sha256: "141d612cc0a95ed7efc1ca936b845c2364967f2e9217c5dbfcf69fc4d6c65860",
        bytes: 4_972,
      },
    },
  },
};
