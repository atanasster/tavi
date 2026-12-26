import {
  ChatNameSchema,
  ChatPermitSchema,
  chatPermitsWhole,
  HOME_HANDLE,
  keyedError,
  NAMED_CHATS_MAX,
  sameChatEnd,
  TaviError,
  type ChatEnd,
  type ChatName,
  type ChatPermit,
  type ChatPermitName,
} from "@tavi/contracts";

import type { ChatReachRepositoryPort } from "../internal-contracts.js";
import type { Database } from "../sqlite-loader.js";

interface NameRow {
  readonly task_id: string;
  readonly principal_id: string;
  readonly handle: string;
  readonly named_at: string;
}

interface PermitRow {
  readonly from_kind: ChatEnd["kind"];
  readonly from_id: string;
  readonly to_kind: ChatEnd["kind"];
  readonly to_id: string;
  readonly can: ChatPermitName;
}

/** What chats are called by each other, and which may write to which. */
export class SqliteChatReachRepository implements ChatReachRepositoryPort {
  readonly #db: () => Database;
  readonly #transaction: <T>(work: () => T) => T;

  constructor(db: () => Database, transaction: <T>(work: () => T) => T) {
    this.#db = db;
    this.#transaction = transaction;
  }

  names(principalId?: string): readonly ChatName[] {
    const rows = this.#db()
      .prepare("SELECT * FROM tavi_chat_names WHERE principal_id = coalesce(?, principal_id) ORDER BY handle, task_id")
      .all(principalId ?? null) as NameRow[];
    return rows.map((row) =>
      ChatNameSchema.parse({ taskId: row.task_id, principalId: row.principal_id, handle: row.handle, namedAt: row.named_at }),
    );
  }

  name({ taskId, handle }: { readonly taskId: string; readonly handle: string | null }, now: string): void {
    this.#transaction(() => {
      const task = this.#db().prepare("SELECT principal_id FROM tavi_tasks WHERE task_id = ?").get(taskId) as
        | { readonly principal_id: string }
        | undefined;
      if (task === undefined) throw keyedError("NOT_FOUND", "error.task.notFound", { taskId });
      this.#db().prepare("DELETE FROM tavi_chat_names WHERE task_id = ?").run(taskId);
      if (handle === null) return;
      if (handle === HOME_HANDLE) throw keyedError("CONFLICT", "error.chats.home");
      const given = this.names(task.principal_id);
      if (given.some((one) => one.handle === handle)) throw keyedError("CONFLICT", "error.chats.taken", { handle });
      if (this.#db().prepare("SELECT 1 FROM tavi_devices WHERE handle = ?").get(handle) !== undefined)
        throw keyedError("CONFLICT", "error.chats.device", { handle });
      if (given.length >= NAMED_CHATS_MAX) throw keyedError("CONFLICT", "error.chats.tooMany", { most: NAMED_CHATS_MAX });
      this.#db()
        .prepare("INSERT INTO tavi_chat_names (task_id, principal_id, handle, named_at) VALUES (?, ?, ?, ?)")
        .run(taskId, task.principal_id, ChatNameSchema.shape.handle.parse(handle), now);
    });
  }

  permits(from?: ChatEnd): readonly ChatPermit[] {
    const rows = this.#db().prepare("SELECT * FROM tavi_chat_permits ORDER BY from_kind, from_id, to_kind, to_id").all() as PermitRow[];
    const permits: { from: ChatEnd; to: ChatEnd; can: ChatPermitName[] }[] = [];
    for (const row of rows) {
      const [one, other] = [
        { kind: row.from_kind, id: row.from_id },
        { kind: row.to_kind, id: row.to_id },
      ];
      if (from !== undefined && !sameChatEnd(from, one)) continue;
      const last = permits.at(-1);
      if (last !== undefined && sameChatEnd(last.from, one) && sameChatEnd(last.to, other)) last.can.push(row.can);
      else permits.push({ from: one, to: other, can: [row.can] });
    }
    return permits.map((permit) => ChatPermitSchema.parse({ ...permit, can: chatPermitsWhole(permit.can) }));
  }

  permit(permit: ChatPermit, now: string): ChatPermit {
    const { from, to, can } = ChatPermitSchema.parse(permit);
    if (sameChatEnd(from, to)) throw keyedError("INVALID_INPUT", "error.chats.itself");
    return this.#transaction(() => {
      for (const { kind, id } of [from, to]) {
        const known =
          kind === "chat"
            ? this.#db().prepare("SELECT 1 FROM tavi_tasks WHERE task_id = ?")
            : this.#db().prepare("SELECT 1 FROM tavi_devices WHERE id = ?");
        if (known.get(id) === undefined) throw new TaviError("NOT_FOUND", `there is no ${kind} ${id}`);
      }
      const ends = [from.kind, from.id, to.kind, to.id];
      this.#db()
        .prepare("DELETE FROM tavi_chat_permits WHERE from_kind = ? AND from_id = ? AND to_kind = ? AND to_id = ?")
        .run(...ends);
      const insert = this.#db().prepare(
        "INSERT INTO tavi_chat_permits (from_kind, from_id, to_kind, to_id, can, given_at) VALUES (?, ?, ?, ?, ?, ?)",
      );
      const whole = chatPermitsWhole(can);
      for (const one of whole) insert.run(...ends, one, now);
      return { from, to, can: [...whole] };
    });
  }
}
