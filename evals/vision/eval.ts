import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * The vision eval (README.md): what a small vision model behind a local `llama-server` costs and reads. Four
 * measurements, each a live run against a model on this machine or the board it runs on:
 *
 * - one call against two, for "what do you see?" and for an attached photo: the picture and the question in one
 *   request, against a description first and then a text-only answer, with the time to the first word and to the end;
 * - image tokens and prompt time per glance size (224, 448 and 768 pixels across), as `tavi models bench --vision`
 *   reads them;
 * - reading English and Bulgarian: the person's own photos of printed text, labels and receipts (`samples.json`);
 * - whether the model writes a thinking block when it is not asked to.
 *
 * Its pure parts are tested in `tests/vision-eval.test.ts`. Pictures go only to a server on this machine: a server
 * address that is not loopback is refused.
 */

export const GLANCE_EDGES = [224, 448, 768] as const;
export const SAMPLE_LANGUAGES = ["en", "bg"] as const;
export const SAMPLE_KINDS = ["printed", "label", "receipt"] as const;
export type SampleLanguage = (typeof SAMPLE_LANGUAGES)[number];
export type SampleKind = (typeof SAMPLE_KINDS)[number];

/** A reading sample: a photo the person took, in `--samples`, and the phrases a reading of it must contain. */
export interface ReadingSample {
  readonly id: string;
  readonly language: SampleLanguage;
  readonly kind: SampleKind;
  /** The photo's file name in the samples folder. */
  readonly file: string;
  readonly expected: readonly string[];
}

/** The two questions the one-call and two-call runs ask: a look, and an attached photo. */
export const CALL_CASES = [
  { id: "look", question: "What do you see? Answer in one sentence." },
  { id: "photo", question: "What is in this photo? Answer in one sentence." },
] as const;

const has = <T extends string>(values: readonly T[], value: unknown): value is T => values.includes(value as T);

/** `samples.json`, checked: unique ids, a known language and kind, a file name and at least one expected phrase. */
export function parseSamples(raw: unknown): readonly ReadingSample[] {
  const samples = (raw as { readonly samples?: unknown } | undefined)?.samples;
  if (!Array.isArray(samples)) throw new Error("samples.json: expected { samples: [...] }");
  const ids = new Set<string>();
  return samples.map((entry: unknown, index): ReadingSample => {
    const sample = entry as Record<string, unknown>;
    const id = sample["id"];
    if (typeof id !== "string" || id === "") throw new Error(`samples.json: sample ${String(index)} has no id`);
    if (ids.has(id)) throw new Error(`samples.json: ${id} twice`);
    ids.add(id);
    if (!has(SAMPLE_LANGUAGES, sample["language"])) throw new Error(`samples.json: ${id}: unknown language`);
    if (!has(SAMPLE_KINDS, sample["kind"])) throw new Error(`samples.json: ${id}: unknown kind`);
    const file = sample["file"];
    if (typeof file !== "string" || file === "" || file.includes("/") || file.includes("\\"))
      throw new Error(`samples.json: ${id}: file must be a name in the samples folder`);
    const expected = sample["expected"];
    if (!Array.isArray(expected) || expected.length === 0 || !expected.every((phrase) => typeof phrase === "string" && phrase !== ""))
      throw new Error(`samples.json: ${id}: expected must list at least one phrase`);
    return { id, language: sample["language"], kind: sample["kind"], file, expected };
  });
}

/** Text as compared: Unicode-normalised, case folded, whitespace collapsed. */
const normalised = (text: string): string => text.normalize("NFKC").toLocaleLowerCase().replace(/\s+/gu, " ").trim();

/** The share of a sample's expected phrases found in a reading of it, from 0 to 1. */
export function readingScore(expected: readonly string[], reading: string): number {
  if (expected.length === 0) return 0;
  const read = normalised(reading);
  return expected.filter((phrase) => read.includes(normalised(phrase))).length / expected.length;
}

/** Whether an answer carries a thinking block: `llama-server`'s separate reasoning text, or one left in the content. */
export const wroteThinking = (content: string, reasoning: string): boolean => reasoning.trim() !== "" || /<think>/u.test(content);

/** Only a server on this machine is sent a picture. */
export function isLoopbackServer(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }
  return host === "localhost" || host === "[::1]" || /^127(?:\.\d{1,3}){3}$/u.test(host);
}

/** A picture's own cost: a request with it, less the same request without it. */
export function pictureCost(
  without: { readonly promptTokens: number; readonly promptMs: number },
  withPicture: { readonly promptTokens: number; readonly promptMs: number },
): { readonly imageTokens: number; readonly imageMs: number } {
  return {
    imageTokens: Math.max(0, withPicture.promptTokens - without.promptTokens),
    imageMs: Math.max(0, Math.round(withPicture.promptMs - without.promptMs)),
  };
}

/** One streamed answer: its text, its reasoning text, and when its first word and its end came. */
export interface StreamedAnswer {
  readonly content: string;
  readonly reasoning: string;
  readonly firstWordMs?: number;
  readonly totalMs: number;
}

/**
 * A streamed answer's server-sent events, read into its text and reasoning. `elapsedMs` gives each event's time, so
 * the first word's is known; a line that is not `data:` JSON is skipped.
 */
export function readStream(events: readonly { readonly line: string; readonly elapsedMs: number }[]): StreamedAnswer {
  let content = "";
  let reasoning = "";
  let firstWordMs: number | undefined;
  let totalMs = 0;
  for (const { line, elapsedMs } of events) {
    totalMs = elapsedMs;
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (data === "[DONE]") continue;
    let delta: { readonly content?: unknown; readonly reasoning_content?: unknown } | undefined;
    try {
      delta = (JSON.parse(data) as { readonly choices?: readonly { readonly delta?: typeof delta }[] }).choices?.[0]?.delta;
    } catch {
      continue;
    }
    if (typeof delta?.reasoning_content === "string") reasoning += delta.reasoning_content;
    if (typeof delta?.content === "string" && delta.content !== "") {
      if (firstWordMs === undefined && delta.content.trim() !== "") firstWordMs = elapsedMs;
      content += delta.content;
    }
  }
  return { content, reasoning, ...(firstWordMs === undefined ? {} : { firstWordMs }), totalMs };
}

/** The one-call and two-call times of one question, as the run records them. */
export interface CallComparison {
  readonly id: string;
  readonly oneCall: { readonly firstWordMs?: number; readonly totalMs: number };
  readonly twoCalls: { readonly describeMs: number; readonly firstWordMs?: number; readonly totalMs: number };
}

/** What a run found, in short. */
export function summarizeRun(run: {
  readonly comparisons: readonly CallComparison[];
  readonly sizes: readonly { readonly edge: number; readonly imageTokens: number; readonly imageMs: number }[];
  readonly readings: readonly { readonly language: SampleLanguage; readonly score: number }[];
  readonly thinking: readonly boolean[];
}): Record<string, unknown> {
  // `null`, not left out, where nothing was measured: the report says so.
  const mean = (values: readonly number[]): number | null =>
    values.length === 0 ? null : Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100;
  return {
    // How much sooner the first word comes from one call than from two, per question; negative when two were faster.
    oneCallSavesMs: Object.fromEntries(
      run.comparisons.map((comparison) => [
        comparison.id,
        comparison.oneCall.firstWordMs === undefined || comparison.twoCalls.firstWordMs === undefined
          ? null
          : comparison.twoCalls.firstWordMs - comparison.oneCall.firstWordMs,
      ]),
    ),
    imageTokensByEdge: Object.fromEntries(run.sizes.map((size) => [size.edge, size.imageTokens])),
    imageMsByEdge: Object.fromEntries(run.sizes.map((size) => [size.edge, size.imageMs])),
    readingByLanguage: Object.fromEntries(
      SAMPLE_LANGUAGES.map((language) => [
        language,
        mean(run.readings.filter((reading) => reading.language === language).map((reading) => reading.score)),
      ]),
    ),
    thinks: run.thinking.some(Boolean),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The live run.

interface RunOptions {
  readonly server: string;
  readonly model: string;
  readonly samples?: string;
  readonly label: string;
}

function parseRunArgs(argv: readonly string[]): RunOptions {
  const value = (flag: string): string | undefined => {
    const at = argv.indexOf(flag);
    return at === -1 ? undefined : argv[at + 1];
  };
  const server = value("--server") ?? "http://127.0.0.1:9931";
  const model = value("--model");
  if (model === undefined)
    throw new Error("usage: node evals/vision/eval.ts --model <id> [--server <url>] [--samples <dir>] [--label <name>]");
  if (!isLoopbackServer(server)) throw new Error(`--server must be on this machine (localhost): ${server}`);
  const samples = value("--samples");
  return { server: server.replace(/\/+$/u, ""), model, label: value("--label") ?? model, ...(samples === undefined ? {} : { samples }) };
}

type Content =
  | string
  | readonly (
      | { readonly type: "text"; readonly text: string }
      | { readonly type: "image_url"; readonly image_url: { readonly url: string } }
    )[];

const pictureUrl = (bytes: Uint8Array, mediaType: string): string => `data:${mediaType};base64,${Buffer.from(bytes).toString("base64")}`;
const withPicture = (text: string, url: string): Content => [
  { type: "image_url", image_url: { url } },
  { type: "text", text },
];

/** One streamed request, its events timed from when it was sent. */
async function streamed(options: RunOptions, content: Content, maxTokens: number): Promise<StreamedAnswer> {
  const started = performance.now();
  const response = await fetch(`${options.server}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: options.model,
      messages: [{ role: "user", content }],
      max_tokens: maxTokens,
      stream: true,
      cache_prompt: false,
    }),
  });
  if (!response.ok || response.body === null) throw new Error(`the server answered ${String(response.status)}`);
  const events: { line: string; elapsedMs: number }[] = [];
  const decoder = new TextDecoder();
  let buffered = "";
  for await (const chunk of response.body) {
    buffered += decoder.decode(chunk as Uint8Array, { stream: true });
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    const elapsedMs = Math.round(performance.now() - started);
    for (const line of lines) events.push({ line: line.trim(), elapsedMs });
  }
  events.push({ line: buffered.trim(), elapsedMs: Math.round(performance.now() - started) });
  return readStream(events);
}

/** One request's prompt timings, as `llama-server` reports them. */
async function promptTimings(options: RunOptions, content: Content): Promise<{ promptTokens: number; promptMs: number }> {
  const response = await fetch(`${options.server}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: options.model,
      messages: [{ role: "user", content }],
      max_tokens: 1,
      stream: false,
      cache_prompt: false,
    }),
  });
  if (!response.ok) throw new Error(`the server answered ${String(response.status)}`);
  const timings = ((await response.json()) as { readonly timings?: { readonly prompt_n?: unknown; readonly prompt_ms?: unknown } }).timings;
  if (typeof timings?.prompt_n !== "number" || typeof timings.prompt_ms !== "number")
    throw new Error("the server reported no prompt timings: this eval reads llama-server's timings");
  return { promptTokens: timings.prompt_n, promptMs: timings.prompt_ms };
}

const mediaTypeOf = (file: string): string => (/\.png$/iu.test(file) ? "image/png" : "image/jpeg");

/** A camera frame's height for its width. */
const FRAME_ASPECT = 3 / 4;

/**
 * The test picture at `edge` pixels across, a frame's shape: a blue band over a green one, a yellow disc and a red
 * square, so a model has something to name. Drawn here, with the encoder `@tavi/child-kit` builds (`pnpm build` first).
 */
async function testPicture(edge: number): Promise<Uint8Array> {
  const { encodePng } = (await import(new URL("../../packages/child-kit/dist/index.mjs", import.meta.url).href)) as {
    encodePng: (pixels: Uint8Array, width: number, height: number, layout: { readonly channels: 3 }) => Uint8Array;
  };
  const height = Math.round(edge * FRAME_ASPECT);
  const pixels = new Uint8Array(edge * height * 3);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < edge; x += 1) {
      const disc = (x - edge * 0.25) ** 2 + (y - height * 0.25) ** 2 < (height * 0.12) ** 2;
      const square = x > edge * 0.55 && x < edge * 0.85 && y > height * 0.45 && y < height * 0.85;
      const rgb = disc ? [245, 215, 50] : square ? [205, 55, 45] : y < height / 2 ? [110, 170, 235] : [70, 125, 60];
      pixels.set(rgb, (y * edge + x) * 3);
    }
  return encodePng(pixels, edge, height, { channels: 3 });
}

async function main(argv: readonly string[]): Promise<number> {
  const options = parseRunArgs(argv);
  const glance = pictureUrl(await testPicture(448), "image/png");

  const comparisons: CallComparison[] = [];
  const thinking: boolean[] = [];
  for (const { id, question } of CALL_CASES) {
    const one = await streamed(options, withPicture(question, glance), 96);
    const describe = await streamed(options, withPicture("Describe this picture in two sentences.", glance), 160);
    const answer = await streamed(options, `A picture shows: ${describe.content.trim()}\n\n${question}`, 96);
    thinking.push(wroteThinking(one.content, one.reasoning), wroteThinking(describe.content, describe.reasoning));
    comparisons.push({
      id,
      oneCall: { ...(one.firstWordMs === undefined ? {} : { firstWordMs: one.firstWordMs }), totalMs: one.totalMs },
      twoCalls: {
        describeMs: describe.totalMs,
        ...(answer.firstWordMs === undefined ? {} : { firstWordMs: describe.totalMs + answer.firstWordMs }),
        totalMs: describe.totalMs + answer.totalMs,
      },
    });
  }

  const bare = await promptTimings(options, "Describe this picture in one word.");
  const sizes = [];
  for (const edge of GLANCE_EDGES) {
    const timed = await promptTimings(
      options,
      withPicture("Describe this picture in one word.", pictureUrl(await testPicture(edge), "image/png")),
    );
    sizes.push({ edge, ...pictureCost(bare, timed) });
  }

  const readings: { id: string; language: SampleLanguage; kind: SampleKind; score: number; reading: string }[] = [];
  if (options.samples !== undefined) {
    const samples = parseSamples(JSON.parse(readFileSync(join(options.samples, "samples.json"), "utf8")));
    for (const sample of samples) {
      const bytes = readFileSync(join(options.samples, sample.file));
      const ask = sample.language === "bg" ? "Препиши текста на снимката точно." : "Transcribe the text in this picture exactly.";
      const read = await streamed(options, withPicture(ask, pictureUrl(bytes, mediaTypeOf(sample.file))), 400);
      thinking.push(wroteThinking(read.content, read.reasoning));
      readings.push({ ...sample, score: readingScore(sample.expected, read.content), reading: read.content.slice(0, 2_000) });
    }
  }

  const run = { comparisons, sizes, readings, thinking };
  const report = { label: options.label, model: options.model, at: new Date().toISOString(), summary: summarizeRun(run), ...run };
  const directory = join(import.meta.dirname, "results");
  mkdirSync(directory, { recursive: true });
  const file = join(directory, `${report.at.replace(/[:.]/gu, "-")}-${options.label.replace(/[^\w.-]+/gu, "_")}.json`);
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report.summary, null, 2)}\nWritten to ${file}\n`);
  return 0;
}

// Run as a script: the exit code says whether it ran; a failure prints its reason and exits 2.
const runAsScript = process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename);
if (runAsScript) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}
