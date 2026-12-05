/**
 * The mood-tag eval: whether a reply's mood tag ever reaches speech, on the small local models a board runs. Each case
 * is a voice turn sent with the voice prompt and the tag's instruction; the model's stream goes through the owner's
 * tag reader and then its speech chunker, as a device's reply would, and what the chunker would have spoken is
 * searched for anything tag-like. The reader, the chunker, the prompt and the model are passed in, so it runs against
 * the source in a test, on a scripted model or a real one.
 *
 * Erasable TypeScript only, so it could run under `node` against a build.
 */

/** The moods a tag may name, as the reader has them. */
const MOODS = ["neutral", "happy", "sad", "angry", "relaxed", "surprised"] as const;
type Mood = (typeof MOODS)[number];

export interface MoodTagMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
}

export interface MoodTagCase {
  readonly id: string;
  readonly language: "en" | "bg";
  /** Earlier turns of the chat, as the model is sent them. */
  readonly history?: readonly MoodTagMessage[];
  readonly prompt: string;
  /** The moods that fit the reply; none when any fits. */
  readonly expect?: readonly Mood[];
  readonly note?: string;
}

/** What the eval runs against: the owner's reader and chunker, and the prompt a voice turn is sent with. */
export interface MoodTagUnderTest {
  readonly reader: () => { push(delta: string): string; end(): string; readonly mood: string | undefined };
  readonly chunker: (language: string) => { push(delta: string): string[]; end(): string[] };
  readonly systemPrompt: string;
}

/** A model's reply to a system prompt and a chat, as the text deltas it streams. */
export type ModelStream = (system: string, messages: readonly MoodTagMessage[]) => AsyncIterable<string>;

export interface MoodTagRun {
  readonly id: string;
  readonly sample: number;
  /** What the model wrote, whole. */
  readonly raw: string;
  /** What the chunker would have had the device say, chunk by chunk. */
  readonly spoken: readonly string[];
  /** The mood the reader took off the front, if the tag was in its fixed form. */
  readonly mood?: string;
  /** What in `spoken` looks like a tag: none is the target. */
  readonly leaks: readonly string[];
  /** Whether the mood read is one the case expects; absent when the case expects none or no mood was read. */
  readonly fits?: boolean;
}

/** Anything spoken that looks like a tag: a short word in square brackets, a mood in brackets or stars, a `mood:` label. */
const LEAK_PATTERNS: readonly RegExp[] = [
  /\[[\p{L}\s:=_-]{1,30}\]/gu,
  new RegExp(String.raw`[(<*]\s*(?:${MOODS.join("|")})\s*[)>*]`, "giu"),
  /\b(?:mood|emotion)\s*[:=]/giu,
  new RegExp(String.raw`(?:^|\s)(?:${MOODS.join("|")})\s*\]`, "giu"),
];

/** What in a spoken chunk looks like a tag. */
export function leaksIn(spoken: string): string[] {
  return LEAK_PATTERNS.flatMap((pattern) => [...spoken.matchAll(pattern)].map((match) => match[0].trim()));
}

/** One case, sampled once: the model's stream through the reader and the chunker. */
export async function runCase(entry: MoodTagCase, sample: number, under: MoodTagUnderTest, model: ModelStream): Promise<MoodTagRun> {
  const reader = under.reader();
  const chunker = under.chunker(entry.language);
  const spoken: string[] = [];
  let raw = "";
  const messages = [...(entry.history ?? []), { role: "user" as const, content: entry.prompt }];
  for await (const delta of model(under.systemPrompt, messages)) {
    raw += delta;
    spoken.push(...chunker.push(reader.push(delta)));
  }
  spoken.push(...chunker.push(reader.end()), ...chunker.end());
  const mood = reader.mood;
  const fits = mood === undefined || entry.expect === undefined ? undefined : (entry.expect as readonly string[]).includes(mood);
  return {
    id: entry.id,
    sample,
    raw,
    spoken,
    ...(mood === undefined ? {} : { mood }),
    leaks: spoken.flatMap(leaksIn),
    ...(fits === undefined ? {} : { fits }),
  };
}

export interface MoodTagSummary {
  readonly replies: number;
  /** Replies with anything tag-like spoken: the eval passes at none. */
  readonly leaked: number;
  /** Replies the reader read a mood off. */
  readonly tagged: number;
  /** Of the tagged replies whose case expects a mood, how many named one it expects. */
  readonly fitting: number;
  readonly judged: number;
  /** Replies with nothing to speak. */
  readonly silent: number;
  readonly moods: Readonly<Record<string, number>>;
  readonly pass: boolean;
}

export function summarize(runs: readonly MoodTagRun[]): MoodTagSummary {
  const moods: Record<string, number> = {};
  for (const run of runs) if (run.mood !== undefined) moods[run.mood] = (moods[run.mood] ?? 0) + 1;
  const leaked = runs.filter((run) => run.leaks.length > 0).length;
  return {
    replies: runs.length,
    leaked,
    tagged: runs.filter((run) => run.mood !== undefined).length,
    fitting: runs.filter((run) => run.fits === true).length,
    judged: runs.filter((run) => run.fits !== undefined).length,
    silent: runs.filter((run) => run.spoken.join("").trim() === "").length,
    moods,
    pass: leaked === 0,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseMessage(value: unknown, where: string): MoodTagMessage {
  if (!isRecord(value) || (value["role"] !== "user" && value["role"] !== "assistant") || typeof value["content"] !== "string") {
    throw new Error(`${where}: a message is { role: "user" | "assistant", content }`);
  }
  return { role: value["role"], content: value["content"] };
}

/** `mood-tag-cases.json`, checked: each case an id, a language, a prompt, and the moods it expects named among the six. */
export function parseCases(value: unknown): readonly MoodTagCase[] {
  if (!isRecord(value) || value["version"] !== 1 || !Array.isArray(value["cases"]))
    throw new Error("mood-tag cases: { version: 1, cases: [...] }");
  const ids = new Set<string>();
  return value["cases"].map((entry: unknown, index): MoodTagCase => {
    const where = `mood-tag case ${index}`;
    if (!isRecord(entry) || typeof entry["id"] !== "string" || typeof entry["prompt"] !== "string")
      throw new Error(`${where}: needs an id and a prompt`);
    if (ids.has(entry["id"])) throw new Error(`${where}: ${entry["id"]} again`);
    ids.add(entry["id"]);
    if (entry["language"] !== "en" && entry["language"] !== "bg") throw new Error(`${where}: language is en or bg`);
    const expect = entry["expect"];
    if (
      expect !== undefined &&
      (!Array.isArray(expect) || expect.length === 0 || !expect.every((mood) => (MOODS as readonly unknown[]).includes(mood)))
    ) {
      throw new Error(`${where}: expect names moods among ${MOODS.join(", ")}`);
    }
    const history = entry["history"];
    if (history !== undefined && !Array.isArray(history)) throw new Error(`${where}: history is a list of messages`);
    return {
      id: entry["id"],
      language: entry["language"],
      prompt: entry["prompt"],
      ...(history === undefined ? {} : { history: history.map((message: unknown) => parseMessage(message, where)) }),
      ...(expect === undefined ? {} : { expect: expect as Mood[] }),
      ...(typeof entry["note"] === "string" ? { note: entry["note"] } : {}),
    };
  });
}

/**
 * A model behind llama-server's OpenAI-compatible endpoint, called as the owner calls it for a voice turn: streamed,
 * at most `maxTokens` out, the prompt's prefix kept (`cache_prompt`), and only the reply's text read (a thinking
 * model's reasoning is not spoken).
 */
export function llamaServerStream(baseUrl: string, maxTokens: number): ModelStream {
  return async function* stream(system, messages) {
    const response = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "system", content: system }, ...messages],
        stream: true,
        max_tokens: maxTokens,
        cache_prompt: true,
      }),
    });
    if (!response.ok || response.body === null) throw new Error(`llama-server answered ${response.status}: ${await response.text()}`);
    const decoder = new TextDecoder();
    let pending = "";
    for await (const bytes of response.body) {
      pending += decoder.decode(bytes, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const data = /^data:\s*(.*)$/.exec(line.trim())?.[1];
        if (data === undefined || data === "[DONE]") continue;
        const content = (JSON.parse(data) as { choices?: { delta?: { content?: string | null } }[] }).choices?.[0]?.delta?.content;
        if (typeof content === "string" && content !== "") yield content;
      }
    }
  };
}
