import { afterEach, describe, expect, it } from "vitest";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { APPLICATION_TABLES } from "../src/persistence/migrations.js";
import { SqliteStore } from "../src/persistence/store.js";
import { CHAT_REFERENCES, CHAT_ROWS } from "../src/persistence/store/chat-data.js";
import { at } from "./support/household.js";

const directories = temporaryDirectories({ prefix: "tavi-chat-data-" });
const stores: SqliteStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  directories.cleanup();
});

function open(): SqliteStore {
  const directory = directories.create();
  const store = new SqliteStore({ databasePath: join(directory, "tavi.sqlite"), artifactsDirectory: join(directory, "artifacts") });
  stores.push(store);
  return store;
}

interface Start {
  readonly principalId?: string;
  readonly chatKind?: "home" | "side" | "worker" | "run";
  readonly parentChatId?: string;
  readonly memoryMode?: "off" | "private";
  readonly going?: boolean;
  readonly words?: string;
}

/** A chat with one turn, over unless it is `going`. */
async function start(store: SqliteStore, taskId: string, options: Start = {}): Promise<void> {
  const { principalId = "operator", going = false, words = "hi", ...more } = options;
  const { tasks } = store.asPort().repositories;
  await tasks.admit({
    workspaceId: "default",
    principalId,
    operationKey: `key-${taskId}`,
    kind: "start",
    intent: { prompt: words },
    checkpointNamespace: "",
    origin: "web",
    now: () => at(1),
    newTaskId: () => taskId,
    newThreadId: () => `thread-${taskId}`,
    newAdmissionId: () => `admission-${taskId}`,
    ...more,
  });
  if (going) store.handle.prepare("UPDATE tavi_admissions SET state = 'claimed' WHERE task_id = ?").run(taskId);
  else
    await tasks.commitAdmission({
      admissionId: `admission-${taskId}`,
      taskId,
      state: "committed",
      result: { status: "completed", finalText: words },
    });
}

/** A row with the given columns, and a stand-in in every other one that must have something. */
function insert(store: SqliteStore, table: string, given: Readonly<Record<string, string | number | null>>): void {
  const db = store.handle;
  const columns = db.prepare(`PRAGMA table_info("${table}")`).all() as {
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
    readonly dflt_value: string | null;
  }[];
  const values = Object.fromEntries(
    columns
      .filter(({ name, notnull, pk, dflt_value }) => name in given || ((notnull === 1 || pk > 0) && dflt_value === null))
      .map(({ name, type }) => [
        name,
        name in given ? given[name] : type.includes("INT") ? 1 : name.endsWith("_json") ? "{}" : `${table}.${name}`,
      ]),
  );
  const names = Object.keys(values);
  db.pragma("foreign_keys = OFF");
  db.pragma("ignore_check_constraints = ON");
  db.prepare(`INSERT INTO "${table}" (${names.join(", ")}) VALUES (${names.map((name) => `@${name}`).join(", ")})`).run(values);
  db.pragma("ignore_check_constraints = OFF");
  db.pragma("foreign_keys = ON");
}

const worker = (store: SqliteStore, workerTaskId: string, rootTaskId: string | null, parentTaskId: string): void =>
  insert(store, "tavi_agent_delegation_admissions", {
    worker_task_id: workerTaskId,
    root_task_id: rootTaskId,
    parent_task_id: parentTaskId,
    workspace_id: "default",
    principal_id: "operator",
    operation_key: `delegated-${workerTaskId}`,
  });

const put = (store: SqliteStore, artifactId: string, runId: string, more: { readonly derivedFrom?: string } = {}) =>
  store.putArtifact({
    artifactId,
    workspaceId: "default",
    runId,
    contentType: "text/plain",
    body: artifactId,
    ...(more.derivedFrom === undefined ? {} : { derivedFrom: more.derivedFrom, preview: "video-frame" as const }),
  });

/** A column that says in which chat, or by which run, a row was made. */
const NAMES_A_CHAT = /(^|_)task_id$|^(run_id|parent_chat_id|to_chat)$/;
/** Columns that go on naming a chat that is gone, or never named one, and why. */
const LEFT: Readonly<Record<string, string>> = {
  "tavi_agent_delegation_admissions.parent_task_id": "a worker goes with its chat, and this with the worker",
  "tavi_agent_delegation_admissions.root_task_id": "a worker goes with its chat, and this with the worker",
  "tavi_agent_wait_intents.waiting_on_worker_task_id": "a chat waits only for its own workers, and goes with them",
  "tavi_agent_mailbox.sender_task_id": "what was delivered is its reader's",
  "tavi_heartbeat_ticks.task_id": "a check's own task, which is no chat; the day's checks are counted by it",
  "tavi_idea_runs.run_id": "a run that thinks of ideas",
  "tavi_ideas.prepared_task_id": "an idea's own task, which is no chat",
  "tavi_ideas.run_id": "a run that thinks of ideas",
  "tavi_memory_records.origin_task_id": "memory that is kept still counts as learned in a chat",
  "tavi_memory_records.run_id": "a note is forgotten through the memory service, which leaves its tombstone",
  "tavi_reports.run_id": "a published report stays",
  "tavi_tasks.task_id": "the chat itself",
  "tavi_tasks.parent_chat_id": "its side chats are released",
  "tavi_artifacts.run_id": "erased with their bodies, or kept for their person",
  "tavi_chat_notices.source_task_id": "deleted or emptied, by what they say",
  "tavi_plugin_hook_events.task_id": "deleted by the plugins' own helper",
  "tavi_memory_prompts.task_id": "goes with its card's notice",
};

describe("deleting a chat", () => {
  it("accounts for every column that names a chat", () => {
    const { handle } = open();
    const unnamed = APPLICATION_TABLES.flatMap((table) => {
      const keys = handle.prepare(`PRAGMA foreign_key_list("${table}")`).all() as {
        readonly from: string;
        readonly on_delete: string;
      }[];
      const cascading = keys.filter(({ on_delete }) => on_delete === "CASCADE").map(({ from }) => from);
      // With the row of the chat's it is part of.
      const partOfOne = cascading.some((from) => from === "wait_id" || from === "notice_id");
      return (handle.prepare(`PRAGMA table_info("${table}")`).all() as { readonly name: string }[])
        .filter(({ name }) => NAMES_A_CHAT.test(name) && !partOfOne && !cascading.includes(name))
        .map(({ name }) => `${table}.${name}`)
        .filter(
          (column) =>
            !(table in CHAT_ROWS) &&
            // A routine's rows name its own runs.
            !(table.startsWith("tavi_routine_") && column.endsWith(".run_id")) &&
            !CHAT_REFERENCES.some(([named, its]) => `${named}.${its}` === column) &&
            !(column in LEFT),
        );
    });
    expect(unnamed).toEqual([]);
  });

  it("erases the chat and its workers at any depth, and nothing of another chat", async () => {
    const store = open();
    const db = store.handle;
    db.exec("CREATE TABLE IF NOT EXISTS checkpoints (thread_id TEXT, checkpoint TEXT)");
    db.exec("CREATE TABLE IF NOT EXISTS writes (thread_id TEXT, value TEXT)");
    const doomed = ["chat", "worker", "deeper"];
    for (const id of [...doomed, "other"]) {
      await start(store, id);
      put(store, `art-${id}`, id);
      for (const table of Object.keys(CHAT_ROWS))
        insert(store, table, {
          ...(table === "checkpoints" || table === "writes" || table === "tavi_checkpoint_blobs"
            ? { thread_id: `thread-${id}` }
            : table.startsWith("tavi_provider_")
              ? { run_id: id }
              : { task_id: id }),
          ...(table === "tavi_provider_attempts" || table === "tavi_provider_attempt_requests" ? { call_id: `call-${id}` } : {}),
          ...(table === "tavi_messaging_inbound_activity" ? { connection_id: `connection-${id}` } : {}),
          ...(table === "tavi_skill_rollout_allowlist" ? { entry_id: `entry-${id}` } : {}),
        });
    }
    worker(store, "worker", "chat", "chat");
    // One recorded before its root was: found by the task that set it to work.
    worker(store, "deeper", null, "worker");

    expect(store.chatBelongings("chat").taskIds).toEqual(["chat", "deeper", "worker"]);
    expect(store.deleteChat("chat")).toEqual({ outcome: "deleted", files: 3, sideChats: [] });
    const left = (sql: string) => db.prepare(sql).pluck().all();
    expect(left("SELECT task_id FROM tavi_tasks")).toEqual(["other"]);
    expect(left("SELECT task_id FROM tavi_admissions")).toEqual(["other"]);
    expect(left("SELECT artifact_id FROM tavi_artifacts")).toEqual(["art-other"]);
    for (const table of Object.keys(CHAT_ROWS)) expect(left(`SELECT count(*) FROM ${table}`), table).toEqual([1]);
    expect(existsSync(join(store.artifactsDirectory, "default", "art-chat.bin"))).toBe(false);
    expect(existsSync(join(store.artifactsDirectory, "default", "art-other.bin"))).toBe(true);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(store.deleteChat("chat")).toEqual({ outcome: "missing" });
  });

  it("empties what only points at it", async () => {
    const store = open();
    await start(store, "chat");
    for (const [table, column] of CHAT_REFERENCES)
      insert(store, table, { [column]: "chat", ...(table === "tavi_routine_runs" ? { ended_at: at(2) } : {}) });
    expect(store.deleteChat("chat").outcome).toBe("deleted");
    for (const [table, column] of CHAT_REFERENCES)
      expect(store.handle.prepare(`SELECT ${column} FROM ${table}`).pluck().all(), table).toEqual([null]);
  });

  it("erases nothing while a turn of it, of a worker of it, or its routine's run is going", async () => {
    const store = open();
    await start(store, "chat");
    await start(store, "worker", { going: true });
    worker(store, "worker", "chat", "chat");
    expect(store.chatGoesOn("chat")).toBe(true);
    expect(store.deleteChat("chat")).toEqual({ outcome: "busy" });
    store.handle.prepare("UPDATE tavi_admissions SET state = 'committed', result = '{}'").run();
    insert(store, "tavi_routine_runs", { task_id: "chat", ended_at: null });
    expect(store.deleteChat("chat")).toEqual({ outcome: "busy" });
    expect(store.handle.prepare("SELECT count(*) FROM tavi_tasks").pluck().get()).toBe(2);
    store.handle.prepare("UPDATE tavi_routine_runs SET ended_at = ?").run(at(3));
    expect(store.deleteChat("chat").outcome).toBe("deleted");
  });

  it("leaves the chats opened beside it, each as private as it was there", async () => {
    const store = open();
    await start(store, "chat", { memoryMode: "private" });
    await start(store, "side", { chatKind: "side", parentChatId: "chat" });
    await start(store, "below", { chatKind: "side", parentChatId: "side" });
    // Only what the parent says holds for it.
    store.handle.prepare("UPDATE tavi_tasks SET memory_mode = NULL WHERE task_id <> 'chat'").run();
    expect(store.deleteChat("chat")).toMatchObject({ sideChats: ["side"] });
    const { tasks } = store.asPort().repositories;
    const side = await tasks.get("side");
    expect([side?.chatKind, side?.parentChatId, side?.memoryMode]).toEqual([undefined, undefined, "private"]);
    expect(await tasks.get("below")).toMatchObject({ chatKind: "side", parentChatId: "side" });
  });

  it("keeps a published report, for the person whose chat it was made in", async () => {
    const store = open();
    const { people } = store.asPort().repositories;
    await people.add({ workspaceId: "default", principalId: "p-sam", name: "Sam", role: "member", state: "active", now: at(0) });
    await start(store, "chat", { principalId: "p-sam" });
    put(store, "art-report", "chat");
    put(store, "art-scrap", "chat");
    insert(store, "tavi_reports", { run_id: "chat", artifact_id: "art-report" });
    // Somebody else's words went into it, and a sender's on a channel: it is none of theirs.
    await people.add({ workspaceId: "default", principalId: "a-alex", name: "Alex", role: "member", state: "active", now: at(0) });
    const label = { integrity: "untrusted", sources: ["chat-other"], confidentiality: "public", refs: [] };
    store.handle
      .prepare("UPDATE tavi_artifacts SET label_json = ? WHERE artifact_id = 'art-report'")
      .run(JSON.stringify({ ...label, principals: ["a-alex", "host:example.com", "member:mail:alex"] }));
    expect(store.deleteChat("chat")).toMatchObject({ files: 1 });
    expect(store.getArtifact("art-scrap")).toBeUndefined();
    const report = store.getArtifact("art-report");
    expect([report?.runId, report?.principalId, report?.label?.principals]).toEqual([null, "p-sam", ["host:example.com", "p-sam"]]);
    expect(report?.label?.sources).toEqual(["chat-other"]);
    expect(Buffer.from(store.readArtifactBody("art-report") ?? []).toString()).toBe("art-report");
  });

  it("takes along what another chat made from its files", async () => {
    const store = open();
    await start(store, "chat");
    await start(store, "other");
    put(store, "art-video", "chat");
    put(store, "art-frame", "other", { derivedFrom: "art-video" });
    expect(store.deleteChat("chat")).toMatchObject({ files: 2 });
    expect(store.getArtifact("art-frame")).toBeUndefined();
  });

  it("leaves what another chat made of a file that stays, and it stays that chat's", async () => {
    const store = open();
    for (const id of ["chat", "other", "third"]) await start(store, id);
    put(store, "art-video", "chat");
    put(store, "art-frame", "other", { derivedFrom: "art-video" });
    insert(store, "tavi_agent_mailbox", { recipient_task_id: "third", sender_task_id: "chat", artifact_id: "art-video" });
    expect(store.deleteChat("chat")).toMatchObject({ files: 0 });
    expect(store.getArtifact("art-video")?.runId).toBeNull();
    expect(store.getArtifact("art-frame")?.runId).toBe("other");
  });

  it("leaves a side chat the folders it had beside it, and none that was taken away there", async () => {
    const store = open();
    const folders = (taskId: string) => store.asPort().repositories.taskFolders.get(taskId);
    const attached = [{ path: "/data/books", mode: "rw", label: "books" }];
    for (const [chat, attachments_json, primary_path] of [
      ["bare", "[]", null],
      ["given", JSON.stringify(attached), "/data/work"],
    ] as const) {
      await start(store, chat);
      await start(store, `${chat}-side`, { chatKind: "side", parentChatId: chat });
      insert(store, "tavi_task_folders", {
        task_id: chat,
        workspace_id: "default",
        primary_kind: primary_path === null ? "managed" : "host",
        primary_path,
        attachments_json,
      });
      expect(store.deleteChat(chat).outcome).toBe("deleted");
    }
    expect(await folders("bare-side")).toMatchObject({ primaryKind: "managed", attachments: [] });
    expect(await folders("given-side")).toMatchObject({
      primaryKind: "managed",
      attachments: [{ path: "/data/work", mode: "ro", label: "work" }, ...attached],
    });
    // One whose parents never said otherwise goes on as it began.
    await start(store, "plain");
    await start(store, "plain-side", { chatKind: "side", parentChatId: "plain" });
    store.deleteChat("plain");
    expect(await folders("plain-side")).toBeUndefined();
  });

  it("takes back what other chats were told of it, and leaves a result that was posted there", async () => {
    const store = open();
    await start(store, "chat");
    await start(store, "home", { chatKind: "home" });
    for (const [kind, title] of [
      ["side-chat-settled", "how it went"],
      ["run-result", "the result"],
    ] as const)
      insert(store, "tavi_chat_notices", { notice_id: kind, task_id: "home", source_key: kind, kind, source_task_id: "chat", title });
    store.deleteChat("chat");
    expect(store.handle.prepare("SELECT kind, source_task_id FROM tavi_chat_notices").all()).toEqual([
      { kind: "run-result", source_task_id: null },
    ]);
  });

  it("names the memory to forget first, and only its own person's, and refuses while a note is left", async () => {
    const store = open();
    await start(store, "chat");
    await start(store, "worker");
    worker(store, "worker", "chat", "chat");
    const record = (recordId: string, more: Readonly<Record<string, string | null>>) =>
      insert(store, "tavi_memory_records", {
        record_id: recordId,
        scope_kind: "personal",
        principal_id: "operator",
        workspace_id: "default",
        status: "approved",
        origin_task_id: "chat",
        run_id: null,
        agent_id: null,
        ...more,
      });
    record("taught", {});
    record("proposed", { status: "proposed" });
    record("rejected", { status: "rejected" });
    record("sams", { principal_id: "p-sam" });
    record("elsewhere", { origin_task_id: "other" });
    record("note", { scope_kind: "run_local", run_id: "chat", origin_task_id: null });
    record("workers-note", { scope_kind: "run_local", run_id: "worker", status: "expired" });
    const { notes, taught } = store.chatBelongings("chat");
    const ids = (records: readonly { readonly recordId: string }[]) => records.map(({ recordId }) => recordId).toSorted();
    expect(ids(taught)).toEqual(["proposed", "taught"]);
    expect(ids(notes)).toEqual(["note", "workers-note"]);
    expect(() => store.deleteChat("chat")).toThrow(/still has notes/u);
    expect(store.handle.prepare("SELECT count(*) FROM tavi_tasks").pluck().get()).toBe(2);
    store.handle.prepare("UPDATE tavi_memory_records SET status = 'deleted' WHERE scope_kind = 'run_local'").run();
    expect(store.deleteChat("chat").outcome).toBe("deleted");
  });

  it("leaves none of its words in the database or its log", async () => {
    const store = open();
    const words = "the-word-nobody-else-writes";
    await start(store, "chat", { words });
    const read = () => ["", "-wal"].map((suffix) => readFileSync(`${store.databasePath}${suffix}`, "latin1")).join("");
    expect(read()).toContain(words);
    expect(store.deleteChat("chat").outcome).toBe("deleted");
    await waitFor(() => !read().includes(words), 10_000);
  });
});
