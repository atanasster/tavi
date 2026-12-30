import { basename, extname } from "node:path";

import {
  AUDIO_SPEAK_MAX_CHARS,
  AudioSpeakInputSchema,
  type AudioSpeakInput,
  type CallAssessment,
  type ContentLabel,
  type InvocationContext,
  joinLabels,
  keyedError,
  TaviError,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { speakable } from "@tavi/plugin-device/speech";
import type { ToolRegistry } from "@tavi/runtime";

import { folderFileLabel, type FolderFile, type FolderSaver } from "../folders/fs-tools.js";
import type { OwnerVoice } from "./owner-voice.js";
import { languageByLetters, peakOf, piecesOf, SILENCE_PEAK, silence, spokenText, wavOf } from "./spoken-text.js";

/**
 * `audio.speak`: a text, or a text file of the chat's folders, read aloud into a new WAV file of those folders by the
 * owner's voice, on this computer. The file is written as `fs.write` writes a new one, and carries the label of the
 * text it says. A clip with no sound in it is never saved: a call answers with a file that can be heard, or an error.
 */

/** The largest text file read: far more than is said, since Markdown's marks and code are left out before counting. */
const MAX_FILE_BYTES = 256 * 1024;
/**
 * How long one call may take. Ten thousand characters took 36 s on the computers it was measured on; a small one, not
 * measured, is given the room.
 */
const SPEAK_TIMEOUT_MS = 10 * 60_000;
const VERB = "Read text aloud into";
const FOLDER = "audio";

export interface SpeakToolOptions {
  readonly voice: OwnerVoice;
  /** Assesses and writes the new file, as `fs.write` would. */
  readonly saver: FolderSaver;
  /** `folderFileReader`: the text file, under `fs.read`'s confinement. */
  readonly readFile: (path: string, context: InvocationContext, maxBytes: number) => FolderFile;
  /** `folderFileTaint`: what marks the file carries. */
  readonly fileTaint: (file: FolderFile, context: InvocationContext) => Promise<Parameters<typeof folderFileLabel>[1]>;
}

/** A file's name for a text that has none: its first words. */
function nameOf(text: string): string {
  const words =
    spokenText(text)
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  let name = "";
  for (const word of words.slice(0, 6)) {
    if (name.length + word.length > 40) break;
    name = name === "" ? word : `${name}-${word}`;
  }
  return name === "" ? "speech" : name;
}

/** Where the clip goes: what was asked for, or `audio/<name>.wav` by the file read or the text's first words. */
const outputOf = ({ output, path, text }: AudioSpeakInput): string =>
  output ?? `${FOLDER}/${path === undefined ? nameOf(text ?? "") : basename(path, extname(path)) || "speech"}.wav`;

function utf8(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** Why a call is refused for how it is written, before anything is read or said. */
function refusedInput(input: AudioSpeakInput, output: string): TaviError | undefined {
  if ((input.text === undefined) === (input.path === undefined)) return keyedError("INVALID_INPUT", "error.speak.oneOf");
  if (extname(output).toLowerCase() !== ".wav") return keyedError("INVALID_INPUT", "error.speak.notWav", { output });
  return undefined;
}

export function registerSpeakTool(registry: ToolRegistry, options: SpeakToolOptions): void {
  const { voice, saver } = options;
  registry.register({
    id: "audio.speak",
    timeoutMs: SPEAK_TIMEOUT_MS,
    sink: "none",
    version: "1.0.0",
    description: `Reads a text aloud into a new audio file (WAV), on this computer, with Tavi's own voices: nothing leaves it. Pass the \`text\`, or the \`path\` of a text or Markdown file of your folders; Markdown is read as its words. English (en) and Bulgarian (bg) only: \`language\` is told by the text's letters when left out, so pass it for a text of mixed letters. At most ${AUDIO_SPEAK_MAX_CHARS} characters go into one file: read a longer text in parts. When speech is not set up, it says what is missing and the command for each: pass that on.`,
    effect: "mutating",
    requiredPermissions: ["tools.invoke"],
    inputSchema: AudioSpeakInputSchema,
    assess: (input, context): CallAssessment => {
      const parsed = AudioSpeakInputSchema.safeParse(input);
      const output = parsed.success ? outputOf(parsed.data) : `${FOLDER}/speech.wav`;
      const place = { ...saver.assess(output, context, VERB), ruleAliases: ["fs.write"] };
      // Nobody is asked to allow a call that would then be refused for how it is written.
      const refused = parsed.success ? refusedInput(parsed.data, output) : undefined;
      return refused === undefined || place.hardDeny !== undefined
        ? place
        : { ...place, risk: "high", reasons: [refused.message], hardDeny: `audio.speak refused: ${refused.message}` };
    },
    handler: async ({ input, context, signal, contextLabel, assessedSubjects }) => {
      const parsed = AudioSpeakInputSchema.parse(input);
      const output = outputOf(parsed);
      const refused = refusedInput(parsed, output);
      if (refused !== undefined) throw refused;
      // Refused before anything is said: a name that is taken, or a place this chat may not write.
      const place = saver.assess(output, context, VERB);
      if (place.hardDeny !== undefined) throw new TaviError("INVALID_INPUT", `audio.speak refused: ${place.reasons[0] ?? place.hardDeny}`);

      let written: string;
      let label: ContentLabel | undefined = contextLabel;
      if (parsed.path === undefined) written = parsed.text ?? "";
      else {
        const file = options.readFile(parsed.path, context, MAX_FILE_BYTES);
        const text = utf8(file.bytes);
        if (text === undefined) throw keyedError("INVALID_INPUT", "error.speak.notText", { path: parsed.path });
        written = text;
        // The clip says what the file says: it is the file's as much as the chat's.
        const own = folderFileLabel(file, await options.fileTaint(file, context), context, new Date().toISOString());
        label = label === undefined ? own : joinLabels(label, own);
      }
      const spoken = spokenText(written);
      if (spoken === "") throw keyedError("INVALID_INPUT", "error.speak.nothingToSay");
      if (spoken.length > AUDIO_SPEAK_MAX_CHARS)
        throw keyedError("INVALID_INPUT", "error.speak.tooLong", {
          characters: String(spoken.length),
          most: String(AUDIO_SPEAK_MAX_CHARS),
        });
      const language = parsed.language ?? languageByLetters(spoken);
      if (language === undefined) throw keyedError("INVALID_INPUT", "error.speak.noLanguage");

      // Everything missing, said at once: one round of setting up, not one for each piece.
      const missing = await voice.missing(language, parsed.voice);
      if (missing.length > 0)
        throw keyedError(
          "UNAVAILABLE",
          "error.speak.missing",
          { missing: missing.join("; ") },
          { details: { refused: "no-voice", missing } },
        );

      const parts: Int16Array[] = [];
      let rate = 0;
      try {
        const pieces = piecesOf(speakable(spoken, language), await voice.mostAtOnce());
        for (const [index, piece] of pieces.entries()) {
          const said = await voice.say(piece.text, language, { voice: parsed.voice, signal });
          rate = said.rate;
          parts.push(...said.clauses);
          if (index < pieces.length - 1) parts.push(silence(piece.pauseMs / 1_000, rate));
        }
      } catch (error) {
        signal.throwIfAborted();
        throw keyedError("UNAVAILABLE", "error.speak.failed", { reason: errorMessage(error) });
      }
      const samples = parts.reduce((sum, part) => sum + part.length, 0);
      if (samples === 0 || rate === 0 || !parts.some((part) => peakOf(part) > SILENCE_PEAK))
        throw keyedError("UNAVAILABLE", "error.speak.silent");
      const saved = await saver.save(output, wavOf(parts, rate), context, label, assessedSubjects);
      return {
        output: saved.shown,
        durationSec: Math.round((samples / rate) * 10) / 10,
        language,
        voice: parsed.voice ?? language,
        characters: spoken.length,
      };
    },
  });
}
