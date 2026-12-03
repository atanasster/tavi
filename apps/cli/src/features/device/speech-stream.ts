import type { ClientEvent, DeviceFillerName, DevicePhraseName } from "@tavi/contracts";
import { isLocale, type Locale } from "@tavi/contracts/i18n";
import { SHORT_FIRST_CLAUSE_CHARS, SpeechChunker, type SpeechPiece } from "@tavi/plugin-device/speech";

import { deviceFillersIn, devicePhrasesIn } from "./fillers.js";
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

/** A failed turn's error codes that mean no model could answer it: it says `modelUnavailable`, else `turnFailed`. */
const MODEL_UNAVAILABLE_CODES: ReadonlySet<string> = new Set(["MODEL_FAILED", "UNAVAILABLE", "NOT_CONFIGURED", "CAPABILITY_MISSING"]);

/** What ends the wait for a filler: the reply's words, a question the device asks, or a wait the turn goes into. */
const FILLER_ENDS: ReadonlySet<ClientEvent["kind"]> = new Set(["text.delta", "approval.required", "task.waiting"]);

/** The events a turn ends on: a device's subscription ends with the first of them. */
const TURN_ENDS: ReadonlySet<ClientEvent["kind"]> = new Set(["task.completed", "task.failed", "task.stopped"]);

/** What a device subscription sends for one event, and whether its turn has ended with it. */
export interface SpokenEvents {
  readonly events: readonly ClientEvent[];
  readonly done: boolean;
}

/**
 * A device turn's subscription transform: each event in, what to send out. `later` hands it where to send what it
 * says between events (a filler, while a tool runs and no event comes).
 */
export type SpeechTransform = ((event: ClientEvent) => SpokenEvents) & {
  readonly later?: (send: (spoken: SpokenEvents) => void) => void;
};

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
  /** The reply's first chunk closes at its first clause once it is `SHORT_FIRST_CLAUSE_CHARS` long (`voice.shortFirstChunk`). */
  readonly shortFirstChunk?: boolean;
  /**
   * Fillers (`voice-fillers.ts`): once a tool has run `delayMs` with nothing said yet in the turn, the filler
   * `choose` picks for it is said, once a turn. Absent: none.
   */
  readonly filler?: {
    readonly delayMs: number;
    readonly choose: (toolId: string) => DeviceFillerName;
    /** After the filler, a turn still saying nothing says `stillWorking`, once (`STILL_WORKING_AFTER_MS`). */
    readonly stillWorkingMs: number;
  };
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
export function speechStream(language: Locale, options: SpeechStreamOptions): SpeechTransform {
  const waitingOn = options.waitingOn;
  /** Where a filler is sent, between events. */
  let sendLater: ((spoken: SpokenEvents) => void) | undefined;
  /** Something was said in the turn, a filler included: no filler follows. */
  let saidAny = false;
  /** How many chunks of the reply itself were sent: the index the next one gets. */
  let replyChunks = 0;
  /** The tool calls running, by call id, each its tool's id; and the filler, then `stillWorking`, waiting on them. */
  const runningCalls = new Map<string, string>();
  let fillerTimer: ReturnType<typeof setTimeout> | undefined;
  /** `stillWorking`'s wait, once the filler was said, and whether it was said. */
  let stillTimer: ReturnType<typeof setTimeout> | undefined;
  let fillerSaid = false;
  let stillSaid = false;
  const cancelFiller = (): void => {
    if (fillerTimer !== undefined) clearTimeout(fillerTimer);
    if (stillTimer !== undefined) clearTimeout(stillTimer);
    fillerTimer = undefined;
    stillTimer = undefined;
  };
  /** A chunk that is not the reply's (a filler, a phrase), said before the reply's next chunk, whose index it carries. */
  const ephemeral = (
    event: ClientEvent & { readonly blockId?: string },
    text: string,
    named: { readonly filler: DeviceFillerName } | { readonly phrase: DevicePhraseName },
  ): SpeechChunkEvent => ({
    protocolVersion: event.protocolVersion,
    epoch: event.epoch,
    sequence: event.sequence,
    runId: event.runId,
    attemptId: event.attemptId,
    at: new Date().toISOString(),
    kind: "speech.chunk",
    blockId: event.blockId ?? event.attemptId,
    text,
    lang: language,
    chunkIndex: replyChunks,
    ...named,
  });
  const scheduleFiller = (event: Extract<ClientEvent, { kind: "tool.started" }>): void => {
    const filler = options.filler;
    if (filler === undefined || saidAny || fillerTimer !== undefined) return;
    fillerTimer = setTimeout(() => {
      fillerTimer = undefined;
      // The phrase of a call still running: one that ended in time is not what the person is waiting on.
      const toolId = runningCalls.values().next().value;
      if (saidAny || toolId === undefined || sendLater === undefined) return;
      saidAny = true;
      const name = filler.choose(toolId);
      sendLater({ events: [ephemeral(event, deviceFillersIn(language)[name], { filler: name })], done: false });
      fillerSaid = true;
      scheduleStillWorking(event);
    }, filler.delayMs);
  };
  /**
   * After the filler, a call running with nothing of the reply said yet: once `stillWorkingMs` passes, it is said,
   * once, that the turn goes on. Armed again by the next call when the one before ended first.
   */
  const scheduleStillWorking = (event: Extract<ClientEvent, { kind: "tool.started" }>): void => {
    const filler = options.filler;
    if (filler === undefined || !fillerSaid || stillSaid || replyChunks > 0 || stillTimer !== undefined) return;
    stillTimer = setTimeout(() => {
      stillTimer = undefined;
      if (stillSaid || replyChunks > 0 || runningCalls.size === 0 || sendLater === undefined) return;
      stillSaid = true;
      sendLater({ events: [ephemeral(event, devicePhrasesIn(language).stillWorking, { phrase: "stillWorking" })], done: false });
    }, filler.stillWorkingMs);
  };
  let started = !options.fromStart && waitingOn === undefined;
  /** The turn's notes, begun at its first text: a turn that says nothing leaves the one before it standing. */
  let spoken: SpokenTurn | undefined;
  /** The chunk being written: its block, its model call, and where the block starts in that call's text. */
  let open: { readonly blockId: string; readonly attemptId: string; readonly base: number; readonly chunker: SpeechChunker } | undefined;
  /** Each model call's text length so far: where its next block starts. */
  const written = new Map<string, number>();
  const chunks = (event: ClientEvent, pieces: readonly SpeechPiece[]): SpeechChunkEvent[] => {
    const block = open;
    if (block === undefined) return [];
    return pieces.map((piece) => {
      const chunkIndex =
        spoken?.chunk({ attemptId: block.attemptId, spoken: piece.text, attemptEnd: block.base + piece.end }) ?? replyChunks;
      replyChunks = chunkIndex + 1;
      return {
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
        chunkIndex,
      } satisfies SpeechChunkEvent;
    });
  };
  const flush = (event: ClientEvent): SpeechChunkEvent[] => {
    if (open === undefined) return [];
    const said = chunks(event, open.chunker.endPieces());
    open = undefined;
    return said;
  };
  const nothing: SpokenEvents = { events: [], done: false };
  const transform = (event: ClientEvent): SpokenEvents => {
    const spokenNow = next(event);
    if (spokenNow.events.some((out) => out.kind === "speech.chunk")) saidAny = true;
    if (spokenNow.done) cancelFiller();
    return spokenNow;
  };
  const next = (event: ClientEvent): SpokenEvents => {
    if (!started && waitingOn !== undefined) {
      if (event.kind !== "approval.required" || !waitingOn.has(event.approvalId)) return nothing;
      started = true;
    } else if (!started) {
      // A chat's first turn opens with `run.started`; a later one in the same chat with an attempt that replaces
      // the last turn's, its output kept. A discarded one is a failover inside a turn, never a turn's start.
      if (event.kind !== "run.started" && !(event.kind === "attempt.replaced" && event.discarded !== true)) return nothing;
      started = true;
    }
    // A tool running with nothing said yet may get a filler; its calls all ending, or words or a question, stop it.
    if (event.kind === "tool.started") runningCalls.set(event.callId, event.toolName);
    else if (event.kind === "tool.completed" || event.kind === "tool.failed") {
      runningCalls.delete(event.callId);
      if (runningCalls.size === 0) cancelFiller();
    } else if (FILLER_ENDS.has(event.kind)) cancelFiller();
    if (event.kind === "text.delta") {
      const before = open !== undefined && open.blockId !== event.blockId ? flush(event) : [];
      open ??= {
        blockId: event.blockId,
        attemptId: event.attemptId,
        base: written.get(event.attemptId) ?? 0,
        // Each chunk read in its own script's language: a reply may answer in another than the one it was asked in.
        chunker: new SpeechChunker(language, {
          detect: true,
          // The turn's first words said sooner: its first block cut at a short clause.
          ...(options.shortFirstChunk === true && replyChunks === 0 ? { firstClauseMinChars: SHORT_FIRST_CLAUSE_CHARS } : {}),
        }),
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
    if (event.kind === "tool.started" && said.length === 0) {
      scheduleFiller(event);
      scheduleStillWorking(event);
    }
    // A failed turn says so, rather than falling silent: that no model could answer, or that something else failed.
    if (event.kind === "task.failed") {
      const phrase = MODEL_UNAVAILABLE_CODES.has(event.errorCode) ? "modelUnavailable" : "turnFailed";
      said.push(ephemeral(event, devicePhrasesIn(language)[phrase], { phrase }));
    }
    if (event.kind === "approval.required") options.asked(event.approvalId);
    const out = event.kind === "approval.required" ? spokenApproval(event, options.voiceApprovable(event.toolName, event.input)) : event;
    const done = TURN_ENDS.has(event.kind);
    if (done) spoken?.end();
    return { events: PASSED.has(event.kind) ? [...said, out] : said, done };
  };
  return Object.assign(transform, {
    later: (send: (spoken: SpokenEvents) => void) => {
      sendLater = send;
    },
  });
}
