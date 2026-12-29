import { TOPIC_CONVERSATION_SEPARATOR } from "@tavi/contracts";

import type { Database } from "../sqlite-loader.js";
import { stmt } from "../statement-cache.js";

/** One epoch of a channel's conversation, as its chat held it: whose messages, and between when. */
interface ConversationSpan {
  readonly connection: string;
  readonly from: string;
  readonly until: string;
  readonly group: string;
  readonly thread: string | null;
}

/** The conversations chat `taskId` was held in, each for its own epoch, up to `before`. */
export function conversationSpans(db: Database, taskId: string, before: string): readonly ConversationSpan[] {
  const conversations = stmt(
    db,
    `SELECT m.connection_id, m.external_conversation_id, m.reset_at,
          (SELECT max(p.reset_at) FROM tavi_messaging_conversation_tasks p WHERE p.connection_id = m.connection_id
            AND p.external_conversation_id = m.external_conversation_id AND p.epoch < m.epoch) AS previous_reset_at
        FROM tavi_messaging_conversation_tasks m WHERE m.task_id = ?`,
  ).all(taskId) as {
    readonly connection_id: string;
    readonly external_conversation_id: string;
    readonly reset_at: string | null;
    readonly previous_reset_at: string | null;
  }[];
  return conversations.map((conversation) => {
    const at = conversation.external_conversation_id.indexOf(TOPIC_CONVERSATION_SEPARATOR);
    return {
      connection: conversation.connection_id,
      from: conversation.previous_reset_at ?? "",
      until: conversation.reset_at !== null && conversation.reset_at < before ? conversation.reset_at : before,
      group: at < 0 ? conversation.external_conversation_id : conversation.external_conversation_id.slice(0, at),
      thread: at < 0 ? null : conversation.external_conversation_id.slice(at + TOPIC_CONVERSATION_SEPARATOR.length),
    };
  });
}

/**
 * Takes the words out of what was sent there, and leaves the row, by which an effect is known to have been sent. What
 * is still on its way keeps them (`resolved`) but for a chat that goes for good (`any`).
 */
export function eraseSentWords(db: Database, span: ConversationSpan, state: "resolved" | "any"): void {
  stmt(
    db,
    `UPDATE tavi_messaging_outbox SET message_json = json_remove(json_set(message_json, '$.parts', json('[]')), '$.subject', '$.buttons')
        WHERE connection_id = @connection AND (@state = 'any' OR state = @state) AND created_at >= @from AND created_at < @until AND json_valid(message_json)
          AND coalesce(json_extract(message_json, '$.destination.conversationId'), json_extract(message_json, '$.destination.chatId')) = @group
          AND (CASE WHEN @thread IS NULL
                 THEN json_type(message_json, '$.destination.threadId') IS NULL OR NOT EXISTS (SELECT 1 FROM tavi_messaging_conversation_tasks t
                   WHERE t.connection_id = @connection AND t.external_conversation_id = @group || '${TOPIC_CONVERSATION_SEPARATOR}' || json_extract(message_json, '$.destination.threadId'))
                 ELSE json_extract(message_json, '$.destination.threadId') = @thread END)`,
  ).run({ ...span, state });
}
