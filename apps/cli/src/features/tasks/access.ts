import {
  answersATurn,
  isChatMember,
  isHousehold,
  isOwnTask,
  keyedError,
  openInSharedChat,
  type ArtifactRecord,
  type PersistencePort,
  type TaskRecord,
  turnPersonOf,
} from "@tavi/contracts";

import { refuseKeyed, type IpcRefusal } from "../../shared/ipc-decisions.js";

/** What a chat is to whoever asks: their own, one they were added to, or for an admin one of the household's. */
export type ChatAccess = "own" | "member" | "household";

/** Whoever asks, as far as chats go. */
export interface ChatViewer {
  /** Whom they act as in a workspace; undefined where they may not act. */
  readonly principalOf: (workspaceId: string) => string | undefined;
  /** Whether they reach only what is theirs. The host's terminal, and the page of a home with one person, reach every chat. */
  readonly ownOnly: boolean;
  /**
   * Whether they are an admin, who reads what was said to a device of the household's, answers what waits there and stops
   * it, as whoever's own it is would. Absent, they are not: a member is told of the
   * device, and not of its chat.
   */
  readonly admin?: boolean;
}

/** What `task` is to `viewer`; undefined when it is not there for them, which is all they are ever told. */
export function chatAccess(
  viewer: ChatViewer,
  task: Pick<TaskRecord, "workspaceId" | "principalId" | "members" | "chatPrincipalId"> | undefined,
): ChatAccess | undefined {
  if (task === undefined) return undefined;
  if (!viewer.ownOnly) return "own";
  const principalId = viewer.principalOf(task.workspaceId);
  if (principalId === undefined) return undefined;
  if (isOwnTask(task, principalId)) return "own";
  if (isChatMember(task, principalId)) return "member";
  return viewer.admin === true && isHousehold(task.chatPrincipalId ?? task.principalId) ? "household" : undefined;
}

/** Whose chats a list for `viewer` holds, for the query itself; undefined for everybody's. */
export function listedFor(viewer: ChatViewer, workspaceId: string): string | undefined {
  if (!viewer.ownOnly) return undefined;
  const principalId = viewer.principalOf(workspaceId);
  if (principalId === undefined) throw keyedError("NOT_FOUND", "error.workspace.notConfigured", { workspaceId });
  return principalId;
}

/** Whether such a list holds the household's chats too: an admin's does. */
export const withHousehold = ({ ownOnly, admin }: ChatViewer): boolean => ownOnly && admin === true;

/** The fields a request names a chat in, on any command: a new command that uses one of them is checked with no more ado. */
const CHAT_FIELDS = ["taskId", "rootTaskId", "parentChatId", "originTaskId", "fromTaskId", "usedInTaskId"] as const;

/** The fields that may say a chat as a memory scope does, `chat:<task id>`. */
const SCOPE_FIELDS = ["scope", "scopes", "to"] as const;
const CHAT_SCOPE = "chat:";

const texts = (value: unknown): readonly string[] =>
  typeof value === "string" ? [value] : Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

const recordOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Readonly<Record<string, unknown>>) : {};

export type ChatReferenceRepositories = Pick<PersistencePort["repositories"], "tasks" | "approvals" | "artifacts" | "transcripts">;

/**
 * Why a request is not answered, when it names a chat, or something of one, that is not `viewer`'s to ask this of. One
 * that is not there for them is refused, and whether it exists for somebody else is never said: both are the same
 * answer. One they were added to is refused what only its own person may do (`openInSharedChat`), and one that is shared
 * what only whoever's turn it is may decide (`answersATurn`), in words that say so, for they can see it.
 */
export async function refusedChatReference(
  viewer: ChatViewer,
  repositories: ChatReferenceRepositories,
  command: string,
  payload: unknown,
): Promise<IpcRefusal | undefined> {
  if (!viewer.ownOnly) return undefined;
  const reached: { readonly task: TaskRecord; readonly access: ChatAccess }[] = [];
  const refusal = await refusedReference(viewer, repositories, payload, (task, access) => void reached.push({ task, access }));
  if (refusal !== undefined) return refusal;
  if (answersATurn(command, payload)) {
    const theirs = ({ task }: (typeof reached)[number]): boolean => turnPersonOf(task) === viewer.principalOf(task.workspaceId);
    return reached.every((one) => one.task.members === undefined || theirs(one))
      ? undefined
      : refuseKeyed("NOT_AUTHORIZED", "error.task.onlyWhoAsked");
  }
  return reached.some(({ access }) => access !== "own") && !openInSharedChat(command, payload)
    ? refuseKeyed("NOT_AUTHORIZED", "error.task.onlyItsPerson")
    : undefined;
}

async function refusedReference(
  viewer: ChatViewer,
  repositories: ChatReferenceRepositories,
  payload: unknown,
  reached: (task: TaskRecord, access: ChatAccess) => void,
): Promise<IpcRefusal | undefined> {
  const named = recordOf(payload);
  const missing = (id: string): IpcRefusal => refuseKeyed("NOT_FOUND", "error.task.notFound", { taskId: id });
  const reaches = async (taskId: string): Promise<boolean> => {
    const task = await repositories.tasks.get(taskId);
    const access = chatAccess(viewer, task);
    if (task === undefined || access === undefined) return false;
    reached(task, access);
    return true;
  };

  /** A file in no chat yet is whose it was sent by, as its label says. */
  const sent = ({ workspaceId, label }: ArtifactRecord): boolean => {
    const principalId = viewer.principalOf(workspaceId);
    return principalId !== undefined && label?.principals.includes(principalId) === true;
  };

  const chats = [
    ...CHAT_FIELDS.flatMap((field) => texts(named[field])),
    ...texts(recordOf(named["usedInTurn"])["taskId"]),
    ...SCOPE_FIELDS.flatMap((field) => texts(named[field])).flatMap((scope) =>
      scope.startsWith(CHAT_SCOPE) ? [scope.slice(CHAT_SCOPE.length)] : [],
    ),
  ];
  for (const taskId of new Set(chats)) if (!(await reaches(taskId))) return missing(taskId);

  for (const approvalId of texts(named["approvalId"])) {
    const approval = await repositories.approvals.get(approvalId);
    if (approval === undefined || !(await reaches(approval.taskId)))
      return refuseKeyed("NOT_FOUND", "error.approval.notFound", { approvalId });
  }
  for (const [field, words] of [
    ["noticeId", "error.memory.cardNotFound"],
    ["fromNoticeId", "error.notice.notFound"],
  ] as const)
    for (const noticeId of texts(named[field])) {
      const notice = await repositories.transcripts.getNotice(noticeId);
      if (notice === undefined || !(await reaches(notice.taskId))) return refuseKeyed("NOT_FOUND", words, { noticeId });
    }
  const decisions = Array.isArray(named["decisions"]) ? named["decisions"] : [];
  const artifacts = [
    ...texts(named["artifactId"]),
    ...texts(named["artifactIds"]),
    ...texts(named["attachments"]),
    ...decisions.flatMap((decision) => texts(recordOf(decision)["artifactId"])),
  ];
  for (const artifactId of new Set(artifacts)) {
    const artifact = await repositories.artifacts.getArtifact(artifactId);
    if (artifact === undefined || !(typeof artifact.runId === "string" ? await reaches(artifact.runId) : sent(artifact)))
      return refuseKeyed("NOT_FOUND", "error.artifact.notFound", { artifactId });
  }
  return undefined;
}
