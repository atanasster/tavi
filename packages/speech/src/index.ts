import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { killLadder, requireJob, signalGroup, type Watchdog, watchRss } from "@tavi/child-kit";
import { z } from "zod";

import { hasEars, type EarsHeard, type SpeechSetup, type VoiceFiles } from "./engine.js";
import {
  bytesOf,
  encodeFrame,
  FrameReader,
  problemOf,
  MAX_SAY_CHARS,
  samplesOf,
  type SpeechLanguage,
  type SpeechRequest,
  MAX_SOUND_BYTES,
} from "./frames.js";

export { MAX_SAY_CHARS, SPEECH_RATE, type SpeechLanguage } from "./frames.js";
export type { SpeechSetup, VoiceFiles } from "./engine.js";

/**
 * `@tavi/speech`: words out of sound and sound out of words, for a board that has a microphone or a speaker and no
 * speech of its own. The engine is sherpa-onnx, in a child process of its own that stays: loading takes seconds and
 * more than a gigabyte, and native code that fails must take nothing with it. It ships no model.
 *
 * Whoever opens it gives the confinement. A child that ends is started again, sooner the first time than the tenth; what
 * was asked of it is lost, and said to be.
 */

export interface SpeechLaunch {
  readonly argv: readonly string[];
  /** What it reads: this package, its engine, Node, the models and the phonemiser. It writes nothing and reaches no network. */
  readonly readRoots: readonly string[];
}

/** What to start in its place, once confined; or why nothing may be. */
export type SpeechCommand =
  | { readonly command: string; readonly args: readonly string[]; readonly env: Readonly<Record<string, string>> }
  | { readonly refused: string };

export interface SpeechOptions {
  readonly setup: SpeechSetup;
  readonly confine: (launch: SpeechLaunch) => SpeechCommand;
  /** What happened to the child, for whoever runs it: never a word heard or said. */
  readonly log: (line: string) => void;
  /** It hears, or no longer does. */
  readonly onState?: (ready: boolean) => void;
  /** A module that stands in for the engine (tests). */
  readonly engine?: string;
  readonly timing?: Partial<SpeechTiming>;
}

export interface SpeechTiming {
  /** How long the models have to load. */
  readonly startMs: number;
  /** How long it may answer nothing at all while something was asked of it. */
  readonly answerMs: number;
  /** The wait before it is started again: doubled each time it ends soon after, up to `backoffMostMs`. */
  readonly backoffMs: number;
  readonly backoffMostMs: number;
  /** One that ran this long starts the wait over. */
  readonly stableMs: number;
}

const TIMING: SpeechTiming = { startMs: 60_000, answerMs: 30_000, backoffMs: 500, backoffMostMs: 60_000, stableMs: 60_000 };

/** The most it may hold. The recogniser and two voices stay under two gigabytes, and each voice more is about a tenth of one. */
export const SPEECH_RSS_KB = 3 * 1024 * 1024;
/**
 * The most one with no recogniser may hold, by how many voices it may load: 454 MB was measured for one voice saying ten
 * minutes (2026-12-30, macOS and Linux), and each voice more is about 150 MB. Never more than one that hears.
 */
export const voicesRssKb = ({ voices, moreVoices = {} }: SpeechSetup): number =>
  Math.min(SPEECH_RSS_KB, (512 + 160 * (Object.keys(voices).length + Object.keys(moreVoices).length)) * 1024);
/** How often that is looked at: all day long, so not as often as of a child with one task. */
const RSS_EVERY_MS = 5_000;

export interface SaidSound {
  readonly samples: Int16Array;
  /** How much of the text was said once this has sounded, in UTF-16 units. */
  readonly chars: number;
  readonly last: boolean;
  /** The samples' rate, when the voice's own was asked for; `SPEECH_RATE` when it is not named. */
  readonly rate?: number;
}

export interface Saying {
  /** Settles once the last clause was handed over. */
  readonly done: Promise<void>;
  /** Nobody waits for it any more: no clause comes after this, and `done` settles. */
  readonly drop: () => void;
}

export interface Speech {
  /** Whether it can be asked now: it hears, or has loaded all it has when it was given no recogniser. */
  readonly ready: () => boolean;
  /** The words of one turn's sound; waits for the models to load. Refused by one that was given no recogniser. */
  readonly hear: (sound: Int16Array) => Promise<EarsHeard>;
  /**
   * Makes `text` into sound, clause by clause. `ahead` when it is not to be said yet: whatever is comes before it. `voice`: the
   * one of that name, when there is one that speaks `lang`. `ownRate`: the sound at the rate the voice was trained for,
   * which each clause names, in place of `SPEECH_RATE`.
   */
  readonly say: (
    text: string,
    lang: SpeechLanguage,
    onSound: (sound: SaidSound) => void,
    options?: { readonly ahead?: boolean; readonly voice?: string | undefined; readonly ownRate?: boolean },
  ) => Saying;
  readonly close: () => Promise<void>;
}

const AnswerSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("ready") }),
  z.object({
    t: z.literal("heard"),
    id: z.number().int(),
    text: z.string().max(20_000),
    lang: z.enum(["bg", "en"]).optional(),
    voicedMs: z.number().int().min(0).optional(),
  }),
  z.object({
    t: z.literal("clause"),
    id: z.number().int(),
    chars: z.number().int().min(0),
    last: z.boolean(),
    rate: z.number().int().min(8_000).max(48_000).optional(),
  }),
  z.object({ t: z.literal("refused"), id: z.number().int(), message: z.string().max(4_000) }),
  z.object({ t: z.literal("failed"), message: z.string().max(4_000) }),
]);
type Answer = z.infer<typeof AnswerSchema>;

const packageRoot = (): string => dirname(dirname(fileURLToPath(import.meta.url)));

/**
 * The folders the engine is in, or undefined when it is not installed: its binding, and the package with this
 * platform's libraries that the binding loads from beside it.
 */
export function engineDirectories(from: string = import.meta.url): readonly string[] | undefined {
  try {
    const binding = realpathSync(dirname(createRequire(from).resolve("sherpa-onnx-node/package.json")));
    const platform = process.platform === "win32" ? "win" : process.platform;
    const native = createRequire(join(binding, "package.json")).resolve(`sherpa-onnx-${platform}-${process.arch}/package.json`);
    // The folder both are in too: the binding looks for the other there, through a link where the installer made one.
    return [...new Set([dirname(binding), realpathSync(dirname(native))])];
  } catch {
    return undefined;
  }
}

/** How the child is started: what it is given, and what it reads. */
export function speechLaunch(setup: SpeechSetup, engine?: string): SpeechLaunch | { readonly missing: string } {
  const child = join(packageRoot(), "dist", "child.mjs");
  if (!existsSync(child)) return { missing: "@tavi/speech is not built" };
  const engines = engine === undefined ? engineDirectories() : [dirname(engine)];
  if (engines === undefined) return { missing: "sherpa-onnx-node, or its library for this computer, is not installed beside @tavi/speech" };
  const files: string[] = [];
  let gone: string | undefined;
  // Each where it really is: a model may be a link to another disk, and a sandbox opens the file, not the link to it.
  const real = (file: string): string => {
    if (!existsSync(file)) {
      gone ??= file;
      return file;
    }
    const path = realpathSync(file);
    files.push(path);
    return path;
  };
  const { recogniser, detector, voices, moreVoices = {}, phonemiser } = setup;
  if ((recogniser === undefined) !== (detector === undefined))
    return { missing: "a recogniser and a voice detector go together: one was named without the other" };
  const voice = <Voice extends VoiceFiles>(of: Voice): Voice => ({ ...of, model: real(of.model), tokens: real(of.tokens) });
  const resolved: SpeechSetup = {
    ...(recogniser === undefined
      ? {}
      : {
          recogniser: {
            encoder: real(recogniser.encoder),
            ...(recogniser.weights === undefined ? {} : { weights: real(recogniser.weights) }),
            decoder: real(recogniser.decoder),
            joiner: real(recogniser.joiner),
            tokens: real(recogniser.tokens),
          },
        }),
    ...(detector === undefined ? {} : { detector: real(detector) }),
    voices: {
      ...(voices.bg === undefined ? {} : { bg: voice(voices.bg) }),
      ...(voices.en === undefined ? {} : { en: voice(voices.en) }),
    },
    moreVoices: Object.fromEntries(Object.entries(moreVoices).map(([name, of]) => [name, voice(of)])),
    ...(phonemiser === undefined
      ? {}
      : { phonemiser: { program: real(phonemiser.program), ...(phonemiser.data === undefined ? {} : { data: real(phonemiser.data) }) } }),
    threads: setup.threads,
  };
  if (gone !== undefined) return { missing: `${gone} is not there` };
  return {
    argv: [realpathSync(process.execPath), child, JSON.stringify({ ...resolved, ...(engine === undefined ? {} : { engine }) })],
    readRoots: [
      ...new Set([
        packageRoot(),
        ...engines,
        // Those files alone, never the folder one is in: a link may lead into a person's downloads.
        ...files,
      ]),
    ],
  };
}

interface Asked {
  readonly request: SpeechRequest;
  readonly sound?: Uint8Array;
  readonly answered: (answer: Answer, sound: Buffer) => void;
  readonly lost: (why: string) => void;
}

/** The child that runs. */
interface Running {
  readonly process: ChildProcess;
  /** When it had loaded its models. */
  readyAt?: number;
  /** Why it is being ended: from then on nothing is asked of it, and nothing it says is taken. */
  ending?: string;
}

/** Opens it. Its child starts at once, and again whenever it ends, until this is closed. */
export function openSpeech(options: SpeechOptions): Speech {
  const { setup, confine, log, onState } = options;
  const timing = { ...TIMING, ...options.timing };
  /** What was asked and is not answered: while no child is ready, not sent yet. */
  const asked = new Map<number, Asked>();
  let child: Running | undefined;
  let closed = false;
  let lastId = 0;
  let failures = 0;
  let again: NodeJS.Timeout | undefined;
  /** Why there is none now, for what is asked before the next is there. */
  let trouble = "";
  let logged = "";

  /** The child, once it can be asked. */
  const answering = (): Running | undefined => (child?.readyAt === undefined || child.ending !== undefined ? undefined : child);
  const send = ({ process: to }: Running, one: Asked): void => {
    to.stdin?.write(encodeFrame(one.request, one.sound));
  };
  /** Runs while something that was sent is not answered: it takes one thing after another, so any answer shows it goes on. */
  let quiet: NodeJS.Timeout | undefined;
  const listen = (): void => {
    clearTimeout(quiet);
    if (answering() === undefined || asked.size === 0) return;
    quiet = setTimeout(() => end("it did not answer in time"), timing.answerMs);
    quiet.unref();
  };
  const forget = (id: number): Asked | undefined => {
    const one = asked.get(id);
    asked.delete(id);
    return one;
  };
  const loseAll = (why: string): void => {
    for (const id of [...asked.keys()]) forget(id)?.lost(why);
  };
  const ended = ({ readyAt }: Running, why: string): string =>
    readyAt === undefined ? `the speech engine could not start: ${why}` : `the speech engine stopped (${why}); it is started again`;

  /** Ends the child that runs, and what was asked of it; what is asked from now on waits for the next. */
  const end = (why: string): void => {
    if (child === undefined || child.ending !== undefined) return;
    child.ending = why;
    clearTimeout(quiet);
    loseAll(ended(child, why));
    void killLadder(child.process);
  };

  /** There is none now: another is started, after longer each time in a row. */
  const none = (why: string): void => {
    // One that cannot start is tried for ever, and said once.
    if (why !== logged) log(`speech: ${why}`);
    logged = why;
    trouble = why;
    failures += 1;
    if (closed) return;
    clearTimeout(again);
    again = setTimeout(start, Math.min(timing.backoffMostMs, timing.backoffMs * 2 ** Math.min(failures - 1, 16)));
    again.unref();
  };
  const unstarted = (why: string): void => {
    loseAll(why);
    none(why);
  };

  const start = (): void => {
    if (closed) return;
    let started: ChildProcess;
    // Run by a timer, where nobody else would catch what a full disk or a lack of memory throws.
    try {
      const launch = speechLaunch(setup, options.engine);
      if ("missing" in launch) return unstarted(launch.missing);
      const command = confine(launch);
      if ("refused" in command) return unstarted(command.refused);
      started = spawn(command.command, command.args, {
        cwd: packageRoot(),
        env: command.env,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
      });
    } catch (error) {
      return unstarted(problemOf(error));
    }
    follow({ process: started });
  };

  const follow = (mine: Running): void => {
    child = mine;
    const { process: started } = mine;
    const startedAt = Date.now();
    let watchdog: Watchdog | undefined;
    /** Lines the engine wrote once it was given words, which may be in them. */
    let unshown = 0;
    const loading = setTimeout(() => end(`its models did not load in ${String(timing.startMs / 1_000)} s`), timing.startMs);
    loading.unref();
    const exited = (why: string): void => {
      if (child !== mine) return;
      child = undefined;
      clearTimeout(loading);
      clearTimeout(quiet);
      watchdog?.stop();
      // What runs under it does not outlast it, however it ended.
      signalGroup(started, "SIGKILL");
      const { readyAt, ending } = mine;
      if (unshown > 0) log(`speech: the engine wrote ${String(unshown)} lines, not shown since they may hold what was said`);
      if (readyAt !== undefined) onState?.(false);
      if (closed) return loseAll("speech is closed");
      if (readyAt !== undefined && Date.now() - readyAt >= timing.stableMs) failures = 0;
      const line = ended(mine, ending ?? why);
      // One that was being ended has lost what it was asked already: what came since is for the next.
      if (ending === undefined) loseAll(line);
      none(line);
    };
    started.once("error", (error) => exited(error.message));
    started.once("exit", (code, signal) => exited(signal ?? `exit ${String(code)}`));
    started.stdin?.on("error", () => undefined);
    // The engine's own remarks as it loads, which may name a file; a few, so that one that repeats itself fills no log.
    let lines = 0;
    started.stderr?.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split("\n")) {
        if (line.trim() === "") continue;
        if (mine.readyAt !== undefined) unshown += 1;
        else if ((lines += 1) <= 20) log(`speech: ${line.slice(0, 300)}`);
      }
    });
    const reader = new FrameReader(
      (raw, sound) => {
        if (mine.ending !== undefined) return;
        const parsed = AnswerSchema.safeParse(raw);
        if (!parsed.success) return end("it answered with what is no answer");
        take(parsed.data, sound);
      },
      (why) => end(`it answered with ${why}`),
    );
    started.stdout?.on("data", (chunk: Buffer) => {
      if (child === mine && mine.ending === undefined) reader.push(chunk);
    });
    const take = (answer: Answer, sound: Buffer): void => {
      if (answer.t === "failed") return end(answer.message);
      if (answer.t === "ready") {
        clearTimeout(loading);
        mine.readyAt = Date.now();
        logged = "";
        log(`speech: ready after ${String(mine.readyAt - startedAt)} ms`);
        onState?.(true);
        for (const one of asked.values()) send(mine, one);
        return listen();
      }
      // One that was dropped while its answer was on the way is nobody's.
      asked.get(answer.id)?.answered(answer, sound);
      listen();
    };
    try {
      requireJob(started);
    } catch (error) {
      return end(problemOf(error));
    }
    if (started.pid !== undefined)
      watchdog = watchRss(
        started.pid,
        hasEars(setup) ? SPEECH_RSS_KB : voicesRssKb(setup),
        (kb) => end(`it held ${String(Math.round(kb / 1_024))} MB, more than it may`),
        undefined,
        RSS_EVERY_MS,
      );
  };

  const ask = (one: Asked): void => {
    if (closed) return one.lost("speech is closed");
    // It waits for one that is started again in a moment, and hears at once of one that is not.
    if (child === undefined && failures > 1) return one.lost(trouble);
    asked.set(one.request.id, one);
    const to = answering();
    if (to === undefined) return;
    send(to, one);
    if (asked.size === 1) listen();
  };
  const nextId = (): number => (lastId = (lastId + 1) % 2 ** 31);

  start();
  return {
    ready: () => answering() !== undefined,
    hear: async (sound) =>
      await new Promise((resolve, reject) => {
        if (sound.byteLength > MAX_SOUND_BYTES) return reject(new Error("the sound is too long to hear at once"));
        const id = nextId();
        ask({
          request: { t: "hear", id },
          sound: bytesOf(sound),
          answered: (answer) => {
            if (answer.t === "clause" || answer.t === "ready" || answer.t === "failed") return end("it answered another question");
            forget(id);
            if (answer.t === "heard") resolve({ text: answer.text, lang: answer.lang, voicedMs: answer.voicedMs });
            else reject(new Error(answer.message));
          },
          lost: (why) => reject(new Error(why)),
        });
      }),
    say: (text, lang, onSound, { ahead = false, voice, ownRate = false } = {}) => {
      const id = nextId();
      let settle: { readonly resolve: () => void; readonly reject: (error: Error) => void } | undefined;
      const done = new Promise<void>((resolve, reject) => (settle = { resolve, reject }));
      if (text.length > MAX_SAY_CHARS) {
        settle?.reject(new Error(`a text of ${String(text.length)} characters is too long to say at once`));
        return { done, drop: () => undefined };
      }
      ask({
        request: {
          t: "say",
          id,
          lang,
          text,
          ...(voice === undefined ? {} : { voice }),
          ...(ahead ? { ahead: true as const } : {}),
          ...(ownRate ? { rate: "voice" as const } : {}),
        },
        answered: (answer, sound) => {
          if (answer.t === "refused") {
            forget(id);
            settle?.reject(new Error(answer.message));
          } else if (answer.t !== "clause") end("it answered another question");
          else {
            if (answer.last) forget(id);
            onSound({
              samples: samplesOf(sound),
              chars: Math.min(answer.chars, text.length),
              last: answer.last,
              ...(answer.rate === undefined ? {} : { rate: answer.rate }),
            });
            if (answer.last) settle?.resolve();
          }
        },
        lost: (why) => settle?.reject(new Error(why)),
      });
      return {
        done,
        drop: () => {
          if (forget(id) === undefined) return;
          answering()?.process.stdin?.write(encodeFrame({ t: "drop", id }));
          listen();
          settle?.resolve();
        },
      };
    },
    close: async () => {
      if (closed) return;
      closed = true;
      clearTimeout(again);
      loseAll("speech is closed");
      if (child !== undefined) await killLadder(child.process);
    },
  };
}
