import {
  CHAT_ANSWER_MAX_BYTES,
  CHAT_ASK_OPEN_MS,
  CHAT_ENVELOPE_VERSION,
  crossPrincipalLabel,
  envelopeLabel,
  isHousehold,
  MAX_AGENT_ENVELOPE_INLINE_BYTES,
  mayTakeTurn,
  TaviError,
  type AdmissionRecord,
  type AgentMailboxEnvelopeRecord,
  type ChatAnswer,
  type ChatAskInput,
  type ContentLabel,
  type TaskRecord,
} from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";

import { beginsTurn, leaveInChat, roomLabel } from "./chats.js";
import { endedLabel, offloadIfNeeded, type AgentCommunicationContext, type Hold } from "./context.js";
import { atWork, clipUtf8, owe, suspended, takesNoWake, takeUpMail, wake } from "./results.js";

/**
 * A question of one chat's to another. It waits in the other's mailbox, apart from what a turn there reads by itself, and
 * a turn is begun for it alone once that chat neither runs nor waits for anybody. What that turn says in the end is the
 * answer: to the call that waits for it, or, when it waits no more, as a message that begins a turn in the chat that asked.
 */

const ASK_KEY = "chat-ask:";
/** The question that a turn with no prompt was begun for. */
export const askOf = (input: { readonly operationKey: string; readonly prompt?: string | undefined }): string | undefined =>
  input.prompt === undefined && input.operationKey.startsWith(ASK_KEY) ? input.operationKey.slice(ASK_KEY.length) : undefined;

const answerIdOf = (askId: string): string => `${askId}-answer`;
const refused = (code: "CONFLICT" | "NOT_FOUND", message: string): TaviError =>
  new TaviError(code, message, { details: { refused: true } });

/** Whether what `from` waits for comes, in the end, to wait for `to`: asked then, each would wait for the other. */
const waitsFor = (ctx: AgentCommunicationContext, from: string, to: string, seen: ReadonlySet<string> = new Set()): boolean =>
  !seen.has(from) &&
  [...ctx.asks.values()].some(
    (one) => one.tell.size > 0 && one.from === from && (one.to === to || waitsFor(ctx, one.to, to, new Set([...seen, from]))),
  );

/** The answer as it was given: whole from its file, where its envelope holds only the start. */
async function answerIn(
  ctx: AgentCommunicationContext,
  { artifactId, content, ...envelope }: AgentMailboxEnvelopeRecord,
): Promise<ChatAnswer> {
  if (content === undefined) return { answered: false, why: "none" };
  const whole = artifactId === undefined ? undefined : await ctx.options.artifacts?.readArtifactBody(artifactId);
  const text = whole === undefined ? content : clipUtf8(new TextDecoder().decode(whole), CHAT_ANSWER_MAX_BYTES);
  return { answered: true, text, label: envelopeLabel(envelope) };
}

export async function askChat(ctx: AgentCommunicationContext, input: ChatAskInput): Promise<ChatAnswer> {
  const { mailbox, tasks } = ctx.options;
  const { actor, messageId, recipientTaskId, waitMs, signal } = input;
  // The same call, run again after it was answered.
  const before = await mailbox.getEnvelope(answerIdOf(messageId));
  if (before !== undefined) return await answerIn(ctx, before);
  const target = await tasks.get(recipientTaskId);
  if (target === undefined) throw refused("NOT_FOUND", `Task ${recipientTaskId} does not exist`);
  if (takesNoWake(target))
    throw refused("CONFLICT", "that chat was stopped: nothing is answered there until its person writes in it again");
  const waits = await suspended(ctx, recipientTaskId);
  if (waitsFor(ctx, recipientTaskId, actor.runId))
    throw refused("CONFLICT", "that chat waits for an answer from this one: answer with what is known here");
  let settle: (answer: ChatAnswer) => void = () => undefined;
  const answer = new Promise<ChatAnswer>((resolve) => {
    settle = resolve;
  });
  // Two calls of a turn may be the same one: each waits, and each is told.
  const asked = ctx.asks.get(messageId) ?? {
    from: actor.runId,
    to: recipientTaskId,
    hold: { ...actor, wokenBy: actor.principalId },
    tell: new Set(),
  };
  asked.tell.add(settle);
  ctx.asks.set(messageId, asked);
  // Not waited for any more, it is answered as a message.
  const waitNoMore = (): void => {
    asked.tell.delete(settle);
    settle({ answered: false, why: "later" });
  };
  try {
    await leaveInChat(ctx, { ...input, kind: "request" });
    await input.begin();
  } catch (error) {
    // Nobody hears an answer to a call that failed: with no other that waits, it is not asked any more.
    asked.tell.delete(settle);
    if (asked.tell.size === 0) ctx.asks.delete(messageId);
    // It may have been left there all the same.
    ctx.asksRead.delete(recipientTaskId);
    throw error;
  }
  // It goes on once somebody answered there: nobody here waits that long.
  if (waits || signal?.aborted === true) waitNoMore();
  const timer = setTimeout(waitNoMore, waitMs);
  signal?.addEventListener("abort", waitNoMore, { once: true });
  try {
    return await answer;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", waitNoMore);
  }
}

/** What came of a question: `open` while its turn is still to begin, or to end. */
type Came = "open" | { readonly said?: string };

function cameOf(ctx: AgentCommunicationContext, ask: AgentMailboxEnvelopeRecord, admissions: readonly AdmissionRecord[]): Came {
  const from = admissions.findIndex(({ operationKey }) => operationKey === `${ASK_KEY}${ask.messageId}`);
  if (from < 0) {
    const old = Date.parse(ctx.now()) - Date.parse(ask.createdAt) > CHAT_ASK_OPEN_MS;
    // Nobody is left to tell once the owner went down, and what chat let it be asked is not known any more.
    return old || ask.deliveryState !== "pending" || !ctx.asks.has(ask.messageId) ? {} : "open";
  }
  if (admissions[from]?.state === "refused") return {};
  // One refused did nothing in the chat: it neither ends the question's turn nor comes after it.
  const since = admissions.slice(from).filter(({ state }) => state !== "refused");
  const next = since.findIndex(({ kind }, at) => at > 0 && beginsTurn(kind));
  const result = since.slice(0, next < 0 ? undefined : next).at(-1)?.result ?? undefined;
  // Without an end of its own once the turn after it has one, it has none to come.
  if (result === undefined) return next >= 0 && since[next]?.result !== null ? {} : "open";
  if (result.status === "completed") return { said: result.finalText };
  // What waited for somebody was set aside by the turn after it.
  return result.status === "waiting" && next < 0 ? "open" : {};
}

/** All of an answer that is longer than an envelope holds, as a file; without one, its start is what is kept. */
async function fileOf(
  ctx: AgentCommunicationContext,
  answers: Pick<TaskRecord, "workspaceId" | "taskId">,
  content: string,
  label: ContentLabel,
): Promise<string | undefined> {
  try {
    return (await offloadIfNeeded(ctx, { workspaceId: answers.workspaceId, runId: answers.taskId, content, label })).artifactId;
  } catch (error) {
    ctx.options.onDiagnostic?.("a chat's long answer could not be kept whole", { taskId: answers.taskId, error: errorMessage(error) });
    return undefined;
  }
}

/** Gives a question its answer, or none, once. Answers with the chat to wake for it. */
async function settleAsk(ctx: AgentCommunicationContext, ask: AgentMailboxEnvelopeRecord, said: string): Promise<string | undefined> {
  const { mailbox, tasks } = ctx.options;
  const messageId = answerIdOf(ask.messageId);
  if (ctx.answering.has(messageId)) return undefined;
  ctx.answering.add(messageId);
  try {
    if ((await mailbox.getEnvelope(messageId)) !== undefined) return undefined;
    const [answers, asker] = await Promise.all([tasks.get(ask.recipientTaskId), tasks.get(ask.senderTaskId)]);
    if (answers === undefined || asker === undefined || ask.chat === undefined) return undefined;
    // All that the chat had read when it answered: a page it was told by taints whoever reads the answer.
    const label = roomLabel(crossPrincipalLabel(await endedLabel(ctx, answers), answers, asker.principalId), answers);
    const asked = ctx.asks.get(ask.messageId);
    const waiting = [...(asked?.tell ?? [])];
    // Late, it begins a turn: never one whose hold went with an earlier owner, nor one that others read by now, as the
    // person who let it be asked did so for a chat of their own.
    const late = waiting.length === 0 && asked !== undefined && said !== "" && asker.members === undefined;
    const kept = said !== "" && (late || waiting.length > 0);
    for (const tell of waiting)
      tell(said === "" ? { answered: false, why: "none" } : { answered: true, text: clipUtf8(said, CHAT_ANSWER_MAX_BYTES), label });
    const artifactId = kept ? await fileOf(ctx, answers, said, label) : undefined;
    const { hops, origin } = ask.chat;
    // Done with, whether a turn read it or not: the chat waits for no turn of it any more.
    await mailbox.setDeliveryState(ask.messageId, "acknowledged");
    await mailbox.insertEnvelope({
      messageId,
      protocolVersion: CHAT_ENVELOPE_VERSION,
      workspaceId: answers.workspaceId,
      senderAgentId: answers.taskId,
      senderTaskId: answers.taskId,
      recipientAgentId: asker.taskId,
      recipientTaskId: asker.taskId,
      kind: "reply",
      correlationId: ask.messageId,
      createdAt: ctx.now(),
      deliveryState: late ? "pending" : "acknowledged",
      retentionState: "active",
      // It was asked by this name, which is what the chat that asked knows it by.
      chat: { hops, origin, handle: ask.recipientAgentId, ...(late ? { wakes: true as const } : {}) },
      label,
      ...(kept ? { content: clipUtf8(said, MAX_AGENT_ENVELOPE_INLINE_BYTES) } : {}),
      ...definedOnly({ artifactId }),
    });
    ctx.asks.delete(ask.messageId);
    if (!late) return undefined;
    owe(ctx, asker.taskId, { ...asked.hold, wokenBy: asker.principalId });
    return asker.taskId;
  } finally {
    ctx.answering.delete(messageId);
  }
}

/** Whether a chat asked `taskId` something since this owner runs that is not answered yet. */
const isAsked = (ctx: AgentCommunicationContext, taskId: string): boolean => [...ctx.asks.values()].some(({ to }) => to === taskId);

/** Answers what `taskId` was asked and is done with. Answers with the chats that wait no more, which are to be woken. */
async function settleAsks(ctx: AgentCommunicationContext, taskId: string): Promise<readonly string[]> {
  const { mailbox, tasks } = ctx.options;
  // Every turn of every chat ends here, and hardly any was asked something.
  if (ctx.asksRead.has(taskId) && !isAsked(ctx, taskId)) return [];
  const asks = await mailbox.listAsks(taskId);
  if (asks.length === 0) {
    ctx.asksRead.add(taskId);
    return [];
  }
  const [task, admissions] = await Promise.all([tasks.get(taskId), tasks.listAdmissions(taskId)]);
  const woken: string[] = [];
  for (const ask of asks) {
    const came = cameOf(ctx, ask, admissions);
    if (came === "open" && task !== undefined && !takesNoWake(task)) continue;
    try {
      const said = came === "open" ? "" : (came.said ?? "");
      const asker = await settleAsk(ctx, ask, (ctx.options.wordsOfReply?.(said) ?? said).trim());
      if (asker !== undefined) woken.push(asker);
    } catch (error) {
      // The next to be settled there tries it again: neither the chat's other questions nor its mail wait for it.
      ctx.options.onDiagnostic?.("a chat's answer could not be given", { taskId, error: errorMessage(error) });
    }
  }
  return woken;
}

/** Begins the turn of the question that has waited longest, if `taskId` is free to take one; of the next, if that one cannot begin. */
async function beginAsk(ctx: AgentCommunicationContext, taskId: string): Promise<boolean> {
  if (!isAsked(ctx, taskId)) return false;
  for (const ask of await ctx.options.mailbox.listAsks(taskId)) {
    const hold = ask.deliveryState === "pending" ? ctx.asks.get(ask.messageId)?.hold : undefined;
    if (hold === undefined) continue;
    const task = await ctx.options.tasks.get(taskId);
    if (task === undefined || (await atWork(ctx, task))) return false;
    // Its turn ended while the questions were read.
    if ((await ctx.options.tasks.getAdmission(taskId, `${ASK_KEY}${ask.messageId}`)) !== undefined) continue;
    if (await beginTurnOf(ctx, ask, hold, task)) return true;
  }
  return false;
}

async function beginTurnOf(
  ctx: AgentCommunicationContext,
  ask: AgentMailboxEnvelopeRecord,
  hold: Hold,
  task: TaskRecord,
): Promise<boolean> {
  const { taskId } = task;
  const { wokenBy = task.principalId, ...held } = hold;
  // The household's chat answers as the household, whoever at home asked it.
  const reader = isHousehold(task.principalId) ? task.principalId : wokenBy;
  const { heldChannel, heldConnectionId, frontEnd } = held;
  try {
    if (mayTakeTurn(task, reader)) {
      await wake(
        ctx,
        {
          actor: {
            workspaceId: task.workspaceId,
            principalId: reader,
            runId: taskId,
            caller: "agent",
            ...definedOnly({ heldChannel, heldConnectionId, frontEnd }),
          },
          taskId,
        },
        `${ASK_KEY}${ask.messageId}`,
      );
      return true;
    }
  } catch (error) {
    ctx.options.onDiagnostic?.("a chat could not be begun to answer another", { taskId, error: errorMessage(error) });
  }
  // No turn of it is on record, or one that another got in before: there will be no answer, and whoever asked is told so.
  const on = await ctx.options.tasks.getAdmission(taskId, `${ASK_KEY}${ask.messageId}`);
  if (on === undefined || on.state === "refused") await settleAsk(ctx, ask, "");
  return false;
}

/** What is owed to a chat once an admission of it ended: what it was asked is answered, and then its next turn begun. */
export async function wakeIfOwed(ctx: AgentCommunicationContext, taskId: string): Promise<boolean> {
  const answered = await settleAsks(ctx, taskId);
  const [woke] = await Promise.all([
    takeUpMail(ctx, taskId).then(async (took) => took || (await beginAsk(ctx, taskId))),
    ...answered.map(async (asker) => await wakeIfOwed(ctx, asker)),
  ]);
  return woke;
}
