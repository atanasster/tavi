import {
  initialRunState,
  pendingRoundsOf,
  recordedStateOf,
  type RecordedTask,
  type RunState,
  seedSuspension,
  turnEnded,
} from "@tavi/client/browser";
import {
  type ApprovalsListResult,
  isDeviceChat,
  MEMORY_USED_READS,
  MEMORY_USED_RETRY_MS,
  type TranscriptEntry as SavedTurn,
  savedTurnAfter,
  turnStoppedMessage,
  type TranscriptPage,
} from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";

import { admissionFiles, admissionPrompt, loadTaskRecord, loadTranscriptPage, type TaskRecord } from "../tasks-api.js";
import type { StoreContext } from "./context.js";
import { cancelledEntry, savedAttemptId, savedEntries, without } from "./runs.js";
import { refusedAs, said } from "./said.js";
import type { CanvasRun, CanvasStore, EndedTurn } from "./types.js";
import { translateCore } from "../../../lib/i18n.js";

/** A message as a task's record keeps it: its words, its files by name (`[]` for none), and who sent it, once that was kept. */
export interface RecordedMessage {
  readonly prompt: string;
  readonly files: readonly string[];
  readonly askedBy?: string | undefined;
  /** What the device it was said to is called. */
  readonly device?: string | undefined;
}

type Admission = NonNullable<RecordedTask["admissions"]>[number];

function messageOf(admission: Admission): RecordedMessage | undefined {
  const prompt = admissionPrompt(admission);
  return prompt === undefined
    ? undefined
    : { prompt, files: admissionFiles(admission), askedBy: admission.askedBy, device: admission.device };
}

/** The admissions of a task's turns that ran, in order: a queued or refused one has no turn yet. */
const ranOf = (record: RecordedTask): readonly Admission[] =>
  (record.admissions ?? []).filter((admission) => admission.state !== "pending" && admission.state !== "refused");

/** The messages of a task's turns that ran, in order. */
export const messagesOf = (record: RecordedTask): readonly RecordedMessage[] =>
  ranOf(record).flatMap((admission) => messageOf(admission) ?? []);

/** The words of `messagesOf`'s messages. */
export const promptsOf = (record: RecordedTask): string[] => messagesOf(record).map(({ prompt }) => prompt);

/** The message of the turn that is not over: one that runs, or waits for somebody. Undefined when none is, or it has none. */
export function runningPromptOf(record: RecordedTask): RecordedMessage | undefined {
  const ran = ranOf(record);
  const last = ran.at(-1);
  if (last === undefined || (last.result !== null && last.result.status !== "waiting")) return undefined;
  // An approval, an answer or a deadline takes its turn up again: the message is the one before it.
  const turn = last.kind === "start" || last.kind === "reply" ? last : ran.findLast(({ kind }) => kind === "start" || kind === "reply");
  return turn === undefined ? undefined : messageOf(turn);
}

/** A message's files as an entry shows them: none is no field. */
const shownFiles = (names: readonly string[] | undefined): { readonly fileNames?: readonly string[] } =>
  names === undefined || names.length === 0 ? {} : { fileNames: names };

/** A message as an entry shows it, beside its words: its files, who sent it, and the device it was said to. */
export const shownWith = (
  message: (Omit<RecordedMessage, "prompt" | "files"> & { readonly files?: readonly string[] | undefined }) | undefined,
): Pick<CanvasRun, "fileNames" | "askedBy" | "device"> => ({
  ...shownFiles(message?.files),
  ...definedOnly({ askedBy: message?.askedBy, device: message?.device }),
});

/** The reason a cancelled task's record gives ("" with none); undefined for a task not cancelled. */
export function cancelReasonOf(record: TaskRecord): string | undefined {
  return recordedStateOf(record).kind === "cancelled" ? (record.cancellations?.[0]?.reason ?? "") : undefined;
}

/** A saved turn's taint, as a run's state keeps it. */
function savedTaint(saved: SavedTurn): Pick<RunState, "tainted" | "knownUrls"> {
  if (saved.turn.tainted !== true) return {};
  return saved.turn.knownUrls === undefined ? { tainted: true } : { tainted: true, knownUrls: saved.turn.knownUrls };
}

/** A task record read as the store reads one: by the client's own deadline, a wordless refusal "refused". */
export const RECORD_READ = { timeoutMs: null, refused: "refused" } as const;

/** Of a turn that took up the one before it, as an approval or a deadline does: it has no prompt because it needs none. */
const goesOn = ({ turn: { admissionKind } }: SavedTurn): Pick<CanvasRun, "goesOn"> =>
  admissionKind === "approval" || admissionKind === "deadline" ? { goesOn: true } : {};

/** A task's record and saved history, read back where the stream no longer holds them. */
export function installRecord(ctx: StoreContext): void {
  const { client, options, recordReleased, held, reading, placeLost } = ctx;
  /** A saved turn as a page entry: its prompt, its text and tool lines, and how it ended. */
  const savedRun = (saved: SavedTurn): CanvasRun => {
    const attemptId = savedAttemptId(saved);
    const transcript = savedEntries(saved);
    const { outcome } = saved.turn;
    const run: RunState = {
      ...initialRunState({ taskId: saved.taskId }),
      transcript,
      // A turn that waited was taken up again by a later one: what it ended in is history.
      status: outcome.status === "failed" || outcome.status === "stopped" ? outcome.status : "completed",
      ...(outcome.status === "completed"
        ? { outcome: { kind: "completed" as const, finalText: outcome.finalText ?? "" } }
        : outcome.status === "failed"
          ? { outcome: { kind: "failed" as const, errorCode: outcome.errorCode ?? "FAILED", message: outcome.message ?? "" } }
          : outcome.status === "stopped"
            ? { outcome: { kind: "stopped" as const, message: outcome.message ?? turnStoppedMessage(translateCore) } }
            : {}),
      // Its links are drawn as they streamed: a novel one in a tainted turn names its host and asks.
      ...savedTaint(saved),
    };
    return {
      ...ctx.entry(attemptId, saved.turn.prompt ?? "", {
        restored: true,
        run,
        ...shownWith({ files: saved.turn.files, askedBy: saved.askedBy, device: saved.device }),
      }),
      ...(saved.turn.purpose === "intent" ? { quick: true as const } : {}),
      ...goesOn(saved),
      seq: saved.seq,
      memorySeq: saved.seq,
      ...(saved.turn.memoryUsed === undefined ? {} : { memoryUsed: saved.turn.memoryUsed }),
      startedAt: saved.createdAt,
      lastAt: saved.createdAt,
    };
  };
  /** The chat's saved turns back to `since`, oldest first: as many pages as that takes. A page refused ends the read with what it has. */
  const savedSince = async (taskId: string, since: number): Promise<readonly SavedTurn[]> => {
    const saved: SavedTurn[] = [];
    let before: number | undefined;
    do {
      const page = await loadTranscriptPage(client, options.workspaceId, taskId, before);
      if (ctx.disposed || !page.ok) break;
      saved.unshift(...page.value.entries);
      before = page.value.nextBefore;
    } while (before !== undefined && Date.parse(saved[0]?.createdAt ?? "") > since);
    return saved;
  };
  /**
   * The quick answers among `saved` the page does not show (every turn, with `all`), each after the chat's last turn
   * saved before it (or, for a turn whose saved turn is not found yet, ended before it). One older than every turn
   * shown is left out: the turns around it are not on the page either.
   */
  const putSaved = (taskId: string, saved: readonly SavedTurn[], all = false): void => {
    let runs = ctx.state.runs;
    for (const entry of saved) {
      if (!all && entry.turn.purpose !== "intent") continue;
      const ofChat = (run: CanvasRun): boolean => run.queued !== true && ctx.chatOf(run) === taskId;
      const seqOf = (run: CanvasRun): number | undefined => run.seq ?? run.memorySeq;
      if (runs.some((run) => ofChat(run) && seqOf(run) === entry.seq)) continue;
      const after = runs.findLastIndex((run) => {
        if (!ofChat(run)) return false;
        const seq = seqOf(run);
        if (seq !== undefined) return seq < entry.seq;
        return turnEnded(run.run.status) && run.lastAt !== undefined && Date.parse(run.lastAt) <= Date.parse(entry.createdAt);
      });
      if (after === -1) continue;
      runs = [...runs.slice(0, after + 1), savedRun(entry), ...runs.slice(after + 1)];
    }
    if (runs !== ctx.state.runs) ctx.publish({ ...ctx.state, runs });
  };
  const takeSaved = async (taskId: string): Promise<boolean> => {
    const ofChat = ctx.state.runs.filter((run) => ctx.chatOf(run) === taskId);
    const known = Math.max(0, ...ofChat.map((run) => run.seq ?? run.memorySeq ?? 0));
    if (known === 0) return false;
    const page = await loadTranscriptPage(client, options.workspaceId, taskId);
    if (ctx.disposed || !page.ok) return false;
    const fresh = page.value.entries.filter((entry) => entry.seq > known);
    // Read back from the history alone, the page holds no place to follow the stream from: its new turns are read there too.
    const unfollowed = !ofChat.some((run) => run.run.cursor !== undefined && !placeLost.has(run.id));
    putSaved(taskId, unfollowed ? fresh : page.value.entries, unfollowed);
    // One the owner kept in line has had its turn: read here with the rest, it waits no more.
    const taken = ofChat.filter((run) => run.steering === "held" && fresh.some((entry) => entry.turn.prompt === run.prompt));
    if (unfollowed && taken.length > 0) {
      for (const run of taken) ctx.dropSteered(taskId, run.id);
      ctx.sendQueued(taskId);
    }
    // More were saved than one page holds: what the rest are is not known.
    const whole = fresh.length < page.value.entries.length || page.value.nextBefore === undefined;
    return whole && fresh.length > 0 && (unfollowed || fresh.every((entry) => entry.turn.purpose === "intent"));
  };
  /**
   * What turns of a chat used, once they settled: a turn sent from this page, or those a replay
   * drew. A turn's saved turn is the chat's first saved at or after its end and before the next
   * turn's end (the turn is saved just after its end event), read a few times while the owner
   * saves the newest. Best effort: no chip, rather than a wrong one. A turn the page has no prompt for
   * (begun elsewhere, or replayed without those before it) takes it from its saved turn too, and the
   * turns before the first one shown are offered as earlier history.
   */
  const attachMemoryUsed = (taskId: string, ended: readonly EndedTurn[], tries = 0): void => {
    const oldest = Date.parse(ended[0]?.at ?? "");
    const last = ended.at(-1);
    if (ctx.disposed || last === undefined || Number.isNaN(oldest)) return;
    void savedSince(taskId, oldest)
      .then((saved) => {
        if (ctx.disposed) return;
        // A device's quick answer ran no turn, so it is never the saved turn of one that ended.
        const answered = saved.filter((entry) => entry.turn.purpose !== "intent");
        const found = new Map(
          ended.flatMap((turn, index) => {
            const own = savedTurnAfter(answered, turn.at);
            const next = ended[index + 1]?.at;
            return own === undefined || (next !== undefined && Date.parse(own.createdAt) >= Date.parse(next))
              ? []
              : [[turn.id, own] as const];
          }),
        );
        if (!found.has(last.id) && tries < MEMORY_USED_READS)
          setTimeout(() => attachMemoryUsed(taskId, [last], tries + 1), MEMORY_USED_RETRY_MS);
        if (found.size === 0) {
          putSaved(taskId, saved);
          return;
        }
        const first = ctx.state.runs.find((run) => ctx.chatOf(run) === taskId);
        const firstOwn = first?.restored === true && first.prompt === "" ? found.get(first.id) : undefined;
        const before = firstOwn?.turn.prompt !== undefined && firstOwn.seq > 1 ? firstOwn.seq : undefined;
        ctx.publish(
          {
            ...ctx.state,
            ...(before === undefined ? {} : { earlier: { ...ctx.state.earlier, [taskId]: before } }),
            runs: ctx.state.runs.map((run) => {
              const own = found.get(run.id);
              if (own === undefined || run.memorySeq !== undefined) return run;
              const asked = run.restored === true && run.prompt === "" ? own.turn.prompt : undefined;
              return {
                ...(asked === undefined ? run : without(run, "recordedPrompts")),
                memorySeq: own.seq,
                ...goesOn(own),
                ...(asked === undefined
                  ? {}
                  : { prompt: asked, ...shownWith({ files: own.turn.files, askedBy: own.askedBy, device: own.device }) }),
                ...(own.turn.memoryUsed === undefined ? {} : { memoryUsed: own.turn.memoryUsed }),
                // A taint the stream did not carry (joined late, an older owner) is kept from the saved turn.
                ...(own.turn.tainted === true && run.run.tainted !== true ? { run: { ...run.run, ...savedTaint(own) } } : {}),
              };
            }),
          },
          false,
        );
        // Once the turns around them have their places in the history.
        putSaved(taskId, saved);
        // The read shows its own failure on the run; this only ends the chain.
      })
      .catch(() => undefined);
  };
  /**
   * A page of `taskId`'s saved history placed: `runs` in place of the page's,
   * where the next page back begins noted (or that none remains), and the
   * page's notices put among its turns — an epoch divider the newest few of a
   * poll may not name.
   */
  const withEarlier = (taskId: string, page: TranscriptPage, runs: readonly CanvasRun[]): void => {
    const { [taskId]: _old, ...earlier } = ctx.state.earlier ?? {};
    ctx.publish({ ...ctx.state, runs, earlier: page.nextBefore === undefined ? earlier : { ...earlier, [taskId]: page.nextBefore } });
    if (page.notices !== undefined && page.notices.length > 0) ctx.putNotices(taskId, page.notices);
  };
  /** The newest page of `taskId`'s saved history, in place of a restored entry the stream could no longer fill. */
  const showSaved = (id: string, taskId: string): void => {
    void loadTranscriptPage(client, options.workspaceId, taskId)
      .then((page) => {
        const shown = ctx.find(id);
        // Only an entry that still shows nothing of its turns is replaced.
        if (ctx.disposed || !page.ok || page.value.entries.length === 0 || shown === undefined || shown.run.transcript.length > 0) return;
        const saved = page.value.entries.map(savedRun);
        const last = saved.at(-1);
        // The last saved turn keeps the entry's id, so what follows it (a continuation, its stream) still finds it.
        // The entry keeps all it had (an error, its continuation, its record) and gains the turn's prompt and lines.
        const replaced = saved.slice(0, -1).concat(
          last === undefined
            ? []
            : [
                {
                  ...shown,
                  prompt: last.prompt,
                  ...definedOnly({
                    seq: last.seq,
                    memorySeq: last.memorySeq,
                    memoryUsed: last.memoryUsed,
                    fileNames: last.fileNames,
                    askedBy: last.askedBy,
                    device: last.device,
                  }),
                  run: {
                    ...shown.run,
                    transcript: last.run.transcript,
                    ...(last.run.tainted === true ? { tainted: true as const } : {}),
                    ...(last.run.knownUrls === undefined ? {} : { knownUrls: last.run.knownUrls }),
                  },
                },
              ],
        );
        withEarlier(
          taskId,
          page.value,
          ctx.state.runs.flatMap((run) => (run.id === id ? replaced : [run])),
        );
      })
      .catch(() => undefined);
  };
  /** The task of entry `id` was cancelled: a cancel may reach no stream, a stopped chat's say, so the record's stands over its last turn. */
  const cancelled = (id: string, taskId: string, reason: string): void => {
    if (ctx.settled === taskId) ctx.settled = undefined;
    ctx.update(id, (run) => cancelledEntry(run, reason));
    ctx.dropQueued(taskId, said("chat.store.cancelledQueued"));
  };
  /**
   * What a resync erased from the stream, read back from the task's record (as
   * the TUI does). The entry's frames are held for as long as the read runs,
   * so none is folded into a state the read is about to replace.
   */
  const readRecord = (id: string, taskId: string): void => {
    held.set(id, held.get(id) ?? []);
    reading.set(id, (reading.get(id) ?? 0) + 1);
    void (async () => {
      const answer = await loadTaskRecord(client, taskId, RECORD_READ);
      if (ctx.disposed) return;
      if (!answer.ok) {
        ctx.failed(id, said("chat.store.recordFailed", { taskId, message: answer.message }));
        return;
      }
      const document = answer.value;
      // The record's prompts are the whole chat's: those its earlier entries on the page already show are not this one's.
      const runs = ctx.state.runs;
      const at = runs.findIndex((run) => run.id === id);
      const chat = at === -1 ? undefined : ctx.chatOf(runs[at] as CanvasRun);
      const shownBefore = runs
        .slice(0, Math.max(at, 0))
        // A quick answer's words are no admission's: the record does not list them.
        .filter((run) => chat !== undefined && ctx.chatOf(run) === chat && run.quick !== true)
        .reduce((count, run) => count + (run.recordedPrompts?.length ?? 0) + (run.prompt === "" ? 0 : 1), 0);
      const messages = messagesOf(document).slice(shownBefore);
      const prompts = messages.map(({ prompt }) => prompt);
      /** Those messages as one entry shows them: every file, and whose the last is, since that turn is what it ends in. */
      const shownTogether = {
        files: messages.flatMap(({ files }) => files),
        askedBy: messages.at(-1)?.askedBy,
        device: messages.at(-1)?.device,
      };
      const recorded = recordedStateOf(document);
      /** Whether the record's ending was applied: not when the stream moved on while it was read. */
      let applied = false;
      const settle = (change: (run: CanvasRun) => CanvasRun): void =>
        ctx.update(id, (run) => {
          // The stream moved on while the record was read: it speaks for itself.
          if (run.run.status !== "unknown" && run.run.status !== "idle") return run;
          applied = true;
          // The "reading where it stands" notice is answered now; a change may set its own.
          return change({
            ...without(without(run, "notice"), "recordedPrompts"),
            // Known already, it stands: the record's list is the whole chat's, and the page may hold only its last turns.
            ...(prompts.length && run.prompt === "" ? { prompt: prompts.join("\n\n"), ...shownWith(shownTogether) } : {}),
            // Several turns' prompts in one entry: no one turn to rewind to.
            ...(prompts.length > 1 && run.prompt === "" ? { merged: true as const } : {}),
            ...(document.history === undefined
              ? {}
              : {
                  recordedHistory: document.history,
                  ...definedOnly({
                    startedAt: document.history.startedAt,
                    lastAt: document.history.lastAt,
                    activeMs: document.history.activeMs,
                  }),
                }),
            notice: said("chat.store.earlierGone"),
          });
        });
      const { chatKind, creationOperationKey = null } = document.task ?? {};
      const isUnasked = (document.admissions ?? []).length === 0;
      // What a device answered at once is in the saved history alone.
      const kept =
        isUnasked && chatKind === undefined && isDeviceChat({ creationOperationKey })
          ? await loadTranscriptPage(client, options.workspaceId, taskId)
          : undefined;
      if (ctx.disposed) return;
      // A Home a schedule started has no turn to show yet, only its notices; nor a device's chat that nobody has talked in.
      if (isUnasked && (chatKind === "home" || (kept?.ok === true && kept.value.entries.length === 0))) {
        settle((run) => ({
          ...run,
          noTurn: true,
          run: { ...run.run, status: "completed", outcome: { kind: "completed", finalText: "" } },
        }));
        if (applied) {
          ctx.unfollow(id);
          ctx.settles(id, taskId);
        }
        return;
      }
      if (recorded.kind === "live") {
        const inFlight = (document.admissions ?? []).findLast(
          (admission) => admission.result === null && (admission.state === "claimed" || admission.state === "pending"),
        );
        const opened = ctx.find(id);
        // An entry with turns of its own is not the one in flight.
        if (inFlight === undefined || opened === undefined || opened.prompt !== "" || opened.run.transcript.length > 0) {
          settle((run) => run);
          return;
        }
        const asked = runningPromptOf(document);
        // The turns before the one in flight, which the stream no longer holds: its own, saved since, the stream tells.
        const page =
          shownBefore === 0 && prompts.length > (asked === undefined ? 0 : 1)
            ? await loadTranscriptPage(client, options.workspaceId, taskId)
            : undefined;
        if (ctx.disposed) return;
        const began = Date.parse(inFlight.createdAt);
        const before = page?.ok === true ? page.value.entries.filter((entry) => !(Date.parse(entry.createdAt) >= began)) : [];
        // In flight, so what is typed waits behind it. Its own prompt alone, where the turns before are shown with theirs.
        settle((run) => ({
          ...(before.length === 0
            ? run
            : {
                ...without(without(without(without(without(run, "merged"), "notice"), "fileNames"), "askedBy"), "device"),
                prompt: asked?.prompt ?? "",
                ...shownWith(asked),
              }),
          run: { ...run.run, status: "running" },
        }));
        if (page?.ok === true && before.length > 0)
          withEarlier(
            taskId,
            page.value,
            ctx.state.runs.flatMap((run) => (run.id === id ? [...before.map(savedRun), run] : [run])),
          );
        return;
      }
      // A queued event is newer evidence than this terminal snapshot. Let
      // the held stream decide both status and whether its subscription ends.
      if (
        (held.get(id)?.length ?? 0) > 0 &&
        (recorded.kind === "cancelled" ||
          recorded.ending.kind === "completed" ||
          recorded.ending.kind === "failed" ||
          recorded.ending.kind === "stopped")
      )
        return;
      if (recorded.kind === "cancelled") {
        // As with a stop: the owner's notice stands only where no saved turn takes the stream's place.
        settle((run) => (document.history === undefined ? run : without(run, "notice")));
        if (!applied) return;
        cancelled(id, taskId, cancelReasonOf(document) ?? "");
        showSaved(id, taskId);
        ctx.unfollow(id);
        return;
      }
      const ending = recorded.ending;
      if (ending.kind === "approval") {
        const listedRows = await ctx.pendingRows(taskId);
        if (!listedRows.ok) {
          ctx.failed(id, said("chat.store.pendingFailed", { taskId, message: refusedAs(listedRows, said("chat.store.refused")) }));
          return;
        }
        const { rounds } = pendingRoundsOf(taskId, (listedRows.result as ApprovalsListResult).rows);
        settle((run) => ({
          ...run,
          run: seedSuspension(run.run, { pending: rounds }),
          approvalHistory: { ...run.approvalHistory, ...Object.fromEntries(rounds.map((round) => [round.steps, round])) },
          // Listed whole: the rows are each round's call set.
          roundCalls: {
            ...run.roundCalls,
            ...Object.fromEntries(rounds.map((round) => [round.steps, round.requests.map((request) => request.callId)])),
          },
        }));
        return;
      }
      if (ending.kind === "waiting") {
        const { kind: _kind, ...waiting } = ending;
        settle((run) => ({ ...run, run: seedSuspension(run.run, { waiting }) }));
        return;
      }
      if (ending.kind === "review") {
        const steps = ending.steps;
        settle((run) => ({
          ...run,
          artifacts: [],
          reviewBusy: false,
          reviewError: "",
          run: seedSuspension(run.run, { review: { steps, requests: ending.requests } }),
        }));
        return;
      }
      settle((run) =>
        ending.kind === "stopped"
          ? // As it read when it stopped. The owner's notice stands only where no saved turn takes the stream's place.
            {
              ...(document.history === undefined ? run : without(run, "notice")),
              run: { ...run.run, status: "stopped", outcome: { kind: "stopped", message: ending.message } },
            }
          : ending.kind === "completed"
            ? {
                // As with a stop: the notice stands only where no saved turn takes the stream's place.
                ...(document.history === undefined
                  ? {
                      ...run,
                      notice: said("chat.store.finishedAway"),
                    }
                  : without(run, "notice")),
                run: { ...run.run, status: "completed", outcome: { kind: "completed", finalText: document.task?.finalText ?? "" } },
              }
            : {
                ...run,
                run: { ...run.run, status: "failed" },
                error:
                  ending.reason === undefined ? said("chat.store.chatFailed") : said("chat.store.chatFailedWhy", { reason: ending.reason }),
              },
      );
      // What the owner no longer holds of the stream, its saved history has.
      if (applied) showSaved(id, taskId);
      // Only an ending the page shows makes the task the one the next prompt
      // continues — and, settled, its stream says nothing more.
      if (applied && (held.get(id)?.length ?? 0) === 0) {
        ctx.unfollow(id);
        ctx.settles(id, taskId);
      }
    })()
      .catch((error: unknown) => ctx.failed(id, errorMessage(error)))
      .finally(() => {
        const left = (reading.get(id) ?? 1) - 1;
        if (left > 0) {
          reading.set(id, left);
          return;
        }
        reading.delete(id);
        ctx.releaseHeld(id);
        recordReleased.get(id)?.();
      });
  };
  const loadEarlier: CanvasStore["loadEarlier"] = (taskId) => {
    const before = ctx.state.earlier?.[taskId];
    if (before === undefined) return;
    void loadTranscriptPage(client, options.workspaceId, taskId, before)
      .then((page) => {
        if (ctx.disposed || !page.ok || ctx.state.earlier?.[taskId] !== before) return;
        const older = page.value.entries.map(savedRun);
        const at = ctx.state.runs.findIndex((run) => run.run.taskId === taskId);
        withEarlier(
          taskId,
          page.value,
          at === -1 ? ctx.state.runs : [...ctx.state.runs.slice(0, at), ...older, ...ctx.state.runs.slice(at)],
        );
        // The read shows its own failure on the run; this only ends the chain.
      })
      .catch(() => undefined);
  };
  Object.assign(ctx, { savedRun, takeSaved, attachMemoryUsed, cancelled, readRecord, loadEarlier } satisfies Partial<StoreContext>);
}
