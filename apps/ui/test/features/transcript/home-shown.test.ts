import { HOME_CHART_STEPS, type CapabilityRef, type CatalogueDays, type CataloguePayload, type Shown } from "@tavi/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { hasLaterTurn } from "../../../src/features/transcript/home-shown-context.js";
import { createHomeShown } from "../../../src/features/transcript/home-shown.js";
import type { Outcome } from "../../../src/lib/ipc.js";
import { thing, thingsOwner } from "../../support/things.js";

/** The one reader of what a page's chats show of the home: what it asks the owner, and when. */

// Ten seconds into a minute: a beat of five stays in it, and the time that a card says it was read at is written to the minute.
beforeEach(() => void vi.useFakeTimers({ now: new Date("2026-06-02T06:00:10Z") }));
afterEach(() => void vi.useRealTimers());

const ref = (entry: string, name: string): CapabilityRef => ({ entry, sort: "set", name, part: "1" });
const LAMP = ref("fake:1", "onOff");
const LEVEL = ref("fake:1", "level");
const OTHER = ref("fake:2", "onOff");
/** What a chat showed: each with no word of its day. */
const shown = (...refs: readonly CapabilityRef[]): readonly Shown[] => refs.map((one) => ({ ref: one }));

function reader(given: Parameters<typeof thingsOwner>[0] = {}) {
  const { client, state } = thingsOwner({
    things: [thing("fake:1", { name: "Floor lamp", room: "Hall" }), thing("fake:2", { name: "Desk lamp", room: "Hall" })],
    ...given,
  });
  const asked: CataloguePayload[] = [];
  let refusal: string | undefined;
  let noLook = false;
  let held: Promise<void> | undefined;
  let days: CatalogueDays | undefined;
  let noDays = false;
  let heldDays: Promise<void> | undefined;
  const home = createHomeShown(async <T>(payload: CataloguePayload): Promise<Outcome<T>> => {
    asked.push(payload);
    if (refusal !== undefined) return { ok: false, message: refusal };
    if (payload.action === "look" && noLook) return { ok: false, message: "what each is could not be read" };
    if (payload.action === "day" && noDays) return { ok: false, message: "what the home remembers could not be read" };
    // The home that is played remembers nothing: what a test says is remembered is answered here.
    if (payload.action === "day" && days !== undefined) {
      await heldDays;
      return { ok: true, value: days as T };
    }
    const said = (await client.request("catalogue", payload)) as { ok: boolean; result?: unknown; error?: { message: string } };
    // What is held was answered when it was asked, and comes late: as the home was then.
    if (payload.action === "read") await held;
    return said.ok ? { ok: true, value: said.result as T } : { ok: false, message: said.error?.message ?? "" };
  });
  /** Keeps the answers to what is read from now on until what it returns is called. */
  const hold = (): (() => void) => {
    let release = (): void => undefined;
    held = new Promise<void>((done) => {
      release = done;
    });
    return () => {
      held = undefined;
      release();
    };
  };
  const seenOf = (ref: CapabilityRef) => home.now().seen.get(JSON.stringify([ref.entry, ref.sort, ref.part ?? null, ref.name]));
  const pass = async (ms: number): Promise<void> => void (await vi.advanceTimersByTimeAsync(ms));
  return {
    home,
    asked,
    state,
    pass,
    hold,
    seenOf,
    refuse: (why: string | undefined) => void (refusal = why),
    refuseLooks: (refuses: boolean) => void (noLook = refuses),
    remember: (kept: CatalogueDays) => void (days = kept),
    refuseDays: (refuses: boolean) => void (noDays = refuses),
    /** Keeps the answers about days from now on until what it returns is called: the home takes its time over them. */
    holdDays: (): (() => void) => {
      let release = (): void => undefined;
      heldDays = new Promise<void>((done) => {
        release = done;
      });
      return () => {
        heldDays = undefined;
        release();
      };
    },
    actions: () => asked.map(({ action }) => action),
  };
}

it("reads all that come to be followed in one drawing with one look and one read, each reference once", async () => {
  const { home, asked, pass } = reader();
  for (let card = 0; card < 10; card += 1) home.watch(card % 2 === 0 ? shown(LAMP, LEVEL) : shown(LAMP, OTHER));
  expect(asked).toEqual([]);
  await pass(0);
  expect(asked).toEqual([
    { action: "look", refs: [LAMP, LEVEL, OTHER] },
    { action: "read", refs: [LAMP, LEVEL, OTHER] },
  ]);
  const seen = home.now().seen;
  expect([...seen.values()].map(({ entry, view, now }) => [entry?.name, view?.kind, now?.value])).toEqual([
    ["Floor lamp", "toggle", false],
    ["Floor lamp", "level", 60],
    ["Desk lamp", "toggle", false],
  ]);
});

it("reads how things are at each beat without looking again, and asks nothing once nobody follows", async () => {
  const { home, actions, pass } = reader();
  const leave = home.watch(shown(LAMP));
  await pass(0);
  await pass(5_000);
  expect(actions()).toEqual(["look", "read", "read"]);
  // Another that comes is looked at with the first anew: what one is called may have changed meanwhile.
  const leaveToo = home.watch(shown(OTHER));
  await pass(0);
  expect(actions()).toEqual(["look", "read", "read", "look", "read"]);
  leave();
  leaveToo();
  await pass(60_000);
  expect(actions()).toHaveLength(5);
});

it("looks again once a minute, for a name that one was given while its card stood open", async () => {
  const { home, actions, pass } = reader();
  home.watch(shown(LAMP));
  await pass(0);
  await pass(55_000);
  expect(actions().filter((action) => action === "look")).toHaveLength(1);
  await pass(5_000);
  expect(actions().filter((action) => action === "look")).toHaveLength(2);
  await pass(30_000);
  expect(actions().filter((action) => action === "look")).toHaveLength(2);
});

it("says how things are under the names from before where only what each is cannot be read", async () => {
  const { home, actions, pass, refuseLooks, seenOf } = reader();
  home.watch(shown(LAMP));
  await pass(0);
  refuseLooks(true);
  expect(await home.set(LAMP, true)).toMatchObject({ ok: true });
  await pass(60_000);
  expect(actions().filter((action) => action === "look")).toHaveLength(2);
  expect(home.now().error).toBeUndefined();
  expect([seenOf(LAMP)?.entry?.name, seenOf(LAMP)?.now?.value]).toEqual(["Floor lamp", true]);
  // Of one that was never looked at nothing can be said, and that is.
  home.watch(shown(OTHER));
  await pass(0);
  expect(home.now().error).toBe("what each is could not be read");
});

it("keeps what was read where a later read is refused, and says why", async () => {
  const { home, pass, refuse } = reader();
  home.watch(shown(LAMP));
  await pass(0);
  refuse("The owner is away");
  await pass(5_000);
  expect(home.now().error).toBe("The owner is away");
  expect(home.now().seen.get(JSON.stringify(["fake:1", "set", "1", "onOff"]))?.now?.value).toBe(false);
  refuse(undefined);
  await pass(5_000);
  expect(home.now().error).toBeUndefined();
});

it("says of something that whoever looks has none of that it has no entry", async () => {
  const { home, pass } = reader();
  home.watch(shown(ref("fake:9", "onOff")));
  await pass(0);
  const [gone] = [...home.now().seen.values()];
  expect(gone?.entry).toBeUndefined();
  expect(gone?.now?.untold).toBe("gone");
});

it("sets one as its page does, shows how the owner says it is at once and reads again", async () => {
  const { home, actions, state, pass } = reader();
  const told = vi.fn();
  home.subscribe(told);
  home.watch(shown(LAMP));
  await pass(0);
  told.mockClear();
  expect(await home.set(LAMP, true)).toMatchObject({ ok: true });
  expect(state.asked).toEqual([{ action: "set", id: "fake:1", part: "1", trait: "onOff", value: true }]);
  expect(told).toHaveBeenCalled();
  await pass(0);
  expect(actions().slice(2)).toEqual(["do", "read"]);
  expect([...home.now().seen.values()][0]?.now?.value).toBe(true);
});

it("says what is wrong where the thing that was told did not do it", async () => {
  const { home, pass } = reader({ ends: "unanswered" });
  home.watch(shown(LAMP));
  await pass(0);
  expect(await home.set(LAMP, true)).toEqual({ ok: false, message: "It did not answer. Is it switched off at the wall?" });
});

it("keeps what each card shows while a read is out and another card comes to be followed", async () => {
  const { home, pass, hold, seenOf } = reader();
  home.watch(shown(LAMP));
  await pass(0);
  const names: (string | undefined)[] = [];
  home.subscribe(() => names.push(seenOf(LAMP)?.entry?.name));
  const release = hold();
  await pass(5_000);
  home.watch(shown(OTHER));
  await pass(0);
  release();
  await pass(0);
  // At no time was the lamp said to be nothing that the home has.
  expect(names.every((name) => name === "Floor lamp")).toBe(true);
  expect([seenOf(LAMP)?.entry?.name, seenOf(OTHER)?.entry?.name]).toEqual(["Floor lamp", "Desk lamp"]);
});

it("does not put back how a thing was where a read that began before a change answers after it", async () => {
  const { home, pass, hold, seenOf } = reader();
  home.watch(shown(LAMP));
  await pass(0);
  const release = hold();
  await pass(5_000);
  const values: unknown[] = [];
  home.subscribe(() => values.push(seenOf(LAMP)?.now?.value));
  expect(await home.set(LAMP, true)).toMatchObject({ ok: true });
  release();
  await pass(0);
  expect(values).not.toContain(false);
  expect(seenOf(LAMP)?.now?.value).toBe(true);
});

it("tells the cards nothing at a beat at which nothing of the home moved", async () => {
  const { home, actions, pass } = reader();
  home.watch(shown(LAMP, LEVEL));
  await pass(0);
  const told = vi.fn();
  home.subscribe(told);
  const before = home.now();
  await pass(5_000);
  expect(actions()).toEqual(["look", "read", "read"]);
  expect(told).not.toHaveBeenCalled();
  expect(home.now()).toBe(before);
});

it("says when the home last answered, anew once the minute is another, and keeps that while it does not answer", async () => {
  const { home, pass, refuse } = reader();
  home.watch(shown(LAMP));
  await pass(0);
  const first = home.now().at;
  expect(first).toBe(Date.parse("2026-06-02T06:00:10Z"));
  const told = vi.fn();
  home.subscribe(told);
  // Nothing of the home moved, and the minute did: the cards are told, so that none says an old time as now.
  await pass(55_000);
  expect(told).toHaveBeenCalledTimes(1);
  expect(home.now().at).toBe(Date.parse("2026-06-02T06:01:00Z"));
  refuse("The owner is away");
  await pass(120_000);
  expect(home.now().error).toBe("The owner is away");
  expect(home.now().at).toBe(Date.parse("2026-06-02T06:01:00Z"));
  // Asked to read again, it does at once and not at the next beat.
  refuse(undefined);
  home.again();
  await pass(0);
  expect(home.now().error).toBeUndefined();
  expect(home.now().at).toBe(Date.parse("2026-06-02T06:03:05Z"));
});

it("keeps what a press did for as long as that is how it is, and says nothing of one that was not done", async () => {
  const { home, pass, state } = reader();
  home.watch(shown(LAMP, LEVEL));
  await pass(0);
  const key = JSON.stringify([LAMP.entry, LAMP.sort, LAMP.part ?? null, LAMP.name]);
  expect((await home.set(LAMP, true)).ok).toBe(true);
  expect(home.now().did.get(key)).toBe("Switched on here, 06:00");
  await pass(5_000);
  expect(home.now().did.get(key)).toBe("Switched on here, 06:00");
  // Switched off from elsewhere: the line goes with the next read.
  state.things = state.things.map((one) => ({
    ...one,
    has: one.has.map((has) => (has.trait === "onOff" ? { ...has, value: false } : has)),
  }));
  await pass(5_000);
  expect(home.now().did.size).toBe(0);
});

it("drops what a press did to a lamp's white once the lamp is in a colour, which leaves its white as it was", async () => {
  const lamp = thing("fake:1", {
    name: "Floor lamp",
    has: [
      { part: "1", trait: "colorTemp", value: 2_700 },
      { part: "1", trait: "color", value: { hue: 0, saturation: 0 } },
    ],
  });
  const { home, pass, seenOf } = reader({ things: [lamp] });
  const [white, colour] = [ref("fake:1", "colorTemp"), ref("fake:1", "color")];
  home.watch(shown(white, colour));
  await pass(0);
  const key = (one: CapabilityRef) => JSON.stringify([one.entry, one.sort, one.part ?? null, one.name]);
  expect((await home.set(white, 3_330)).ok).toBe(true);
  expect(home.now().did.get(key(white))).toMatch(/^Set to .* here, 06:00$/);
  // A colour is pressed: the white is as it was set, and in use no more, so nothing is said of the press that set it.
  expect((await home.set(colour, { hue: 235, saturation: 100 })).ok).toBe(true);
  await pass(5_000);
  expect(seenOf(white)?.now).toMatchObject({ value: 3_330, idle: true });
  expect([...home.now().did.keys()]).toEqual([key(colour)]);
});

it("keeps what a press did while its card is not looked at and another is", async () => {
  const { home, pass } = reader();
  const lamp = home.watch(shown(LAMP));
  home.watch(shown(OTHER));
  await pass(0);
  const key = JSON.stringify([LAMP.entry, LAMP.sort, LAMP.part ?? null, LAMP.name]);
  expect((await home.set(LAMP, true)).ok).toBe(true);
  // Scrolled away: the beat reads the other alone, and says nothing of this one either way.
  lamp();
  await pass(5_000);
  expect(home.now().did.get(key)).toBe("Switched on here, 06:00");
  home.watch(shown(LAMP));
  await pass(5_000);
  expect(home.now().did.get(key)).toBe("Switched on here, 06:00");
});

it("says nothing of a press that its thing did not do", async () => {
  const { home, pass } = reader({ ends: "unanswered" });
  home.watch(shown(LAMP));
  await pass(0);
  expect(await home.set(LAMP, true)).toEqual({ ok: false, message: "It did not answer. Is it switched off at the wall?" });
  expect(home.now().did.size).toBe(0);
});

it("asks nothing once it is closed, and follows again when a card comes to it after that", async () => {
  const { home, actions, pass } = reader();
  home.watch(shown(LAMP));
  await pass(0);
  home.close();
  await pass(60_000);
  expect(actions()).toEqual(["look", "read"]);
  home.watch(shown(LAMP));
  await pass(0);
  await pass(5_000);
  expect(actions().slice(2)).toEqual(["look", "read", "read"]);
});

it("asks for the day of what an answer told the past of with the first read, and again only once a minute has passed", async () => {
  const { home, actions, asked, pass, remember, seenOf } = reader();
  const steps = Array.from({ length: HOME_CHART_STEPS }, (_, at) => (at === 3 ? ([20, 21, 22] as [number, number, number]) : null));
  remember({ from: 600_000, stepMs: 600_000, days: [{ steps }] });
  // One card tells how the lamp was, and another only how it is: the day is asked for once, and of the lamp alone.
  home.watch([{ ref: LAMP, day: true }, { ref: LEVEL }]);
  home.watch(shown(LAMP, OTHER));
  await pass(0);
  expect(actions()).toEqual(["look", "read", "day"]);
  expect(asked.at(-1)).toEqual({ action: "day", refs: [LAMP] });
  expect(seenOf(LAMP)?.day).toEqual({ from: 600_000, stepMs: 600_000, steps });
  expect(seenOf(LEVEL)?.day).toBeUndefined();
  // A beat reads how things are; the day stands until a minute has passed.
  await pass(5_000);
  expect(actions().slice(3)).toEqual(["read"]);
  await pass(55_000);
  expect(actions().filter((action) => action === "day")).toHaveLength(2);
  expect(seenOf(LAMP)?.day?.steps[3]).toEqual([20, 21, 22]);
});

it("asks for no day where no answer told of another time, and has none of what the home does not remember", async () => {
  const { home, actions, pass, seenOf } = reader();
  home.watch(shown(LAMP));
  await pass(0);
  await pass(120_000);
  expect(actions()).not.toContain("day");
  // The home that is played remembers nothing of the lamp: its day is asked for, and none is drawn.
  home.watch([{ ref: OTHER, day: true }]);
  await pass(0);
  expect(actions().filter((action) => action === "day")).toHaveLength(1);
  expect(seenOf(OTHER)?.day).toBeUndefined();
  // What was asked for and has none is not asked for again at the next beat.
  await pass(5_000);
  expect(actions().filter((action) => action === "day")).toHaveLength(1);
});

it("shows how things are where their day could not be read, says why, and asks for the day again only when the next is due", async () => {
  const { home, actions, pass, refuseDays, seenOf } = reader();
  refuseDays(true);
  home.watch([{ ref: LAMP, day: true }]);
  await pass(0);
  expect(actions()).toEqual(["look", "read", "day"]);
  expect(home.now().error).toBeUndefined();
  expect(home.now().dayError).toBe("what the home remembers could not be read");
  expect(seenOf(LAMP)?.now?.value).toBe(false);
  expect(seenOf(LAMP)?.day).toBeUndefined();
  await pass(5_000);
  expect(actions().filter((action) => action === "day")).toHaveLength(1);
  expect(home.now().dayError).toBe("what the home remembers could not be read");
  refuseDays(false);
  await pass(55_000);
  expect(actions().filter((action) => action === "day")).toHaveLength(2);
  // Read after all, nothing is said to be wrong any more.
  expect(home.now().dayError).toBeUndefined();
});

const KEY = (one: CapabilityRef): string => JSON.stringify([one.entry, one.sort, one.part ?? null, one.name]);
const DAY_STEPS = Array.from({ length: HOME_CHART_STEPS }, (_, at) => (at === 3 ? ([20, 21, 22] as [number, number, number]) : null));

it("says how things are before the days have come, which of them are out, and then the days", async () => {
  const { home, holdDays, pass, remember, seenOf } = reader();
  remember({ from: 600_000, stepMs: 600_000, days: [{ steps: DAY_STEPS }] });
  const release = holdDays();
  home.watch([{ ref: LAMP, day: true }, { ref: OTHER }]);
  await pass(0);
  expect(seenOf(OTHER)?.now?.value).toBe(false);
  expect(seenOf(LAMP)?.day).toBeUndefined();
  expect([...(home.now().dayOut ?? [])]).toEqual([KEY(LAMP)]);
  release();
  await pass(0);
  expect(seenOf(LAMP)?.day?.steps[3]).toEqual([20, 21, 22]);
  expect(home.now().dayOut).toBeUndefined();
});

it("keeps the day of a card that comes back into view while it is read anew", async () => {
  const { home, holdDays, pass, remember, seenOf } = reader();
  remember({ from: 600_000, stepMs: 600_000, days: [{ steps: DAY_STEPS }] });
  // Two cards that are never in view together: each reading of days is of one of them alone.
  const leave = home.watch([{ ref: OTHER, day: true }]);
  await pass(0);
  leave();
  const leaveLamp = home.watch([{ ref: LAMP, day: true }]);
  await pass(0);
  leaveLamp();
  const release = holdDays();
  home.watch([{ ref: OTHER, day: true }]);
  await pass(0);
  // Its chart stands as it was until the day that is asked for anew has come.
  expect(seenOf(OTHER)?.day?.steps[3]).toEqual([20, 21, 22]);
  release();
  await pass(0);
  expect(seenOf(OTHER)?.day?.steps[3]).toEqual([20, 21, 22]);
  expect(home.now().dayOut).toBeUndefined();
});

it("says of no day that the home does not remember that it is read while another card's is", async () => {
  const { home, holdDays, pass, remember, seenOf } = reader();
  // Of the first that is asked for a day is remembered, and of the second none.
  remember({ from: 600_000, stepMs: 600_000, days: [{ steps: DAY_STEPS }] });
  home.watch([
    { ref: LAMP, day: true },
    { ref: LEVEL, day: true },
  ]);
  await pass(0);
  expect(seenOf(LEVEL)?.day).toBeUndefined();
  const release = holdDays();
  home.watch([{ ref: OTHER, day: true }]);
  await pass(0);
  expect([...(home.now().dayOut ?? [])]).toEqual([KEY(OTHER)]);
  release();
  await pass(0);
  expect(home.now().dayOut).toBeUndefined();
});

it("draws the day that came while a press was answered, and asks for it once", async () => {
  const { home, actions, holdDays, pass, remember, seenOf } = reader();
  remember({ from: 600_000, stepMs: 600_000, days: [{ steps: DAY_STEPS }] });
  const release = holdDays();
  home.watch([{ ref: LAMP, day: true }]);
  await pass(0);
  expect([...(home.now().dayOut ?? [])]).toEqual([KEY(LAMP)]);
  await home.set(LAMP, true);
  release();
  await pass(0);
  expect(seenOf(LAMP)?.now?.value).toBe(true);
  expect(seenOf(LAMP)?.day?.steps[3]).toEqual([20, 21, 22]);
  expect(home.now().dayOut).toBeUndefined();
  expect(actions().filter((action) => action === "day")).toHaveLength(1);
});

it("counts as a later turn one that began, and not a prompt that still waits its turn", () => {
  const began: { readonly queued?: boolean } = {};
  const waits = { queued: true };
  expect([hasLaterTurn([began], 0), hasLaterTurn([began, began], 0), hasLaterTurn([began, began], 1)]).toEqual([false, true, false]);
  // Typed while the answer above is still being written: nothing was asked of the home since.
  expect(hasLaterTurn([began, waits], 0)).toBe(false);
  expect(hasLaterTurn([began, waits, began], 0)).toBe(true);
});
