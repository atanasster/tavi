import type { SidebarDevice } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { chatNote, deviceNote, readingText, shortWhen, type NoteContext } from "../../../src/features/sessions/row-note.js";
import { taskRow as row } from "../../support/rows.js";

const NOW = Date.parse("2026-12-29T15:00:00.000Z"); // A Tuesday.
const context: NoteContext = { now: NOW, timeZone: "UTC", home: undefined };
const at = (iso: string) => ({ updatedAt: iso });

describe("when a chat was last touched", () => {
  it("is a time today, a weekday this week, and a day before it", () => {
    expect(shortWhen("2026-12-29T09:05:00.000Z", "UTC", NOW)).toMatch(/9:05|09:05/);
    expect(shortWhen("2026-12-28T23:00:00.000Z", "UTC", NOW)).toBe("Mon");
    // The same weekday a week ago would read as today.
    expect(shortWhen("2026-12-22T16:00:00.000Z", "UTC", NOW)).not.toBe("Tue");
    expect(shortWhen("2026-10-04T09:00:00.000Z", "UTC", NOW)).toContain("Oct");
  });

  it("goes by the workspace's day, not UTC's", () => {
    expect(shortWhen("2026-12-28T23:00:00.000Z", "Europe/Berlin", NOW)).toMatch(/^0?0:00$|12:00/);
  });
});

describe("the one thing said of a chat", () => {
  it("is what it needs or does, before when it was last touched", () => {
    expect(chatNote(row("a", "A", { needs: ["question"], status: "working" }), context)).toEqual({ text: "Needs you", tone: "needs" });
    expect(chatNote(row("a", "A", { status: "working" }), context)).toMatchObject({ tone: "working" });
    expect(chatNote(row("a", "A", at("2026-12-28T10:00:00.000Z")), context)).toEqual({ text: "Mon" });
  });

  it("says that it failed until its reader has opened it", () => {
    const failed = row("a", "A", { status: "failed", ...at("2026-12-28T10:00:00.000Z") });
    expect(chatNote({ ...failed, unread: true }, context)).toEqual({ text: "Failed", tone: "failed" });
    expect(chatNote(failed, context)).toEqual({ text: "Mon" });
  });
});

describe("the one thing said of a device", () => {
  const device = (extra: Partial<SidebarDevice>): SidebarDevice => ({ id: "d", name: "D", connected: false, ...extra });
  const everything = device({ away: { since: "2026-12-29T13:00:00.000Z" }, batteryLow: true, reading: { value: 21.44, unit: "°C" } });

  it("is that it waits, then that it is away, then its battery, then what it measures", () => {
    expect(deviceNote(everything, row("a", "A", { needs: ["approval"] }), context)?.tone).toBe("needs");
    expect(deviceNote(everything, undefined, context)?.text).toBe("Away 2 h");
    const { away: _away, ...here } = everything;
    expect(deviceNote(here, undefined, context)?.text).toBe("Battery low");
    const { batteryLow: _low, ...charged } = here;
    expect(deviceNote(charged, undefined, context)?.text).toBe("21.4 °C");
  });

  it("is that it could not answer, until its reader has opened it", () => {
    const failed = row("a", "A", { status: "failed", ...at("2026-12-28T10:00:00.000Z") });
    expect(deviceNote(everything, { ...failed, unread: true }, context)).toEqual({ text: "Failed", tone: "failed" });
    expect(deviceNote(everything, failed, context)?.text).toBe("Away 2 h");
    expect(deviceNote({ ...everything, waits: "pending" }, { ...failed, unread: true }, context)?.tone).toBe("needs");
  });

  it("is when it was last spoken to where it measures nothing, and nothing at all where nobody has", () => {
    const spoken = row("a", "A", at("2026-12-28T10:00:00.000Z"));
    expect(deviceNote(device({ connected: true }), spoken, context)?.text).toBe("Mon");
    // One that is not here and not yet said to be away: a weekday would read as how it is, so nothing is said.
    expect(deviceNote(device({}), spoken, context)).toBeUndefined();
    expect(deviceNote(device({}), undefined, context)).toBeUndefined();
    expect(deviceNote(device({ away: {} }), undefined, context)?.text).toBe("Away");
  });

  it("is since when one that comes and goes is away, and not for how long it is missed", () => {
    const away = (since: string) => deviceNote(device({ away: { since, comes: true } }), undefined, context)?.text;
    expect(away("2026-12-29T08:10:00.000Z")).toMatch(/^Away since 0?8:10/u);
    expect(away("2026-12-28T08:10:00.000Z")).toBe("Away since Mon");
    expect(deviceNote(device({ away: { comes: true } }), undefined, context)?.text).toBe("Away");
  });

  it("writes a reading with one decimal at most", () => {
    expect([readingText({ value: 48, unit: "%" }), readingText({ value: 2.45 })]).toEqual(["48 %", "2.5"]);
  });
});
