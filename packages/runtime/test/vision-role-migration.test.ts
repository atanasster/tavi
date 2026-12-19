import { join } from "node:path";
import Database from "better-sqlite3";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { MIGRATIONS, runMigrations } from "../src/persistence/migrations.js";

/** Migration 0034: the `vision` role may be bound, and every role bound before keeps its row. */

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

describe("migration 0034_vision_role", () => {
  it("keeps the roles bound before it and takes a vision binding after it, still refusing an unknown role", () => {
    const db = new Database(join(directories.create("tavi-vision-role-"), "tavi.sqlite"));
    try {
      const before = MIGRATIONS.findIndex((migration) => migration.id === "0034_vision_role");
      expect(before).toBeGreaterThan(0);
      runMigrations(db, MIGRATIONS.slice(0, before));
      const insert = db.prepare(
        "INSERT INTO tavi_model_roles (workspace_id, role, connection_id, model, fallback_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      );
      insert.run("default", "main", "box", "gpt-oss-20b", '[{"connectionId":"box","model":"gemma4"}]', "2026-12-19T00:00:00.000Z");
      expect(() => insert.run("default", "vision", "vision", "qwen3.5-2b", "[]", "2026-12-19T00:00:00.000Z")).toThrow(/CHECK/);

      runMigrations(db);
      insert.run("default", "vision", "vision", "qwen3.5-2b", "[]", "2026-12-19T00:00:00.000Z");
      expect(db.prepare("SELECT role, connection_id, model, fallback_json FROM tavi_model_roles ORDER BY role").all()).toEqual([
        { role: "main", connection_id: "box", model: "gpt-oss-20b", fallback_json: '[{"connectionId":"box","model":"gemma4"}]' },
        { role: "vision", connection_id: "vision", model: "qwen3.5-2b", fallback_json: "[]" },
      ]);
      expect(() => insert.run("default", "seeing", "vision", "x", "[]", "2026-12-19T00:00:00.000Z")).toThrow(/CHECK/);
    } finally {
      db.close();
    }
  });
});
