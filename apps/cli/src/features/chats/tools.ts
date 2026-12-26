import type { ApprovalRoundSettlement } from "@tavi/agent-host/workflow";
import {
  CHAT_HOPS_MAX,
  CHAT_MESSAGE_MAX_BYTES,
  CHAT_TURNS_MAX,
  CHAT_TURNS_WINDOW_MS,
  CHAT_UNREAD_MAX,
  sameChatEnd,
  TaviError,
  zodIssues,
  type AgentCommunicationServicePort,
  type AsyncPersistenceRepositories,
  type CallAssessment,
  type ChatPermitName,
  type InvocationContext,
  type TaviErrorCode,
} from "@tavi/contracts";
import { clip } from "@tavi/contracts/util";
import { serialLock, sha256Hex, type SerialLock } from "@tavi/node-kit";
import type { ToolRegistry } from "@tavi/runtime";
import { z } from "zod";

import { labelledActorFrom } from "../agents/tools.js";
import { cardWords } from "../approvals/card-words.js";
import type { ChatNameRepositories } from "./names.js";
import { calledIn, chatEnd, isLet, reachedChat, writingChat, type ReachedChat, type WritingChat } from "./reach.js";

/** How one chat's agent reaches another's. A worker reaches none: it answers the chat that began it. */

const CHATS_SEND_TOOL_ID = "chats.send";
/** The permit each tool needs to run without anybody being asked: a person who always allows it in a card gives that. */
const PERMIT_OF: ReadonlyMap<string, ChatPermitName> = new Map([[CHATS_SEND_TOOL_ID, "send"]]);

const SendSchema = z.strictObject({
  to: z.string().trim().min(1).max(80).describe('The chat, by its short name: "home", "garden"'),
  message: z
    .string()
    .trim()
    .min(1)
    .max(CHAT_MESSAGE_MAX_BYTES)
    .describe("What to tell it, whole in itself: the other chat has read nothing of this one"),
});

export interface ChatToolsDependencies {
  readonly repositories: ChatNameRepositories & Pick<AsyncPersistenceRepositories, "agentMailbox">;
  readonly agents: Pick<AgentCommunicationServicePort, "writeToChat" | "chatChain">;
  /** Shows the message in the chat it went to, for whoever reads that chat. Best effort. */
  readonly shown: (message: {
    readonly id: string;
    readonly from: WritingChat;
    readonly to: ReachedChat;
    readonly text: string;
  }) => Promise<void>;
  /** Begins the turn a message was let begin, once that chat neither runs nor waits: nobody waits for it. */
  readonly wake: (taskId: string) => void;
  readonly now: () => string;
}

/** How many chats' reaches are remembered between the listing of a turn's tools and the calls made of them. */
const REMEMBERED_MAX = 256;

export function registerChatTools(registry: ToolRegistry, deps: ChatToolsDependencies): void {
  const { repositories, agents } = deps;
  /** What each chat could write to when its tools were last listed: a call is judged, and its card drawn, without I/O. */
  const listed = new Map<string, readonly ReachedChat[]>();
  const reachesOf = async (taskId: string): Promise<WritingChat | undefined> => {
    const chat = await writingChat(repositories, taskId);
    listed.delete(taskId);
    if (chat === undefined) return undefined;
    listed.set(taskId, chat.reaches);
    if (listed.size > REMEMBERED_MAX) listed.delete(listed.keys().next().value ?? "");
    return chat;
  };

  /** What is being written to each chat, one message after another. */
  const writing = new Map<string, { readonly lock: SerialLock; waiting: number }>();
  const inTurn = async <T>(taskId: string, write: () => Promise<T>): Promise<T> => {
    const line = writing.get(taskId) ?? { lock: serialLock(), waiting: 0 };
    writing.set(taskId, line);
    line.waiting += 1;
    try {
      return await line.lock(write);
    } finally {
      line.waiting -= 1;
      if (line.waiting === 0) writing.delete(taskId);
    }
  };

  /** What a person is shown of a message to another chat, and whether they are asked. */
  const assess = (toolId: string, input: unknown, context: InvocationContext): CallAssessment => {
    const { to, message } = (input ?? {}) as { readonly to?: unknown; readonly message?: unknown };
    const t = cardWords(context);
    const reaches = listed.get(context.runId);
    const said = typeof to === "string" ? to : "?";
    const target = reaches === undefined ? undefined : reachedChat(reaches, said);
    const called = target?.handle ?? clip(said, 80);
    const others = target?.task.members !== undefined;
    const base: CallAssessment = {
      ...(target === undefined ? {} : { bindingHash: readersOf(target) }),
      display: {
        title: t("approval.card.chatMessage", { chat: called }),
        destination: called,
        detail: clip(typeof message === "string" ? message : "", 2_000),
      },
      subjects: [called],
      risk: "medium",
      reasons: [t("approval.reason.otherChat"), ...(others ? [t("approval.reason.othersRead")] : [])],
      // Whoever is in the other chat reads it: each message there is asked about, and what is private here most of all.
      ...(others ? { sink: "reply", groupDestination: true, onceOnly: true } : {}),
    };
    // It can only fail, so nobody is asked about it.
    if (reaches !== undefined && target === undefined)
      return { ...base, hardDeny: clip(`${toolId} refused: ${nobody(said, reaches)}`, 500) };
    const permit = PERMIT_OF.get(toolId);
    return permit !== undefined && target !== undefined && isLet(target, permit) ? base : { ...base, effect: "external" };
  };

  registry.register({
    id: CHATS_SEND_TOOL_ID,
    sink: "none",
    version: "1.0.0",
    description:
      'Leave a message in another of the person\'s chats, by its short name, as "home" or "garden": to hand over what was found or decided here, or when they ask to tell that chat something. The agent there reads it as a note from this chat when that chat next takes a turn. No answer comes back. To message a person, use messaging.send_to; for a task you delegated, agents.send.',
    effect: "read-only",
    requiredPermissions: ["tools.invoke"],
    inputSchema: SendSchema,
    offered: async ({ taskId }) => taskId !== undefined && (await reachesOf(taskId)) !== undefined,
    assess: (input, context) => assess(CHATS_SEND_TOOL_ID, input, context),
    handler: async ({ input, context, contextLabel, callId, effectKey, expectedBindingHash }) => {
      const parsed = SendSchema.safeParse(input);
      if (!parsed.success) throw refused("INVALID_INPUT", `${CHATS_SEND_TOOL_ID}: ${zodIssues(parsed.error, "input").join("; ")}`);
      const { to, message } = parsed.data;
      if (Buffer.byteLength(message) > CHAT_MESSAGE_MAX_BYTES)
        throw refused("INVALID_INPUT", `a message is at most ${String(CHAT_MESSAGE_MAX_BYTES)} bytes of UTF-8`);
      const from = await reachesOf(context.runId);
      const target = from === undefined ? undefined : reachedChat(from.reaches, to);
      if (from === undefined || target === undefined) throw refused("NOT_FOUND", nobody(to, from?.reaches ?? []));
      // A call that was asked about is in the ledger. Of any other it was thought that it was let: what was taken back since holds.
      if (effectKey === undefined && !isLet(target, "send"))
        throw refused("NOT_AUTHORIZED", `this chat may write to ${target.handle} no more without being allowed to: call it again to ask`);
      if (expectedBindingHash !== undefined && expectedBindingHash !== readersOf(target))
        throw refused("CONFLICT", `who reads ${target.handle} changed since this was approved: call it again to ask`);
      const { taskId } = target.task;
      // The same call run again leaves the same message. A model may give two calls of a turn one id.
      const id = `chat-${sha256Hex(JSON.stringify([context.runId, context.turnStartedAt, callId, taskId, message])).slice(0, 40)}`;
      const chain = await agents.chatChain(context.runId);
      if (chain?.origins.some((origin) => sameChatEnd(origin, chatEnd(taskId))) === true)
        throw refused(
          "CONFLICT",
          `what this turn answers began in ${target.handle}: write no message back there; say it in your reply, which the person reads in this chat`,
        );
      const hops = (chain?.hops ?? 0) + 1;
      if (hops > CHAT_HOPS_MAX)
        throw refused(
          "CONFLICT",
          `this came through ${String(CHAT_HOPS_MAX)} chats already: say it in your reply instead of passing it on`,
        );
      // One at a time for each chat: calls of one step run together, and each counts what those before it left.
      const { wakes } = await inTurn(taskId, async () => {
        const mailbox = repositories.agentMailbox;
        const unread = (await mailbox.listPending(taskId, 1_000)).filter(
          ({ senderTaskId, messageId }) => senderTaskId === context.runId && messageId !== id,
        );
        if (unread.length >= CHAT_UNREAD_MAX)
          throw refused(
            "CONFLICT",
            `${target.handle} has not read the last ${String(unread.length)} messages of this chat yet: leave no more now`,
          );
        const since = new Date(Date.parse(deps.now()) - CHAT_TURNS_WINDOW_MS).toISOString();
        const sent = await mailbox.listSent({ senderTaskId: context.runId, recipientTaskId: taskId, kind: "message", since });
        const begun = sent.filter(({ chat, messageId }) => chat?.wakes === true && messageId !== id).length;
        return await agents.writeToChat({
          actor: { ...labelledActorFrom(context, contextLabel, undefined), runId: context.runId },
          messageId: id,
          recipientTaskId: taskId,
          content: message,
          chat: {
            ...calledIn(from, target),
            hops,
            origin: chain?.origin ?? from.end,
            ...(isLet(target, "wake") && begun < CHAT_TURNS_MAX ? { wakes: true } : {}),
          },
        });
      });
      await deps.shown({ id, from, to: target, text: message });
      if (wakes) deps.wake(taskId);
      return {
        to: target.handle,
        left: true,
        readWhen: wakes ? "that chat begins a turn to read it" : "that chat next takes a turn",
        note: "It is no sign that it was read, and no answer comes.",
      };
    },
  });
}

/** Which chat is meant, and who reads it: what a person approves a message for. */
const readersOf = ({ task }: ReachedChat): string => sha256Hex(JSON.stringify([task.taskId, task.members ?? []]));

/** Nothing was written: the call is over, and not one whose end nobody knows. */
const refused = (code: TaviErrorCode, message: string): TaviError => new TaviError(code, message, { details: { refused: true } });

/** The refusal of a chat that cannot be written to from here: there is none, or it is none of this person's. */
function nobody(said: string, reaches: readonly ReachedChat[]): string {
  const others = reaches.map(({ handle }) => handle).join(", ");
  return `no chat ${JSON.stringify(said)} can be written to from this one${others === "" ? "" : `; these can: ${others}`}`;
}

/** Whether "always" said of `toolId` in a card is a permit of the chat that asked, and no rule for all of a person's. */
export const alwaysIsPermit = (toolId: string): boolean => PERMIT_OF.has(toolId);

/** Lets the chat of a settled round do from now on what its person always allows it, beside what it was let already. */
export async function letAlways(
  repositories: ChatNameRepositories,
  { taskId, decisions }: Pick<ApprovalRoundSettlement, "taskId" | "decisions">,
  now: string,
): Promise<void> {
  for (const { approved, scope, toolName, created } of decisions) {
    const can = PERMIT_OF.get(toolName);
    if (!approved || scope !== "always" || can === undefined) continue;
    for (const { argMatcher } of created ?? []) {
      const chat = await writingChat(repositories, taskId);
      const target = argMatcher === undefined || chat === undefined ? undefined : reachedChat(chat.reaches, argMatcher);
      if (chat === undefined || target === undefined || target.task.members !== undefined) continue;
      await repositories.chatReach.permit({ from: chat.end, to: chatEnd(target.task.taskId), can: [...target.can, can] }, now);
    }
  }
}
