import { z } from "zod";

import { DEVICE_HANDLE_MAX, DeviceHandleSchema } from "./device-registry.js";
import { IdSchema, TimestampSchema } from "./ids.js";
import { NamedDeviceIdSchema } from "./named-device.js";
import type { AsyncRepository } from "./persistence-types.js";

/**
 * How one chat reaches another: by the short name its person gave it, and as far as they let it. A chat with no name is
 * reached by none, and one that was not let is answered as one that is not there.
 */

export const CHAT_HANDLE_MAX = DEVICE_HANDLE_MAX;
/** A chat is called as a device is, and no chat by a device's handle: one word names one thing. */
export const ChatHandleSchema = DeviceHandleSchema;
/** What each person's Home is called, and nothing else. */
export const HOME_HANDLE = "home";
/** The most chats one person names. */
export const NAMED_CHATS_MAX = 16;
/** The most one message between chats holds, in bytes of UTF-8: what does not go in its envelope is kept as a file. */
export const CHAT_MESSAGE_MAX_BYTES = 64 * 1024;
/** How long a chat waits for another's answer; one that comes later comes as a message, and nothing comes when there is none. */
export const CHAT_ASK_WAIT_MS = 60_000;
/** The same for a question of a device's own chat: somebody stands there and waits. */
export const DEVICE_ASK_WAIT_MS = 20_000;
/** How long a question waits for its turn to begin: after that it is not asked any more. */
export const CHAT_ASK_OPEN_MS = 10 * 60_000;
/** How much of another chat's answer is read at once, in bytes of UTF-8. */
export const CHAT_ANSWER_MAX_BYTES = 16 * 1024;
/** How many chats a message, and what each writes because of it, may go through. */
export const CHAT_HOPS_MAX = 3;
/** How many messages and questions of one chat's begin a turn in another within `CHAT_TURNS_WINDOW_MS`. */
export const CHAT_TURNS_MAX = 6;
export const CHAT_TURNS_WINDOW_MS = 10 * 60_000;
/** The most messages of one chat's that wait to be read by another. */
export const CHAT_UNREAD_MAX = 20;

/** The short name a chat's own person gave it. */
export const ChatNameSchema = z.strictObject({
  taskId: IdSchema,
  /** Whose chat it is. */
  principalId: IdSchema,
  handle: ChatHandleSchema,
  namedAt: TimestampSchema,
});
export type ChatName = Readonly<z.infer<typeof ChatNameSchema>>;

/**
 * What one chat may do with another, each for itself:
 * - `send`: leave a message there, which is read when that chat next takes a turn.
 * - `wake`: have a message it leaves begin a turn at once. It comes with `send`.
 * - `ask`: put a question there, which takes a turn of its own and is answered.
 */
export const CHAT_PERMITS = ["send", "wake", "ask"] as const;
export type ChatPermitName = (typeof CHAT_PERMITS)[number];

/** Who writes, or is written to: a chat, or a device, which speaks in a chat of its own. */
export const ChatEndSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("chat"), id: IdSchema }),
  z.strictObject({ kind: z.literal("device"), id: NamedDeviceIdSchema }),
]);
export type ChatEnd = Readonly<z.infer<typeof ChatEndSchema>>;

export const sameChatEnd = (one: ChatEnd, other: ChatEnd): boolean => one.kind === other.kind && one.id === other.id;

/** Where a line of messages between chats began, and how many it took to come here. */
export const ChatChainSchema = z.strictObject({ hops: z.int().min(1).max(CHAT_HOPS_MAX), origin: ChatEndSchema });
export type ChatChain = Readonly<z.infer<typeof ChatChainSchema>>;
/** The line a turn is part of: the longest of the messages it was begun to read, and where each of them began. */
export interface ReadChain extends ChatChain {
  readonly origins: readonly ChatEnd[];
}

export const CHAT_SENDER_NAME_MAX = 80;
/** Which chat wrote a message, as the server knows it: nothing of it is the model's to say. */
export const ChatSenderSchema = ChatChainSchema.extend({
  /** Its short name, else its title. Absent where it has neither, and where others who are not in it read the message. */
  name: z.string().min(1).max(CHAT_SENDER_NAME_MAX).optional(),
  /** Set where it has a short name, which it can be written to by. */
  handle: ChatHandleSchema.optional(),
  /** Whether the message was let begin a turn. */
  wakes: z.literal(true).optional(),
});
export type ChatSender = Readonly<z.infer<typeof ChatSenderSchema>>;

const CanSchema = z.array(z.enum(CHAT_PERMITS)).max(CHAT_PERMITS.length);

/** What `from` may do with `to`, one way only; one with no `can` may do nothing. */
export const ChatPermitSchema = z.strictObject({ from: ChatEndSchema, to: ChatEndSchema, can: CanSchema });
export type ChatPermit = Readonly<z.infer<typeof ChatPermitSchema>>;

/** `can` in its order, each once, and `send` with `wake`. */
export const chatPermitsWhole = (can: readonly ChatPermitName[]): readonly ChatPermitName[] =>
  CHAT_PERMITS.filter((one) => can.includes(one) || (one === "send" && can.includes("wake")));

interface ChatReachRepositoryPortDefinition {
  /** All the names, or those one person gave, in the order of the handles. A chat's goes with it. */
  names(principalId?: string): readonly ChatName[];
  /** Names a chat, or takes its name back (`null`). Refuses `home`, a device's handle, one its person has given, and one too many. */
  name(chat: { readonly taskId: string; readonly handle: string | null }, now: string): void;
  /** All of them, or those of one end. Those of a chat or a device go with it. */
  permits(from?: ChatEnd): readonly ChatPermit[];
  /** What `from` may do with `to` from now on, in place of what it might. Refuses an end that is not there, and a chat with itself. */
  permit(permit: ChatPermit, now: string): ChatPermit;
}
export type ChatReachRepositoryPort = AsyncRepository<ChatReachRepositoryPortDefinition>;

/** A chat as a person says it: by its name, or its task's id. */
const SaidChatSchema = z.string().trim().min(1).max(128);

/** The `chats` command: the names of a person's own chats, and which may write to which. */
export const ChatsPayloadSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list"), workspaceId: IdSchema.optional() }),
  z.strictObject({
    action: z.literal("name"),
    workspaceId: IdSchema.optional(),
    chat: SaidChatSchema,
    /** `null` takes the name back, and with it nobody reaches the chat. */
    handle: ChatHandleSchema.nullable(),
  }),
  z.strictObject({
    action: z.literal("permit"),
    workspaceId: IdSchema.optional(),
    from: SaidChatSchema,
    to: SaidChatSchema,
    can: CanSchema,
  }),
]);
export type ChatsPayload = z.infer<typeof ChatsPayloadSchema>;

/** A chat that can be reached, as its person, or somebody who is in it too, is shown it. */
export const ReachableChatSchema = z.strictObject({
  taskId: IdSchema,
  handle: ChatHandleSchema,
  title: z.string().optional(),
  /** Whose it is, by name, where it is another's that was shared with who asks. */
  of: z.string().optional(),
});
export type ReachableChat = Readonly<z.infer<typeof ReachableChatSchema>>;

/** One permit with what each end is called. */
export const ShownChatPermitSchema = z.strictObject({
  from: ChatEndSchema,
  fromName: z.string(),
  to: ChatEndSchema,
  toName: z.string(),
  can: CanSchema,
  /** Whether it holds now: a chat others came to writes to none, and one with no name is reached by none. */
  inForce: z.boolean(),
});
export type ShownChatPermit = Readonly<z.infer<typeof ShownChatPermitSchema>>;

/** A device served by name, which has a chat of its own: it may write to others, and be written to. */
export const ReachableDeviceSchema = z.strictObject({
  id: NamedDeviceIdSchema,
  handle: DeviceHandleSchema,
  name: z.string(),
  /** It is everybody's at home, not one person's: it writes only to others that are, and to no one's chats. */
  household: z.literal(true).optional(),
});
export type ReachableDevice = Readonly<z.infer<typeof ReachableDeviceSchema>>;

/** What every action of `chats` answers: who can be reached now, and what was let. */
export const ChatsAnswerSchema = z.strictObject({
  chats: z.array(ReachableChatSchema),
  /** The household's and the reader's own, for an admin, whose chats may use them. */
  devices: z.array(ReachableDeviceSchema),
  permits: z.array(ShownChatPermitSchema),
});
export type ChatsAnswer = Readonly<z.infer<typeof ChatsAnswerSchema>>;
