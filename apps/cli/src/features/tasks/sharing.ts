import {
  isAttendedOrigin,
  type ChatPeopleAnswer,
  type PeopleRepositoryPort,
  type Person,
  type PersistencePort,
  type TaskRecord,
  type TasksPayload,
} from "@tavi/contracts";

import { refuseKeyed, type IpcAnswer } from "../../shared/ipc-decisions.js";
import { chatAccess, type ChatViewer } from "./access.js";

/** Sharing a chat with the others at home, taking it back, and leaving one. */

type SharingPayload = Extract<TasksPayload, { readonly action: "share" | "unshare" | "leave" | "members" }>;

export interface SharingDependencies {
  readonly viewer: ChatViewer;
  readonly tasks: Pick<PersistencePort["repositories"]["tasks"], "get" | "share" | "removeMember" | "listMembers" | "listAdmissions">;
  readonly people: Pick<PeopleRepositoryPort, "list">;
  /** Whether anybody but the main admin can sign in. */
  readonly hubOn: () => boolean;
  readonly now: () => string;
  /** Others at home are in a chat nobody else was in before. */
  readonly onShared: (taskId: string) => Promise<void>;
  /** Somebody may be out of a chat they follow live, or have a turn in: they are shown no more of it, and it stops. */
  readonly onTakenOut: () => Promise<void>;
}

/**
 * Whether it is a chat somebody opened here, which can be shared or named. A Home is one person's alone; a run, a
 * worker, a conversation on a channel and Tavi's own background work are none.
 */
export const isOpenedChat = ({ chatKind, origin }: Pick<TaskRecord, "chatKind" | "origin">): boolean =>
  (chatKind === undefined || chatKind === "side") && isAttendedOrigin(origin);

export async function sharingCommand(
  deps: SharingDependencies,
  payload: SharingPayload,
  workspaceId: string,
): Promise<IpcAnswer<ChatPeopleAnswer>> {
  const { tasks, viewer } = deps;
  const asking = viewer.principalOf(workspaceId);
  if (asking === undefined) return refuseKeyed("NOT_FOUND", "error.workspace.notConfigured", { workspaceId });
  const known = await deps.people.list(workspaceId, { removed: true });
  const hasAccount = (person: Person): boolean => person.state === "active" || person.primary;
  const answer = async (taskId?: string): Promise<IpcAnswer<ChatPeopleAnswer>> => {
    const found = taskId === undefined ? undefined : await tasks.get(taskId);
    const task = found === undefined || chatAccess(viewer, found) === undefined ? undefined : found;
    // Somebody with no account here now is named only to those who are in a chat that names them.
    const named = new Set(
      task === undefined || known.every(hasAccount)
        ? []
        : [task.principalId, ...(task.members ?? []), ...(await tasks.listAdmissions(task.taskId)).map((admission) => admission.askedBy)],
    );
    return {
      ok: true,
      result: {
        people: known.flatMap((person) => {
          const { principalId, name } = person;
          if (hasAccount(person)) return [{ principalId, name }];
          return named.has(principalId) ? [{ principalId, name, away: true as const }] : [];
        }),
        ...(task === undefined ? {} : { chat: { taskId: task.taskId, principalId: task.principalId, members: [...(task.members ?? [])] } }),
      },
    };
  };
  if (payload.action === "members" && payload.taskId === undefined) return await answer();

  const taskId = payload.taskId ?? "";
  const task = await tasks.get(taskId);
  if (task === undefined || task.workspaceId !== workspaceId) return refuseKeyed("NOT_FOUND", "error.task.notFound", { taskId });
  switch (payload.action) {
    case "members":
      return await answer(taskId);
    case "leave": {
      if (!(await tasks.removeMember(taskId, asking)))
        return task.principalId === asking
          ? refuseKeyed("CONFLICT", "error.share.ownChat")
          : refuseKeyed("CONFLICT", "error.share.withEveryone");
      await deps.onTakenOut();
      return await answer(taskId);
    }
    case "unshare": {
      if (task.principalId !== asking) return refuseKeyed("NOT_AUTHORIZED", "error.task.onlyItsPerson");
      const from = payload.from ?? (await tasks.listMembers(taskId)).map((member) => member.principalId);
      for (const principalId of from) await tasks.removeMember(taskId, principalId);
      await deps.onTakenOut();
      return await answer(taskId);
    }
    case "share": {
      // The host's terminal reaches every chat, and still shares none for somebody else.
      if (task.principalId !== asking) return refuseKeyed("NOT_AUTHORIZED", "error.task.onlyItsPerson");
      if (task.chatKind === "home") return refuseKeyed("CONFLICT", "error.share.home");
      if (!isOpenedChat(task) || task.status === "cancelled") return refuseKeyed("CONFLICT", "error.share.notAChat");
      if (!deps.hubOn() || !known.some((person) => hasAccount(person) && person.principalId !== asking))
        return refuseKeyed("NOT_FOUND", "error.share.nobody");
      switch (await tasks.share({ taskId, by: asking, with: payload.with, now: deps.now() })) {
        case "busy":
          return refuseKeyed("CONFLICT", "error.share.busy");
        case "nobody":
          return refuseKeyed("NOT_FOUND", "error.share.nobody");
        case "not-theirs":
          return refuseKeyed("CONFLICT", "error.share.notAChat");
        case "shared":
          if (task.members === undefined) await deps.onShared(taskId);
          return await answer(taskId);
      }
    }
  }
}
