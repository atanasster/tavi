import type { ClientEvent } from "@tavi/contracts";
import { SpeechChunker } from "@tavi/plugin-device/speech";

/**
 * What a device's subscription carries: what to say, and how the turn stands.
 * The reply's `text.delta`s become `speech.chunk`s as each piece closes, an
 * open piece is said before anything else happens (a tool starts, an approval
 * is asked, the turn ends), and only the events a speaker acts on pass: the
 * turn's start, its approvals and waits, and its end. A tool's input and
 * output never reach the sidecar, which is trusted with less than the owner.
 */
const PASSED: ReadonlySet<ClientEvent["kind"]> = new Set([
  "run.started",
  "attempt.replaced",
  "approval.required",
  "approval.settled",
  "task.waiting",
  "wait.settled",
  "task.review_required",
  "task.completed",
  "task.failed",
  "task.stopped",
  "resync.required",
]);

type SpeechChunkEvent = Extract<ClientEvent, { kind: "speech.chunk" }>;

/** The events a turn ends on: a device's subscription ends with the first of them. */
const TURN_ENDS: ReadonlySet<ClientEvent["kind"]> = new Set(["task.completed", "task.failed", "task.stopped"]);

/** What a device subscription sends for one event, and whether its turn has ended with it. */
export interface SpokenEvents {
  readonly events: readonly ClientEvent[];
  readonly done: boolean;
}

export interface SpeechStreamOptions {
  /**
   * Wait for the turn's start (`run.started`, or in a Home that has turns
   * already the attempt that replaces the last one's) and say nothing before
   * it: Home may still be finishing an earlier turn, which is not this
   * utterance's to say. False when joining a turn already running (a retried
   * utterance).
   */
  readonly fromStart: boolean;
}

/**
 * A transform for one device turn's subscription on Home, in `language` (the
 * workspace's): each event in, the events to send out, and `done` on the
 * turn's end. Home goes on after it, so the subscription is released there:
 * a later Home turn is never said on an earlier utterance's subscription.
 */
export function speechStream(language: string, options: SpeechStreamOptions): (event: ClientEvent) => SpokenEvents {
  let started = !options.fromStart;
  let open: { readonly blockId: string; readonly chunker: SpeechChunker } | undefined;
  const chunks = (event: ClientEvent, blockId: string, texts: readonly string[]): SpeechChunkEvent[] =>
    texts.map((text) => ({
      protocolVersion: event.protocolVersion,
      epoch: event.epoch,
      sequence: event.sequence,
      runId: event.runId,
      attemptId: event.attemptId,
      at: event.at,
      kind: "speech.chunk",
      blockId,
      text,
    }));
  const flush = (event: ClientEvent): SpeechChunkEvent[] => {
    if (open === undefined) return [];
    const { blockId, chunker } = open;
    open = undefined;
    return chunks(event, blockId, chunker.end());
  };
  const nothing: SpokenEvents = { events: [], done: false };
  return (event) => {
    if (!started) {
      // A chat's first turn opens with `run.started`; a later one in the same chat with an attempt that replaces
      // the last turn's, its output kept. A discarded one is a failover inside a turn, never a turn's start.
      if (event.kind !== "run.started" && !(event.kind === "attempt.replaced" && event.discarded !== true)) return nothing;
      started = true;
    }
    if (event.kind === "text.delta") {
      const before = open !== undefined && open.blockId !== event.blockId ? flush(event) : [];
      open ??= { blockId: event.blockId, chunker: new SpeechChunker(language) };
      return { events: [...before, ...chunks(event, open.blockId, open.chunker.push(event.text))], done: false };
    }
    // A model call failed over mid-turn: its text is discarded, so what was not said yet is not said.
    // A resume's earlier text stands, and is said.
    if (event.kind === "attempt.replaced" && event.discarded === true) {
      open = undefined;
      return nothing;
    }
    const said = flush(event);
    return { events: PASSED.has(event.kind) ? [...said, event] : said, done: TURN_ENDS.has(event.kind) };
  };
}
