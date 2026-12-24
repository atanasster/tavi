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

/** Whether `principalId` may take a turn in a task: it is their own, or they were added to its chat. */
export const mayTakeTurn = (
  task: { readonly principalId: string; readonly chatPrincipalId?: string; readonly members?: readonly string[] },
  principalId: string,
): boolean => isOwnTask(task, principalId) || isChatMember(task, principalId);

/** Whom `by`, whose chat it is, shares it with now. */
export interface ShareChatInput {
  readonly taskId: string;
  readonly by: string;
  /** Principals, or `EVERYONE_AT_HOME`. */
  readonly with: readonly string[];
  readonly now: string;
}

/** What came of sharing a chat; anything but `shared` added nobody. */
export type ShareChatResult = "shared" | "not-theirs" | "nobody" | "busy";

/** Whom a chat is shared with, or taken back from, in one go. */
export const SharedWithSchema = z.array(IdSchema).min(1).max(100);

/** A person as anyone at home may know them: `away` for one who has no account here now, whom a chat may still name. */
export const PersonNameplateSchema = z.object({ principalId: IdSchema, name: z.string(), away: z.literal(true).optional() });
export type PersonNameplate = z.infer<typeof PersonNameplateSchema>;

/** What `tasks share`, `unshare`, `leave` and `members` answer. */
export const ChatPeopleAnswerSchema = z.object({
  people: z.array(PersonNameplateSchema),
  /** The chat asked about, while it is there for whoever asks: whose it is, and who else is in it, first added first. */
  chat: z.object({ taskId: IdSchema, principalId: IdSchema, members: z.array(IdSchema) }).optional(),
});
export type ChatPeopleAnswer = z.infer<typeof ChatPeopleAnswerSchema>;
