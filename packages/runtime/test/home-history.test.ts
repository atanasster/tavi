import { homeHistoryKept, metersMoved, NO_HOME, withPlaces, type Home, type HomeHistoryBatch, type HomeHistoryMove } from "@tavi/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { SqliteStore } from "../src/persistence/store.js";

const stores: SqliteStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const AT = "2026-12-03T12:00:00.000Z";
const NOW = Date.parse(AT) / 1_000;
const DAY = 86_400;
const HALL = { sensor: "ha:home/hall", is: "temperature" } as const;
const BATH = { sensor: "ha:home/bath", is: "humidity" } as const;
const HOME: Home = withPlaces(NO_HOME, {
  rooms: [
    { id: "r1", name: "Hall" },
    { id: "r2", name: "Bath" },
  ],
  sensors: [
    { ...HALL, room: "Hall" },
    { ...BATH, room: "Bath" },
  ],
  history: { kinds: ["temperature", "humidity"], keep: "month" },
});
const batch = (of: typeof HALL | typeof BATH, at = NOW - 600): HomeHistoryBatch => ({
  ...of,
  until: at + 600,
  habit: { longestMs: 60_000, secondMs: 50_000, followedMs: 9_000_000 },
  stretches: [{ at, low: 200, mean: 205.5, high: 210, covered: 600 }],
});

const opened = () => {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  stores.push(store);
  const { homeHistory, workspaceSettings } = store.asPort().repositories;
  const rows = (): unknown => store.handle.prepare("SELECT COUNT(*) FROM tavi_home_stretches").pluck().get();
  return { homeHistory, workspaceSettings, rows };
};

describe("what is remembered of a home", () => {
  it("is kept of what was asked for, and taken up where it was left", () => {
    const { homeHistory } = opened();
    expect(homeHistory.keep("default", [{ ...HALL, keep: "month" }])).toMatchObject([{ ...HALL, until: 0 }]);
    homeHistory.add("default", [batch(HALL), batch(BATH)], NOW);
    expect(homeHistory.stretches("default", HALL, 600, 0, NOW)).toEqual(batch(HALL).stretches);
    expect(homeHistory.stretches("default", BATH, 600, 0, NOW)).toEqual([]);
    expect(homeHistory.stretches("another", HALL, 600, 0, NOW)).toEqual([]);
    const { stretches: _, ...known } = batch(HALL);
    expect(homeHistory.keep("default", [{ ...HALL, keep: "month" }])).toEqual([known]);
  });

  it("stays, with the stored home, when this build cannot read that home, and no new home is written over it", () => {
    const { homeHistory, workspaceSettings, rows } = opened();
    const handle = stores.at(-1)?.handle;
    const save = (settings: { home?: Home; timezone?: string }, expectedRevision: number) =>
      workspaceSettings.set({ workspaceId: "default", settings, expectedRevision, actor: "operator", now: AT });
    const stored = (): unknown =>
      JSON.parse(String(handle?.prepare("SELECT settings_json FROM tavi_workspace_settings WHERE workspace_id = 'default'").pluck().get()));
    save({ home: HOME }, 0);
    homeHistory.keep("default", [{ ...HALL, keep: "month" }]);
    homeHistory.add("default", [batch(HALL)], NOW);
    expect(rows()).toBe(1);
    // A name that a rule made since refuses, as one with a character that is not seen: the whole home reads as none.
    const unread = { ...HOME, rooms: [{ id: "r1", name: "Ha\u200bll" }, ...HOME.rooms.slice(1)] };
    handle
      ?.prepare("UPDATE tavi_workspace_settings SET settings_json = ? WHERE workspace_id = 'default'")
      .run(JSON.stringify({ home: unread }));
    expect(workspaceSettings.get("default").settings).toEqual({});
    // Another setting is saved, by somebody who was shown no home: the home is as it was stored, with all that it remembers.
    expect(save({ timezone: "UTC" }, 1).settings).toEqual({ timezone: "UTC" });
    expect(stored()).toEqual({ home: unread, timezone: "UTC" });
    expect(rows()).toBe(1);
    // A new home written over it would be the end of the old one: refused, and nothing is changed.
    expect(() => save({ home: HOME, timezone: "UTC" }, 2)).toThrow(expect.objectContaining({ code: "INTERNAL" }));
    expect(stored()).toEqual({ home: unread, timezone: "UTC" });
    expect(rows()).toBe(1);
    // Put right, it is read again, and is saved as any other.
    handle
      ?.prepare("UPDATE tavi_workspace_settings SET settings_json = ? WHERE workspace_id = 'default'")
      .run(JSON.stringify({ home: HOME, timezone: "UTC" }));
    expect(save({ home: HOME, timezone: "Europe/Sofia" }, 2).settings).toMatchObject({ timezone: "Europe/Sofia" });
    expect(rows()).toBe(1);
  });

  it("goes with the setting that asked for it, in one with it", () => {
    const { homeHistory, workspaceSettings, rows } = opened();
    const set = (home: Home | undefined, expectedRevision: number) =>
      workspaceSettings.set({
        workspaceId: "default",
        settings: home === undefined ? {} : { home },
        expectedRevision,
        actor: "operator",
        now: AT,
      });
    set(HOME, 0);
    homeHistory.keep("default", [
      { ...HALL, keep: "month" },
      { ...BATH, keep: "month" },
    ]);
    homeHistory.keep("another", [{ ...HALL, keep: "month" }]);
    homeHistory.add("default", [batch(HALL), batch(BATH)], NOW);
    homeHistory.add("another", [batch(HALL)], NOW);
    expect(() => set(undefined, 7), "refused, and nothing is deleted").toThrow(/changed since/);
    expect(rows()).toBe(3);
    set({ ...HOME, history: { kinds: ["humidity"], keep: "month" } }, 1);
    expect(homeHistory.stretches("default", HALL, 600, 0, NOW)).toEqual([]);
    expect(homeHistory.stretches("default", BATH, 600, 0, NOW)).toHaveLength(1);
    set(undefined, 2);
    expect(rows(), "of another workspace").toBe(1);
  });

  it("loses the hours of a year with the setting that keeps a month, whether an owner runs or not", () => {
    const { homeHistory, workspaceSettings } = opened();
    const set = (keep: "month" | "year", expectedRevision: number) =>
      workspaceSettings.set({
        workspaceId: "default",
        settings: { home: { ...HOME, history: { kinds: ["temperature"], keep } } },
        expectedRevision,
        actor: "operator",
        now: AT,
      });
    set("year", 0);
    homeHistory.keep("default", [{ ...HALL, keep: "year" }]);
    homeHistory.add("default", [batch(HALL)], NOW);
    expect(homeHistory.stretches("default", HALL, 3_600, 0, NOW)).toHaveLength(1);
    set("month", 1);
    expect(homeHistory.stretches("default", HALL, 3_600, 0, NOW)).toEqual([]);
    expect(homeHistory.stretches("default", HALL, 600, 0, NOW)).toHaveLength(1);
  });

  it("is not lost to a setting that cannot be read", () => {
    const { homeHistory } = opened();
    homeHistory.keep("default", [{ ...HALL, keep: "month" }]);
    homeHistory.add("default", [batch(HALL)], NOW);
    expect(homeHistory.keep("default", []), "nothing is written").toEqual([]);
    expect(homeHistory.stretches("default", HALL, 600, 0, NOW)).toHaveLength(1);
  });

  const ats = (homeHistory: ReturnType<typeof opened>["homeHistory"], step: 600 | 3_600 = 600) =>
    homeHistory.stretches("default", HALL, step, 0, 5e9).map(({ at }) => at);

  it("holds nothing that is still to come, once the clock is right again for a day: it was ahead when it was written", () => {
    const { homeHistory } = opened();
    homeHistory.keep("default", [{ ...HALL, keep: "year" }]);
    homeHistory.add("default", [batch(HALL, NOW + 3 * DAY)], NOW + 3 * DAY + 600);
    homeHistory.add("default", [batch(HALL)], NOW);
    expect(ats(homeHistory)).toHaveLength(2);
    homeHistory.add("default", [batch(HALL, NOW + DAY - 600)], NOW + DAY);
    expect(ats(homeHistory)).toEqual([NOW - 600, NOW + DAY - 600]);
    expect(ats(homeHistory, 3_600)).toEqual([NOW - 3_600, NOW + DAY - 3_600]);
  });

  it("is still there after a start with a clock that is years off", () => {
    for (const off of [-400 * DAY, 400 * DAY]) {
      const { homeHistory } = opened();
      homeHistory.keep("default", [{ ...HALL, keep: "year" }]);
      homeHistory.add("default", [batch(HALL)], NOW);
      for (let minutes = 0; minutes < 60; minutes += 10) homeHistory.add("default", [], NOW + off + minutes * 60);
      expect(ats(homeHistory)).toEqual([NOW - 600]);
      homeHistory.add("default", [batch(HALL, NOW + 3_000)], NOW + 3_600);
      expect(ats(homeHistory)).toEqual([NOW - 600, NOW + 3_000]);
      expect(ats(homeHistory, 3_600)).toHaveLength(2);
    }
  });

  it("keeps a device in its room through another name, and in none once the room is gone", () => {
    const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
    stores.push(store);
    const { devices, workspaceSettings } = store.asPort().repositories;
    for (const [id, area] of [
      ["hall-panel", "Hall"],
      ["bath-panel", "Bath"],
      ["shed-panel", "Shed"],
    ] as const)
      devices.add({ id, handle: id, name: id, area, about: null, approves: false }, AT);
    const set = (home: Home, expectedRevision: number) =>
      workspaceSettings.set({ workspaceId: "default", settings: { home }, expectedRevision, actor: "operator", now: AT });
    const stand = (): unknown => devices.list().map(({ area }) => area);
    const [hall, bath] = HOME.rooms;
    if (hall === undefined || bath === undefined) throw new Error("not there");
    set({ ...HOME, things: [] }, 0);
    // Two that trade names at once.
    set(
      {
        rooms: [
          { ...hall, name: "Bath" },
          { ...bath, name: "Hall" },
        ],
        things: [],
      },
      1,
    );
    expect(stand()).toEqual(["Bath", "Hall", "Shed"]);
    set({ rooms: [{ ...hall, name: "Entrance" }], things: [] }, 2);
    expect(stand()).toEqual(["Entrance", null, "Shed"]);
    // Another workspace has no device in its rooms.
    const other = { workspaceId: "other", actor: "operator", now: AT };
    workspaceSettings.set({ ...other, settings: { home: { rooms: [{ ...hall, name: "Entrance" }], things: [] } }, expectedRevision: 0 });
    workspaceSettings.set({ ...other, settings: {}, expectedRevision: 1 });
    expect(stand()).toEqual(["Entrance", null, "Shed"]);
    // Settings whose time cannot be read are replaced all the same, and the devices go by the home that was there.
    store.handle.prepare("UPDATE tavi_workspace_settings SET updated_at = 'bad' WHERE workspace_id = 'default'").run();
    set({ rooms: [{ ...hall, name: "Porch" }], things: [] }, 3);
    expect(stand()).toEqual(["Porch", null, "Shed"]);
  });
});

describe("what the home's things drew", () => {
  const PLUG = "fake:home/1";
  const NEW_PLUG = "fake:home/2";
  const plug = (id: string, remember?: "month" | "year"): Home["things"][number] => ({
    ...{ id, kind: "plug", name: "Plug", has: [{ part: "2", is: "energy" as const }] },
    ...(remember === undefined ? {} : { remember }),
  });
  const COUNTER = { sensor: `${PLUG}/2`, is: "energy" } as const;
  const counted = (of: { sensor: string; is: "energy" }, counter: number): HomeHistoryBatch => ({
    ...of,
    until: NOW,
    habit: { longestMs: 0, secondMs: 0, followedMs: 0 },
    counter,
    stretches: [{ at: NOW - 600, low: 6_000, mean: 6_000, high: 6_000, covered: 600 }],
  });
  const remembering = (things: Home["things"]) => {
    const { homeHistory, workspaceSettings, rows } = opened();
    let revision = 0;
    const saves = (now: Home["things"], historyMoved?: readonly HomeHistoryMove[]): void => {
      workspaceSettings.set({
        ...{
          workspaceId: "default",
          settings: { home: { rooms: [], things: now } },
          expectedRevision: revision,
          actor: "operator",
          now: AT,
        },
        ...(historyMoved === undefined ? {} : { historyMoved: [...historyMoved] }),
      });
      revision += 1;
    };
    saves(things);
    homeHistory.keep("default", homeHistoryKept({ rooms: [], things }));
    homeHistory.add("default", [counted(COUNTER, 5_000)], NOW);
    return { homeHistory, saves, rows };
  };

  it("is kept by the thing, in a room or in none, whatever else is saved, and its counter with it", () => {
    const { homeHistory, saves, rows } = remembering([plug(PLUG, "month")]);
    saves([plug(PLUG, "month"), plug(NEW_PLUG)]);
    expect(rows()).toBe(1);
    expect(homeHistory.keep("default", [{ ...COUNTER, keep: "month" }])).toMatchObject([{ counter: 5_000, until: NOW }]);
    saves([plug(PLUG)]);
    expect(rows()).toBe(0);
  });

  it("goes on as that of the new one that takes its place, from another counter", () => {
    const { homeHistory, saves, rows } = remembering([plug(PLUG, "year"), plug(NEW_PLUG, "year")]);
    const to = { ...COUNTER, sensor: `${NEW_PLUG}/2` };
    // What the new one had of the same time goes: the two would be counted twice.
    homeHistory.add("default", [counted(to, 70)], NOW);
    saves([plug(NEW_PLUG, "year")], metersMoved(plug(PLUG), plug(NEW_PLUG)));
    expect(homeHistory.stretches("default", to, 600, 0, NOW)).toHaveLength(1);
    expect(homeHistory.stretches("default", COUNTER, 600, 0, NOW)).toEqual([]);
    // Ten minutes, and the hour that they are in.
    expect(rows()).toBe(2);
    expect(homeHistory.keep("default", [{ ...to, keep: "year" }])[0]).not.toHaveProperty("counter");
  });
});
