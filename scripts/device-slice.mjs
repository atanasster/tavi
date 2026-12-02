#!/usr/bin/env node
/**
 * The thin voice slice: a throwaway device loop over a running owner, to time
 * each stage of a spoken turn before anything is optimised.
 *
 * Each utterance comes from `--stt-cmd` (run once per utterance; its stdout is
 * the transcript, e.g. a script that records until silence and runs a resident
 * whisper.cpp server) or, without it, from a line typed on stdin. The text is
 * sent to the owner as a turn in one chat, the streamed answer is cut into
 * sentences, and each sentence is piped to `--tts-cmd` (e.g.
 * `piper --model en_US-lessac-low.onnx --output_raw | aplay -r 16000 -f S16_LE`)
 * as it closes. Without `--tts-cmd` sentences are printed.
 *
 * Every turn appends one JSON line to `--log` (default
 * `reports/physical-agent-profile/slice.jsonl`) with the stage times in ms
 * from the start of the utterance: transcript final, turn admitted, first
 * streamed word, first sentence, first speech process started, turn done.
 *
 * Usage:
 *   node scripts/device-slice.mjs --data-dir ~/.tavi [--stt-cmd "./record-and-transcribe.sh"] [--tts-cmd "piper ... | aplay ..."]
 */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const clientNodeEntry = join(root, "packages", "client", "dist", "node.mjs");

function parseArgs(argv) {
  const options = {
    dataDir: process.env.TAVI_DATA_DIR ?? join(homedir(), ".tavi"),
    sttCmd: undefined,
    ttsCmd: undefined,
    log: join(root, "reports", "physical-agent-profile", "slice.jsonl"),
    workspaceId: "default",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--data-dir") options.dataDir = resolve(argv[++i] ?? options.dataDir);
    else if (arg === "--stt-cmd") options.sttCmd = argv[++i];
    else if (arg === "--tts-cmd") options.ttsCmd = argv[++i];
    else if (arg === "--log") options.log = resolve(argv[++i] ?? options.log);
    else if (arg === "--workspace") options.workspaceId = argv[++i] ?? options.workspaceId;
    else throw new Error(`unknown option ${arg}`);
  }
  return options;
}

/**
 * Sentences as they close in a growing text: a sentence ends at `.`, `!` or
 * `?` followed by whitespace, or at a comma once it is 60 characters long, so
 * speech starts without waiting for a long sentence. Returns the closed
 * sentences and the open remainder.
 */
export function closedSentences(text) {
  const sentences = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];
    const atBoundary = next === undefined ? false : /\s/.test(next);
    if (atBoundary && (char === "." || char === "!" || char === "?" || (char === "," && i - start >= 60))) {
      const sentence = text.slice(start, i + 1).trim();
      if (sentence !== "") sentences.push(sentence);
      start = i + 1;
    }
  }
  return { sentences, rest: text.slice(start) };
}

/** One utterance's transcript: the speech command's stdout, or a typed line. */
function nextUtterance(options, lines) {
  if (options.sttCmd === undefined) return lines.next().then((line) => (line.done ? undefined : line.value));
  return new Promise((resolveText, reject) => {
    const child = spawn(options.sttCmd, { shell: true, stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolveText(out.trim()) : reject(new Error(`--stt-cmd exited with ${code}`))));
  });
}

/** Speaks sentences one after another, in order; resolves the first time a speech process starts. */
function speaker(options) {
  let queue = Promise.resolve();
  return {
    say(sentence, onStart) {
      queue = queue.then(
        () =>
          new Promise((done) => {
            if (options.ttsCmd === undefined) {
              onStart();
              process.stdout.write(`${sentence}\n`);
              done();
              return;
            }
            const child = spawn(options.ttsCmd, { shell: true, stdio: ["pipe", "inherit", "inherit"] });
            onStart();
            child.on("exit", () => done());
            child.on("error", () => done());
            // A speech command that exits before reading its input must not crash the loop.
            child.stdin.on("error", () => {});
            child.stdin.end(sentence);
          }),
      );
    },
    drained: () => queue,
  };
}

async function main() {
  if (!existsSync(clientNodeEntry)) throw new Error("Build outputs missing. Run `pnpm run build` first.");
  const options = parseArgs(process.argv.slice(2));
  const { connectToOwner } = await import(pathToFileURL(clientNodeEntry).href);
  const client = await connectToOwner(options.dataDir);
  mkdirSync(dirname(options.log), { recursive: true });
  const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  let taskId;
  let turn = 0;
  try {
    for (;;) {
      if (options.sttCmd === undefined) process.stderr.write("> ");
      const t0 = performance.now();
      const text = await nextUtterance(options, lines);
      if (text === undefined) break;
      if (text === "") continue;
      const stages = { transcriptMs: performance.now() - t0 };
      const voice = speaker(options);
      let streamed = "";
      await new Promise((resolveTurn, rejectTurn) => {
        // As in profile-serve.mjs: events can arrive before the run's answer, so the turn ends once both have.
        let subscription;
        let settled = false;
        let runOpened = false;
        let turnEnded = false;
        const end = (error) => {
          if (settled) return;
          if (error === undefined && !(runOpened && turnEnded)) return;
          settled = true;
          subscription?.close().catch(() => {});
          if (error === undefined) resolveTurn();
          else rejectTurn(error);
        };
        client
          .run(
            {
              workspaceId: options.workspaceId,
              principal: "operator",
              approval: "approve",
              prompt: text,
              ...(taskId === undefined ? {} : { taskId }),
              operationKey: `device-slice-${Date.now()}-${turn}`,
            },
            {
              onEvent: (event) => {
                if (event.kind === "text.delta") {
                  stages.firstDeltaMs ??= performance.now() - t0;
                  streamed += event.text;
                  const { sentences, rest } = closedSentences(streamed);
                  streamed = rest;
                  for (const sentence of sentences) {
                    stages.firstSentenceMs ??= performance.now() - t0;
                    voice.say(sentence, () => {
                      stages.firstSpeechMs ??= performance.now() - t0;
                    });
                  }
                } else if (event.kind === "task.completed" || event.kind === "task.waiting") {
                  if (streamed.trim() !== "") voice.say(streamed.trim(), () => {});
                  streamed = "";
                  turnEnded = true;
                  end();
                } else if (event.kind === "task.failed" || event.kind === "task.stopped") {
                  end(new Error(`turn ended with ${event.kind}`));
                }
              },
              onEnd: (error) => {
                if (!turnEnded) end(error ?? new Error("the turn's stream ended before the turn did"));
              },
            },
          )
          .then((opened) => {
            subscription = opened.subscription;
            if (settled) {
              subscription?.close().catch(() => {});
              return;
            }
            stages.admittedMs ??= performance.now() - t0;
            if (!opened.response.ok) {
              end(new Error(`turn refused: ${JSON.stringify(opened.response)}`));
              return;
            }
            if (typeof opened.response.result?.taskId === "string") taskId = opened.response.result.taskId;
            runOpened = true;
            end();
          })
          .catch(end);
      });
      stages.doneMs = performance.now() - t0;
      await voice.drained();
      const rounded = Object.fromEntries(Object.entries(stages).map(([key, value]) => [key, Math.round(value)]));
      appendFileSync(options.log, `${JSON.stringify({ at: new Date().toISOString(), turn, chars: text.length, ...rounded })}\n`);
      process.stderr.write(`${JSON.stringify(rounded)}\n`);
      turn += 1;
    }
  } finally {
    client.close();
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
