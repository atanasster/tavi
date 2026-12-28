import type { ApprovalRoundSettlement } from "@tavi/agent-host/workflow";
import {
  CHAT_ASK_WAIT_MS,
  CHAT_MESSAGE_MAX_BYTES,
  CHAT_TURNS_MAX,
  CHAT_TURNS_WINDOW_MS,
  CHAT_UNREAD_MAX,
  DEVICE_ASK_WAIT_MS,
  MAX_AGENT_ENVELOPE_INLINE_BYTES,
  TaviError,
  TOOL_LABEL_KEY,
  TRUSTED_PUBLIC,
  zodIssues,
  type AgentCommunicationServicePort,
  type AsyncPersistenceRepositories,
  type CallAssessment,
  type ChatPermitName,
  type InvocationContext,
  type TaskRecord,
  type TaviErrorCode,
  type ToolHandler,
  type ToolResultLabel,
} from "@tavi/contracts";
import { clip } from "@tavi/contracts/util";
import { serialLock, sha256Hex, type SerialLock } from "@tavi/node-kit";
import type { ToolRegistry } from "@tavi/runtime";
import { z } from "zod";

import { labelledActorFrom } from "../agents/tools.js";
import { cardWords } from "../approvals/card-words.js";
import type { ChatNameRepositories } from "./names.js";
import {
  calledIn,
  isLet,
  isWoken,
  othersRead,
  reachedChat,
  whyNotNow,
  writingChat,
  type ChatsReach,
  type DeviceChats,
  type ReachedChat,
  type WritingChat,
} from "./reach.js";

/** How one chat's agent reaches another's. A worker reaches none: it answers the chat that began it. */

const CHATS_SEND_TOOL_ID = "chats.send";
const CHATS_ASK_TOOL_ID = "chats.ask";
/** The permit each tool needs to run without anybody being asked: a person who always allows it in a card gives that. */
const PERMIT_OF: ReadonlyMap<string, ChatPermitName> = new Map([
  [CHATS_SEND_TOOL_ID, "send"],
  [CHATS_ASK_TOOL_ID, "ask"],
]);

const ToSchema = z.string().trim().min(1).max(80).describe('The chat, by its short name: "home", "garden"');
const SendSchema = z.strictObject({
  to: ToSchema,
  message: z
    .string()
    .trim()
    .min(1)
    .max(CHAT_MESSAGE_MAX_BYTES)
    .describe("What to tell it, whole in itself: the other chat has read nothing of this one"),
});
const AskSchema = z.strictObject({
  to: ToSchema,
  question: z
    .string()
    .trim()
    .min(1)
    .max(MAX_AGENT_ENVELOPE_INLINE_BYTES)
    .describe("One question, whole in itself: the other chat has read nothing of this one"),
});

const isLetBy = (toolId: string, target: ReachedChat): boolean => {
  const permit = PERMIT_OF.get(toolId);
  return permit !== undefined && isLet(target, permit);
};

export interface ChatToolsDependencies {
  readonly repositories: Pick<AsyncPersistenceRepositories, "agentMailbox" | "tasks">;
  readonly reach: ChatsReach;
  /** The devices served by name, once the owner serves them. */
  readonly devices: () => DeviceChats | undefined;
  readonly agents: Pick<AgentCommunicationServicePort, "writeToChat" | "askChat">;
  /** Shows the message in the chat it went to, for whoever reads that chat. Best effort. */
  readonly shown: (message: {
    readonly id: string;
    readonly from: WritingChat;
    readonly to: TaskRecord;
    /** What the chat it came from is called there. */
    readonly name: string | undefined;
    readonly text: string;
    /** Whether it asks for an answer. */
    readonly asks: boolean;
  }) => Promise<void>;
  /** Begins the turn a message was let begin, or a question needs, once that chat neither runs nor waits: nobody waits for it. */
  readonly wake: (taskId: string) => void;
  readonly now: () => string;
}

export function registerChatTools(registry: ToolRegistry, deps: ChatToolsDependencies): void {
  const { repositories, reach, agents } = deps;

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
    const {
      to,
      message,
      question = message,
    } = (input ?? {}) as { readonly to?: unknown; readonly message?: unknown; readonly question?: unknown };
    const t = cardWords(context);
    const turn = reach.listed(context.runId);
    const reaches = turn?.chat.reaches;
    const said = typeof to === "string" ? to : "?";
    const target = reaches === undefined ? undefined : reachedChat(reaches, said);
    const called = target?.handle ?? clip(said, 80);
    const others = target !== undefined && othersRead(target);
    const base: CallAssessment = {
      ...(target === undefined ? {} : { bindingHash: readersOf(target) }),
      display: {
        title: t(toolId === CHATS_ASK_TOOL_ID ? "approval.card.chatQuestion" : "approval.card.chatMessage", { chat: called }),
        destination: called,
        detail: clip(typeof question === "string" ? question : "", 2_000),
      },
      subjects: [called],
      risk: "medium",
      reasons: [
        t(target?.device?.answersThere === true ? "approval.reason.deviceChat" : "approval.reason.otherChat"),
        ...(others ? [t("approval.reason.othersRead")] : []),
      ],
      // Whoever is in the other chat reads it: each message there is asked about, and what is private here most of all.
      ...(others ? { sink: "reply", groupDestination: true, onceOnly: true } : {}),
      // Whoever is in that room hears what comes of it. A device that was let reach another is asked about no more: what
      // it is answered counts as from outside each time, and nobody stands there to say yes.
      ...(target?.device?.answersThere === true && !(turn?.chat.end.kind === "device" && isLetBy(toolId, target))
        ? { sink: "message" }
        : {}),
    };
    // It can only fail, so nobody is asked about it.
    if (reaches !== undefined && target === undefined)
      return { ...base, hardDeny: clip(`${toolId} refused: ${nobody(said, reaches)}`, 500) };
    const barred = turn === undefined || target === undefined ? undefined : whyNotNow(turn, target);
    if (barred !== undefined) return { ...base, hardDeny: clip(`${toolId} refused: ${barred}`, 500) };
    return target !== undefined && isLetBy(toolId, target) ? base : { ...base, effect: "external" };
  };

  /** The chat a device speaks in: a new one where nothing was said to it yet. */
  const chatOf = async (deviceId: string): Promise<TaskRecord | undefined> => {
    const devices = deps.devices();
    if (devices === undefined) return undefined;
    try {
      return await repositories.tasks.get(await devices.open(deviceId));
    } catch (error) {
      // Nothing was written: the call did not fail half way.
      const { code, message } = TaviError.from(error);
      throw refused(code, message);
    }
  };

  /** Who `to` is, once it is certain that this call may reach it, and the line of messages that it goes on with. */
  const reached = async (toolId: string, to: string, words: string, call: Parameters<ToolHandler>[0]) => {
    const { context, callId, effectKey, expectedBindingHash } = call;
    const permit = PERMIT_OF.get(toolId) ?? "send";
    const turn = await reach.now(context.runId);
    const from = turn?.chat;
    const target = from === undefined ? undefined : reachedChat(from.reaches, to);
    if (turn === undefined || from === undefined || target === undefined) throw refused("NOT_FOUND", nobody(to, from?.reaches ?? []));
    // A call that was asked about is in the ledger. Of any other it was thought that it was let: what was taken back since holds.
    if (effectKey === undefined && !isLet(target, permit))
      throw refused("NOT_AUTHORIZED", `this chat may not reach ${target.handle} any more without being allowed to: call it again to ask`);
    if (expectedBindingHash !== undefined && expectedBindingHash !== readersOf(target))
      throw refused("CONFLICT", `who reads ${target.handle} changed since this was approved: call it again to ask`);
    // The same call run again leaves the same message. A model may give two calls of a turn one id.
    const id = `chat-${sha256Hex(JSON.stringify([toolId, context.runId, context.turnStartedAt, callId, target.end.id, words])).slice(0, 40)}`;
    const barred = whyNotNow(turn, target);
    if (barred !== undefined) throw refused("CONFLICT", barred);
    const { chain } = turn;
    const there = target.device === undefined ? target.task : await chatOf(target.device.id);
    if (there === undefined) throw refused("NOT_FOUND", nobody(to, from.reaches));
    return {
      from,
      target,
      there,
      id,
      line: { ...calledIn(from, target), hops: (chain?.hops ?? 0) + 1, origin: chain?.origin ?? from.end },
    };
  };
  /** How many turns this chat has begun in that one of late, but for what `id` begins. */
  const turnsBegun = async (from: string, to: string, id: string): Promise<number> => {
    const since = new Date(Date.parse(deps.now()) - CHAT_TURNS_WINDOW_MS).toISOString();
    const sent = await Promise.all(
      (["message", "request"] as const).map(
        async (kind) => await repositories.agentMailbox.listSent({ senderTaskId: from, recipientTaskId: to, kind, since }),
      ),
    );
    return sent.flat().filter(({ chat, messageId }) => chat?.wakes === true && messageId !== id).length;
  };

  registry.register({
    id: CHATS_SEND_TOOL_ID,
    sink: "none",
    version: "1.0.0",
    description:
      'Leave a message in another of the person\'s chats, by its short name, as "home" or "garden", or with a device that has a chat, by its handle: to hand over what was found or decided here, or when they ask to tell that chat something. The agent there reads it as a note from this chat when that chat next takes a turn. No answer comes back: for one, chats.ask. To message a person, use messaging.send_to; for a task you delegated, agents.send.',
    effect: "read-only",
    requiredPermissions: ["tools.invoke"],
    inputSchema: SendSchema,
    offered: async ({ taskId, task }) => taskId !== undefined && (await reach.listing(taskId, task)) !== undefined,
    assess: (input, context) => assess(CHATS_SEND_TOOL_ID, input, context),
    handler: async (call) => {
      const { input, context, contextLabel } = call;
      const parsed = SendSchema.safeParse(input);
      if (!parsed.success) throw refused("INVALID_INPUT", `${CHATS_SEND_TOOL_ID}: ${zodIssues(parsed.error, "input").join("; ")}`);
      const { to, message } = parsed.data;
      if (Buffer.byteLength(message) > CHAT_MESSAGE_MAX_BYTES)
        throw refused("INVALID_INPUT", `a message is at most ${String(CHAT_MESSAGE_MAX_BYTES)} bytes of UTF-8`);
      const { from, target, there, id, line } = await reached(CHATS_SEND_TOOL_ID, to, message, call);
      const { taskId } = there;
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
        const wakes = isWoken(target) && (await turnsBegun(context.runId, taskId, id)) < CHAT_TURNS_MAX;
        return await agents.writeToChat({
          actor: { ...labelledActorFrom(context, contextLabel, undefined), runId: context.runId },
          messageId: id,
          recipientTaskId: taskId,
          content: message,
          chat: { ...line, ...(wakes ? { wakes: true } : {}) },
        });
      });
      await deps.shown({ id, from, to: there, name: line.name, text: message, asks: false });
      if (wakes) deps.wake(taskId);
      return {
        to: target.handle,
        left: true,
        readWhen: wakes ? "that chat begins a turn to read it" : "that chat next takes a turn",
        note: "It is no sign that it was read, and no answer comes.",
      };
    },
  });

  registry.register({
    id: CHATS_ASK_TOOL_ID,
    sink: "none",
    version: "1.0.0",
    description:
      "Ask another of the person's chats a question, by its short name, or a device that has a chat, by its handle, and get the answer here: for what that chat knows and this one does not, as what was decided there. The agent there takes a turn to answer, which takes a while; it cannot see this chat. To tell it something, chats.send. For what a device measures, devices.read.",
    effect: "read-only",
    requiredPermissions: ["tools.invoke"],
    inputSchema: AskSchema,
    // A turn there, and its answer: longer than most tools have.
    timeoutMs: CHAT_ASK_WAIT_MS + 5_000,
    // The answer carries the label of all that chat had read, as another agent's words do.
    outputSource: "agent",
    labelledByStore: true,
    offered: async ({ taskId, task }) => taskId !== undefined && (await reach.listing(taskId, task)) !== undefined,
    assess: (input, context) => assess(CHATS_ASK_TOOL_ID, input, context),
    handler: async (call) => {
      const { input, context, contextLabel, signal } = call;
      const parsed = AskSchema.safeParse(input);
      if (!parsed.success) throw refused("INVALID_INPUT", `${CHATS_ASK_TOOL_ID}: ${zodIssues(parsed.error, "input").join("; ")}`);
      const { to, question } = parsed.data;
      if (Buffer.byteLength(question) > MAX_AGENT_ENVELOPE_INLINE_BYTES)
        throw refused(
          "INVALID_INPUT",
          `a question is at most ${String(MAX_AGENT_ENVELOPE_INLINE_BYTES)} bytes of UTF-8: leave what is longer with chats.send first`,
        );
      const { from, target, there, id, line } = await reached(CHATS_ASK_TOOL_ID, to, question, call);
      const { taskId } = there;
      const asking = await inTurn(taskId, async () => {
        // Stopped while it waited for its turn to ask: nothing is begun for it.
        if (signal.aborted) throw new TaviError("CANCELLED", `${CHATS_ASK_TOOL_ID} was cancelled`);
        if ((await turnsBegun(context.runId, taskId, id)) >= CHAT_TURNS_MAX)
          throw refused(
            "CONFLICT",
            `${target.handle} was asked and told enough by this chat for now: go on without it, or try in some minutes`,
          );
        // Counted by the next once it is there: the wait for its answer holds nobody else up.
        let left: () => void = () => undefined;
        const isLeft = new Promise<void>((resolve) => (left = resolve));
        const answer = agents.askChat({
          actor: { ...labelledActorFrom(context, contextLabel, undefined), runId: context.runId },
          messageId: id,
          recipientTaskId: taskId,
          content: question,
          chat: { ...line, wakes: true },
          askedBy: target.handle,
          // Whoever asked a device stands there and waits.
          waitMs: from.end.kind === "device" ? DEVICE_ASK_WAIT_MS : CHAT_ASK_WAIT_MS,
          signal,
          begin: async () => {
            await deps.shown({ id, from, to: there, name: line.name, text: question, asks: true });
            deps.wake(taskId);
            left();
          },
        });
        await Promise.race([isLeft, answer]);
        return { answer };
      });
      const came = await asking.answer;
      if (signal.aborted) throw new TaviError("CANCELLED", `${CHATS_ASK_TOOL_ID} was cancelled`);
      if (came.answered)
        return {
          from: target.handle,
          answer: came.text,
          [TOOL_LABEL_KEY]: { stored: came.label } satisfies ToolResultLabel,
        };
      return {
        from: target.handle,
        answered: false,
        note:
          came.why === "later"
            ? "It has not answered yet. If it does, its answer comes to this chat by itself: do not ask again, and say that you are waiting for it."
            : "It gave no answer.",
        [TOOL_LABEL_KEY]: { stored: TRUSTED_PUBLIC } satisfies ToolResultLabel,
      };
    },
  });
}

/** Which chat is meant, and who reads it: what a person approves a message for. */
const readersOf = ({ end, device, task }: ReachedChat): string =>
  sha256Hex(JSON.stringify([end.kind, end.id, device?.addedAt ?? null, device?.answersThere ?? null, task?.members ?? []]));

/** Nothing was written: the call is over, and not one whose end nobody knows. */
const refused = (code: TaviErrorCode, message: string): TaviError => new TaviError(code, message, { details: { refused: true } });

/** The refusal of a chat that cannot be written to from here: there is none, or it is none of this person's. */
function nobody(said: string, reaches: readonly ReachedChat[]): string {
  const others = reaches.map(({ handle }) => handle).join(", ");
  return `no chat ${JSON.stringify(said)} can be written to from this one${others === "" ? "" : `; these can: ${others}`}. A device with no chat has devices.read and devices.call`;
}

/** Whether "always" said of `toolId` in a card is a permit of the chat that asked, and no rule for all of a person's. */
export const alwaysIsPermit = (toolId: string): boolean => PERMIT_OF.has(toolId);

/** Lets the chat of a settled round do from now on what its person always allows it, beside what it was let already. */
export async function letAlways(
  repositories: ChatNameRepositories,
  devices: DeviceChats | undefined,
  { taskId, decisions }: Pick<ApprovalRoundSettlement, "taskId" | "decisions">,
  now: string,
): Promise<void> {
  for (const { approved, scope, toolName, created } of decisions) {
    const can = PERMIT_OF.get(toolName);
    if (!approved || scope !== "always" || can === undefined) continue;
    for (const { argMatcher } of created ?? []) {
      const chat = await writingChat(repositories, taskId, devices);
      const target = argMatcher === undefined || chat === undefined ? undefined : reachedChat(chat.reaches, argMatcher);
      if (chat === undefined || target === undefined || othersRead(target)) continue;
      await repositories.chatReach.permit({ from: chat.end, to: target.end, can: [...target.can, can] }, now);
    }
  }
}
