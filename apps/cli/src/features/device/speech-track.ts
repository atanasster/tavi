import { type MeasuredSpeech, SPEECH_FRAME_MS, SPEECH_MAX_LEVELS, type SpeechTrack } from "@tavi/contracts";

/**
 * A chunk of speech's loudness track, derived from its text with nothing
 * from the sidecar: one bump a syllable, paced as speech is, and a short
 * silence at each pause. Syllables are counted as groups of vowels, in Latin
 * and in Cyrillic script, so English and Bulgarian both move a head with
 * their rhythm. It is an estimate, made with nothing from the sidecar.
 */

/** How long a syllable takes, said at a calm pace (about five a second): a setting, not a measured fact. */
export const SYLLABLE_MS = 200;
/** The silences at a pause: after a comma or a dash, and at the end of a sentence. */
const COMMA_PAUSE_MS = 200;
const SENTENCE_PAUSE_MS = 350;

/** Vowels (and `y`, which voices a syllable in English) in Latin and Cyrillic script, accented forms included. */
const VOWEL_GROUP = /[aeiouyàáâãäåæèéêëìíîïòóôõöøùúûüýÿаеиоуъюяэыё]+/giu;
/** A word: letters (any script) and digits, apostrophes inside. */
const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu;

/** How many syllables `word` has: its vowel groups, at least one for a word with none ("hmm", "7"). */
export function syllablesOf(word: string): number {
  const groups = word.toLowerCase().match(VOWEL_GROUP)?.length ?? 0;
  // A silent final "e" in English ("make", "time") is not a syllable of its own, unless it is the only one.
  const silentE = /[^aeiouy]e$/iu.test(word) && groups > 1 ? 1 : 0;
  return Math.max(1, groups - silentE);
}

/**
 * The levels of `text`, one digit for each `frameMs`: each syllable rises to its peak and falls, a little louder on a
 * word's first syllable, with silences at pauses. Never more than `SPEECH_MAX_LEVELS`; a longer text is cut there.
 */
export function derivedLevels(text: string, frameMs: number = SPEECH_FRAME_MS): string {
  const levels: number[] = [];
  const silence = (ms: number) => {
    for (let frame = 0; frame < Math.round(ms / frameMs); frame += 1) levels.push(0);
  };
  const framesPerSyllable = Math.max(2, Math.round(SYLLABLE_MS / frameMs));
  // Up to the vowel and down from it, its loudest frame at the peak.
  const bump = Array.from({ length: framesPerSyllable }, (_, frame) => Math.sin((Math.PI * (frame + 0.5)) / framesPerSyllable));
  const loudest = Math.max(...bump);
  let at = 0;
  for (const match of text.matchAll(WORD)) {
    // What lies between the last word and this one: a pause, if it holds one.
    const between = text.slice(at, match.index);
    if (/[.!?…]/u.test(between)) silence(SENTENCE_PAUSE_MS);
    else if (/[,;:—–-]/u.test(between)) silence(COMMA_PAUSE_MS);
    at = match.index + match[0].length;
    const syllables = syllablesOf(match[0]);
    for (let syllable = 0; syllable < syllables; syllable += 1) {
      const peak = syllable === 0 ? 8 : 6;
      // Never quite silent inside a word.
      for (const shape of bump) levels.push(Math.max(2, Math.round((peak * shape) / loudest)));
    }
  }
  return levels
    .slice(0, SPEECH_MAX_LEVELS)
    .map((level) => String(Math.min(9, level)))
    .join("");
}

/**
 * A chunk's id on the wire: the task, its spoken turn and the chunk, in the characters a cue id allows. Home's task
 * never changes, so `turn` (counted per task as each reply's first chunk is sent) keeps one turn's chunk 1 from being
 * taken for another's (SER8 DEV-4); 0, the first turn or none counted, adds nothing.
 */
export function speechChunkId(taskId: string, chunkIndex: number, turn = 0): string {
  const task = taskId.replace(/[^A-Za-z0-9]/g, "").slice(-16);
  return `${task}${turn > 0 ? `-${turn.toString(36)}` : ""}-${String(chunkIndex)}`.slice(0, 32);
}

/** The derived track of a chunk, that began to sound `ageMs` ago (negative: it will, that much later). */
export function derivedSpeechTrack(input: {
  readonly taskId: string;
  readonly chunkIndex: number;
  readonly turn?: number;
  readonly text: string;
  readonly ageMs: number;
}): SpeechTrack {
  return speechTrackOf({ ...input, frameMs: SPEECH_FRAME_MS, levels: derivedLevels(input.text) });
}

/** A chunk's track on the wire, from its levels (derived or measured): its id, and its age held to what a frame carries. */
export function speechTrackOf(
  input: MeasuredSpeech & { readonly taskId: string; readonly chunkIndex: number; readonly ageMs: number; readonly turn?: number },
): SpeechTrack {
  return {
    chunkId: speechChunkId(input.taskId, input.chunkIndex, input.turn),
    frameMs: input.frameMs,
    levels: input.levels,
    // No more shapes than levels: past the last level there is nothing to shape.
    ...(input.shapes === undefined ? {} : { shapes: input.shapes.slice(0, input.levels.length) }),
    ageMs: Math.max(-60_000, Math.min(60_000, Math.round(input.ageMs))),
  };
}

/** The quietest a frame counts as voiced, in dB from full scale: anything quieter is level 0. */
const MEASURED_FLOOR_DB = -50;

/**
 * The levels a sidecar measures of audio it synthesised for a chunk (`device spoken`'s `track`), as DEVICE.md
 * specifies: each frame's RMS in dB from full scale, scaled from `MEASURED_FLOOR_DB` (0) to the chunk's loudest
 * frame (9), so a quiet voice moves a head as much as a loud one. A partial last frame counts; never more than
 * `SPEECH_MAX_LEVELS`.
 */
export function measuredLevels(samples: Int16Array, sampleRate: number, frameMs: number = SPEECH_FRAME_MS): string {
  const perFrame = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const decibels: number[] = [];
  for (let start = 0; start < samples.length && decibels.length < SPEECH_MAX_LEVELS; start += perFrame) {
    const end = Math.min(samples.length, start + perFrame);
    let sum = 0;
    for (let index = start; index < end; index += 1) sum += ((samples[index] as number) / 32_768) ** 2;
    const rms = Math.sqrt(sum / (end - start));
    decibels.push(rms === 0 ? Number.NEGATIVE_INFINITY : 20 * Math.log10(rms));
  }
  const loudest = Math.max(MEASURED_FLOOR_DB, ...decibels);
  return decibels
    .map((db) =>
      loudest === MEASURED_FLOOR_DB || db <= MEASURED_FLOOR_DB
        ? "0"
        : String(Math.round((9 * (db - MEASURED_FLOOR_DB)) / (loudest - MEASURED_FLOOR_DB))),
    )
    .join("");
}
