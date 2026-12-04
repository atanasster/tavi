import type { DisplayCard, DisplayInput, DisplayTrust } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { createDisplayInputGate, type DisplayInputDependencies } from "../../../src/features/device/display-input.js";
import { type DisplaySceneState, initialDisplayScene, reduceDisplayScene } from "../../../src/features/device/display-scene.js";

const approval = (confirm: DisplayCard["confirm"] = "tap"): Omit<DisplayCard, "rev"> => ({
  cardId: "a-1",
  slot: "approval",
  kind: "approval",
  title: "Open the front door",
  confirm,
  armMs: 300,
  ttlMs: 60_000,
  tainted: false,
});
const choice: Omit<DisplayCard, "rev"> = {
  cardId: "q-1",
  slot: "main",
  kind: "choice",
  title: "Which room?",
  choices: [
    { id: "kitchen", label: "Kitchen" },
    { id: "hall", label: "Hall" },
  ],
  confirm: "tap",
  armMs: 0,
  ttlMs: 60_000,
  tainted: false,
};

/** A scene with `card` shown at time 0, and a gate's dependencies that record what they were asked to do. */
function setUp(card: Omit<DisplayCard, "rev"> = approval(), options: { asked?: boolean; decided?: boolean } = {}) {
  let scene: DisplaySceneState = reduceDisplayScene(initialDisplayScene("e"), {
    kind: "card",
    atMs: 0,
    card,
    ...(card.kind === "approval" ? { approvalId: "apr_1" } : {}),
  }).state;
  let clock = 1_000;
  const did: string[] = [];
  const deps: DisplayInputDependencies = {
    scene: () => scene,
    now: () => clock,
    asked: (approvalId) => options.asked !== false && approvalId === "apr_1",
    decide: async (approvalId, approved) => {
      did.push(`decide ${approvalId} ${String(approved)}`);
      return options.decided !== false;
    },
    stop: async () => {
      did.push("stop");
    },
    wake: () => {
      did.push("wake");
      return true;
    },
    answerCard: (cardId, input) => {
      did.push(`answer ${cardId} ${input.action}${input.choiceId === undefined ? "" : ` ${input.choiceId}`}`);
      return true;
    },
  };
  return {
    gate: createDisplayInputGate(),
    deps,
    did,
    rev: scene.rev,
    at: (ms: number) => {
      clock = ms;
    },
    replace: (next: Omit<DisplayCard, "rev">) => {
      scene = reduceDisplayScene(scene, { kind: "card", atMs: clock, card: next, approvalId: "apr_1" }).state;
      return scene.rev;
    },
  };
}

/** A screen of `trust`, named `id`. */
const on = (trust: DisplayTrust, id = "socket:sub-1") => ({ id, trust });

const touch = (fields: Partial<DisplayInput> & Pick<DisplayInput, "inputId" | "rev" | "action">): DisplayInput => ({
  cardId: "a-1",
  ...fields,
});

describe("a screen's input gate", () => {
  it("answers an approval the device was asked, from a screen at the device, as a touch", async () => {
    const { gate, deps, did, rev } = setUp();
    expect(await gate(on("local"), touch({ inputId: "i1", rev, action: "accept" }), deps)).toEqual({ accepted: true });
    expect(did).toEqual(["decide apr_1 true"]);
    expect(await gate(on("local"), touch({ inputId: "i2", rev, action: "decline" }), deps)).toEqual({ accepted: true });
    expect(did).toEqual(["decide apr_1 true", "decide apr_1 false"]);
  });

  it("answers a resend as it did the first time, and does nothing again", async () => {
    const { gate, deps, did, rev } = setUp();
    const input = touch({ inputId: "i1", rev, action: "accept" });
    expect(await gate(on("local"), input, deps)).toEqual({ accepted: true });
    expect(await gate(on("local"), input, deps)).toEqual({ accepted: true });
    expect(did).toHaveLength(1);
  });

  it("answers a resend sent while the first is still being done alike, doing it once; another screen's same id is its own", async () => {
    const { gate, deps, did, rev } = setUp();
    let finish: (decided: boolean) => void = () => undefined;
    const slow: DisplayInputDependencies = {
      ...deps,
      decide: async (approvalId, approved) => {
        did.push(`decide ${approvalId} ${String(approved)}`);
        return await new Promise<boolean>((resolve) => {
          finish = resolve;
        });
      },
    };
    const input = touch({ inputId: "i1", rev, action: "accept" });
    const first = gate(on("local"), input, slow);
    const again = gate(on("local"), input, slow);
    finish(true);
    expect(await first).toEqual({ accepted: true });
    expect(await again).toEqual({ accepted: true });
    expect(did).toEqual(["decide apr_1 true"]);
    // Another screen, or this one attached again, counting from i1 too: its input is done.
    expect(await gate(on("local", "socket:sub-2"), input, deps)).toEqual({ accepted: true });
    expect(did).toHaveLength(2);
  });

  it("refuses an answer to a card nothing waits on as not allowed", async () => {
    const { gate, deps, rev } = setUp(choice);
    const { answerCard: _answerCard, ...without } = deps;
    expect(await gate(on("local"), { inputId: "c1", rev, action: "select", cardId: "q-1", choiceId: "hall" }, without)).toEqual({
      accepted: false,
      reason: "not-allowed",
    });
  });

  it("refuses anything from a read-only screen, and an approval from a paired one", async () => {
    const { gate, deps, did, rev } = setUp();
    for (const trust of ["readonly", "paired"] as DisplayTrust[])
      expect(await gate(on(trust), touch({ inputId: `i-${trust}`, rev, action: "accept" }), deps)).toEqual({
        accepted: false,
        reason: trust === "readonly" ? "readonly" : "not-allowed",
      });
    expect(await gate(on("readonly"), { inputId: "w1", rev, action: "wake" }, deps)).toEqual({ accepted: false, reason: "readonly" });
    // A paired screen may wake and stop.
    expect(await gate(on("paired"), { inputId: "w2", rev, action: "wake" }, deps)).toEqual({ accepted: true });
    expect(await gate(on("paired"), { inputId: "s1", rev, action: "stop" }, deps)).toEqual({ accepted: true });
    expect(did).toEqual(["wake", "stop"]);
  });

  it("refuses a card that is gone or was replaced since the input's rev, and a choice it does not offer", async () => {
    const first = setUp();
    const replaced = first.replace({ ...approval(), title: "Open the back door" });
    expect(await first.gate(on("local"), touch({ inputId: "i1", rev: replaced - 1, action: "accept" }), first.deps)).toEqual({
      accepted: false,
      reason: "stale",
    });
    expect(await first.gate(on("local"), touch({ inputId: "i2", rev: replaced, action: "accept", cardId: "gone" }), first.deps)).toEqual({
      accepted: false,
      reason: "stale",
    });
    first.at(70_000);
    expect(await first.gate(on("local"), touch({ inputId: "i3", rev: replaced, action: "accept" }), first.deps)).toEqual({
      accepted: false,
      reason: "stale",
    });
    expect(first.did).toEqual([]);

    const asked = setUp(choice);
    const select = (choiceId: string, inputId: string) =>
      asked.gate(on("local"), { inputId, rev: asked.rev, action: "select", cardId: "q-1", choiceId }, asked.deps);
    expect(await select("attic", "c1")).toEqual({ accepted: false, reason: "stale" });
    expect(await select("hall", "c2")).toEqual({ accepted: true });
    expect(asked.did).toEqual(["answer q-1 select hall"]);
  });

  it("refuses a touch before the card is armed, and an approval the device was not asked", async () => {
    const early = setUp();
    early.at(200);
    expect(await early.gate(on("local"), touch({ inputId: "i1", rev: early.rev, action: "accept" }), early.deps)).toEqual({
      accepted: false,
      reason: "unarmed",
    });
    const notAsked = setUp(approval(), { asked: false });
    expect(await notAsked.gate(on("local"), touch({ inputId: "i1", rev: notAsked.rev, action: "accept" }), notAsked.deps)).toEqual({
      accepted: false,
      reason: "not-asked",
    });
    expect([...early.did, ...notAsked.did]).toEqual([]);
  });

  it("accepts a hold card only once held long enough, and declines it with a tap", async () => {
    const { gate, deps, did, rev } = setUp(approval("hold"));
    expect(await gate(on("local"), touch({ inputId: "i1", rev, action: "accept", heldMs: 500 }), deps)).toEqual({
      accepted: false,
      reason: "too-short",
    });
    expect(await gate(on("local"), touch({ inputId: "i2", rev, action: "accept" }), deps)).toEqual({
      accepted: false,
      reason: "too-short",
    });
    expect(await gate(on("local"), touch({ inputId: "i3", rev, action: "decline" }), deps)).toEqual({ accepted: true });
    expect(await gate(on("local"), touch({ inputId: "i4", rev, action: "accept", heldMs: 800 }), deps)).toEqual({ accepted: true });
    expect(did).toEqual(["decide apr_1 false", "decide apr_1 true"]);
  });

  it("refuses an approval no longer waiting, and a cancel on an approval card", async () => {
    const settled = setUp(approval(), { decided: false });
    expect(await settled.gate(on("local"), touch({ inputId: "i1", rev: settled.rev, action: "accept" }), settled.deps)).toEqual({
      accepted: false,
      reason: "stale",
    });
    expect(await settled.gate(on("local"), touch({ inputId: "i2", rev: settled.rev, action: "cancel" }), settled.deps)).toEqual({
      accepted: false,
      reason: "not-allowed",
    });
  });
});
