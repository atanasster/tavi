import { join } from "node:path";
import { temporaryDirectories } from "@tavi/test-support";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";

import { MIGRATIONS, runMigrations } from "../src/persistence/migrations.js";
import { SqlitePeopleRepository } from "../src/persistence/store/people-repository.js";

/** Migration 0035: everyone who acts here already gets a row, and nothing they have is touched. */

const directories = temporaryDirectories();
const open: Database.Database[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close();
  directories.cleanup();
});

/** A database as the release before left it. */
function before(): Database.Database {
  const db = new Database(join(directories.create("tavi-people-"), "tavi.sqlite"));
  open.push(db);
  db.pragma("foreign_keys = ON");
  const at = MIGRATIONS.findIndex((migration) => migration.id === "0035_people");
  expect(at).toBeGreaterThan(0);
  runMigrations(db, MIGRATIONS.slice(0, at));
  return db;
}

const settle = (db: Database.Database, json: string): void => {
  db.prepare("INSERT INTO tavi_workspace_settings (workspace_id, settings_json, revision, updated_at) VALUES ('default', ?, 1, ?)").run(
    json,
    "2026-01-01T00:00:00.000Z",
  );
};
const bind = (
  db: Database.Database,
  connection: string,
  principal: string,
  name: string | null,
  day: number,
  workspace = "default",
): void => {
  db.prepare(
    `INSERT INTO tavi_messaging_identity_bindings (connection_id, external_sender_id, workspace_id, principal_id, approved_by, created_at, display_name)
     VALUES (?, ?, ?, ?, 'operator', ?, ?)`,
  ).run(connection, `sender-${principal}-${String(day)}`, workspace, principal, `2026-02-0${String(day)}T00:00:00.000Z`, name);
};
const people = (db: Database.Database): unknown[] =>
  db
    .prepare(
      "SELECT workspace_id, principal_id, name, role, is_primary, state FROM tavi_people ORDER BY is_primary DESC, workspace_id, principal_id",
    )
    .raw()
    .all();

describe("migration 0035_people", () => {
  it("makes whoever runs Tavi the main admin, under the name they gave", () => {
    const fresh = before();
    runMigrations(fresh);
    expect(people(fresh)).toEqual([["default", "operator", "Admin", "admin", 1, "no-sign-in"]]);

    const named = before();
    settle(named, '{"operatorName":"Мария"}');
    runMigrations(named);
    expect(people(named)).toEqual([["default", "operator", "Мария", "admin", 1, "no-sign-in"]]);

    // Settings no reader could parse keep nobody from starting.
    const broken = before();
    settle(broken, "{not json");
    runMigrations(broken);
    expect(people(broken)).toEqual([["default", "operator", "Admin", "admin", 1, "no-sign-in"]]);
  });

  it("adds each person a channel knows once, by their newest name, told apart when two share one", () => {
    const db = before();
    settle(db, '{"operatorName":"Sam"}');
    bind(db, "telegram", "leo", "Leonid", 1);
    bind(db, "email", "leo", "Leo", 2);
    bind(db, "email", "leo", null, 3);
    bind(db, "telegram", "sam-2", "SAM", 4);
    bind(db, "telegram", "no-name", null, 5);
    bind(db, "telegram", "strange", "\u0007", 6);
    // The main admin's own sender, a terminal chat, and a person of another workspace.
    bind(db, "telegram", "operator", "Boss", 7);
    bind(db, "local-default", "terminal-only", "Terminal", 8);
    bind(db, "telegram", "leo", "Leo", 9, "work");
    const bindings = db.prepare("SELECT * FROM tavi_messaging_identity_bindings ORDER BY created_at").all();

    runMigrations(db);
    expect(people(db)).toEqual([
      ["default", "operator", "Sam", "admin", 1, "no-sign-in"],
      ["default", "leo", "Leo", "member", 0, "no-sign-in"],
      ["default", "no-name", "no-name", "member", 0, "no-sign-in"],
      ["default", "sam-2", "SAM 2", "member", 0, "no-sign-in"],
      ["default", "strange", "strange", "member", 0, "no-sign-in"],
      ["work", "leo", "Leo", "member", 0, "no-sign-in"],
    ]);
    expect(db.prepare("SELECT * FROM tavi_messaging_identity_bindings ORDER BY created_at").all()).toEqual(bindings);
  });

  it("starts on names and ids no form would have let in", () => {
    const db = before();
    // Alike but for their last emoji, and too long for a number to be added without cutting one in half.
    const long = (last: string): string => `${"a".repeat(77)}${last}`;
    for (const [index, name] of [long("😀b"), long("😀b"), long("😁b"), long("😁b")].entries())
      bind(db, "telegram", `p-${String(index)}`, name, index + 1);
    bind(db, "Local-office", "ann", "Ann", 5);
    bind(db, "telegram", "", "Nobody", 6);
    bind(db, "telegram", "x".repeat(200), "Too long", 7);
    bind(db, "telegram", "kim", "Kim", 8);
    db.prepare("UPDATE tavi_messaging_identity_bindings SET created_at = 'yesterday' WHERE principal_id = 'kim'").run();

    runMigrations(db);
    const listed = new SqlitePeopleRepository(() => db).list("default");
    expect(listed.map((person) => person.principalId).sort()).toEqual(["ann", "kim", "operator", "p-0", "p-1", "p-2", "p-3"]);
    expect(new Set(listed.map((person) => person.name)).size).toBe(listed.length);
    // Half of a character is kept as a replacement character.
    for (const person of listed) expect(person.name).not.toContain("\uFFFD");
  });

  it("keeps every row of a database in use", () => {
    const db = before();
    settle(db, "{}");
    bind(db, "telegram", "leo", "Leo", 1);
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'tavi\\_%' ESCAPE '\\'")
      .pluck()
      .all() as string[];
    const counts = (): Record<string, unknown> =>
      Object.fromEntries(
        tables
          .filter((table) => table !== "tavi_schema_migrations")
          .map((table) => [table, db.prepare(`SELECT COUNT(*) FROM "${table}"`).pluck().get()]),
      );
    const kept = counts();
    runMigrations(db);
    expect(counts()).toEqual(kept);
  });
});
