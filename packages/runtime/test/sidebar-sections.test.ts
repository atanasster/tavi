import { HOUSEHOLD_PRINCIPAL_ID, SIDEBAR_PINNED_MAX, type TaskSection } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { ADMIN, later, sidebarHomes } from "./support/sidebar.js";

/** Which part of the sidebar each chat is in, and what the whole sidebar is told at once. */

const opened = sidebarHomes();
const DEFAULT = "default";

/** A home with one chat of each sort. */
function furnished() {
  const home = opened();
  const { add, converse, serve, repositories, store } = home;
  repositories.people.add({ workspaceId: DEFAULT, principalId: "p-sam", name: "Sam", role: "member", state: "active", now: later(0) });
  serve("hall");
  add("home", 1, { chatKind: "home" });
  add("trip", 2);
  add("side", 3, { chatKind: "side", parentChatId: "trip" });
  add("run", 4, { chatKind: "run", origin: "cli" });
  add("reminded", 5, { origin: "reminder" });
  add("planned", 6, { schedule: "daily" });
  add("kitchen", 7, { key: "device:hall:1", principalId: HOUSEHOLD_PRINCIPAL_ID });
  add("shared", 8);
  repositories.tasks.share({ taskId: "shared", by: "operator", with: ["p-sam"], now: later(8) });
  add("own-telegram", 9, { origin: "messaging" });
  converse("own-telegram", "me", "direct");
  add("maya", 10, { origin: "messaging", principalId: "p-maya" });
  converse("maya", "maya", "direct");
  add("family", 11, { origin: "messaging" });
  converse("family", "family", "group");
  add("sams", 12, { principalId: "p-sam" });
  const sections = (viewer: Parameters<typeof store.listTaskSessions>[1]): Record<string, TaskSection | undefined> =>
    Object.fromEntries(store.listTaskSessions({ workspaceId: DEFAULT }, viewer).rows.map((row) => [row.taskId, row.section]));
  return { ...home, sections };
}

describe("the section of a chat", () => {
  it("is by what it is and who is in it, for whoever asks", () => {
    const { sections } = furnished();
    expect(sections({ accounts: true })).toEqual({
      home: "home",
      trip: "mine",
      side: "mine",
      run: "automatic",
      reminded: "automatic",
      planned: "automatic",
      kitchen: "devices",
      shared: "shared",
      "own-telegram": "mine",
      maya: "people",
      family: "people",
      sams: "people",
    });
    expect(sections({ reader: "p-sam", accounts: true })).toEqual({ shared: "shared", sams: "mine" });
  });

  it("is never Shared while nobody else has an account", () => {
    const { sections } = furnished();
    expect(sections({})).toMatchObject({ shared: "mine", kitchen: "devices" });
  });

  it("is Automatic for a routine's run, wherever the routine was begun", () => {
    const { add, store, row } = opened();
    add("run", 1, { origin: "web" });
    store.handle.pragma("foreign_keys = OFF");
    store.handle
      .prepare(
        `INSERT INTO tavi_routine_runs (run_id, routine_id, workspace_id, principal_id, occurrence_key, revision, snapshot_json, mode, task_id, status, claimed_at, data_json)
         VALUES ('r', 'news', 'default', 'operator', 'o', 1, '{}', 'live', 'run', 'completed', ?, '{}')`,
      )
      .run(later(1));
    expect(row("run")).toMatchObject({ section: "automatic", place: { kind: "routine", id: "news" } });
  });
});

describe("a conversation in People", () => {
  it("is called by whose it is, or by its room, and is found by that", () => {
    const { listed, row, store } = furnished();
    // Nobody named them: their words are all there is.
    expect(row("maya")).toMatchObject({ title: "Prompt maya", titleSource: "prompt" });
    store.handle
      .prepare(
        `INSERT INTO tavi_messaging_identity_bindings (connection_id, external_sender_id, workspace_id, principal_id, approved_by, created_at, display_name)
         VALUES ('telegram-default', 'maya', 'default', 'p-maya', 'operator', 'x', 'Maya'), ('telegram-default', 'me', 'default', 'operator', 'operator', 'x', 'Me')`,
      )
      .run();
    store.handle
      .prepare(
        `INSERT INTO tavi_channel_rooms (connection_id, conversation_id, workspace_id, label, trigger_json, members, intro_state, created_at, updated_at)
         VALUES ('telegram-default', 'family', 'default', 'The family', '{}', 'bound', 'sent', 'x', 'x')`,
      )
      .run();
    expect(row("maya")).toMatchObject({ title: "Maya", titleSource: "conversation" });
    expect(row("family")).toMatchObject({ title: "The family", titleSource: "conversation" });
    // One's own is not called by one's own name.
    expect(row("own-telegram")).toMatchObject({ title: "Prompt own-telegram" });
    expect(listed({ query: "maya" }).map(({ taskId }) => taskId)).toEqual(["maya"]);
    store.handle.prepare("UPDATE tavi_tasks SET title_override = 'Neighbour' WHERE task_id = 'maya'").run();
    expect(row("maya")).toMatchObject({ title: "Neighbour", titleSource: "reader" });
  });

  it("goes by the name of their account where the channel has none", () => {
    const { add, converse, row, repositories } = opened();
    repositories.people.add({ workspaceId: DEFAULT, principalId: "p-leo", name: "Leo", role: "member", state: "active", now: later(0) });
    add("leo", 1, { origin: "messaging", principalId: "p-leo" });
    converse("leo", "leo", "direct");
    expect(row("leo")?.title).toBe("Leo");
  });
});

describe("a list of one section", () => {
  it("has its rows alone, a page at a time", () => {
    const { store, add } = opened();
    for (let each = 0; each < 5; each += 1) add(`mine-${String(each)}`, each);
    add("run", 9, { chatKind: "run" });
    const ask = { workspaceId: DEFAULT, section: "mine", limit: 3 } as const;
    const first = store.listTaskSessions(ask);
    expect(first.rows.map(({ taskId }) => taskId)).toEqual(["mine-4", "mine-3", "mine-2"]);
    expect(store.listTaskSessions({ ...ask, cursor: first.nextCursor }).rows.map(({ taskId }) => taskId)).toEqual(["mine-1", "mine-0"]);
    expect(() => store.listTaskSessions({ ...ask, section: "people", cursor: first.nextCursor })).toThrow(/cursor/);
  });

  it("has one row for a schedule, its last run, and each of its runs when that is asked", () => {
    const { store, add, ask } = opened();
    for (let each = 0; each < 5; each += 1) add(`run-${String(each)}`, each, { schedule: "daily" });
    add("other", 9, { schedule: "weekly" });
    const page = (filters: object) => store.listTaskSessions({ workspaceId: DEFAULT, section: "automatic", ...filters });
    const first = page({ onePerPlace: true, limit: 1 });
    expect(first.rows.map(({ taskId }) => taskId)).toEqual(["other"]);
    // The next page begins no older run of what the first one showed.
    expect(page({ onePerPlace: true, limit: 1, cursor: first.nextCursor }).rows.map(({ taskId }) => taskId)).toEqual(["run-4"]);
    expect(page({ of: { kind: "schedule", id: "daily" } }).rows).toHaveLength(5);
    // One that needs the person stands for all of them.
    ask("run-1", 20);
    expect(page({ onePerPlace: true }).rows.map(({ taskId }) => taskId)).toEqual(["other", "run-1"]);
  });

  it("has a device's earlier chats, and those of a device that is not one's own any more", () => {
    const { store, add, serve, repositories } = opened();
    serve("hall");
    serve("desk");
    add("first", 1, { key: "device:hall:1" });
    add("second", 2, { key: "device:hall:2" });
    add("third", 3, { key: "device:desk:1" });
    const ids = (filters: object) => store.listTaskSessions({ workspaceId: DEFAULT, ...filters }).rows.map(({ taskId }) => taskId);
    expect(ids({ of: { kind: "device", id: "hall" } })).toEqual(["second", "first"]);
    repositories.devices.remove("desk", later(4));
    const rows = store.listTaskSessions({ workspaceId: DEFAULT, section: "devices" }).rows;
    expect(rows.map(({ taskId, place }) => [taskId, place])).toEqual([
      ["third", { kind: "chat", id: "third" }],
      ["second", { kind: "device", id: "hall" }],
      ["first", { kind: "chat", id: "first" }],
    ]);
    expect(store.listTaskSessions({ taskIds: ["first"] }).rows[0]).toMatchObject({ deviceId: "hall", section: "devices" });
  });
});

describe("the sidebar's one answer", () => {
  it("has each device's chat of now, as the list has it, whichever of its chats was touched last", () => {
    const { store, add, listed, serve } = opened();
    for (const id of ["hall", "hall-2"]) serve(id);
    add("hall-old", 1, { key: "device:hall:1" });
    add("hall-now", 2, { key: "device:hall:2" });
    add("other", 3, { key: "device:hall-2:1" });
    add("gone", 4, { key: "device:attic:1" });
    // Begun at once, and one whose key is no device's.
    add("twin", 3, { key: "device:hall-2:2" });
    add("odd", 5, { key: "device:hall:a:b" });
    store.handle.prepare("UPDATE tavi_tasks SET updated_at = ? WHERE task_id = 'hall-old'").run(later(9));
    const { rows } = store.sidebarChats(DEFAULT).chats;
    expect(rows.map(({ taskId, place }) => [taskId, place?.id]).toSorted()).toEqual([
      ["hall-now", "hall"],
      ["odd", "odd"],
      ["twin", "hall-2"],
    ]);
    // Asked one row a place, and row by row, the places are the same.
    const placesOf = (filters: object) => Object.fromEntries(listed(filters).map(({ taskId, place }) => [taskId, place]));
    expect(placesOf({ onePerPlace: true })).toEqual(placesOf({}));
  });

  it("keeps one's own Home, though it was archived once", () => {
    const { store, add, sidebar, listed } = opened();
    add("home", 1, { chatKind: "home" });
    sidebar.mark(ADMIN, [{ kind: "chat", id: "home" }], { archived: true }, later(2));
    expect(store.sidebarChats(DEFAULT).chats).toMatchObject({ home: "home", archived: 0 });
    expect(listed({ archived: "only" })).toEqual([]);
  });

  it("has a chat pinned past the most that stand on top in its own section", () => {
    const { store, add, sidebar } = opened();
    const ids = Array.from({ length: SIDEBAR_PINNED_MAX + 1 }, (_, each) => `pin-${String(each)}`);
    for (const [each, id] of ids.entries()) add(id, each);
    sidebar.mark(
      ADMIN,
      ids.map((id) => ({ kind: "chat" as const, id })),
      { pinned: true },
      later(90),
    );
    const { pinned, sections } = store.sidebarChats(DEFAULT).chats;
    expect(pinned).toHaveLength(SIDEBAR_PINNED_MAX);
    expect(sections.mine).toMatchObject({ first: ["pin-0"], total: 1 });
  });

  it("has the first of each section, and how many there are", () => {
    const { store, add, sidebar } = opened();
    for (let each = 0; each < 9; each += 1) add(`mine-${String(each)}`, each);
    add("run", 20, { chatKind: "run" });
    sidebar.mark(ADMIN, [{ kind: "chat", id: "mine-0" }], { pinned: true, read: true }, later(30));
    sidebar.mark(ADMIN, [{ kind: "chat", id: "mine-1" }], { archived: true }, later(30));
    sidebar.mark(ADMIN, [{ kind: "chat", id: "mine-2" }], { read: true }, later(30));
    const { chats } = store.sidebarChats(DEFAULT);
    expect(chats.sections.mine).toEqual({
      first: ["mine-8", "mine-7", "mine-6", "mine-5", "mine-4", "mine-3"],
      total: 7,
      needs: 0,
      unread: 6,
    });
    expect(chats.sections.automatic).toMatchObject({ first: ["run"], total: 1 });
    expect(chats).toMatchObject({ pinned: ["mine-0"], needs: [], needsTotal: 0, archived: 1 });
    // Each chat that is named is there once, and none that is not.
    expect(chats.rows.map(({ taskId }) => taskId).sort()).toEqual(
      ["mine-0", "mine-3", "mine-4", "mine-5", "mine-6", "mine-7", "mine-8", "run"].sort(),
    );
  });

  it("has what needs the person however far down it is, archived or folded", () => {
    const { store, add, ask, sidebar } = opened();
    add("old", 1);
    ask("old", 1);
    for (let each = 2; each < 12; each += 1) add(`mine-${String(each)}`, each);
    sidebar.mark(ADMIN, [{ kind: "chat", id: "old" }], { archived: true }, later(30));
    const { chats } = store.sidebarChats(DEFAULT);
    expect(chats.needs).toEqual(["old"]);
    expect(chats.sections.mine).toMatchObject({ total: 11, needs: 1 });
    expect(chats.rows.find(({ taskId }) => taskId === "old")).toMatchObject({ needs: ["approval"], archived: true });
  });

  it("is each person's own", () => {
    const { store, sidebar } = furnished();
    sidebar.mark({ workspaceId: DEFAULT, principalId: "p-sam" }, [{ kind: "chat", id: "shared" }], { pinned: true }, later(30));
    const sams = store.sidebarChats(DEFAULT, { reader: "p-sam", accounts: true }).chats;
    expect(sams).toMatchObject({ pinned: ["shared"], sections: { mine: { first: ["sams"] }, shared: { total: 0 } } });
    expect(sams.home).toBeUndefined();
    expect(sams.rows).toHaveLength(2);
    // An admin has what was said to the household's devices, and theirs is their own Home.
    const admins = store.sidebarChats(DEFAULT, { reader: "operator", household: true, accounts: true }).chats;
    expect(admins.home).toBe("home");
    expect(admins.pinned).toEqual([]);
    expect(admins.rows.find(({ taskId }) => taskId === "kitchen")).toMatchObject({ deviceId: "hall", section: "devices" });
    expect(admins.rows.map(({ taskId }) => taskId)).not.toContain("sams");
  });

  it("says how a device nobody spoke to is marked", () => {
    const { store, sidebar, serve } = opened();
    serve("hall");
    serve("desk");
    sidebar.mark(ADMIN, [{ kind: "device", id: "hall" }], { pinned: true }, later(1));
    sidebar.mark(ADMIN, [{ kind: "device", id: "desk" }], { archived: true }, later(1));
    expect(store.sidebarChats(DEFAULT).devices).toEqual({ hall: { pinned: true }, desk: { archived: true } });
  });
});
