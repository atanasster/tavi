import { z } from "zod";
import { IdSchema, TimestampSchema } from "./ids.js";

/** Who a chat is shared with, in place of one person: everyone who has an account at home. */
export const EVERYONE_AT_HOME = "*";

/** One person a chat is shared with, or everyone at home. The chat's own person is never one of them. */
export const ChatMemberSchema = z.strictObject({
  taskId: IdSchema,
  /** A principal, or `EVERYONE_AT_HOME`. */
  principalId: IdSchema,
  addedBy: IdSchema,
  addedAt: TimestampSchema,
});
export type ChatMember = z.infer<typeof ChatMemberSchema>;

/** Whether `principalId` was added to a chat, by themselves or with everyone at home. */
export const isChatMember = (task: { readonly members?: readonly string[] }, principalId: string): boolean =>
  task.members?.some((member) => member === principalId || member === EVERYONE_AT_HOME) === true;

/** Whether a task is `principalId`'s own: theirs, or a worker somebody else set to work in their chat. */
export const isOwnTask = (task: { readonly principalId: string; readonly chatPrincipalId?: string }, principalId: string): boolean =>
  task.principalId === principalId || task.chatPrincipalId === principalId;
