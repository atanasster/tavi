import type { ClientEvent } from "@tavi/contracts";
import { isLocale, type Locale } from "@tavi/contracts/i18n";
import { SpeechChunker, type SpeechPiece } from "@tavi/plugin-device/speech";

import type { SpokenTurn } from "./heard.js";

/**
 * What a device's subscription carries: what to say, and how the turn stands.
 * The reply's `text.delta`s become `speech.chunk`s as each piece closes, an
 * open piece is said before anything else happens (a tool starts, an approval
 * is asked, the turn ends), and only the events a speaker acts on pass: the
 * turn's start, its approvals and waits, and its end. A tool's input and
 * output never reach the sidecar, which is trusted with less than the owner:
 * an approval carries its summary and card, not the call's input.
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
  /**
   * Joining a turn that waits on these approvals (a retried utterance, its
   * first connection gone): say nothing until one of them is asked again, as
   * the subscription replays Home's events, so the device learns the request
   * its button answers and says the reply once it is decided.
   */
  readonly waitingOn?: ReadonlySet<string>;
  /** Whether this call may be approved by voice (`isVoiceApprovableCall`): its approval says so. */
  readonly voiceApprovable: (toolName: string, input: unknown) => boolean;
  /** An approval was sent to the device: the only ones `device decide` may answer. */
  readonly asked: (approvalId: string) => void;
  /** Where the turn's chunks are noted, so what the person heard of it is known (`SpokenReplies.begin`), given its task. */
  readonly spoken?: (taskId: string) => SpokenTurn;
}

type ApprovalRequired = Extract<ClientEvent, { kind: "approval.required" }>;

/**
 * An approval as a device gets it: what to say and which request the confirm
 * button answers, whether a "yes" may answer it, and not the call's input,
 * the rule it would save, or why it was asked, which stay on the owner.
 */
function spokenApproval(event: ApprovalRequired, voiceApprovable: boolean): ApprovalRequired {
  // Named, not spread: a field added to the event later reaches the device only once it is listed here.
  const { display } = event;
  return {
    protocolVersion: event.protocolVersion,
    epoch: event.epoch,
    sequence: event.sequence,
    runId: event.runId,
    attemptId: event.attemptId,
    at: event.at,
    kind: "approval.required",
    callId: event.callId,
    toolName: event.toolName,
    summary: event.summary,
    input: null,
    steps: event.steps,
    approvalId: event.approvalId,
    ...(event.effect === undefined ? {} : { effect: event.effect }),
    ...(event.risk === undefined ? {} : { risk: event.risk }),
    // The card's title, and whether it cannot be undone: its other fields are the call's input.
    ...(display === undefined ? {} : { display: { title: display.title, ...(display.destructive === true ? { destructive: true } : {}) } }),
    ...(event.policyStopped === undefined ? {} : { policyStopped: event.policyStopped }),
    ...(voiceApprovable ? { voiceApprovable: true } : {}),
  };
}

/**
 * A transform for one device turn's subscription on Home, in `language` (the
 * utterance's, else the workspace's) until the reply's own script says
 * otherwise (`speech.chunk`'s `lang`): each event in, the events to send out, and `done` on the
 * turn's end. Home goes on after it, so the subscription is released there:
 * a later Home turn is never said on an earlier utterance's subscription.
 */
export function speechStream(language: Locale, options: SpeechStreamOptions): (event: ClientEvent) => SpokenEvents {
  const waitingOn = options.waitingOn;
  let started = !options.fromStart && waitingOn === undefined;
  /** The turn's notes, begun at its first text: a turn that says nothing leaves the one before it standing. */
  let spoken: SpokenTurn | undefined;
  /** The chunk being written: its block, its model call, and where the block starts in that call's text. */
  let open: { readonly blockId: string; readonly attemptId: string; readonly base: number; readonly chunker: SpeechChunker } | undefined;
  /** Each model call's text length so far: where its next block starts. */
  const written = new Map<string, number>();
  let nextIndex = 0;
  const chunks = (event: ClientEvent, pieces: readonly SpeechPiece[]): SpeechChunkEvent[] => {
    const block = open;
    if (block === undefined) return [];
    return pieces.map((piece) => ({
      protocolVersion: event.protocolVersion,
      epoch: event.epoch,
      sequence: event.sequence,
      runId: event.runId,
      attemptId: event.attemptId,
      at: event.at,
      kind: "speech.chunk",
      blockId: block.blockId,
      text: piece.text,
      lang: isLocale(piece.language) ? piece.language : language,
      chunkIndex: spoken?.chunk({ attemptId: block.attemptId, spoken: piece.text, attemptEnd: block.base + piece.end }) ?? nextIndex++,
    }));
  };
  const flush = (event: ClientEvent): SpeechChunkEvent[] => {
    if (open === undefined) return [];
    const said = chunks(event, open.chunker.endPieces());
    open = undefined;
    return said;
  };
  const nothing: SpokenEvents = { events: [], done: false };
  return (event) => {
    if (!started && waitingOn !== undefined) {
      if (event.kind !== "approval.required" || !waitingOn.has(event.approvalId)) return nothing;
      started = true;
    } else if (!started) {
      // A chat's first turn opens with `run.started`; a later one in the same chat with an attempt that replaces
      // the last turn's, its output kept. A discarded one is a failover inside a turn, never a turn's start.
      if (event.kind !== "run.started" && !(event.kind === "attempt.replaced" && event.discarded !== true)) return nothing;
      started = true;
    }
    if (event.kind === "text.delta") {
      const before = open !== undefined && open.blockId !== event.blockId ? flush(event) : [];
      open ??= {
        blockId: event.blockId,
        attemptId: event.attemptId,
        base: written.get(event.attemptId) ?? 0,
        // Each chunk read in its own script's language: a reply may answer in another than the one it was asked in.
        chunker: new SpeechChunker(language, { detect: true }),
      };
      // Carriage returns dropped once, here, so the chunker's offsets and the noted text agree.
      const text = event.text.replace(/\r/g, "");
      written.set(event.attemptId, (written.get(event.attemptId) ?? 0) + text.length);
      spoken ??= options.spoken?.(event.runId);
      spoken?.text(event.attemptId, text);
      return { events: [...before, ...chunks(event, open.chunker.pushPieces(text))], done: false };
    }
    // A model call failed over mid-turn: its text is discarded, so what was not said yet is not said.
    // A resume's earlier text stands, and is said.
    if (event.kind === "attempt.replaced" && event.discarded === true) {
      spoken?.discard(event.supersededAttemptId);
      open = undefined;
      return nothing;
    }
    const said = flush(event);
    if (event.kind === "approval.required") options.asked(event.approvalId);
    const out = event.kind === "approval.required" ? spokenApproval(event, options.voiceApprovable(event.toolName, event.input)) : event;
    const done = TURN_ENDS.has(event.kind);
    if (done) spoken?.end();
    return { events: PASSED.has(event.kind) ? [...said, out] : said, done };
  };
}
