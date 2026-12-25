import { z } from "zod";

import { VOICE_SETTINGS } from "./speech-files.js";

/**
 * A Piper voice, as the speech engine reads one. Piper publishes a model and a JSON file of its settings; the engine
 * wants the settings inside the model, and the phonemes as a table of their own. The model is an ONNX file, a protocol
 * buffer: what is added at its end joins what it has, so the file as it was published stays whole in front of it.
 */

const PiperConfigSchema = z.object({
  audio: z.object({ sample_rate: z.number().int().min(8_000).max(48_000) }),
  /** espeak-ng's own name for the language, which it is given again for each clause. */
  espeak: z.object({ voice: VOICE_SETTINGS.phonemes }),
  inference: z.object({
    noise_scale: VOICE_SETTINGS.noiseScale,
    noise_w: VOICE_SETTINGS.noiseScaleW,
    length_scale: VOICE_SETTINGS.lengthScale,
  }),
  num_speakers: z.number().int().min(1),
  phoneme_id_map: z.record(z.string(), z.array(z.number().int().min(0)).min(1)),
});

const LANGUAGES = new Intl.DisplayNames(["en"], { type: "language" });

export interface PiperVoice {
  /** What goes at the end of its model. */
  readonly trailer: Uint8Array;
  /** `tokens.txt`: a phoneme and its number on each line. */
  readonly tokens: string;
  readonly phonemes: string;
  /** How it is sampled: what it was trained for. */
  readonly noiseScale: number;
  readonly noiseScaleW: number;
  readonly lengthScale: number;
}

export function piperVoice(config: unknown): PiperVoice {
  const { audio, espeak, inference, num_speakers: speakers, phoneme_id_map: ids } = PiperConfigSchema.parse(config);
  const settings = {
    model_type: "vits",
    comment: "piper",
    language: LANGUAGES.of(espeak.voice.split("-")[0] ?? "") ?? espeak.voice,
    voice: espeak.voice,
    has_espeak: "1",
    n_speakers: String(speakers),
    sample_rate: String(audio.sample_rate),
  };
  // The engine takes phonemes a character at a time: one of several could never be asked for.
  const phonemes = Object.entries(ids).flatMap(([sign, [id = 0]]) => ([...sign].length === 1 && sign !== "\n" ? [{ sign, id }] : []));
  phonemes.sort((a, b) => a.id - b.id);
  if (new Set(phonemes.map(({ id }) => id)).size !== phonemes.length) throw new Error("two phonemes have one number");
  return {
    // Field 14 of the model, `metadata_props`: a name and a value each.
    trailer: Buffer.concat(Object.entries(settings).map(([name, value]) => field(14, Buffer.concat([field(1, name), field(2, value)])))),
    tokens: phonemes.map(({ sign, id }) => `${sign} ${String(id)}\n`).join(""),
    phonemes: espeak.voice,
    noiseScale: inference.noise_scale,
    noiseScaleW: inference.noise_w,
    lengthScale: inference.length_scale,
  };
}

/** One field of a protocol buffer that holds bytes. All here are under 128 of them, so that the length is one byte. */
function field(number: number, value: string | Buffer): Buffer {
  const bytes = Buffer.from(value);
  if (bytes.length > 127) throw new Error("a setting of the voice is too long");
  return Buffer.concat([Buffer.from([(number << 3) | 2, bytes.length]), bytes]);
}
