import {
  CHAT_ENVELOPE_VERSION,
  crossPrincipalLabel,
  isDeviceChat,
  joinLabels,
  MAX_AGENT_ENVELOPE_INLINE_BYTES,
  TaviError,
  TRUSTED_PUBLIC,
  untrustedLabel,
  type AdmissionKind,
  type ChatChain,
  type ChatMessageInput,
  type ContentLabel,
  type ReadChain,
  type TaskRecord,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { offloadIfNeeded, turnLease, type AgentCommunicationContext } from "./context.js";
import { clipUtf8, owe } from "./results.js";

/**
 * The label of what `chat` says to another. Whoever stands in a room, or a television there, may have said what a
 * device's own chat goes by: what comes from one is outside content, whatever that chat had read.
 */
export const roomLabel = <Label extends ContentLabel | undefined>(
  label: Label,
  chat: Pick<TaskRecord, "chatKind" | "creationOperationKey"> | undefined,
): Label | ContentLabel =>
  chat === undefined || !isDeviceChat(chat) ? label : joinLabels(label ?? TRUSTED_PUBLIC, untrustedLabel("device"));

/** Whether the one chat may write to the other is the caller's to know, and what it is called is not the model's to say. */
export async function writeToChat(ctx: AgentCommunicationContext, input: ChatMessageInput): Promise<{ readonly wakes: boolean }> {
  const { options } = ctx;
  const { actor, messageId, recipientTaskId, chat } = input;
  const there = await options.mailbox.getEnvelope(messageId);
  if (there !== undefined) {
    // Left before the owner went down, and the turn it was let begin did not.
    const wakes = there.chat?.wakes === true;
    if (wakes && there.deliveryState === "pending") owe(ctx, recipientTaskId, { ...actor, wokenBy: actor.principalId });
    return { wakes };
  }
  await leaveInChat(ctx, { ...input, kind: "message" });
  if (chat.wakes === true) owe(ctx, recipientTaskId, { ...actor, wokenBy: actor.principalId });
  return { wakes: chat.wakes === true };
}

/** Puts what one chat says to another in its mailbox, unless it is there: a message, or a question by the name it was asked by. */
export async function leaveInChat(
  ctx: AgentCommunicationContext,
  input: ChatMessageInput & { readonly kind: "message" | "request"; readonly askedBy?: string },
): Promise<void> {
  const { options, now } = ctx;
  const { actor, messageId, recipientTaskId, content, chat, kind } = input;
  if ((await options.mailbox.getEnvelope(messageId)) !== undefined) return;
  const recipient = await options.tasks.get(recipientTaskId);
  if (recipient === undefined) throw new TaviError("NOT_FOUND", `Task ${recipientTaskId} does not exist`);
  // What is another person's is never trusted in a chat, however clean the chat it comes from.
  const label = roomLabel(
    crossPrincipalLabel(actor.label, { taskId: actor.runId, principalId: actor.principalId }, recipient.principalId),
    await options.tasks.get(actor.runId),
  );
  // The start of a long one is read at once, and all of it is kept beside it.
  const { artifactId } = await offloadIfNeeded(ctx, {
    workspaceId: actor.workspaceId,
    runId: actor.runId,
    content,
    ...definedOnly({ label }),
  });
  await options.mailbox.insertEnvelope({
    messageId,
    protocolVersion: CHAT_ENVELOPE_VERSION,
    workspaceId: actor.workspaceId,
    senderAgentId: actor.runId,
    senderTaskId: actor.runId,
    recipientAgentId: input.askedBy ?? recipientTaskId,
    recipientTaskId,
    kind,
    createdAt: now(),
    deliveryState: "pending",
    retentionState: "active",
    content: clipUtf8(content, MAX_AGENT_ENVELOPE_INLINE_BYTES),
    chat,
    ...definedOnly({ label, artifactId }),
  });
}

export const beginsTurn = (kind: AdmissionKind): boolean => kind === "start" || kind === "reply";
/** How many workers' results, one begun because of another, are followed back to the message they come from. */
const RESULTS_FOLLOWED = 8;

export async function chatChain(ctx: AgentCommunicationContext, taskId: string, admissionId?: string): Promise<ReadChain | undefined> {
  if (admissionId === undefined) return chainOf(await linesRead(ctx, taskId, undefined, RESULTS_FOLLOWED));
  // What came since, and may wait behind that turn already, is another's.
  const of = (await ctx.options.tasks.listAdmissions(taskId)).find((one) => one.admissionId === admissionId);
  return of === undefined ? undefined : chainOf(await linesRead(ctx, taskId, of.createdAt, RESULTS_FOLLOWED));
}

const chainOf = (lines: readonly ChatChain[]): ReadChain | undefined => {
  const furthest = lines.toSorted((one, other) => other.hops - one.hops)[0];
  return furthest === undefined ? undefined : { hops: furthest.hops, origin: furthest.origin, origins: lines.map(({ origin }) => origin) };
};

/** The lines of messages that the turn of `taskId` is part of: the latest one, or the one that had begun by `at`. */
async function linesRead(
  ctx: AgentCommunicationContext,
  taskId: string,
  at: string | undefined,
  deeper: number,
): Promise<readonly ChatChain[]> {
  const { mailbox, tasks, delegations } = ctx.options;
  // What goes on after an approval or a wait is still the turn that waited.
  const latest = at === undefined ? await tasks.latestAdmission(taskId) : undefined;
  const began =
    latest !== undefined && beginsTurn(latest.kind)
      ? latest
      : (await tasks.listAdmissions(taskId)).findLast(
          ({ kind, createdAt }) => beginsTurn(kind) && (at === undefined || Date.parse(createdAt) <= Date.parse(at)),
        );
  const { prompt } = (began?.intent ?? {}) as { readonly prompt?: unknown };
  // A person's own words begin a line of their own.
  if (began === undefined || (typeof prompt === "string" && prompt !== "")) return [];
  const lines: ChatChain[] = [];
  for (const { chat, senderTaskId } of await mailbox.listReadBy(turnLease(began.admissionId))) {
    if (chat !== undefined) lines.push({ hops: chat.hops, origin: chat.origin });
    // What a worker found belongs to the turn that set it to work.
    else if (deeper > 0 && (await delegations.getByWorkerTaskId(senderTaskId))?.parentTaskId === taskId) {
      const worker = await tasks.get(senderTaskId);
      if (worker !== undefined) lines.push(...(await linesRead(ctx, taskId, worker.createdAt, deeper - 1)));
    }
  }
  return lines;
}
