import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

import { bytesOf, encodeFrame, FrameReader, problemOf, samplesOf, type SpeechAnswer, type SpeechRequest } from "./frames.js";
import { createEars, createVoices, hasEars, type EngineLike, type SpeechSetup } from "./engine.js";

/**
 * The speech add-on's child: one process that keeps the recogniser, when it was given one, and the voices loaded, and answers frames on its
 * standard output for those on its standard input until that closes. It runs confined: it reads this package, its
 * engine, Node, the models and the phonemiser, writes nothing and reaches no network. Its one argument is the setup as
 * JSON. What it hears and says is in memory only, and never in what it logs.
 */

/** How long the phonemiser has for one clause: one that hangs must not hold the voice. */
const PHONEMES_WITHIN_MS = 5_000;
/** The most it may answer for one. */
const PHONEMES_MAX_BYTES = 256 * 1024;
/**
 * What the phonemiser writes where a text goes into another language and back, "(en)" and "(bg)": every sign of it is
 * in a voice's table, so a voice would say it.
 */
const LANGUAGE_MARKS = /\([a-z]{2,3}(?:-[a-z0-9]{1,8}){0,3}\)/gu;

const setup = JSON.parse(process.argv[2] ?? "{}") as SpeechSetup & { readonly engine?: string };

const answer = (message: SpeechAnswer, sound?: Uint8Array): void => {
  process.stdout.write(encodeFrame(message, sound));
};

/** The phonemes of one clause, from a program of its own whose licence is not ours: the clause goes in on its input, never as an argument. */
async function phonemesOf(clause: string, voice: string): Promise<string> {
  const { phonemiser } = setup;
  if (phonemiser === undefined) throw new Error("espeak-ng is not installed");
  const { program, data } = phonemiser;
  return await new Promise((resolve, reject) => {
    const child = spawn(program, ["-q", "--ipa", "-v", voice, "--stdin", ...(data === undefined ? [] : [`--path=${data}`])], {
      stdio: ["pipe", "pipe", "ignore"],
      timeout: PHONEMES_WITHIN_MS,
      killSignal: "SIGKILL",
      windowsHide: true,
    });
    const parts: Buffer[] = [];
    let size = 0;
    child.once("error", (error) => reject(new Error(`espeak-ng could not be started: ${error.message}`)));
    child.stdout.on("data", (part: Buffer) => {
      size += part.length;
      if (size > PHONEMES_MAX_BYTES) child.kill("SIGKILL");
      else parts.push(part);
    });
    child.once("close", (code, signal) => {
      if (code !== 0) return reject(new Error(`espeak-ng ended with ${signal ?? String(code)}`));
      const lines = Buffer.concat(parts).toString("utf8").replace(LANGUAGE_MARKS, "").split("\n");
      const phonemes = lines.map((line) => line.trim()).filter((line) => line !== "");
      if (phonemes.length === 0) reject(new Error("espeak-ng gave no phonemes"));
      else resolve(phonemes.join(" "));
    });
    child.stdin.on("error", () => undefined);
    // Without the line's end it drops the end of the last word it reads.
    child.stdin.end(`${clause}\n`);
  });
}

async function main(): Promise<void> {
  const name = setup.engine ?? "sherpa-onnx-node";
  const loaded = (await import(isAbsolute(name) ? pathToFileURL(name).href : name)) as EngineLike & { readonly default?: EngineLike };
  const engine = loaded.default ?? loaded;
  const ears = hasEars(setup) ? await createEars(engine, setup) : undefined;
  const voices = createVoices(engine, setup, phonemesOf);

  const dropped = new Set<number>();
  const waiting = new Set<number>();
  const hears: { readonly id: number; readonly sound: Int16Array }[] = [];
  const says: Extract<SpeechRequest, { readonly t: "say" }>[] = [];

  /** One at a time, each to its end: the next is chosen once the last is done, what is wanted now before what is made ahead. */
  const lane = <T extends { readonly id: number }>(next: () => T | undefined, work: (one: T) => Promise<void>): (() => void) => {
    let busy = false;
    const run = async (): Promise<void> => {
      if (busy) return;
      busy = true;
      for (let one = next(); one !== undefined; one = next()) {
        try {
          if (!dropped.has(one.id)) await work(one);
        } catch (error) {
          if (!dropped.has(one.id)) answer({ t: "refused", id: one.id, message: problemOf(error) });
        }
        waiting.delete(one.id);
        dropped.delete(one.id);
      }
      busy = false;
    };
    return () => void run();
  };
  const hear = lane(
    () => hears.shift(),
    async ({ id, sound }) => {
      if (ears === undefined) throw new Error("this engine was given no recogniser: it speaks and does not hear");
      const { text, lang, voicedMs } = await ears.hear(sound);
      if (!dropped.has(id))
        answer({ t: "heard", id, text, ...(lang === undefined ? {} : { lang }), ...(voicedMs === undefined ? {} : { voicedMs }) });
    },
  );
  const say = lane(
    () => {
      const now = says.findIndex(({ ahead }) => ahead !== true);
      return says.splice(Math.max(0, now), 1)[0];
    },
    async ({ id, lang, voice, text, rate: asked }) => {
      for await (const { samples, chars, last, rate } of voices.say(text, lang, voice, asked === "voice")) {
        // Between two clauses: what nobody waits for is not made to its end.
        if (dropped.has(id)) return;
        answer({ t: "clause", id, chars, last, ...(rate === undefined ? {} : { rate }) }, bytesOf(samples));
      }
    },
  );

  const reader = new FrameReader(
    (raw, sound) => {
      const request = raw as SpeechRequest;
      if (request.t === "drop") {
        if (waiting.has(request.id)) dropped.add(request.id);
        return;
      }
      waiting.add(request.id);
      if (request.t === "hear") {
        hears.push({ id: request.id, sound: samplesOf(sound) });
        hear();
      } else {
        says.push(request);
        say();
      }
    },
    (broken) => {
      process.stderr.write(`${broken}\n`);
      process.exit(1);
    },
  );
  answer({ t: "ready" });
  process.stdin.on("data", (chunk: Buffer) => reader.push(chunk));
}

// Whoever runs it has gone, or wants it gone.
process.stdin.once("end", () => process.exit(0));
process.stdout.on("error", () => process.exit(0));
main().catch((error: unknown) => {
  process.stdout.write(encodeFrame({ t: "failed", message: problemOf(error) }), () => process.exit(1));
});
