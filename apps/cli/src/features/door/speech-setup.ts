import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { TaviError } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { definedOnly } from "@tavi/contracts/util";
import { writeFileAtomic } from "@tavi/node-kit";

import { EXIT } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import { emit } from "../../cli/output.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import { resolveDataDirectory } from "../../shared/data-directory.js";
import { packInstalled } from "../../shared/optional-import.js";
import { shellQuoted } from "../../shared/terminal-text.js";
import { fetchModel, MODEL_FETCH_TIMEOUT_MS, type ModelFetch } from "../device/models.js";
import { type Espeak, espeakInstall, espeakOf, findEspeak } from "./espeak.js";
import { piperVoice, type PiperVoice } from "./piper.js";
import { readSpeechFiles, SPEECH_SETUP_FILE, speechDirectory, SpeechFilesSchema, type SpeechFiles, whyNot } from "./speech-files.js";
import { readSpeechList, SPEECH_LIST, type SpeechFile, type SpeechList } from "./speech-list.js";

/**
 * `tavi setup speech`: the models that speech at the door runs on, fetched into the data directory. It says first what
 * each is, whose, and how large, and fetches nothing until it is told to. With `--voices` it is the voices alone, a
 * sixth of it all, where no board is to be heard.
 */

export interface SpeechSetupOptions {
  /** A list of the person's own, in place of the one Tavi ships. */
  readonly list?: string;
  /** Fetch them. */
  readonly yes?: boolean;
  /** The voices alone: what hears is neither listed, fetched nor taken away. */
  readonly voices?: boolean;
  readonly format: "text" | "json";
  readonly dataDirectory?: string;
}

export interface SpeechSetupHost {
  readonly platform: NodeJS.Platform;
  readonly fetch?: ModelFetch;
  readonly espeak: () => Espeak | undefined;
  readonly packInstalled: (name: string) => boolean;
}

/** A file of the list, by its own name in the folder. */
interface Listed {
  readonly as: string;
  readonly file: SpeechFile;
}

/** Another version of a file is another file, so what is in use is never written over. */
const named = (kind: string, file: SpeechFile, end: string): Listed => ({ as: `${kind}-${file.sha256.slice(0, 12)}${end}`, file });
/** What this command calls its files, and so may clear away. */
const OURS =
  /^(encoder|weights|decoder|joiner|tokens|detector|voice-bg|voice-en|voice-x-[a-z0-9-]{1,40})-[0-9a-f]{12}\.(onnx|bin|txt|json|tokens\.txt)$/;
/** Those of them that are a voice's. */
const VOICE_FILE = /^voice-/;
/** What a download that was stopped left of one. */
const LEFT = /^\.(.+)\.[0-9a-f]{12}\.partial$/;

/** Every file of the list, by what it is for. */
function filesOf({ recogniser, detector, voices, moreVoices = {} }: SpeechList) {
  const { weights } = recogniser;
  /** `called`: the name a device is given it by; a language's own voice has none. */
  const voiceFiles = (kind: string, lang: Locale, voice: NonNullable<SpeechList["voices"]["bg"]>, called?: string) => {
    const config = named(kind, voice.config, ".json");
    return { lang, called, voice, config, model: named(kind, voice.model, ".onnx"), tokens: config.as.replace(/\.json$/, ".tokens.txt") };
  };
  return {
    recogniser: {
      encoder: named("encoder", recogniser.encoder, ".onnx"),
      ...(weights === undefined ? {} : { weights: { as: weights.name, file: weights } }),
      decoder: named("decoder", recogniser.decoder, ".onnx"),
      joiner: named("joiner", recogniser.joiner, ".onnx"),
      tokens: named("tokens", recogniser.tokens, ".txt"),
    },
    detector: named("detector", detector.model, ".onnx"),
    voices: [
      ...(["bg", "en"] as const).flatMap((lang) => {
        const voice = voices[lang];
        return voice === undefined ? [] : [voiceFiles(`voice-${lang}`, lang, voice)];
      }),
      ...Object.entries(moreVoices).map(([name, voice]) => voiceFiles(`voice-x-${name}`, voice.lang, voice, name)),
    ],
  };
}
type ListedFiles = ReturnType<typeof filesOf>;

const NOTHING = new Uint8Array();
/** Whether `path` is the file listed, with nothing after it but `trailer`, or with whatever there is. */
async function isThere(path: string, { bytes, sha256 }: SpeechFile, trailer: Uint8Array | "any" = NOTHING): Promise<boolean> {
  try {
    const { size } = statSync(path);
    if (trailer === "any" ? size < bytes : size !== bytes + trailer.length) return false;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path, { end: bytes - 1 })) hash.update(chunk as Buffer);
    if (hash.digest("hex") !== sha256) return false;
    if (trailer === "any" || trailer.length === 0) return true;
    const end: Buffer[] = [];
    for await (const chunk of createReadStream(path, { start: bytes })) end.push(chunk as Buffer);
    return Buffer.concat(end).equals(trailer);
  } catch {
    return false;
  }
}

const megabytes = (bytes: number): string => (bytes < 1_000_000 ? "under 1 MB" : `${String(Math.round(bytes / 1_000_000))} MB`);

/** What `speech.json` says, or why it cannot be read. */
function readable(directory: string): { readonly files?: SpeechFiles | undefined; readonly broken?: string } {
  try {
    return { files: readSpeechFiles(directory) };
  } catch (error) {
    return { broken: whyNot(error) };
  }
}

/**
 * Whether `speech.json` names the files of this list and no others, and what was made of them is there. `voicesOnly`:
 * whatever it hears with, or nothing.
 */
function inUse(
  directory: string,
  setUp: SpeechFiles | undefined,
  { recogniser, detector, voices }: ListedFiles,
  voicesOnly: boolean,
): boolean {
  if (setUp === undefined) return false;
  const names = Object.fromEntries(Object.entries(recogniser).map(([part, { as }]) => [part, as]));
  const said = [
    ...Object.entries(setUp.voices).flatMap(([lang, voice]) => (voice === undefined ? [] : [[lang, "", voice.model, voice.tokens]])),
    ...Object.entries(setUp.moreVoices ?? {}).map(([name, { lang, model, tokens }]) => [lang, name, model, tokens]),
  ];
  const hears = setUp.recogniser !== undefined && isDeepStrictEqual({ ...setUp.recogniser }, names) && setUp.detector === detector.as;
  return (
    (voicesOnly || hears) &&
    isDeepStrictEqual(said.sort(), voices.map(({ lang, called = "", model, tokens }) => [lang, called, model.as, tokens]).sort()) &&
    voices.every(({ tokens }) => existsSync(join(directory, tokens)))
  );
}

export async function speechSetupCommand(
  options: ResolvedDataDirectory<SpeechSetupOptions>,
  io: CliIo,
  host: SpeechSetupHost = { platform: process.platform, espeak: () => findEspeak(), packInstalled },
): Promise<number> {
  if (host.platform !== "darwin" && host.platform !== "linux") {
    io.stderr("speech for the boards at the door runs on macOS and Linux only\n");
    return EXIT.unavailable;
  }
  const list = options.list === undefined ? SPEECH_LIST : readSpeechList(options.list);
  const files = filesOf(list);
  const voicesOnly = options.voices === true;
  const directory = speechDirectory(options.dataDirectory);
  const partOf = async (
    { name, licence, credit }: SpeechList["detector"] | SpeechList["recogniser"],
    listed: readonly Listed[],
    open?: Listed,
  ) => {
    // What follows a voice's model is made of its settings, which may not be here yet.
    const there = await Promise.all(
      listed.map(async (one) => await isThere(join(directory, one.as), one.file, one === open ? "any" : NOTHING)),
    );
    const sum = (some: readonly Listed[]): number => some.reduce((bytes, { file }) => bytes + file.bytes, 0);
    return { name, licence, credit, bytes: sum(listed), toFetch: sum(listed.filter((_, at) => there[at] === false)) };
  };
  const parts = await Promise.all([
    ...(voicesOnly ? [] : [partOf(list.recogniser, Object.values(files.recogniser)), partOf(list.detector, [files.detector])]),
    ...files.voices.map(async ({ voice, called, config, model }) => ({
      ...(await partOf(voice, [config, model], model)),
      ...definedOnly({ voice: called }),
    })),
  ]);
  const toFetch = parts.reduce((sum, part) => sum + part.toFetch, 0);
  const say = (line: string): void => {
    if (options.format === "text") io.stdout(`${line}\n`);
  };
  say(
    voicesOnly
      ? "Voices that read text into sound, on this computer: nothing said leaves it."
      : "Speech for the boards at your door, on this computer: nothing said or heard leaves it.",
  );
  for (const part of parts)
    say(
      `  ${part.name}${"voice" in part && part.voice !== undefined ? ` (the voice ${part.voice})` : ""}: ${megabytes(part.bytes)}, ${part.toFetch === 0 ? "in place" : "to fetch"}. ${part.licence}, by ${part.credit}.`,
    );
  const fetches = options.yes === true;
  const goes = Object.keys(readable(directory).files?.moreVoices ?? {}).filter(
    (name) => !files.voices.some(({ called }) => called === name),
  );
  if (goes.length > 0)
    say(
      `This list does not name ${goes.join(", ")}, set up here before: ${fetches ? "removed" : "--yes removes that"}. A device given one speaks with its language's own voice.`,
    );
  if (fetches) await fetchSpeech(directory, list, files, { fetch: host.fetch, say, voicesOnly });
  const { files: setUp, broken } = readable(directory);
  const used = inUse(directory, setUp, files, voicesOnly) && (fetches || toFetch === 0);
  if (broken !== undefined)
    say(`${join(directory, SPEECH_SETUP_FILE)} cannot be read (${broken}). With --yes it is set aside and another is written.`);
  // Only what was asked for: without them it would fetch Tavi's own list, or into another folder.
  const commandFor = (voices: boolean): string =>
    [
      `tavi setup speech${voices ? " --voices" : ""} --yes`,
      ...(options.list === undefined ? [] : [`--list ${shellQuoted(options.list)}`]),
      ...(options.dataDirectory === resolveDataDirectory(undefined) ? [] : [`--data-dir ${shellQuoted(options.dataDirectory)}`]),
    ].join(" ");
  if (!used) {
    const command = commandFor(voicesOnly);
    say(
      toFetch === 0
        ? `All of them are here. Put them to use with \`${command}\`.`
        : `Nothing was fetched. \`${command}\` fetches ${megabytes(toFetch)} into ${directory}.`,
    );
  }
  const pack = host.packInstalled("@tavi/speech");
  if (!pack) say("Still needed: the speech add-on, `tavi plugins install speech`.");
  const { espeak, gone } = espeakOf(setUp?.phonemiser, host.espeak);
  const speaks = files.voices.length > 0;
  if (gone !== undefined) say(`${gone}, which ${SPEECH_SETUP_FILE} names for espeak-ng, is not there.`);
  if (speaks && espeak === undefined)
    say(
      voicesOnly
        ? `Still needed for a voice to speak, in Bulgarian and in English: espeak-ng, a program of its own, \`${espeakInstall(host.platform)}\`.`
        : `Still needed for a board to speak, in Bulgarian and in English: espeak-ng, a program of its own, \`${espeakInstall(host.platform)}\`. Without it boards are heard and answer as text.`,
    );
  const ready = used && pack && (espeak !== undefined || !speaks);
  const hears = setUp?.recogniser !== undefined;
  if (ready && !voicesOnly) say("Speech is set up. `tavi door serve` takes it up within a few seconds.");
  if (ready && voicesOnly)
    say(
      hears
        ? "The voices are set up, beside what hears the boards at your door."
        : `The voices are set up. No board is heard with them alone: \`${commandFor(false)}\` adds that later, and keeps these.`,
    );
  if (options.format === "json")
    emit(
      io,
      "json",
      {
        directory,
        ready,
        hears,
        inUse: used,
        addOn: pack,
        espeak: espeak?.program ?? null,
        bytesToFetch: fetches ? 0 : toFetch,
        models: parts.map(({ toFetch: missing, ...part }) => ({ ...part, inPlace: fetches || missing === 0 })),
      },
      () => "",
    );
  return EXIT.ok;
}

/** Fetches what is not there, then says in `speech.json` what is. */
async function fetchSpeech(
  directory: string,
  list: SpeechList,
  files: ListedFiles,
  {
    fetch,
    say,
    voicesOnly,
  }: { readonly fetch: ModelFetch | undefined; readonly say: (line: string) => void; readonly voicesOnly: boolean },
): Promise<void> {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // What was there before by hand stays: which program makes the phonemes, and how many threads.
  const { files: before, broken } = readable(directory);
  const { weights } = files.recogniser;
  const inTheWay =
    !voicesOnly && weights !== undefined && before?.recogniser?.weights !== weights.as && existsSync(join(directory, weights.as));
  if (inTheWay && weights !== undefined && !(await isThere(join(directory, weights.as), weights.file)))
    throw new TaviError("CONFLICT", `${join(directory, weights.as)} is there already and is not this list's: move it away first`);
  const get = async (name: string, { as, file }: Listed, trailer?: Uint8Array): Promise<string> => {
    if (await isThere(join(directory, as), file, trailer)) return as;
    say(`Fetching ${name} (${megabytes(file.bytes)})…`);
    await fetchModel(directory, { name, url: file.url, sha256: file.sha256, file: as }, fetch, { bytes: file.bytes, trailer });
    return as;
  };
  const voices: SpeechFiles["voices"] = {};
  const moreVoices: NonNullable<SpeechFiles["moreVoices"]> = {};
  const kept: string[] = [];
  for (const { lang, called, voice, config, model, tokens } of files.voices) {
    await get(`the settings of ${voice.name}`, config);
    let piper: PiperVoice;
    try {
      piper = piperVoice(JSON.parse(readFileSync(join(directory, config.as), "utf8")));
    } catch (error) {
      throw new TaviError("INVALID_INPUT", `${voice.name} is not a Piper voice this can use: ${whyNot(error)}`);
    }
    await get(voice.name, model, piper.trailer);
    writeFileAtomic(join(directory, tokens), piper.tokens);
    const { noiseScale, noiseScaleW, lengthScale, phonemes } = piper;
    const made = { model: model.as, tokens, phonemes, noiseScale, noiseScaleW, lengthScale };
    if (called === undefined) voices[lang] = made;
    else moreVoices[called] = { ...made, lang };
    kept.push(model.as, config.as, tokens);
  }
  const { name } = list.recogniser;
  const { encoder, decoder, joiner, tokens } = files.recogniser;
  // With the voices alone, what hears stays whatever it was: as it is named, or not there.
  const recogniser = voicesOnly
    ? before?.recogniser
    : {
        encoder: await get(name, encoder),
        decoder: await get(`${name}: decoder`, decoder),
        joiner: await get(`${name}: joiner`, joiner),
        tokens: await get(`${name}: tokens`, tokens),
        ...definedOnly({ weights: weights?.as }),
      };
  const detector = voicesOnly ? before?.detector : await get(list.detector.name, files.detector);
  // The encoder opens its weights by a name of their own, which the ones in use may have: they get it when all else is here.
  const weighed = voicesOnly || weights === undefined || (await isThere(join(directory, weights.as), weights.file));
  const arrived = weighed || weights === undefined ? undefined : await get(`${name}: weights`, named("weights", weights.file, ".bin"));
  const setUp: SpeechFiles = {
    ...(recogniser === undefined || detector === undefined ? {} : { recogniser, detector }),
    voices,
    ...(Object.keys(moreVoices).length === 0 ? {} : { moreVoices }),
    ...definedOnly({ phonemiser: before?.phonemiser, threads: before?.threads }),
  };
  // What the door would refuse is not put in place of what it runs on.
  SpeechFilesSchema.parse(setUp);
  if (arrived !== undefined && weights !== undefined) renameSync(join(directory, arrived), join(directory, weights.as));
  const path = join(directory, SPEECH_SETUP_FILE);
  if (broken !== undefined) {
    renameSync(path, `${path}.unreadable`);
    say(`${path} could not be read (${broken}): it is kept as ${SPEECH_SETUP_FILE}.unreadable, and nothing of it was taken over.`);
  }
  writeFileAtomic(path, `${JSON.stringify(setUp, null, 2)}\n`);
  const used = new Set([...Object.values(setUp.recogniser ?? {}), ...(setUp.detector === undefined ? [] : [setUp.detector]), ...kept]);
  // Of an earlier list: nothing names them any more. Weights go with an encoder that was fetched here.
  const old = before?.recogniser !== undefined && OURS.test(before.recogniser.encoder) ? before.recogniser.weights : undefined;
  // With the voices alone, only a voice's files are cleared: what hears may be there under a `speech.json` that could not be read.
  const mine = (one: string): boolean => !voicesOnly || VOICE_FILE.test(one) || VOICE_FILE.test(LEFT.exec(one)?.[1] ?? "");
  for (const one of readdirSync(directory)) {
    const file = join(directory, one);
    if (!used.has(one) && mine(one) && (OURS.test(one) || one === old || isLeft(file, one))) rmSync(file, { force: true });
  }
}

/** Whether it is what is left of a download that was stopped: one that goes on, in another terminal, was written to since. */
const isLeft = (path: string, name: string): boolean =>
  OURS.test(LEFT.exec(name)?.[1] ?? "") &&
  Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > MODEL_FETCH_TIMEOUT_MS;
