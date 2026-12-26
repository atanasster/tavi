import {
  CHAT_UNREAD_MAX,
  DEFAULT_WORKSPACE_ID,
  TaviError,
  type AgentCommunicationServicePort,
  type AsyncPersistenceRepositories,
  type ChatEnd,
  type TaskRecord,
} from "@tavi/contracts";

import type { ChatToolsDependencies } from "./tools.js";

/** What the chat of a device leaves in another with no turn of its own, because its household set it to. */
export type LeaveInChat = (left: {
  /** The same for the same thing told twice: it leaves one message. */
  readonly id: string;
  /** The device whose chat it is, and what it is called. */
  readonly device: { readonly id: string; readonly handle: string };
  readonly from: TaskRecord;
  readonly to: TaskRecord;
  readonly words: string;
  /** Whether a turn is begun there to read it. */
  readonly wakes: boolean;
}) => Promise<void>;

export const leavesInChat =
  ({
    mailbox,
    agents,
    shown,
    wake,
  }: Pick<ChatToolsDependencies, "shown" | "wake"> & {
    readonly mailbox: Pick<AsyncPersistenceRepositories["agentMailbox"], "listPending">;
    readonly agents: Pick<AgentCommunicationServicePort, "writeToChat">;
  }): LeaveInChat =>
  async ({ id, device: { id: deviceId, handle }, from, to, words, wakes }) => {
    const unread = (await mailbox.listPending(to.taskId, 1_000)).filter(({ senderTaskId }) => senderTaskId === from.taskId);
    // A button pressed all day tells a chat that nobody opens no more than this.
    if (unread.length >= CHAT_UNREAD_MAX)
      throw new TaviError("CONFLICT", `the last ${String(unread.length)} messages of ${handle} were not read there yet`);
    const origin: ChatEnd = { kind: "device", id: deviceId };
    await agents.writeToChat({
      actor: { workspaceId: DEFAULT_WORKSPACE_ID, principalId: from.principalId, runId: from.taskId, caller: "agent" },
      messageId: id,
      recipientTaskId: to.taskId,
      content: words,
      chat: { name: handle, handle, hops: 1, origin, ...(wakes ? { wakes: true } : {}) },
    });
    await shown({ id, from: { task: from, end: origin, handle, reaches: [] }, to, name: handle, text: words, asks: false });
    if (wakes) wake(to.taskId);
  };
