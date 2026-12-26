import { CLIENT_PROTOCOL_VERSION, DeviceClientEventSchema } from "@tavi/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDeviceCalls, DEVICE_CALL_START_MS, DEVICE_SAY_WAIT_MS, type DeviceAsk } from "../../../src/features/device/calls.js";

/** What a chat has a device do, from the owner's side: sent once, and answered once or not at all. */

const HALL = "hall";

let keys = 0;
/** A call of its own; `key` for the same one run again. */
const one = (text: string, key = `key_${String((keys += 1))}`) => ({ deviceId: HALL, text, key });

function calls() {
  let next = 0;
  const late: object[] = [];
  const mine = createDeviceCalls({
    newId: () => `call_${String((next += 1))}`,
    localeOf: async () => "bg",
    stoppedLate: (one) => late.push(one),
  });
  const asked: DeviceAsk[] = [];
  const away = mine.watch(HALL, (ask) => asked.push(ask) > 0);
  return { mine, asked, away, late };
}

describe("what a device is asked to do", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is sent in the language its letters are of, or the device's own, and ends as the device says", async () => {
    const { mine, asked } = calls();
    const bulgarian = mine.say({ ...one("Вечерята е готова"), workspaceId: "default" });
    const plain = mine.say({ ...one("12:30"), workspaceId: "default" });
    const shown = mine.show(one("Dinner"));
    await vi.waitFor(() => expect(asked).toHaveLength(3));
    expect(asked).toContainEqual({ kind: "device.show", id: "call_2", text: "Dinner" });
    expect(asked).toContainEqual({ kind: "device.say", id: "call_1", text: "Вечерята е готова", lang: "bg", ttlMs: 30_000 });
    expect(asked[2]).toMatchObject({ kind: "device.say", id: "call_3", lang: "bg" });
    // Another device's word for it counts for nothing.
    expect(mine.answered("attic", { action: "result", id: "call_1", outcome: "done" })).toBe(false);
    // Taken, and not over.
    expect(mine.answered(HALL, { action: "accept", id: "call_1" })).toBe(true);
    expect(mine.answered(HALL, { action: "result", id: "call_1", outcome: "interrupted", reason: "person" })).toBe(true);
    expect(mine.answered(HALL, { action: "accept", id: "call_3", refused: "not_ready" })).toBe(true);
    expect(mine.answered(HALL, { action: "result", id: "call_2", outcome: "done" })).toBe(true);
    expect(await bulgarian).toEqual({ how: "ended", outcome: "interrupted", reason: "person" });
    expect(await plain).toEqual({ how: "refused", refused: "not_ready" });
    expect(await shown).toEqual({ how: "ended", outcome: "done" });
    expect(mine.answered(HALL, { action: "result", id: "call_2", outcome: "done" })).toBe(false);
  });

  it("is not sent to one that is away, and is not known of one that goes away or never answers", async () => {
    const { mine, asked, away } = calls();
    const lost = mine.show(one("Dinner"));
    away();
    expect(await lost).toEqual({ how: "unknown" });
    expect(await mine.show(one("Dinner"))).toEqual({ how: "away" });
    mine.watch(HALL, (ask) => asked.push(ask) > 0);
    const silent = mine.say({ ...one("Dinner"), workspaceId: "default" });
    await vi.advanceTimersByTimeAsync(DEVICE_SAY_WAIT_MS);
    expect(await silent).toEqual({ how: "unknown" });
    // It is told to leave it, so that it says nothing the chat was told is not known.
    expect(asked.map(({ kind }) => kind)).toEqual(["device.show", "device.say", "device.cancel"]);
  });

  it("goes on for a device that connected again before its old connection was let go", async () => {
    const { mine, asked, away } = calls();
    const again: DeviceAsk[] = [];
    mine.watch(HALL, (ask) => again.push(ask) > 0);
    away();
    const shown = mine.show(one("Dinner"));
    expect([asked, again]).toMatchObject([[], [{ kind: "device.show" }]]);
    mine.answered(HALL, { action: "result", id: "call_1", outcome: "done" });
    expect(await shown).toMatchObject({ outcome: "done" });
  });

  it("is taken back with the turn that asked for it", async () => {
    const { mine, asked } = calls();
    const turn = new AbortController();
    const said = mine.say({ ...one("Dinner"), workspaceId: "default", signal: turn.signal });
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    turn.abort(new Error("stopped"));
    await expect(said).rejects.toThrow("stopped");
    expect(asked[1]).toEqual({ kind: "device.cancel", id: "call_1" });
    await expect(mine.show({ ...one("Dinner"), signal: turn.signal })).rejects.toThrow("stopped");
    expect(asked).toHaveLength(2);
  });

  it("is told to stop once, and is told of where that took longer than the device says it does", async () => {
    const { mine, asked, late } = calls();
    const reach = { board: "pi", tool: "reach", input: {}, maxMs: 9_000, moves: { stopMs: 400 } };
    for (const [id, tookMs] of [
      ["call_1", 400],
      ["call_2", 401],
    ] as const) {
      const turn = new AbortController();
      const moving = mine.call({ ...one("", `reach ${id}`), ...reach, signal: turn.signal });
      await vi.waitFor(() => expect(asked.at(-1)).toMatchObject({ id, kind: "device.call" }));
      mine.answered(HALL, { action: "accept", id });
      turn.abort(new Error("stopped"));
      mine.stop(HALL);
      await vi.advanceTimersByTimeAsync(tookMs);
      // Somebody else's word for it, and the device's own, which ends nothing more.
      mine.answered("attic", { action: "result", id, outcome: "stopped" });
      mine.answered(HALL, { action: "result", id, outcome: "stopped" });
      mine.answered(HALL, { action: "result", id, outcome: "stopped" });
      // It is over when the device says so, and whoever took it back is told how.
      expect(await moving).toEqual({ how: "ended", outcome: "stopped" });
    }
    expect(asked.filter(({ kind }) => kind === "device.cancel").map(({ id }) => id)).toEqual(["call_1", "call_2"]);
    expect(late).toEqual([{ deviceId: HALL, tool: "reach", tookMs: 401, withinMs: 400 }]);
  });

  it("is waited for a while to say that it stopped, which only what had begun is late with", async () => {
    const { mine, asked, late } = calls();
    for (const [id, begins] of [
      ["call_1", true],
      ["call_2", false],
    ] as const) {
      const moving = mine.call({ ...one("", id), board: null, tool: "reach", input: {}, maxMs: 9_000, moves: { stopMs: 400 } });
      await vi.waitFor(() => expect(asked.at(-1)).toMatchObject({ id, kind: "device.call" }));
      if (begins) mine.answered(HALL, { action: "accept", id });
      mine.stop(HALL);
      await vi.advanceTimersByTimeAsync(2_400);
      expect(await moving).toEqual({ how: "unknown" });
    }
    expect(late).toEqual([{ deviceId: HALL, tool: "reach", withinMs: 400 }]);
  });

  it("is not done again when the step that called for it is run again, but for what was not done", async () => {
    const { mine, asked } = calls();
    const again = { ...one("Dinner", "same"), workspaceId: "default" };
    const first = mine.say(again);
    const beside = mine.say(again);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    mine.answered(HALL, { action: "result", id: "call_1", outcome: "expired" });
    expect(await first).toEqual({ how: "ended", outcome: "expired" });
    expect(await beside).toEqual(await first);
    const second = mine.say(again);
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    mine.answered(HALL, { action: "result", id: "call_2", outcome: "done" });
    expect(await second).toEqual({ how: "ended", outcome: "done" });
    expect(await mine.say(again)).toEqual({ how: "ended", outcome: "done" });
    expect(asked).toHaveLength(2);
  });

  it("goes out though its figures are longer in words, and not at all where they are too long", async () => {
    const { mine, asked } = calls();
    const figures = (count: number) => "Влакът е в 12:47, билетът струва 1234,56 лв. ".repeat(count).trim();
    expect(figures(11).length).toBeLessThanOrEqual(500);
    void mine.say({ ...one(figures(11)), workspaceId: "default" });
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    const [ask] = asked;
    expect(ask?.kind === "device.say" ? ask.text.length : 0).toBeGreaterThan(500);
    const envelope = {
      protocolVersion: CLIENT_PROTOCOL_VERSION,
      epoch: "device",
      sequence: 1,
      runId: "device",
      attemptId: "device",
      at: "2026-12-26T09:00:00.000Z",
    };
    expect(DeviceClientEventSchema.safeParse({ ...envelope, ...ask }).error?.issues).toBeUndefined();
    expect(await mine.say({ ...one(figures(60)), workspaceId: "default" })).toEqual({ how: "long" });
    expect(asked).toHaveLength(1);
  });

  it("is a tool of its own on the board that has it, waited for as long as that may take once it is taken", async () => {
    const { mine, asked } = calls();
    const pose = (key: string, board: string | null = "arm") =>
      mine.call({ deviceId: HALL, board, tool: "pose", input: { name: "wave" }, maxMs: 60_000, key });
    const done = pose("k1");
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toEqual({
      ...{ kind: "device.call", id: "call_1", n: 1, part: "arm", tool: "pose", input: { name: "wave" } },
      ttlMs: DEVICE_CALL_START_MS,
    });
    mine.answered(HALL, { action: "accept", id: "call_1" });
    await vi.advanceTimersByTimeAsync(30_000);
    // How far it is makes its end come no later.
    expect(mine.answered(HALL, { action: "progress", id: "call_1", pct: 50 })).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    mine.answered(HALL, { action: "result", id: "call_1", outcome: "done", verified: "measured" });
    expect(await done).toEqual({ how: "ended", outcome: "done", verified: "measured" });

    const late = pose("k2", null);
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]).toMatchObject({ n: 2 });
    expect(asked[1]).not.toHaveProperty("part");
    mine.answered(HALL, { action: "progress", id: "call_2", pct: 1 });
    await vi.advanceTimersByTimeAsync(62_000);
    expect(await late).toEqual({ how: "unknown" });
    // One that is not taken at once is taken back.
    const untaken = pose("k3");
    await vi.waitFor(() => expect(asked).toHaveLength(4));
    await vi.advanceTimersByTimeAsync(DEVICE_CALL_START_MS + 2_000);
    expect(await untaken).toEqual({ how: "unknown" });
    expect(asked.filter(({ kind }) => kind === "device.cancel").map(({ id }) => id)).toEqual(["call_2", "call_3"]);
  });

  it("is not said after a stop that came while it was made ready, and a stop takes back no other stop", async () => {
    const { mine, asked } = calls();
    const call = { deviceId: HALL, board: null, input: {}, maxMs: 1_000 };
    const spins = mine.call({ ...call, tool: "spin", key: "spin" });
    const early = mine.say({ ...one("12:30"), workspaceId: "default" });
    mine.stop(HALL);
    expect(await Promise.all([spins, early])).toEqual([{ how: "unknown" }, { how: "unknown" }]);
    const stops = mine.call({ ...call, tool: "stop", key: "stop" });
    mine.stop(HALL);
    expect(asked.map(({ kind }) => kind)).toEqual(["device.call", "device.cancel", "device.call"]);
    mine.answered(HALL, { action: "result", id: "call_2", outcome: "done" });
    expect(await stops).toEqual({ how: "ended", outcome: "done" });
  });

  it("is told at once of a connection that takes nothing more", async () => {
    const { mine } = calls();
    mine.watch(HALL, () => false);
    expect(await mine.show(one("Dinner"))).toEqual({ how: "away" });
  });

  it("is taken back over the connection there is now", async () => {
    const { mine, asked, away } = calls();
    const turn = new AbortController();
    const shown = mine.show({ ...one("Dinner"), signal: turn.signal });
    const again: DeviceAsk[] = [];
    mine.watch(HALL, (ask) => again.push(ask) > 0);
    away();
    turn.abort(new Error("stopped"));
    await expect(shown).rejects.toThrow("stopped");
    expect([asked.length, again]).toEqual([1, [{ kind: "device.cancel", id: "call_1" }]]);
  });
});
