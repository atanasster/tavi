import { CHAT_INSTRUCTIONS_MAX, type HeldPlace, type PurposePlace } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { MIGRATIONS, runMigrations } from "../src/persistence/migrations.js";
import Database from "better-sqlite3";
import { SqlitePlacePurposesRepository } from "../src/persistence/place-purposes.js";
import { SqliteStore } from "../src/persistence/store.js";

/** What a device or a conversation is for: kept with it, so that a new chat there begins under it. */

const at = (minute: number): string => `2026-12-01T10:${String(minute).padStart(2, "0")}:00.000Z`;
const BY = "operator:ui";
const DEVICE = "INSERT INTO tavi_devices (id, id_key, handle, name, name_key, approves, added_at) VALUES (?, ?, ?, ?, ?, 0, ?)";

function fixture() {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  const { tasks, placePurposes, messagingConversations, chatInstructions, taskSummaries } = store.asPort().repositories;
  let minute = 0;
  const admit = (id: string, extra: object = {}) =>
    tasks.admit({
      workspaceId: "default",
      principalId: "operator",
      operationKey: id,
      kind: "start",
      intent: { prompt: "p" },
      checkpointNamespace: "",
      origin: "ipc",
      now: () => at((minute += 1)),
      newTaskId: () => id,
      newThreadId: () => `thread-${id}`,
      newAdmissionId: () => `admission-${id}`,
      ...extra,
    });
  return {
    store,
    admit,
    tasks,
    purposes: placePurposes,
    conversations: messagingConversations,
    chatInstructions,
    taskSummaries,
    device: (id: string) => store.handle.prepare(DEVICE).run(id, id, id, id, id, at(0)),
    /** A chat of the device `of`, as something said to it begins one. */
    said: (id: string, of: string, principalId = "operator") => admit(id, { operationKey: `device:${of}:${id}`, principalId }),
    /** The chat that conversation `key` goes on in from now on. */
    written: (id: string, key: string, extra: object = {}) => {
      const conversation = { connectionId: "tg", externalConversationId: key };
      const admitted = admit(id, { origin: "messaging", conversation, ...extra });
      messagingConversations.record({ ...conversation, taskId: id, createdAt: at((minute += 1)) });
      return admitted;
    },
    next: (taskId: string, key: string, kind: "reply" | "approval" = "reply", principalId = "operator") =>
      admit(key, { taskId, kind, operationKey: key, principalId }),
    waits: (admissionId: string) =>
      store.handle
        .prepare("UPDATE tavi_admissions SET state = 'committed', result = ? WHERE admission_id = ?")
        .run(JSON.stringify({ status: "waiting", finalText: "" }), admissionId),
    save: (place: HeldPlace, text: string, expectedRevision = 0) =>
      placePurposes.record({ ...place, text, author: BY, expectedRevision, now: at(59) }),
    under: (admission: string) => chatInstructions.forAdmission(`admission-${admission}`).place?.text,
  };
}
const HALL = { kind: "device", id: "hall", principalId: "operator" } as const;

describe("a place's purpose", () => {
  it("is under every turn of the chat a device speaks in now, the next chat's first too", () => {
    const { device, said, next, save, under, purposes } = fixture();
    device("hall");
    device("hall2");
    said("a", "hall");
    expect(purposes.placeOf("a")).toEqual(HALL);
    expect(under("a")).toBeUndefined();
    save(HALL, "Answer in one sentence.");
    next("a", "a2");
    expect(under("a2")).toBe("Answer in one sentence.");
    said("b", "hall");
    expect(under("b")).toBe("Answer in one sentence.");
    // The chat before it is one like any other now.
    expect(purposes.placeOf("a")).toBeUndefined();
    next("a", "a3");
    expect(under("a3")).toBeUndefined();
    // Nor is it another device's, whose id begins alike.
    said("c", "hall2");
    expect(under("c")).toBeUndefined();
  });

  it("goes on after /new with the name and the picture, for the same person in the same conversation alone", () => {
    const { written, save, under, purposes, conversations, taskSummaries, tasks } = fixture();
    written("a", "ana");
    const place = purposes.placeOf("a") as HeldPlace;
    expect(place).toMatchObject({ kind: "conversation", principalId: "operator" });
    save(place, "She writes in Spanish.");
    taskSummaries.rename({ taskId: "a", title: "Ana from work" });
    taskSummaries.setIcon({ taskId: "a", icon: { name: "gift", color: "pink" } });
    conversations.reset("tg", "ana", at(30));
    // Nobody writes in the ended one any more.
    expect(purposes.placeOf("a")).toBeUndefined();
    written("b", "ana");
    expect(under("b")).toBe("She writes in Spanish.");
    expect(purposes.placeOf("b")).toEqual(place);
    expect(tasks.get("b")).toMatchObject({ title: "Ana from work", titleRenamed: true, icon: { name: "gift", color: "pink" } });
    written("other", "ben");
    expect(under("other")).toBeUndefined();
    conversations.reset("tg", "ana", at(40));
    // Whoever is bound there since is somebody else.
    written("c", "ana", { principalId: "maya" });
    expect(under("c")).toBeUndefined();
    expect(tasks.get("c")?.titleRenamed).toBeUndefined();
    // A Home that a chat app reaches keeps its own words, as does a forum's topic.
    written("home", "dm", { chatKind: "home" });
    written("topic", "group#topic:7", { chatKind: "side", parentChatId: "home" });
    expect([purposes.placeOf("home"), purposes.placeOf("topic")]).toEqual([undefined, undefined]);
  });

  it("stays as it was for a turn that waits, whatever is saved since", () => {
    const { device, said, next, waits, save, under } = fixture();
    device("hall");
    save(HALL, "One.");
    said("a", "hall");
    waits("admission-a");
    save(HALL, "Two.", 1);
    next("a", "queued");
    next("a", "yes", "approval");
    expect([under("a"), under("queued"), under("yes")]).toEqual(["One.", "Two.", "One."]);
  });

  it("is alone where its chat has words of its own, and is not under the chat of whoever had the device before", () => {
    const { store, device, said, admit, save, under, chatInstructions, purposes } = fixture();
    const own = (admission: string) =>
      store.handle
        .prepare("SELECT instructions_revision FROM tavi_admissions WHERE admission_id = ?")
        .pluck()
        .get(`admission-${admission}`);
    const reply = (key: string, more: object = {}) => admit(key, { taskId: "a", kind: "reply", operationKey: key, ...more });
    device("hall");
    said("a", "hall");
    said("b", "hall");
    chatInstructions.record({ taskId: "a", text: "Words of the chat.", author: BY, expectedRevision: 0, now: at(50) });
    reply("a2");
    expect([own("a2"), under("a2")]).toEqual([1, undefined]);
    // The chat after it is deleted, and it is the device's once more: what nobody is shown there is not in force.
    store.handle.prepare("DELETE FROM tavi_admissions WHERE task_id = 'b'").run();
    store.handle.prepare("DELETE FROM tavi_tasks WHERE task_id = 'b'").run();
    expect(purposes.placeOf("a")).toEqual(HALL);
    reply("a3");
    expect([own("a3"), under("a3")]).toEqual([null, undefined]);
    save(HALL, "Words of the device.");
    reply("a4", { deviceHolder: "operator" });
    expect([own("a4"), under("a4")]).toEqual([null, "Words of the device."]);
    reply("a5", { deviceHolder: "household" });
    expect([own("a5"), under("a5")]).toEqual([1, undefined]);
  });

  it("is saved against the revision that was read, and within its bounds", () => {
    const { save, purposes } = fixture();
    save(HALL, "Meggy wakes at seven.");
    expect(() => save(HALL, "Stale.")).toThrow(
      expect.objectContaining({ code: "CONFLICT", details: expect.objectContaining({ currentRevision: 1 }) }),
    );
    try {
      save(HALL, "Stale.");
    } catch (error) {
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain("Meggy");
    }
    expect(save(HALL, "", 1)).toMatchObject({ revision: 2, text: "" });
    expect(purposes.history(HALL, 10).map(({ revision }) => revision)).toEqual([2, 1]);
    expect(() => save(HALL, "x".repeat(CHAT_INSTRUCTIONS_MAX + 1), 2)).toThrow(/at most/);
    expect(() => save(HALL, "x", -1)).toThrow(/non-negative/);
  });

  it("is empty once the place is another's, unless it is kept, and is never read back by whoever had it", () => {
    const { device, said, save, under, purposes } = fixture();
    const place: PurposePlace = { kind: "device", id: "hall" };
    const mayas = { ...place, principalId: "maya" };
    device("hall");
    save(HALL, "Old.");
    save(HALL, "Mine alone.", 1);
    // However it changed hands, what one wrote is not another's.
    said("a", "hall", "maya");
    expect(under("a")).toBeUndefined();
    purposes.handOver(place, { from: "operator", to: "maya", keep: false });
    expect([purposes.current(HALL), purposes.current(mayas)]).toEqual([undefined, undefined]);
    save(mayas, "Hers.");
    save(mayas, "Hers, and better.", 1);
    purposes.handOver(place, { from: "maya", to: "operator", keep: true });
    expect(purposes.history(HALL, 10)).toEqual([expect.objectContaining({ revision: 2, text: "Hers, and better." })]);
    expect(purposes.current(mayas)).toBeUndefined();
    // It answered as the household once people had accounts, which nobody asked for: made one's own again, it has one's words.
    const household = { ...place, principalId: "household" };
    save(household, "Everybody's.");
    purposes.handOver(place, { from: "household", to: "operator", keep: false });
    expect([purposes.current(HALL)?.text, purposes.current(household)]).toEqual(["Hers, and better.", undefined]);
    // Nothing is kept of one that was cleared.
    save(HALL, "", 2);
    purposes.handOver(place, { from: "operator", to: "maya", keep: true });
    expect(purposes.current(mayas)).toBeUndefined();
  });

  it("goes with its device, also for a turn that waits, and with its conversation's last chat", () => {
    const { store, device, said, waits, next, written, save, under, purposes, tasks } = fixture();
    device("hall");
    save(HALL, "Old.");
    said("a", "hall");
    waits("admission-a");
    store.handle.prepare("DELETE FROM tavi_devices WHERE id = 'hall'").run();
    expect(purposes.current(HALL)).toBeUndefined();
    // Another device of that name has nothing of it.
    device("hall");
    save(HALL, "New.");
    next("a", "yes", "approval");
    expect(under("yes")).toBeUndefined();
    written("b", "ana");
    const place = purposes.placeOf("b") as HeldPlace;
    save(place, "Hers.");
    store.handle.prepare("DELETE FROM tavi_messaging_conversation_tasks WHERE task_id = 'b'").run();
    expect(tasks.get("b")).toBeDefined();
    expect(purposes.current(place)).toBeUndefined();
  });

  it("takes over what the chat that each place goes on in was given, once, and leaves every other chat its own", () => {
    const db = new Database(":memory:");
    try {
      runMigrations(
        db,
        MIGRATIONS.slice(
          0,
          MIGRATIONS.findIndex(({ id }) => id === "0064_place_purposes"),
        ),
      );
      db.pragma("foreign_keys = OFF");
      db.prepare(DEVICE).run("hall", "hall", "hall", "Hall", "hall", at(0));
      const task = db.prepare(
        `INSERT INTO tavi_tasks (task_id, workspace_id, principal_id, thread_id, status, operation_key, origin, chat_kind, created_at, updated_at, execution_policy_json)
         VALUES (?, 'default', ?, ?, 'completed', ?, ?, ?, ?, ?, '{}')`,
      );
      const words = db.prepare("INSERT INTO tavi_chat_instructions (task_id, revision, text, author, recorded_at) VALUES (?, ?, ?, ?, ?)");
      const chat = (id: string, minute: number, { key = id, origin = "ipc", kind = null as string | null, by = "operator" } = {}) => {
        task.run(id, by, `thread-${id}`, key, origin, kind, at(minute), at(minute));
        words.run(id, 1, `Of ${id}.`, BY, at(minute));
      };
      const mapped = db.prepare(
        "INSERT INTO tavi_messaging_conversation_tasks (connection_id, external_conversation_id, epoch, active, task_id, created_at) VALUES (?, ?, 0, ?, ?, ?)",
      );
      chat("plain", 1);
      chat("before", 2, { key: "device:hall:1" });
      chat("now", 3, { key: "device:hall:2", by: "maya" });
      words.run("now", 2, "Of now, better.", "person:maya", at(4));
      chat("removed", 3, { key: "device:gone:1" });
      chat("ana", 5, { origin: "messaging" });
      mapped.run("tg", "ana", 1, "ana", at(5));
      chat("ended", 5, { origin: "messaging" });
      mapped.run("tg", "old", 0, "ended", at(5));
      chat("home", 6, { origin: "messaging", kind: "home" });
      mapped.run("tg", "dm", 1, "home", at(6));
      runMigrations(db, MIGRATIONS);
      const purposes = new SqlitePlacePurposesRepository(
        () => db,
        (work) => work(),
      );
      const place = purposes.placeOf("ana") as HeldPlace;
      expect(purposes.history({ ...HALL, principalId: "maya" }, 10)).toEqual([
        { revision: 1, text: "Of now, better.", author: "person:maya", recordedAt: at(4) },
      ]);
      expect(purposes.current(place)?.text).toBe("Of ana.");
      expect(db.prepare("SELECT count(*) FROM tavi_place_purposes").pluck().get()).toBe(2);
      const own = db
        .prepare(
          "SELECT task_id, text FROM tavi_chat_instructions c WHERE revision = (SELECT max(revision) FROM tavi_chat_instructions o WHERE o.task_id = c.task_id) ORDER BY task_id",
        )
        .all() as { readonly task_id: string; readonly text: string }[];
      expect(own.filter(({ text }) => text === "").map(({ task_id }) => task_id)).toEqual(["ana", "now"]);
      expect(own.filter(({ text }) => text !== "").map(({ text }) => text)).toEqual([
        "Of before.",
        "Of ended.",
        "Of home.",
        "Of plain.",
        "Of removed.",
      ]);
    } finally {
      db.close();
    }
  });
});
