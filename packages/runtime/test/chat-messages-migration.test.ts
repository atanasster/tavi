import { join } from "node:path";
import { temporaryDirectories } from "@tavi/test-support";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";

import { MIGRATIONS, runMigrations } from "../src/persistence/migrations.js";

/** Migration 0054: a chat may be shown a message, and every notice and every memory card's prompt stays as it was. */

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

const AT = "2026-12-26T00:00:00.000Z";

describe("migration 0054_chat_messages", () => {
  it("keeps the notices in their order, and what a person is asked of a memory card", () => {
    const db = new Database(join(directories.create("tavi-chat-messages-"), "tavi.sqlite"));
    try {
      const before = MIGRATIONS.findIndex(({ id }) => id === "0054_chat_messages");
      expect(before).toBeGreaterThan(0);
      runMigrations(db, MIGRATIONS.slice(0, before));
      db.prepare(
        "INSERT INTO tavi_tasks (task_id, workspace_id, principal_id, thread_id, status, created_at, updated_at) VALUES ('t1', 'default', 'operator', 't', 'completed', ?, ?)",
      ).run(AT, AT);
      const post = db.prepare(
        "INSERT INTO tavi_chat_notices (notice_id, task_id, source_key, kind, title, summary, after_seq, created_at, title_key) VALUES (?, 't1', ?, ?, 'A title', 'A summary', 3, ?, 'a.key')",
      );
      for (const [id, kind] of [
        ["z", "memory"],
        ["a", "epoch"],
      ])
        post.run(id, `source-${id ?? ""}`, kind, AT);
      expect(() => post.run("m", "source-m", "message", AT)).toThrow(/CHECK/);
      db.prepare(
        "INSERT INTO tavi_memory_prompts (token, notice_id, workspace_id, principal_id, record_id, task_id, number, created_at) VALUES ('k1', 'z', 'default', 'operator', 'r1', 't1', 1, ?)",
      ).run(AT);
      const kept = () =>
        ["tavi_chat_notices", "tavi_memory_prompts"].map((table) => db.prepare(`SELECT rowid, * FROM ${table} ORDER BY rowid`).all());
      const was = kept();

      runMigrations(db);
      expect(kept()).toEqual(was);
      expect(db.pragma("foreign_key_check")).toEqual([]);
      post.run("m", "source-m", "message", AT);
      expect(() => post.run("n", "source-n", "gossip", AT)).toThrow(/CHECK/);
      expect(() => post.run("o", "source-m", "message", AT)).toThrow(/UNIQUE/);
      // A card still goes with its notice.
      db.prepare("DELETE FROM tavi_chat_notices WHERE notice_id = 'z'").run();
      expect(db.prepare("SELECT count(*) AS n FROM tavi_memory_prompts").get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });
});
