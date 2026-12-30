import { EVERYONE_AT_HOME, HOUSEHOLD_PRINCIPAL_ID, type SidebarPlace } from "@tavi/contracts";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

import { MIGRATIONS, runMigrations, SIDEBAR_MARKS_MIGRATION } from "../src/persistence/migrations.js";
import { ADMIN, later, SAM, sidebarHomes } from "./support/sidebar.js";

/** What each person marked in the sidebar: kept on the place a chat is in, and read back with the list. */

const opened = sidebarHomes();

const chat = (id: string): SidebarPlace => ({ kind: "chat", id });

describe("a mark on a chat", () => {
  it("is one person's: nobody else sees it, or changes it", () => {
    const { sidebar, add, store, repositories } = opened();
    add("trip", 1);
    expect(repositories.tasks.share({ taskId: "trip", by: "operator", with: [EVERYONE_AT_HOME], now: later(1) })).toBe("shared");
    sidebar.mark(ADMIN, [chat("trip")], { pinned: true, read: true }, later(2));
    const of = (reader: string) => store.listTaskSessions({ workspaceId: "default" }, { reader }).rows[0];
    expect(of("operator")).toMatchObject({ taskId: "trip", place: chat("trip"), pinned: true });
    expect(of("operator")).not.toHaveProperty("unread");
    expect(of("p-sam")).toMatchObject({ taskId: "trip", unread: true });
    expect(of("p-sam")).not.toHaveProperty("pinned");
    sidebar.mark(SAM, [chat("trip")], { archived: true }, later(3));
    expect(of("operator")).toMatchObject({ pinned: true });
    expect(of("operator")).not.toHaveProperty("archived");
  });

  it("puts away what is pinned and brings back what is archived, by the later word", () => {
    const { sidebar, add, row } = opened();
    add("trip", 1);
    sidebar.mark(ADMIN, [chat("trip")], { pinned: true }, later(2));
    sidebar.mark(ADMIN, [chat("trip")], { archived: true }, later(3));
    expect(row("trip")).toMatchObject({ archived: true });
    expect(row("trip")).not.toHaveProperty("pinned");
    sidebar.mark(ADMIN, [chat("trip")], { pinned: true }, later(4));
    expect(row("trip")).toMatchObject({ pinned: true });
    expect(row("trip")).not.toHaveProperty("archived");
  });

  it("keeps what two pages change at once: each says only what it changed", () => {
    const { sidebar, add, row } = opened();
    add("a", 1);
    add("b", 2);
    sidebar.mark(ADMIN, [chat("a")], { pinned: true }, later(3));
    sidebar.mark(ADMIN, [chat("b")], { archived: true }, later(3));
    expect([row("a")?.pinned, row("b")?.archived]).toEqual([true, true]);
  });

  it("is read up to what the page had, and unread again when something is said or somebody asks", () => {
    const { sidebar, add, row, store } = opened();
    add("trip", 1);
    expect(row("trip")?.unread).toBe(true);
    sidebar.mark(ADMIN, [chat("trip")], { read: true, upTo: later(1) }, later(9));
    expect(row("trip")).not.toHaveProperty("unread");
    store.handle.prepare("UPDATE tavi_tasks SET updated_at = ? WHERE task_id = 'trip'").run(later(5));
    expect(row("trip")?.unread).toBe(true);
    sidebar.mark(ADMIN, [chat("trip")], { read: true, upTo: later(5) }, later(9));
    // A page that was behind takes nothing back.
    sidebar.mark(ADMIN, [chat("trip")], { read: true, upTo: later(1) }, later(9));
    expect(row("trip")).not.toHaveProperty("unread");
    sidebar.mark(ADMIN, [chat("trip")], { read: false }, later(10));
    expect(row("trip")?.unread).toBe(true);
    // One still being answered is not news yet.
    store.handle.prepare("UPDATE tavi_tasks SET status = 'running' WHERE task_id = 'trip'").run();
    expect(row("trip")).not.toHaveProperty("unread");
  });

  it("leaves what was there before there were marks as read", () => {
    const { add, row, store } = opened();
    add("trip", 1);
    store.handle.prepare("UPDATE tavi_tasks SET updated_at = '2026-01-01T00:00:00.000Z'").run();
    expect(row("trip")).not.toHaveProperty("unread");
  });

  it("goes with the chat, whoever's it is", () => {
    const { sidebar, add, store } = opened();
    add("trip", 1);
    add("other", 2);
    for (const whose of [ADMIN, SAM]) sidebar.mark(whose, [chat("trip"), chat("other")], { pinned: true }, later(3));
    store.handle.prepare("DELETE FROM tavi_admissions WHERE task_id = 'trip'").run();
    store.handle.prepare("DELETE FROM tavi_tasks WHERE task_id = 'trip'").run();
    expect(store.handle.prepare("SELECT DISTINCT subject_id FROM tavi_sidebar_marks").pluck().all()).toEqual(["other"]);
  });
});

describe("a mark on a place", () => {
  it("is still on a device once it begins another chat, and the chat before it is one of its own", () => {
    const { repositories, sidebar, add, row, serve } = opened();
    serve("hall");
    serve("hall-2");
    add("first", 1, { key: "device:hall:1" });
    // Another device whose id begins the same is another place.
    add("other", 2, { key: "device:hall-2:1" });
    expect(row("first")?.place).toEqual({ kind: "device", id: "hall" });
    expect(row("other")?.place).toEqual({ kind: "device", id: "hall-2" });
    sidebar.mark(ADMIN, [{ kind: "device", id: "hall" }], { pinned: true }, later(3));
    add("second", 4, { key: "device:hall:2" });
    expect(row("second")).toMatchObject({ pinned: true, place: { kind: "device", id: "hall" } });
    expect(row("first")?.place).toEqual(chat("first"));
    expect(row("first")).not.toHaveProperty("pinned");
    expect(row("first")).not.toHaveProperty("unread");
    expect(sidebar.chatIn("default", { kind: "device", id: "hall" })).toBe("second");
    // What is said to a device was heard there.
    expect(row("second")).not.toHaveProperty("unread");
    // Once it is served no more, its last chat is one as any other, which can be marked by itself.
    repositories.devices.remove("hall", later(5));
    expect(row("second")).not.toHaveProperty("pinned");
    expect(row("second")?.place).toEqual(chat("second"));
  });

  it("is still on a conversation after /new, and names no number of it", () => {
    const { repositories, sidebar, add, row, converse } = opened();
    add("before", 1, { origin: "messaging" });
    converse("before", "+359888123456");
    const place = row("before")?.place;
    expect(place?.kind).toBe("conversation");
    expect(place?.id).not.toContain("359888");
    sidebar.mark(ADMIN, [place!], { pinned: true, read: true }, later(2));
    repositories.messagingConversations.reset("telegram-default", "+359888123456", later(3));
    add("after", 4, { origin: "messaging" });
    converse("after", "+359888123456");
    expect(row("after")).toMatchObject({ place, pinned: true });
    expect(row("before")?.place).toEqual(chat("before"));
    expect(row("before")).not.toHaveProperty("unread");
    expect(row("after")?.unread).toBe(true);
    sidebar.mark(ADMIN, [chat("before")], { read: false }, later(5));
    expect(row("before")?.unread).toBe(true);
    expect(sidebar.chatIn("default", place!)).toBe("after");
    // Another workspace finds nothing there.
    expect(sidebar.chatIn("other", place!)).toBeUndefined();
    // Another conversation is another place.
    add("somebody", 5, { origin: "messaging" });
    converse("somebody", "+359888000000");
    expect(row("somebody")?.place?.id).not.toBe(place?.id);
  });

  it("gives the conversations there were a place of their own as it is brought up to date", () => {
    const db = new Database(":memory:");
    try {
      const at = MIGRATIONS.findIndex(({ id }) => id === SIDEBAR_MARKS_MIGRATION);
      runMigrations(db, MIGRATIONS.slice(0, at));
      db.pragma("foreign_keys = OFF");
      const insert = db.prepare(
        "INSERT INTO tavi_messaging_conversation_tasks (connection_id, external_conversation_id, epoch, active, task_id, created_at) VALUES ('tg', ?, ?, ?, ?, 'x')",
      );
      insert.run("one", 0, 0, "a");
      insert.run("one", 1, 1, "b");
      insert.run("two", 0, 1, "c");
      runMigrations(db, MIGRATIONS);
      const places = db.prepare("SELECT place_id FROM tavi_messaging_conversation_tasks ORDER BY task_id").pluck().all();
      expect(places[0]).toMatch(/^[0-9a-f]{32}$/);
      expect(places[0]).toBe(places[1]);
      expect(places[2]).not.toBe(places[0]);
    } finally {
      db.close();
    }
  });
});

describe("a device that could not answer", () => {
  it("is news until its person has looked, and its chats before that are not", () => {
    const { store, sidebar, add, row, listed, serve } = opened();
    const fail = (id: string) => store.handle.prepare("UPDATE tavi_tasks SET status = 'failed' WHERE task_id = ?").run(id);
    serve("hall");
    add("before", 1, { key: "device:hall:1" });
    fail("before");
    expect(row("before")).toMatchObject({ status: "failed", unread: true });
    add("now", 2, { key: "device:hall:2" });
    fail("now");
    expect(listed({ unread: true }).map(({ taskId }) => taskId)).toEqual(["now"]);
    expect(store.sidebarChats("default").chats.rows).toMatchObject([{ taskId: "now", unread: true }]);
    sidebar.mark(ADMIN, [{ kind: "device", id: "hall" }], { read: true, upTo: later(2) }, later(3));
    expect(row("now")).not.toHaveProperty("unread");
  });
});

describe("a chat whose record is damaged", () => {
  it("is named in words, by the list and by the sidebar", () => {
    const { store, add, listed } = opened();
    add("trip", 1);
    add("broken", 2);
    store.handle.pragma("ignore_check_constraints = ON");
    store.handle.prepare("UPDATE tavi_tasks SET created_at = 'yesterday' WHERE task_id = 'broken'").run();
    const said = expect.objectContaining({
      message: "The chats could not be listed: what is kept of broken is damaged (createdAt)",
      i18n: { key: "error.task.listUnreadable", params: { taskId: "broken", field: "createdAt" } },
    });
    expect(() => listed()).toThrow(said);
    expect(() => store.sidebarChats("default")).toThrow(said);
  });
});

describe("the list, by its marks", () => {
  it("fills a page though five hundred are archived, and finds those apart", () => {
    const { sidebar, add, store } = opened();
    for (let n = 0; n < 60; n += 1) add(`kept-${n}`, n);
    for (let n = 0; n < 500; n += 1) add(`gone-${n}`, 100 + n);
    for (let from = 0; from < 500; from += 200)
      sidebar.mark(
        ADMIN,
        Array.from({ length: Math.min(200, 500 - from) }, (_, n) => chat(`gone-${from + n}`)),
        { archived: true },
        later(900),
      );
    const page = store.listTaskSessions({ workspaceId: "default", archived: "no", limit: 50 });
    expect(page.rows).toHaveLength(50);
    expect(page.rows.every(({ taskId }) => taskId.startsWith("kept-"))).toBe(true);
    const next = store.listTaskSessions({ workspaceId: "default", archived: "no", limit: 50, cursor: page.nextCursor! });
    expect(next.rows).toHaveLength(10);
    expect(store.listTaskSessions({ workspaceId: "default", archived: "only", limit: 100 }).rows).toHaveLength(100);
    // A cursor is one list's, and one person's: another's marks make another list.
    const other = { workspaceId: "default", limit: 50, cursor: page.nextCursor! } as const;
    expect(() => store.listTaskSessions({ ...other, archived: "only" })).toThrow(/cursor/);
    expect(() => store.listTaskSessions({ ...other, archived: "no" }, { marksOf: "p-sam" })).toThrow(/cursor/);
  });

  it("keeps an archived chat that waits for the reader in sight", () => {
    const { sidebar, add, listed, store } = opened();
    add("asks", 1);
    sidebar.mark(ADMIN, [chat("asks")], { archived: true }, later(2));
    expect(listed({ archived: "no" })).toEqual([]);
    store.handle
      .prepare(
        "INSERT INTO tavi_artifacts(artifact_id,workspace_id,run_id,relative_path,content_type,byte_size,sha256,created_at,review_state) VALUES('artifact','default','asks','a','text/plain',1,'hash',?,'pending')",
      )
      .run(later(3));
    expect(listed({ archived: "no" })).toMatchObject([{ taskId: "asks", archived: true, needs: ["review"] }]);
  });

  it("lists only what is pinned, or what is not read", () => {
    const { sidebar, add, listed } = opened();
    for (const [n, id] of ["a", "b", "c"].entries()) add(id, n);
    sidebar.mark(ADMIN, [chat("a")], { pinned: true, read: true }, later(9));
    sidebar.mark(ADMIN, [chat("b")], { read: true }, later(9));
    expect(listed({ pinned: true }).map(({ taskId }) => taskId)).toEqual(["a"]);
    expect(listed({ unread: true }).map(({ taskId }) => taskId)).toEqual(["c"]);
  });
});

describe("the sidebar's first rows", () => {
  it("have a conversation once, however often it began anew, and its earlier chats on the section's page", () => {
    const { store, repositories, sidebar, add, ask, listed, converse } = opened();
    const PERSON = "+359888123456";
    for (const [at, id] of ["one", "two", "three", "now"].entries()) {
      if (at > 0) repositories.messagingConversations.reset("telegram-default", PERSON, later(at * 10));
      add(id, at * 10 + 1, { origin: "messaging", principalId: "p-sam" });
      converse(id, PERSON);
    }
    const people = () => store.sidebarChats("default").chats.sections.people;
    expect(people()).toMatchObject({ first: ["now"], total: 4 });
    expect(listed({ section: "people", onePerPlace: true }).map(({ taskId }) => taskId)).toEqual(["now", "three", "two", "one"]);
    // One that waits, or that somebody marked for later, is there like any other.
    sidebar.mark(ADMIN, [chat("two")], { read: false }, later(50));
    ask("one", 51);
    expect(people()?.first.toSorted()).toEqual(["now", "one", "two"]);
  });
});

describe("a search", () => {
  it("finds the chats that somebody of that name is in, and none for the reader's own name", () => {
    const { store, repositories, add, listed } = opened();
    const person = { workspaceId: "default", role: "member", state: "active", now: later(0) } as const;
    store.handle.prepare("UPDATE tavi_people SET name = 'Ana', name_key = 'ana' WHERE principal_id = 'operator'").run();
    repositories.people.add({ ...person, principalId: "p-maria", name: "Мария" });
    repositories.people.add({ ...person, principalId: "p-sam", name: "Sam" });
    add("trip", 1);
    add("alone", 2);
    add("sams", 3, { principalId: "p-sam" });
    repositories.tasks.addMember({ taskId: "trip", principalId: "p-sam", addedBy: "operator", addedAt: later(4) });
    const found = (query: string, reader?: string) => listed({ query }, reader).map(({ taskId }) => taskId);
    repositories.tasks.addMember({ taskId: "alone", principalId: "p-maria", addedBy: "operator", addedAt: later(5) });
    expect(found("sam", "operator")).toEqual(["trip"]);
    expect(found("мария", "operator")).toEqual(["alone"]);
    expect(found("\u200b", "operator")).toEqual([]);
    expect(found("ana", "operator")).toEqual([]);
    expect(found("ana", "p-sam")).toEqual(["trip"]);
  });
});

describe("a search for words", () => {
  it("finds them in capitals or not, in any alphabet, and takes nothing in them for a pattern", () => {
    const { add, listed } = opened();
    add("doctor", 1, { prompt: "НАПОМНИ ми за Лекаря" });
    add("menu", 2, { prompt: "Crème BRÛLÉE [draft] 50% * why?" });
    add("street", 3, { prompt: "Die Hauptstraße" });
    add("sign", 4, { prompt: "HAUPTSTRAẞE 5" });
    add("george", 5, { prompt: "ο Γιώργος" });
    const found = (query: string) => listed({ query }).map(({ taskId }) => taskId);
    for (const query of ["напомни", "НАПОМНИ", "лекаря", "Ми За"]) expect(found(query), query).toEqual(["doctor"]);
    for (const query of ["crème brûlée", "BRÛLÉE", "[DRAFT]", "50% *", "WHY?", "*", "ée [draft]", "ÉE [DRAFT] 50% * W"])
      expect(found(query), query).toEqual(["menu"]);
    for (const query of ["hauptstraße", "HAUPTSTRAẞE"]) expect(found(query), query).toEqual(["sign", "street"]);
    for (const query of ["γιώργος", "ΓΙΏΡΓΟΣ"]) expect(found(query), query).toEqual(["george"]);
    for (const query of ["d?aft", "[a-z]", "напомня", "cr*me", "é?[draft]", "br*é"]) expect(found(query), query).toEqual([]);
  });
});

describe("how the sidebar is laid out", () => {
  it("is each person's own, and as it comes until they say", () => {
    const { sidebar } = opened();
    expect(sidebar.layout(ADMIN)).toEqual({});
    sidebar.setLayout(ADMIN, { order: ["devices", "mine"], folded: ["people"] }, later(0));
    sidebar.setLayout(ADMIN, { folded: ["shared"] }, later(1));
    expect(sidebar.layout(ADMIN)).toEqual({ folded: ["shared"] });
    expect(sidebar.layout(SAM)).toEqual({});
  });

  it("is as it comes where what was saved is damaged, until they arrange it again", () => {
    const { store, sidebar } = opened();
    sidebar.setLayout(ADMIN, { folded: ["people"] }, later(0));
    store.handle.prepare("UPDATE tavi_sidebar_layout SET layout_json = '{\"folded\":7}'").run();
    expect(sidebar.layout(ADMIN)).toEqual({});
    sidebar.setLayout(ADMIN, { folded: ["shared"] }, later(1));
    expect(sidebar.layout(ADMIN)).toEqual({ folded: ["shared"] });
  });
});

describe("that the list was sorted anew", () => {
  it("is told to whoever had chats before it was", () => {
    const { add, store } = opened();
    const told = (marksOf: string) => store.sidebarChats("default", { marksOf }).chats.resorted;
    add("trip", -3_600);
    add("hers", 1, { principalId: "p-sam" });
    expect([told("operator"), told("p-sam"), told("p-new")]).toEqual([true, undefined, undefined]);
  });
});

describe("the marks of an earlier release", () => {
  it("go onto the places those chats are in, once, and leave out what is gone", () => {
    const { store, sidebar, add, row, serve, converse } = opened();
    serve("hall");
    add("trip", 1);
    add("mail", 2, { origin: "messaging" });
    converse("mail");
    add("hall", 3, { key: "device:hall:1", principalId: HOUSEHOLD_PRINCIPAL_ID });
    const former = { pins: ["mail", "gone"], archived: ["trip", "hall"], seen: { trip: later(1), gone: later(1) } };
    sidebar.takeOver(ADMIN, former, later(5));
    expect(row("mail")).toMatchObject({ pinned: true, place: { kind: "conversation" } });
    expect(row("trip")).toMatchObject({ archived: true });
    expect(row("trip")).not.toHaveProperty("unread");
    const marks = () => store.handle.prepare("SELECT * FROM tavi_sidebar_marks ORDER BY kind, subject_id").all();
    const once = marks();
    expect(once).toHaveLength(3);
    // What was marked since holds.
    sidebar.mark(ADMIN, [chat("trip")], { archived: false }, later(6));
    sidebar.takeOver(ADMIN, former, later(7));
    expect(marks()).toHaveLength(3);
    expect(row("trip")).not.toHaveProperty("archived");
  });
});
