import {
  INBOUND_MESSAGE_PREFIX,
  STEER_ID_PREFIX,
  type ConversationFold,
  type InvocationContext,
  type WorkflowMessage,
} from "@tavi/contracts";

import { PROMPT_MESSAGE_PREFIX } from "./scope/labels.js";

/**
 * A chat several people of a home are in: what its turns are told of them,
 * and what its conversation keeps as it stops being one person's.
 */

export const SHARED_CHAT_NOTE_ID = "shared-chat-note";
export const SHARED_CHAT_NOTE =
  "This chat has changed hands or been shared since the messages above. What tools returned then, and what was remembered or folded, is no longer shown here: " +
  "go by what the messages say, and look anything else up again.";

/** The newest messages kept: a fold writes at most 64, the turn's own among them. */
const MESSAGES_KEPT = 40;

/**
 * Whether the conversation holds what whoever takes this turn may not be
 * shown: its last turn was not a shared chat's, and this one is, or is another
 * person's.
 */
export function leavesPrivate(previous: InvocationContext | undefined, turn: InvocationContext): boolean {
  if (previous === undefined || previous.sharedChat === true) return false;
  return turn.sharedChat === true || previous.principalId !== turn.principalId;
}

/**
 * The conversation as the people in the chat see it: what was typed and what
 * was answered. The rest goes — tool results, the memory shown beside a
 * message, reasoning, notices, summaries, and what a side chat quoted of the
 * chat it was opened beside — for any of it may hold what is one person's.
 * `cut` leaves out what a rewind took back.
 */
export function asPeopleSeeIt(
  conversation: readonly WorkflowMessage[],
  append: readonly WorkflowMessage[],
  cut: ReadonlySet<string> = new Set(),
): ConversationFold | undefined {
  if (conversation.length === 0) return undefined;
  const typed = (message: WorkflowMessage): boolean =>
    message.role === "user" &&
    [PROMPT_MESSAGE_PREFIX, INBOUND_MESSAGE_PREFIX, STEER_ID_PREFIX].some((prefix) => message.id.startsWith(prefix));
  const kept = conversation
    .filter((message) => !cut.has(message.id) && message.text.trim() !== "" && (typed(message) || message.role === "assistant"))
    .slice(-MESSAGES_KEPT)
    // Under its own id, so it is written over where it stands.
    .map(
      ({ id, role, text, label }): WorkflowMessage => ({
        id,
        role,
        text,
        ...(label === undefined ? {} : { label }),
      }),
    );
  const keptIds = new Set(kept.map((message) => message.id));
  const removeIds = conversation.filter((message) => !keptIds.has(message.id)).map((message) => message.id);
  return {
    // Never empty, as a fold requires: the note's own id names nothing yet.
    removeIds: removeIds.length === 0 ? [SHARED_CHAT_NOTE_ID] : removeIds,
    summary: { id: SHARED_CHAT_NOTE_ID, role: "system", text: SHARED_CHAT_NOTE },
    append: [...kept, ...append],
  };
}

/** A person's message as a chat several are in is told it: whose words they are first. */
export const saidBy = (people: InvocationContext["chatPeople"], text: string): string =>
  people === undefined ? text : `${people.asker}: ${text}`;
