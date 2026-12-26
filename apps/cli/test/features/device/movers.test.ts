import type { DeviceManifest } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import type { DeviceCallEnd } from "../../../src/features/device/calls.js";
import type { WatchedDevice } from "../../../src/features/device/last-heard.js";
import { deviceMovers, THERE_MS, type Movement } from "../../../src/features/device/movers.js";

const HEAD: Movement = { kind: "gesture", board: "pi" };
const ARM: Movement = { kind: "move", board: "pi", part: "arm" };
const DONE: DeviceCallEnd = { how: "ended", outcome: "done" };
const STOPPED: DeviceCallEnd = { how: "ended", outcome: "stopped" };

function room({ speaks = true }: { readonly speaks?: boolean } = {}) {
  let nowMs = 1_000_000;
  let says: () => Promise<DeviceCallEnd> = async () => DONE;
  const did: string[] = [];
  const last: object[] = [];
  const presence = { manifest: 1, device: { model: "m" }, events: [{ id: "who", kind: "presence.entered" }] } as unknown as DeviceManifest;
  const target = {
    device: { id: "desk", handle: "desk", name: "Desk", area: null, parts: [{ part: "pi" }] },
    approved: new Map([["pi", presence]]),
    health: [{ part: "pi", health: {} }],
    connected: true,
    last,
  } as unknown as WatchedDevice;
  const movers = deviceMovers({
    now: () => nowMs,
    canSay: () => speaks,
    say: async () => (did.push("said"), await says()),
  });
  const turnAt = (id: string) => ({ id, startedMs: nowMs });
  let keys = 0;
  const asked = (more: object = {}) => ({
    ...{ target, movement: HEAD, knows: true, turn: turnAt("t"), key: `k${String((keys += 1))}` },
    ...more,
  });
  const runs =
    (end: DeviceCallEnd = DONE) =>
    async (): Promise<DeviceCallEnd> => (did.push("moved"), end);
  /** One that goes on until it is told to end, and then ends as `says` has it, as a real one does. */
  const goesOnTo =
    (ends: () => Promise<DeviceCallEnd>) =>
    async (signal: AbortSignal): Promise<DeviceCallEnd> => {
      did.push("moved");
      await new Promise((ended) => signal.addEventListener("abort", ended, { once: true }));
      did.push("ended");
      return await ends();
    };
  const goesOn = goesOnTo(async () => STOPPED);
  return {
    ...{ movers, did, last, target, asked, runs, goesOn, goesOnTo, turnAt },
    says: (how: typeof says) => void (says = how),
    later: (ms: number) => void (nowMs += ms),
  };
}
const report = (kind: string, ageMs: number, data: object = {}) => ({ source: "device:desk/pi", kind, data, ageMs, holds: true });

describe("what moves in a room, for whoever asks from another one", () => {
  it("moves an arm only where somebody is known to be there, and a head too once it was said there", () => {
    const { movers, asked, last, later } = room();
    const held = (more: object = {}) => movers.held(asked(more));
    expect([held(), held({ movement: ARM })]).toEqual([{ by: "said" }, { why: "nobody" }]);
    expect(held({ movement: { ...HEAD, warnS: 2 } })).toEqual({ by: "announces" });
    // Announcing itself is not enough for what may hit somebody.
    expect(held({ movement: { ...ARM, warnS: 2 } })).toEqual({ why: "nobody" });

    last.push(report("button.pressed", THERE_MS - 1, { button: "talk" }));
    expect(held({ movement: ARM })).toEqual({ by: "pressed" });
    // Whoever may not know of it is not told of it by this either.
    expect(held({ movement: ARM, knows: false })).toEqual({ why: "nobody" });
    last.splice(0, 1, report("button.pressed", THERE_MS + 1, { button: "talk" }));
    expect(held({ movement: ARM })).toEqual({ why: "nobody" });
    last.push(report("presence.entered", 60_000));
    expect(held({ movement: ARM })).toEqual({ by: "present" });
    last.splice(0, 2, report("presence.left", 1_000));
    expect(held({ movement: ARM })).toEqual({ why: "nobody" });
    movers.spoken("desk");
    expect(held({ movement: ARM })).toEqual({ by: "spoken" });
    later(THERE_MS + 1);
    expect(held({ movement: ARM })).toEqual({ why: "nobody" });
    expect(room({ speaks: false }).movers.held(asked())).toEqual({ why: "nobody" });
  });

  it("says it there before it moves, and does not move where that could not be said", async () => {
    const { movers, asked, runs, did, says } = room();
    expect(await movers.move(asked(), runs())).toEqual(DONE);
    expect(did.splice(0)).toEqual(["said", "moved"]);
    says(async () => ({ how: "refused", refused: "not_ready" }));
    expect(await movers.move(asked(), runs())).toEqual({ how: "held", why: "nobody" });
    says(async () => await Promise.reject(new Error("its speaker went")));
    expect(await movers.move(asked(), runs())).toEqual({ how: "held", why: "nobody" });
    says(async () => ({ how: "away" }));
    expect(await movers.move(asked(), runs())).toEqual({ how: "away" });
    // Somebody lifted it as it was said.
    says(async () => (movers.halt("desk"), DONE));
    expect(await movers.move(asked(), runs())).toEqual({ how: "held", why: "stopped" });
    expect(did).not.toContain("moved");
  });

  it("is moved by one at a time, but for parts of it that are not the same", async () => {
    const { movers, asked, runs, goesOn } = room();
    movers.spoken("desk");
    const first = movers.move(asked({ movement: ARM }), goesOn);
    expect(movers.moving("desk")).toBe(true);
    for (const movement of [ARM, HEAD]) expect(await movers.move(asked({ movement }), runs())).toEqual({ how: "held", why: "busy" });
    for (const movement of [
      { ...ARM, part: "gripper" },
      { ...ARM, board: "other" },
    ])
      expect(await movers.move(asked({ movement }), runs())).toEqual(DONE);
    movers.halt("desk");
    await first;
    expect(movers.moving("desk")).toBe(false);
  });

  it("ends for whoever moves it when somebody stops it, and that turn does not move it again", async () => {
    const { movers, asked, runs, goesOn, turnAt, did, later } = room();
    movers.spoken("desk");
    const mine = turnAt("mine");
    const moving = movers.move(asked({ turn: mine }), goesOn);
    movers.halt("desk");
    expect(await moving).toEqual(STOPPED);
    expect(did.splice(0)).toEqual(["moved", "ended"]);
    expect(await movers.move(asked({ turn: mine }), runs())).toEqual({ how: "held", why: "stopped" });
    // Nor does another that began before, though it had moved nothing yet.
    expect(movers.held(asked({ turn: turnAt("other") }))).toEqual({ why: "stopped" });
    later(1);
    expect(await movers.move(asked({ turn: turnAt("next") }), runs())).toEqual(DONE);
  });

  it("is under way until the device says that it stopped, and may move still where it never says so", async () => {
    const { movers, asked, runs, goesOnTo, turnAt, later } = room();
    movers.spoken("desk");
    let says: (end: DeviceCallEnd) => void = () => undefined;
    const moving = movers.move(
      asked(),
      goesOnTo(async () => await new Promise((end) => (says = end))),
    );
    movers.halt("desk");
    later(1);
    expect(await movers.move(asked({ turn: turnAt("next") }), runs())).toEqual({ how: "held", why: "busy" });
    says({ how: "unknown" });
    expect(await moving).toEqual({ how: "unknown" });
    expect([movers.moving("desk"), movers.mayMove("desk")]).toEqual([false, true]);
    await movers.move(asked({ turn: turnAt("next") }), runs());
    expect(movers.mayMove("desk")).toBe(false);
  });

  it("ends in every room with the turn of the chat that asked for it, and with no other's", async () => {
    const { movers, asked, runs, goesOn, turnAt, later } = room();
    movers.spoken("desk");
    const [mine, others] = ["hall", "garden"].map((chat) => ({ ...turnAt(chat), chat }));
    const moving = movers.move(asked({ turn: mine }), goesOn);
    movers.haltAskedBy("garden");
    expect(movers.moving("desk")).toBe(true);
    movers.haltAskedBy("hall");
    expect(await moving).toEqual(STOPPED);
    for (const turn of [mine, others]) expect(movers.held(asked({ turn }))).toEqual({ why: "stopped" });
    expect(movers.held(asked({ turn: { ...turnAt("attic"), chat: "attic" } }))).toEqual({ by: "spoken" });
    later(1);
    expect(await movers.move(asked({ turn: { ...turnAt("again"), chat: "hall" } }), runs())).toEqual(DONE);
  });

  it("ends as whoever asked for it is stopped", async () => {
    const { movers, asked, goesOn, did } = room();
    movers.spoken("desk");
    const turn = new AbortController();
    const moving = movers.move(asked({ signal: turn.signal }), goesOn);
    turn.abort(new Error("the turn was stopped"));
    await expect(moving).rejects.toThrow("the turn was stopped");
    expect(did).toEqual(["moved", "ended"]);
    expect(movers.moving("desk")).toBe(false);
  });

  it("is let alone by a turn that found something in the way, or that was refused three times in a row", async () => {
    const { movers, asked, runs, turnAt } = room();
    movers.spoken("desk");
    const [one, two] = [turnAt("one"), turnAt("two")];
    await movers.move(asked({ turn: one }), runs({ how: "ended", outcome: "blocked" }));
    expect(movers.held(asked({ turn: one }))).toEqual({ why: "blocked" });
    const refused = async () => await movers.move(asked({ turn: two }), runs({ how: "refused", refused: "limit" }));
    await refused();
    movers.denied("desk", two);
    // One that was done begins the count again.
    await movers.move(asked({ turn: two }), runs());
    movers.denied("desk", two);
    movers.denied("desk", two);
    expect(movers.held(asked({ turn: two }))).toEqual({ by: "spoken" });
    await refused();
    expect(movers.held(asked({ turn: two }))).toEqual({ why: "refused" });
    expect(movers.held(asked({ turn: turnAt("three") }))).toEqual({ by: "spoken" });
  });

  it("moves nothing again for a call that is run again", async () => {
    const { movers, asked, runs, did } = room();
    movers.spoken("desk");
    const call = asked();
    await movers.move(call, runs());
    expect(await movers.move(call, runs())).toEqual(DONE);
    expect(did).toEqual(["moved"]);
  });
});
