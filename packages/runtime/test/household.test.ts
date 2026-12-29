import { join } from "node:path";

import { LOCAL_CONNECTION_PREFIX } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";

import { AccessPolicy } from "../src/access/policy.js";
import { MIGRATIONS, runMigrations } from "../src/persistence/migrations.js";
import { SqliteStore } from "../src/persistence/store.js";

/** The household has chats as a person does, and is nobody: it is not let in, bound, or given what is one person's. */

const directories = temporaryDirectories();
const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const one of undo.splice(0)) await one();
  directories.cleanup();
});

const AT = "2026-12-29T12:00:00.000Z";
const MIGRATION = "0061_device_belongs_to";

/** A database as the release before left it. */
function before(): Database.Database {
  const db = new Database(join(directories.create("tavi-household-"), "tavi.sqlite"));
  undo.push(() => db.close());
  db.pragma("foreign_keys = ON");
  const at = MIGRATIONS.findIndex(({ id }) => id === MIGRATION);
  expect(at).toBeGreaterThan(0);
  runMigrations(db, MIGRATIONS.slice(0, at));
  return db;
}
const bind = (db: Database.Database, principalId: string): unknown =>
  db
    .prepare(
      `INSERT INTO tavi_messaging_identity_bindings (connection_id, external_sender_id, workspace_id, principal_id, approved_by, created_at, display_name)
       VALUES ('telegram-1', 'sender', 'default', ?, 'operator', ?, NULL)`,
    )
    .run(principalId, AT);
const hasColumn = (db: Database.Database): boolean =>
  (db.pragma("table_info(tavi_devices)") as { name: string }[]).some(({ name }) => name === "belongs_to");

const asked = async (work: () => unknown): Promise<unknown> => await work();

describe("the household's id", () => {
  it("stops the upgrade, with nothing changed, where somebody has it", () => {
    const db = before();
    bind(db, "household");
    expect(() => runMigrations(db)).toThrow(/keeps for everybody at home. Nothing was changed/u);
    expect(hasColumn(db)).toBe(false);
  });

  it("is in nobody's way otherwise, and no device is anybody's until it is said", () => {
    const db = before();
    bind(db, "household-2");
    db.prepare(
      "INSERT INTO tavi_devices (id, id_key, handle, name, name_key, approves, added_at) VALUES ('kitchen', 'kitchen', 'kitchen', 'Kitchen', 'kitchen', 0, ?)",
    ).run(AT);
    runMigrations(db);
    expect(db.prepare("SELECT belongs_to FROM tavi_devices").pluck().all()).toEqual([null]);
  });

  it("is given to no person and no sender, but for whoever opens its chat in the app", async () => {
    const store = new SqliteStore({ databasePath: join(directories.create("tavi-household-"), "tavi.sqlite") });
    undo.push(() => store.close());
    const { messagingIdentityBindings, people } = store.asPort().repositories;
    const who = { workspaceId: "default", principalId: "household" };
    await expect(asked(() => people.add({ ...who, name: "Us", role: "member", state: "active", now: AT }))).rejects.toThrow(
      /everybody's at home/u,
    );
    const binding = { ...who, externalSenderId: "household", approvedBy: "operator", createdAt: AT };
    await expect(asked(() => messagingIdentityBindings.bind({ ...binding, connectionId: "telegram-1" }))).rejects.toThrow(/one person/u);
    await asked(() => messagingIdentityBindings.bind({ ...binding, connectionId: `${LOCAL_CONNECTION_PREFIX}default` }));
    expect(await messagingIdentityBindings.list("default")).toMatchObject([{ principalId: "household" }]);
  });

  it("is not whoever runs Tavi, and acts wherever Tavi is run", () => {
    expect(() => new AccessPolicy([{ workspaceId: "default", principalId: "household", permissions: [] } as never])).toThrow(/one person/u);
    const access = new AccessPolicy([{ workspaceId: "default", principalId: "operator", permissions: [] } as never]);
    expect(access.actsIn("default", "household")).toBe(true);
    expect(access.actsIn("elsewhere", "household")).toBe(false);
    expect(access.actsIn("default", "p-sam")).toBe(false);
  });
});
