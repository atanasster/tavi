import { EVERYONE_AT_HOME, isAttendedOrigin, type TaskListRow } from "@tavi/contracts";

import type { CanvasRun, CanvasState } from "./store/types.js";

/** What a chat others at home are in says of itself: whose it is, who else is in it, and whose turn waits for them. */

/** What the chat list knows of who is in a chat. */
export type ChatPeople = Pick<TaskListRow, "principalId" | "members" | "waitsFor">;

/** Whether anybody but its own person is in a chat. */
export const isShared = <T extends ChatPeople>(row: T | undefined): row is T & { readonly members: readonly string[] } =>
  row?.members !== undefined;

/** Whether a chat is the reader's to set up and name: every chat but one somebody else shared with them. */
export const isOwnChat = (row: ChatPeople | undefined, me: string): boolean => !isShared(row) || row.principalId === me;

/** Everybody in a chat but `me`: whose it is, then who was added, first added first. One of them may be `EVERYONE_AT_HOME`. */
export function othersIn({ principalId, members = [] }: ChatPeople, me: string): readonly string[] {
  const all = [...(principalId === undefined ? [] : [principalId]), ...members];
  return [...new Set(all)].filter((principal) => principal !== me);
}

/** Whether a chat is with everyone at home, now and later. */
export const withEveryone = ({ members }: ChatPeople): boolean => members?.includes(EVERYONE_AT_HOME) === true;

/**
 * Whether the reader may share a chat: one they began themself here. A Home is one person's alone; a run, a worker and
 * a conversation on a channel are no chat somebody opened.
 */
export const isShareable = (
  row: Pick<TaskListRow, "principalId" | "chatKind" | "origin" | "rootTaskId" | "conversationHome" | "status">,
  me: string,
): boolean =>
  row.principalId === me &&
  (row.chatKind === undefined || row.chatKind === "side") &&
  isAttendedOrigin(row.origin) &&
  row.rootTaskId === undefined &&
  row.conversationHome === undefined &&
  row.status !== "canceled";

/**
 * Whether the reader may delete a chat: every one of their own but Home, which never ends, and an agent's task, which
 * goes with the chat it works for.
 */
export const isDeletable = (row: Pick<TaskListRow, "principalId" | "members" | "chatKind" | "rootTaskId">, me: string): boolean =>
  row.chatKind !== "home" && row.chatKind !== "worker" && row.rootTaskId === undefined && isOwnChat(row, me);

/**
 * Who sent a turn's message: `me` for one sent from this page. One read back says who once the owner kept it, and is
 * the chat's own person's otherwise.
 */
export const askerOf = (run: Pick<CanvasRun, "restored" | "askedBy">, row: ChatPeople | undefined, me: string): string | undefined =>
  run.askedBy ?? (run.restored === true ? row?.principalId : me);

/** Whether a turn waits for a person: to allow a call, look a file over, answer, or lend a hand. */
const waits = ({ run }: Pick<CanvasRun, "run">): boolean =>
  run.pending.length > 0 ||
  run.review !== undefined ||
  (run.waiting?.question ?? run.waiting?.handoff ?? run.waiting?.connect) !== undefined;

/** A chat as the page's lists hold it, whichever has it. */
export const listedChat = ({ directory }: Pick<CanvasState, "directory">, taskId: string | undefined): TaskListRow | undefined =>
  taskId === undefined
    ? undefined
    : [...(directory?.rows ?? []), ...(directory?.needs ?? []), ...(directory?.open ?? [])].find((row) => row.taskId === taskId);

/**
 * Whom a turn of a shared chat waits for, when that is somebody other than `me`: they asked, so they decide. Undefined
 * for a turn that waits for nobody, or for the reader, and in a chat that is not shared.
 */
export function waitsForOther(
  run: Pick<CanvasRun, "restored" | "askedBy" | "run">,
  row: ChatPeople | undefined,
  me: string,
): string | undefined {
  if (!isShared(row) || !waits(run)) return undefined;
  // One this page did not see begin, whose message it has not read yet: the list says whose it is.
  const person = run.askedBy === undefined && run.restored === true ? (row.waitsFor ?? row.principalId) : askerOf(run, row, me);
  return person === me ? undefined : person;
}

/** How a chat of the reader's own reaches the others: whether it can be given a name, and whether it may write to them. */
export interface ChatReach {
  readonly name: boolean;
  readonly writes: boolean;
}

/** Undefined for a chat that neither reaches others nor is reached: another's, a run, a worker, a channel's, a private one. */
export const chatReachOf = (row: TaskListRow | undefined, me: string): ChatReach | undefined => {
  if (row === undefined || row.memoryMode === "private") return undefined;
  if (row.chatKind === "home") return row.principalId === me ? { name: false, writes: true } : undefined;
  return isShareable(row, me) ? { name: true, writes: !isShared(row) } : undefined;
};
