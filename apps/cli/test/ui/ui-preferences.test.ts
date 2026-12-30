import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { HOUSEHOLD_PRINCIPAL_ID, SIDEBAR_MARK_LIMIT, type SidebarChange, type SidebarPlace } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChatViewer } from "../../src/features/tasks/access.js";
import { takeOverFormerMarks, uiPreferencesCommand } from "../../src/features/ui/preferences.js";
import { SqliteStore } from "../support/database-fixture.js";
import { fixturePromptPolicy } from "../support/prompt-policy.js";

/** The marks and the layout of the sidebar as a page asks for them, and those of an earlier release's files. */

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

const NOW = "2099-01-01T00:00:00.000Z";
const viewer = (principalId: string, ownOnly = principalId !== "operator"): ChatViewer => ({
  principalOf: (workspaceId) => (workspaceId === "default" ? principalId : undefined),
  ownOnly,
  admin: principalId === "operator",
});

async function opened() {
  const store = await SqliteStore.open({ databasePath: ":memory:", inMemory: true });
  const { repositories } = store.asPort();
  const chat = async (id: string, principalId = "operator", operationKey = id): Promise<void> => {
    await repositories.tasks.admit({
      prompt: fixturePromptPolicy,
      workspaceId: "default",
      principalId,
      operationKey,
      kind: "start",
      intent: { prompt: id },
      checkpointNamespace: "",
      now: NOW,
      newTaskId: id,
      newThreadId: `thread-${id}`,
      newAdmissionId: `admission-${id}`,
    });
  };
  for (const id of ["hall", "desk"])
    await repositories.devices.add({ id, handle: id, name: id, area: null, about: null, approves: false }, NOW);
  const holders: Record<string, string> = { hall: HOUSEHOLD_PRINCIPAL_ID, desk: "operator" };
  const ask = async (who: ChatViewer, input: Parameters<typeof uiPreferencesCommand>[1]) =>
    await uiPreferencesCommand({ viewer: who, repositories, holderOf: (id) => holders[id], now: () => NOW }, input);
  const mark = async (who: ChatViewer, places: SidebarPlace[], change: SidebarChange = { pinned: true }) =>
    await ask(who, { action: "mark", workspaceId: "default", places, change });
  const pinned = async (reader: string) =>
    (await store.listTaskSessions({ workspaceId: "default", pinned: true }, { marksOf: reader })).rows.map(({ taskId }) => taskId);
  return { store, repositories, chat, ask, mark, pinned };
}

const place = (id: string, kind: SidebarPlace["kind"] = "chat"): SidebarPlace => ({ kind, id });

describe("ui-preferences", () => {
  it("answers a layout as it comes until somebody says, and keeps each person's apart", async () => {
    const { ask } = await opened();
    const [admin, sam] = [viewer("operator"), viewer("p-sam")];
    const get = { action: "get", workspaceId: "default" } as const;
    expect(await ask(admin, get)).toEqual({ ok: true, result: { layout: {} } });
    const layout = { folded: ["devices" as const], byRoom: false };
    expect(await ask(admin, { action: "layout", workspaceId: "default", layout })).toEqual({ ok: true, result: { layout } });
    expect(await ask(admin, get)).toEqual({ ok: true, result: { layout } });
    expect(await ask(sam, get)).toEqual({ ok: true, result: { layout: {} } });
    expect(await ask(sam, { ...get, workspaceId: "other" })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("marks what is there, passes over a chat that is gone, and says so when none is", async () => {
    const { chat, mark, pinned } = await opened();
    await chat("trip");
    expect(await mark(viewer("operator"), [place("gone"), place("trip")])).toEqual({ ok: true, result: { marked: 1 } });
    expect(await pinned("operator")).toEqual(["trip"]);
    expect(await pinned("p-sam")).toEqual([]);
    expect(await mark(viewer("operator"), [place("gone")])).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("marks as many at once as a page may name, asking the store for one after another", async () => {
    const { chat, mark, repositories } = await opened();
    const ids = Array.from({ length: SIDEBAR_MARK_LIMIT }, (_, n) => `c${String(n)}`);
    for (const id of ids) await chat(id);
    const { sidebar } = repositories;
    const { chatIn } = sidebar;
    let [now, most] = [0, 0];
    vi.spyOn(sidebar, "chatIn").mockImplementation(async (...asked) => {
      most = Math.max(most, (now += 1));
      return await chatIn.apply(sidebar, asked).finally(() => (now -= 1));
    });
    const marked = await mark(
      viewer("operator"),
      ids.map((id) => place(id)),
      { archived: true },
    );
    expect(marked).toEqual({ ok: true, result: { marked: SIDEBAR_MARK_LIMIT } });
    expect(most).toBe(1);
  });

  it("answers somebody else's chat as it answers none", async () => {
    const { chat, mark, store } = await opened();
    await chat("trip");
    const [theirs, none] = [await mark(viewer("p-sam"), [place("trip")]), await mark(viewer("p-sam"), [place("nope")])];
    expect(JSON.stringify(theirs).replaceAll("trip", "nope")).toBe(JSON.stringify(none));
    expect(store.handle.prepare("SELECT count(*) FROM tavi_sidebar_marks").pluck().get()).toBe(0);
  });

  it("lets anybody at home mark the household's device, spoken to or not, and nobody another's", async () => {
    const { chat, mark, pinned } = await opened();
    expect(await mark(viewer("p-sam"), [place("hall", "device")])).toMatchObject({ ok: true });
    await chat("speaks", HOUSEHOLD_PRINCIPAL_ID, "device:hall:1");
    expect(await pinned("p-sam")).toEqual(["speaks"]);
    expect(await mark(viewer("p-sam"), [place("desk", "device")])).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await mark(viewer("operator"), [place("desk", "device")])).toMatchObject({ ok: true });
    expect(await mark(viewer("operator"), [place("unknown", "device")])).toMatchObject({ ok: false });
  });

  it("lets whoever's a device was mark the chat they had there, until somebody else speaks to it", async () => {
    const { chat, mark, pinned } = await opened();
    await chat("sams", "p-sam", "device:desk:1");
    expect(await mark(viewer("p-sam"), [place("desk", "device")])).toMatchObject({ ok: true });
    expect(await pinned("p-sam")).toEqual(["sams"]);
  });
});

describe("the files of an earlier release", () => {
  const name = (id: string): string => sha256Hex(id).slice(0, 32);
  const people = [
    { workspaceId: "default", principalId: "operator", primary: true },
    { workspaceId: "default", principalId: "p-sam", primary: false },
    { workspaceId: "default", principalId: "p-ana", primary: false },
  ];

  it("are read once, each person's own, and one nobody can read is set aside", async () => {
    const { chat, repositories, pinned } = await opened();
    for (const id of ["trip", "bills"]) await chat(id);
    await chat("sams", "p-sam");
    const directory = directories.create("tavi-sidebar-");
    const own = join(directory, "ui", name("default"));
    mkdirSync(own, { recursive: true });
    writeFileSync(`${own}.json`, JSON.stringify({ pins: ["trip", "gone"], archived: ["bills"], seen: {} }));
    writeFileSync(join(own, `${name("p-sam")}.json`), JSON.stringify({ pins: ["sams"], archived: [], seen: {} }));
    writeFileSync(join(own, `${name("p-ana")}.json`), "broken");
    const warned: unknown[] = [];
    const takeOver = async () =>
      await takeOverFormerMarks({
        dataDirectory: directory,
        sidebar: repositories.sidebar,
        people: async () => people,
        now: () => NOW,
        warn: (message) => warned.push(message),
      });
    await takeOver();
    expect([await pinned("operator"), await pinned("p-sam")]).toEqual([["trip"], ["sams"]]);
    expect(existsSync(`${own}.json`)).toBe(false);
    expect(readdirSync(own)).toEqual([`${name("p-ana")}.json.unreadable`]);
    expect(warned).toHaveLength(1);
    // The next start finds nothing to take over, and puts back nothing that was changed since.
    await repositories.sidebar.mark({ workspaceId: "default", principalId: "operator" }, [place("trip")], { pinned: false }, NOW);
    await takeOver();
    expect(await pinned("operator")).toEqual([]);
    expect(warned).toHaveLength(1);
  });

  it("are not looked for where there never were any", async () => {
    const { repositories } = await opened();
    const directory = directories.create("tavi-sidebar-");
    await takeOverFormerMarks({
      dataDirectory: directory,
      sidebar: repositories.sidebar,
      people: async () => expect.unreachable(),
      now: () => NOW,
      warn: () => expect.unreachable(),
    });
    expect(readdirSync(directory)).toEqual([]);
  });
});
