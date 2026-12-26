import { afterEach, describe, expect, it } from "vitest";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { APPLICATION_TABLES } from "../src/persistence/migrations.js";
import { SqliteStore } from "../src/persistence/store.js";
import { PERSON_MEMORY_ROWS } from "../src/persistence/store/memory.js";
import { PERSON_ROWS, personTables } from "../src/persistence/store/person-data.js";

const directories = temporaryDirectories({ prefix: "tavi-person-data-" });
const stores: SqliteStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  directories.cleanup();
});

function open(): SqliteStore {
  const store = new SqliteStore({ databasePath: join(directories.create(), "tavi.sqlite") });
  stores.push(store);
  return store;
}

const SAM = { workspaceId: "default", principalId: "p-sam" };
const AT = "2026-03-01T08:00:00.000Z";
const people = (store: SqliteStore) => store.asPort().repositories.people;

/** Columns that say whose a row is, or in which chat it was made. */
const PERSONAL = [
  "principal_id",
  "sender_principal_id",
  "task_id",
  "sender_task_id",
  "recipient_task_id",
  "thread_id",
  "run_id",
  "routine_id",
  "schedule_id",
  "reminder_id",
];
/** Tables with such a column whose rows are the household's all the same, and why. */
const HOUSEHOLD: Readonly<Record<string, string>> = {
  tavi_ideas: "the home's ideas; run_id is the run that thought of them",
  tavi_idea_runs: "a run that thinks of ideas, for the home",
};

interface Column {
  readonly name: string;
  readonly type: string;
}
interface ForeignKey {
  readonly from: string;
  readonly table: string;
  readonly to: string | null;
}

/** What a person's row has in a column: the same wherever their chat, routine, schedule and the like are named. */
function valueOf(table: string, { name, type }: Column, who: string, number: number, keys: readonly ForeignKey[]): string | number {
  if (name === "workspace_id") return "default";
  if (name.endsWith("principal_id")) return who;
  // A holder of a permit is a person, or a device, which is nobody's.
  if (name === "holder_kind") return "person";
  if (name === "holder_id") return who;
  // Either end of what one chat may do with another.
  if (name === "from_kind" || name === "to_kind") return "chat";
  if (name === "from_id" || name === "to_id") return `chat-${who}`;
  if (name === "is_primary") return 0;
  if (type.includes("INT") || type === "REAL") return number;
  const chat = table.startsWith("tavi_routine") ? "routine-run" : "chat";
  const named = keys.find((key) => key.from === name);
  // A key to a table no person's rows are in is left dangling: these rows are read, not used.
  const id = named !== undefined && named.table in PERSON_ROWS ? (named.to ?? name) : name;
  if (id === "run_id") return `${named?.table === "tavi_routine_runs" ? "routine-run" : chat}-${who}`;
  if (id.endsWith("task_id")) return `chat-${who}`;
  if (id.endsWith("_id")) return `${id}-${who}`;
  return name.endsWith("_json") ? "{}" : `${table}.${name} of ${who}`;
}

/** One row of each person's in every table that has any, those that point at one another in agreement. */
function fill(store: SqliteStore, people: readonly string[]): void {
  const { handle: db } = store;
  db.pragma("foreign_keys = OFF");
  db.pragma("ignore_check_constraints = ON");
  for (const [index, who] of people.entries())
    for (const { table } of personTables(db)) {
      const columns = (db.prepare(`PRAGMA table_xinfo("${table}")`).all() as (Column & { readonly hidden: number })[]).filter(
        ({ hidden }) => hidden === 0,
      );
      const keys = db.prepare(`PRAGMA foreign_key_list("${table}")`).all() as ForeignKey[];
      const values = columns.map((column) => valueOf(table, column, who, index + 1, keys));
      db.prepare(
        `INSERT INTO "${table}" (${columns.map(({ name }) => `"${name}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
      ).run(...values);
    }
  db.prepare("UPDATE tavi_people SET state = 'removed', removed_at = ? WHERE is_primary = 0").run(AT);
  db.prepare("UPDATE tavi_memory_records SET scope_kind = 'personal', status = 'approved'").run();
  db.pragma("ignore_check_constraints = OFF");
  db.pragma("foreign_keys = ON");
}

describe("what the database holds of a person", () => {
  it("names every table with a person's or a chat's column", () => {
    const { handle } = open();
    const unnamed = APPLICATION_TABLES.filter((table) => {
      if (table in PERSON_ROWS || table in HOUSEHOLD) return false;
      const columns = handle.prepare(`PRAGMA table_info("${table}")`).all() as { readonly name: string }[];
      return columns.some(({ name }) => PERSONAL.includes(name));
    });
    expect(unnamed).toEqual([]);
  });

  it("reads every table by its own condition, and leaves none that points at an erased one", () => {
    const { handle } = open();
    for (const { table, where } of personTables(handle))
      expect(() => handle.prepare(`SELECT * FROM "${table}" WHERE ${where}`).all(SAM), table).not.toThrow();
    const dangling = APPLICATION_TABLES.flatMap((table) =>
      (handle.prepare(`PRAGMA foreign_key_list("${table}")`).all() as { readonly table: string; readonly on_delete: string }[])
        .filter((key) => key.table in PERSON_ROWS && !["CASCADE", "SET NULL"].includes(key.on_delete) && !(table in PERSON_ROWS))
        .map((key) => `${table} -> ${key.table}`),
    );
    // A skill of the household keeps the file it was made from: `eraseArtifacts` leaves that one.
    expect(dangling).toEqual(["tavi_skill_versions -> tavi_artifacts"]);
  });

  it("erases nobody who is here, was taken out too lately, or is the main admin", async () => {
    const store = open();
    await people(store).add({ ...SAM, name: "Sam", role: "member", state: "active", now: AT });
    const later = "2026-06-01T08:00:00.000Z";
    expect(store.purgePerson(SAM, later)).toBe(false);
    await people(store).changeStanding(SAM, { removed: true }, AT, "operator");
    expect(store.purgePerson(SAM, "2026-02-28T08:00:00.000Z")).toBe(false);
    expect(store.purgePerson({ workspaceId: "default", principalId: "operator" }, later)).toBe(false);
    expect((await people(store).list("default", { removed: true })).map((person) => person.principalId)).toEqual(["operator", "p-sam"]);
    expect(store.purgePerson(SAM, AT)).toBe(true);
    expect((await people(store).list("default", { removed: true })).map((person) => person.principalId)).toEqual(["operator"]);
    expect(store.purgePerson(SAM, AT)).toBe(false);
  });

  it("erases every row of one person's, and none of another's", () => {
    const store = open();
    const db = store.handle;
    const LEO = { workspaceId: "default", principalId: "p-leo" };
    fill(store, [SAM.principalId, LEO.principalId]);
    const rowsOf = (ref: typeof SAM) =>
      Object.fromEntries(
        personTables(db).map(({ table, where }) => [table, db.prepare(`SELECT COUNT(*) FROM "${table}" WHERE ${where}`).pluck().get(ref)]),
      );
    const leos = rowsOf(LEO);
    expect(Object.entries(leos).filter(([, rows]) => rows !== 1)).toEqual([]);
    expect(rowsOf(SAM)).toEqual(leos);
    // What is remembered of somebody is forgotten through the memory service, never by a row deleted here.
    expect(() => store.purgePerson(SAM, AT)).toThrow(/still has memory/u);
    expect(rowsOf(SAM)).toEqual(leos);

    db.prepare("UPDATE tavi_memory_records SET status = 'deleted' WHERE principal_id = ?").run(SAM.principalId);
    expect(store.purgePerson(SAM, AT)).toBe(true);
    const left = Object.entries(rowsOf(SAM)).filter(([, rows]) => rows !== 0);
    expect(left.map(([table]) => table).toSorted()).toEqual(Object.keys(PERSON_MEMORY_ROWS).toSorted());
    expect(rowsOf(LEO)).toEqual(leos);
  });

  it("takes them out of a chat of somebody else's, which stays", async () => {
    const store = open();
    const { tasks } = store.asPort().repositories;
    await people(store).add({ ...SAM, name: "Sam", role: "member", state: "active", now: AT });
    await tasks.admit({
      workspaceId: "default",
      principalId: "operator",
      operationKey: "chat",
      kind: "start",
      intent: { prompt: "hi" },
      checkpointNamespace: "",
      now: () => AT,
      newTaskId: () => "chat",
      newThreadId: () => "thread",
      newAdmissionId: () => "admission",
    });
    for (const principalId of [SAM.principalId, "p-leo"])
      await tasks.addMember({ taskId: "chat", principalId, addedBy: "operator", addedAt: AT });
    store.handle.prepare("UPDATE tavi_people SET state = 'removed', removed_at = ? WHERE principal_id = ?").run(AT, SAM.principalId);
    expect(store.purgePerson(SAM, AT)).toBe(true);
    expect((await tasks.get("chat"))?.members).toEqual(["p-leo"]);
  });

  it("leaves nothing of what it erased in the database's log", async () => {
    const store = open();
    fill(store, [SAM.principalId]);
    store.handle.prepare("DELETE FROM tavi_memory_records").run();
    const prompt = `tavi_schedules.prompt of ${SAM.principalId}`;
    const log = () => readFileSync(`${store.databasePath}-wal`, "latin1");
    expect(log()).toContain(prompt);
    expect(store.purgePerson(SAM, AT)).toBe(true);
    await waitFor(() => !log().includes(prompt), 10_000);
  });

  it("knows whose a file is that somebody sent and no chat took, once they are taken out", async () => {
    const store = open();
    await people(store).add({ ...SAM, name: "Sam", role: "member", state: "active", now: AT });
    const { messagingIdentityBindings: bindings } = store.asPort().repositories;
    await bindings.bind({ ...SAM, connectionId: "tg", externalSenderId: "7", approvedBy: "operator", createdAt: AT });
    const sent = store.putArtifact({
      artifactId: "art-in-1",
      workspaceId: "default",
      contentType: "text/plain",
      body: Buffer.from("from the bus"),
      label: { integrity: "untrusted", sources: ["attachment"], principals: ["member:tg:7"], confidentiality: "personal", refs: [] },
    });
    expect(store.getArtifact(sent.artifactId)?.principalId).toBe(SAM.principalId);
    await people(store).changeStanding(SAM, { removed: true }, AT, "operator");
    expect(store.getArtifact(sent.artifactId)?.principalId).toBe(SAM.principalId);
    expect(store.purgePerson(SAM, AT)).toBe(true);
    expect(store.getArtifact(sent.artifactId)).toBeUndefined();
  });

  it("knows the link somebody joined with for theirs", async () => {
    const store = open();
    const invite = { id: "invite-1", kind: "invite", principalId: null, name: "Sam", role: "member", createdBy: "operator" } as const;
    const tokenSha256 = "a".repeat(64);
    const expiresAt = "2026-03-08T08:00:00.000Z";
    await people(store).addInvite({ workspaceId: "default", tokenSha256, invite: { ...invite, createdAt: AT, expiresAt } });
    await people(store).acceptInvite(tokenSha256, { name: "Sam", hash: "hash", principalId: SAM.principalId, now: AT });
    expect(await people(store).inviteByToken(tokenSha256)).toMatchObject({ principalId: SAM.principalId });
    await people(store).changeStanding(SAM, { removed: true }, AT, "operator");
    expect(store.purgePerson(SAM, AT)).toBe(true);
    expect(await people(store).inviteByToken(tokenSha256)).toBeUndefined();
  });
});
