import type { CapabilityRef, CataloguePayload } from "@tavi/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createHomeShown } from "../../../src/features/transcript/home-shown.js";
import type { Outcome } from "../../../src/lib/ipc.js";
import { thing, thingsOwner } from "../../support/things.js";

/** The one reader of what a page's chats show of the home: what it asks the owner, and when. */

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const ref = (entry: string, name: string): CapabilityRef => ({ entry, sort: "set", name, part: "1" });
const LAMP = ref("fake:1", "onOff");
const LEVEL = ref("fake:1", "level");
const OTHER = ref("fake:2", "onOff");

function reader(given: Parameters<typeof thingsOwner>[0] = {}) {
  const { client, state } = thingsOwner({
    things: [thing("fake:1", { name: "Floor lamp", room: "Hall" }), thing("fake:2", { name: "Desk lamp", room: "Hall" })],
    ...given,
  });
  const asked: CataloguePayload[] = [];
  let refusal: string | undefined;
  let held: Promise<void> | undefined;
  const home = createHomeShown(async <T>(payload: CataloguePayload): Promise<Outcome<T>> => {
    asked.push(payload);
    if (refusal !== undefined) return { ok: false, message: refusal };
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
    actions: () => asked.map(({ action }) => action),
  };
}

it("reads all that come to be followed in one drawing with one look and one read, each reference once", async () => {
  const { home, asked, pass } = reader();
  for (let card = 0; card < 10; card += 1) home.watch(card % 2 === 0 ? [LAMP, LEVEL] : [LAMP, OTHER]);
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
  const leave = home.watch([LAMP]);
  await pass(0);
  await pass(5_000);
  expect(actions()).toEqual(["look", "read", "read"]);
  // Another that comes is looked at with the first anew: what one is called may have changed meanwhile.
  const leaveToo = home.watch([OTHER]);
  await pass(0);
  expect(actions()).toEqual(["look", "read", "read", "look", "read"]);
  leave();
  leaveToo();
  await pass(60_000);
  expect(actions()).toHaveLength(5);
});

it("keeps what was read where a later read is refused, and says why", async () => {
  const { home, pass, refuse } = reader();
  home.watch([LAMP]);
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
  home.watch([ref("fake:9", "onOff")]);
  await pass(0);
  const [gone] = [...home.now().seen.values()];
  expect(gone?.entry).toBeUndefined();
  expect(gone?.now?.untold).toBe("gone");
});

it("sets one as its page does, shows how the owner says it is at once and reads again", async () => {
  const { home, actions, state, pass } = reader();
  const told = vi.fn();
  home.subscribe(told);
  home.watch([LAMP]);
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
  home.watch([LAMP]);
  await pass(0);
  expect(await home.set(LAMP, true)).toEqual({ ok: false, message: "It did not answer. Is it switched off at the wall?" });
});

it("keeps what each card shows while a read is out and another card comes to be followed", async () => {
  const { home, pass, hold, seenOf } = reader();
  home.watch([LAMP]);
  await pass(0);
  const names: (string | undefined)[] = [];
  home.subscribe(() => names.push(seenOf(LAMP)?.entry?.name));
  const release = hold();
  await pass(5_000);
  home.watch([OTHER]);
  await pass(0);
  release();
  await pass(0);
  // At no time was the lamp said to be nothing that the home has.
  expect(names.every((name) => name === "Floor lamp")).toBe(true);
  expect([seenOf(LAMP)?.entry?.name, seenOf(OTHER)?.entry?.name]).toEqual(["Floor lamp", "Desk lamp"]);
});

it("does not put back how a thing was where a read that began before a change answers after it", async () => {
  const { home, pass, hold, seenOf } = reader();
  home.watch([LAMP]);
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
  home.watch([LAMP, LEVEL]);
  await pass(0);
  const told = vi.fn();
  home.subscribe(told);
  const before = home.now();
  await pass(5_000);
  expect(actions()).toEqual(["look", "read", "read"]);
  expect(told).not.toHaveBeenCalled();
  expect(home.now()).toBe(before);
});

it("asks nothing once it is closed, and follows again when a card comes to it after that", async () => {
  const { home, actions, pass } = reader();
  home.watch([LAMP]);
  await pass(0);
  home.close();
  await pass(60_000);
  expect(actions()).toEqual(["look", "read"]);
  home.watch([LAMP]);
  await pass(0);
  await pass(5_000);
  expect(actions().slice(2)).toEqual(["look", "read", "read"]);
});
