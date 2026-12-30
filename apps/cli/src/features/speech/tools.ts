import { basename, extname, join } from "node:path";

import {
  AUDIO_SPEAK_MAX_CHARS,
  AudioSpeakInputSchema,
  englishOf,
  textRef,
  type AudioSpeakInput,
  type CallAssessment,
  type ContentLabel,
  type InvocationContext,
  joinLabels,
  keyedError,
  TaviError,
} from "@tavi/contracts";
import { clip, errorMessage } from "@tavi/contracts/util";
import { speakable } from "@tavi/plugin-device/speech";
import type { ToolRegistry } from "@tavi/runtime";

import { cardWords } from "../approvals/card-words.js";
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
/** A character that is not printed: a NUL, a line's end, an escape. */
const UNPRINTED = /\p{Cc}/u;
const UNPRINTED_ALL = /\p{Cc}/gu;
/** How many characters the voices say in a second: both were measured at 18 to 19. */
const CHARS_A_SECOND = 18;
/** How much of the text's beginning a card shows. */
const CARD_BEGINS = 300;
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

/**
 * Where the clip goes: what was asked for, or `audio/<name>.wav` by the file read or the text's first words. That
 * folder is the chat's own `audio/`, said whole: not an attached folder that happens to be labelled `audio`.
 */
function outputOf({ output, path, text }: AudioSpeakInput, context: InvocationContext): string {
  if (output !== undefined) return output;
  const name = `${path === undefined ? nameOf(text ?? "") : basename(path, extname(path)) || "speech"}.wav`;
  return context.folder === undefined ? `${FOLDER}/${name}` : join(context.folder.primary, FOLDER, name);
}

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
  // Only a model writes such a name, and only a model reads this.
  if (UNPRINTED.test(output))
    return new TaviError("INVALID_INPUT", "the output's name holds a control character: name the file in plain characters");
  if (extname(output).toLowerCase() !== ".wav") return keyedError("INVALID_INPUT", "error.speak.notWav", { output });
  return undefined;
}

/** Why a text is refused for what it is, once cleaned: nothing to say, too much for one file, or no letters to tell a language by. */
function refusedText(spoken: string, language: AudioSpeakInput["language"]): TaviError | undefined {
  if (spoken === "") return keyedError("INVALID_INPUT", "error.speak.nothingToSay");
  if (spoken.length > AUDIO_SPEAK_MAX_CHARS)
    return keyedError("INVALID_INPUT", "error.speak.tooLong", { characters: String(spoken.length), most: String(AUDIO_SPEAK_MAX_CHARS) });
  if (language === undefined) return keyedError("INVALID_INPUT", "error.speak.noLanguage");
  return undefined;
}

/** `spokenText`, remembering the last text it cleaned: one call is assessed more than once, and then run, on the same text. */
function cleaner(): (written: string) => string {
  let last: { readonly written: string; readonly spoken: string } | undefined;
  return (written) => {
    if (last?.written !== written) last = { written, spoken: spokenText(written) };
    return last.spoken;
  };
}

/**
 * What a person is shown under the file's name before they allow it: the voice, about how long the clip will be, and
 * how the text begins, on one line.
 */
function cardDetail(input: AudioSpeakInput, spoken: string, language: "en" | "bg", context: InvocationContext): string {
  const t = cardWords(context);
  const voice =
    input.voice !== undefined
      ? t("approval.card.speak.named", { voice: input.voice })
      : t(language === "bg" ? "approval.card.speak.bulgarian" : "approval.card.speak.english");
  const seconds = Math.max(1, Math.round(spoken.length / CHARS_A_SECOND));
  const length =
    seconds < 90
      ? t("approval.card.speak.seconds", { voice, count: String(seconds) })
      : t("approval.card.speak.minutes", { voice, count: String(Math.round(seconds / 60)) });
  return `${length}\n\n${t("approval.card.speak.begins", { text: clip(spoken, CARD_BEGINS, { squeeze: true }) })}`;
}

export function registerSpeakTool(registry: ToolRegistry, options: SpeakToolOptions): void {
  const { voice, saver } = options;
  const clean = cleaner();
  registry.register({
    id: "audio.speak",
    timeoutMs: SPEAK_TIMEOUT_MS,
    sink: "none",
    version: "1.0.0",
    description: `Reads a text aloud into a new audio file (WAV), on this computer, with Tavi's own voices: nothing leaves it. Pass the \`text\`, or the \`path\` of a text or Markdown file of your folders; Markdown is read as its words. English (en) and Bulgarian (bg) only: \`language\` is told by the text's letters when left out, so pass it for a text of mixed letters; another language is read badly, not refused. At most ${AUDIO_SPEAK_MAX_CHARS} characters go into one file: read a longer text in parts. When speech is not set up, it says what is missing and the command for each: pass that on.`,
    effect: "mutating",
    requiredPermissions: ["tools.invoke"],
    inputSchema: AudioSpeakInputSchema,
    assess: (input, context): CallAssessment => {
      const parsed = AudioSpeakInputSchema.safeParse(input);
      const output = parsed.success ? outputOf(parsed.data, context) : `${FOLDER}/speech.wav`;
      // A name no file can have (a NUL in it) is refused below; the place is assessed without what cannot be looked up.
      // One the computer will not even look up (too long a name) is refused with what it said.
      let place: CallAssessment;
      try {
        place = { ...saver.assess(output.replace(UNPRINTED_ALL, ""), context, VERB), ruleAliases: ["fs.write"] };
      } catch (error) {
        const why = `the output cannot be a file's name here: ${errorMessage(error).split(",")[0] ?? ""}`;
        return {
          ...saver.assess(`${FOLDER}/speech.wav`, context, VERB),
          ruleAliases: ["fs.write"],
          risk: "high",
          reasons: [why],
          hardDeny: `audio.speak refused: ${why}`,
        };
      }
      // Nobody is asked to allow a call that would then be refused for how it is written.
      const refused = parsed.success ? refusedInput(parsed.data, output) : undefined;
      if (refused !== undefined && place.hardDeny === undefined)
        return { ...place, risk: "high", reasons: [refused.message], hardDeny: `audio.speak refused: ${refused.message}` };
      if (!parsed.success || place.hardDeny !== undefined) return place;
      // The text as the call will say it. A file that cannot be read here gets no more on its card: the call says why.
      let written = parsed.data.text;
      if (parsed.data.path !== undefined) {
        try {
          written = utf8(options.readFile(parsed.data.path, context, MAX_FILE_BYTES).bytes);
        } catch {
          return place;
        }
      }
      if (written === undefined) return place;
      const spoken = clean(written);
      const language = parsed.data.language ?? languageByLetters(spoken);
      // Nor is anybody asked to allow a text the call would then refuse.
      const unsayable = refusedText(spoken, language);
      if (unsayable !== undefined || language === undefined)
        return {
          ...place,
          risk: "high",
          reasons: [unsayable?.message ?? ""],
          hardDeny: `audio.speak refused: ${unsayable?.message ?? ""}`,
        };
      return { ...place, display: { ...place.display, detail: cardDetail(parsed.data, spoken, language, context) } };
    },
    handler: async ({ input, context, signal, contextLabel, assessedSubjects }) => {
      const parsed = AudioSpeakInputSchema.parse(input);
      const output = outputOf(parsed, context);
      const refused = refusedInput(parsed, output);
      if (refused !== undefined) throw refused;
      // Refused before anything is said: a name that is taken, a place this chat may not write, or no name at all.
      let place: CallAssessment;
      try {
        place = saver.assess(output, context, VERB);
      } catch (error) {
        throw new TaviError(
          "INVALID_INPUT",
          `audio.speak refused: the output cannot be a file's name here: ${errorMessage(error).split(",")[0] ?? ""}`,
        );
      }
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
      const spoken = clean(written);
      const language = parsed.language ?? languageByLetters(spoken);
      const unsayable = refusedText(spoken, language);
      if (unsayable !== undefined) throw unsayable;
      if (language === undefined) throw keyedError("INVALID_INPUT", "error.speak.noLanguage");

      // Everything missing, said at once: one round of setting up, not one for each piece.
      const missing = await voice.missing(language, parsed.voice);
      if (missing.length > 0)
        throw keyedError(
          "UNAVAILABLE",
          "error.speak.missing",
          // Each reason is said in the reader's language, the list joined as one.
          { missing: missing.reduceRight((rest, first) => textRef("error.speak.missing.and", { first, rest })) },
          { details: { refused: "no-voice", missing: missing.map(englishOf) } },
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
