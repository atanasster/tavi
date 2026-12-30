import type { ChatKind, TaskOrigin } from "@tavi/contracts";

import { memoryStores } from "./household.js";

export const ADMIN = { workspaceId: "default", principalId: "operator" };
export const SAM = { workspaceId: "default", principalId: "p-sam" };
/** After the marks came to the database, whenever this runs: what is said then is news. */
const LATER = Date.now() + 60_000;
export const later = (seconds: number): string => new Date(LATER + seconds * 1000).toISOString();

/** Homes with chats in them, for what the sidebar makes of them; each closed after its test. */
export function sidebarHomes() {
  const openStore = memoryStores();
  return () => {
    const store = openStore();
    const { repositories } = store.asPort();
    const { tasks, sidebar } = repositories;
    const add = (
      id: string,
      seconds: number,
      {
        key = id,
        principalId = "operator",
        origin,
        chatKind,
        parentChatId,
        schedule,
        prompt = `Prompt ${id}`,
      }: {
        key?: string;
        principalId?: string;
        origin?: TaskOrigin;
        chatKind?: ChatKind;
        parentChatId?: string;
        /** The schedule that fired it. */
        schedule?: string;
        prompt?: string;
      } = {},
    ): void => {
      const at = later(seconds);
      tasks.admit({
        ...ADMIN,
        principalId,
        operationKey: key,
        kind: "start",
        intent: { prompt },
        checkpointNamespace: "",
        ...(schedule === undefined ? {} : { originScheduleId: schedule }),
        ...(schedule !== undefined ? { origin: "schedule" as const } : origin === undefined ? {} : { origin }),
        ...(chatKind === undefined ? {} : { chatKind }),
        ...(parentChatId === undefined ? {} : { parentChatId }),
        now: () => at,
        newTaskId: () => id,
        newThreadId: () => `thread-${id}`,
        newAdmissionId: () => `admission-${id}`,
      });
      tasks.commitAdmission({
        admissionId: `admission-${id}`,
        taskId: id,
        state: "committed",
        result: { status: "completed", finalText: "" },
      });
      store.handle.prepare("UPDATE tavi_tasks SET status = 'completed', updated_at = ? WHERE task_id = ?").run(at, id);
    };
    const listed = (filters: object = {}, reader?: string, household = false) =>
      store.listTaskSessions({ workspaceId: "default", ...filters }, { reader, household }).rows;
    const row = (id: string, reader?: string) => listed({}, reader).find(({ taskId }) => taskId === id);
    const serve = (id: string) =>
      repositories.devices.add({ id, handle: id, name: id, area: null, about: null, approves: false }, later(0));
    const converse = (taskId: string, conversation = "chat-1", conversationKind?: "direct" | "group") =>
      repositories.messagingConversations.record({
        connectionId: "telegram-default",
        externalConversationId: conversation,
        taskId,
        createdAt: later(0),
        providerId: "telegram",
        ...(conversationKind === undefined ? {} : { conversationKind }),
      });
    /** Leaves a chat waiting for its person to allow a call. */
    const ask = (taskId: string, seconds: number): void => {
      repositories.approvals.request({
        approvalId: `approval-${taskId}`,
        taskId,
        admissionId: `admission-${taskId}`,
        toolId: "files.write",
        callId: `call-${taskId}`,
        steps: 1,
        inputs: {},
        now: () => later(seconds),
      });
      store.handle.prepare("UPDATE tavi_tasks SET status = 'waiting' WHERE task_id = ?").run(taskId);
    };
    return { store, repositories, sidebar, add, ask, listed, row, serve, converse };
  };
}
