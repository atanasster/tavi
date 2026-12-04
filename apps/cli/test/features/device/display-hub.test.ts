import { DISPLAY_MAX_SINKS, type DisplayCapabilities, type DisplayFrame } from "@tavi/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  attachLineSink,
  attachToArbiter,
  createDisplayHub,
  LINE_SCREEN_RESYNC_MS,
  displayHubOf,
  type HeldSink,
  screenPrivacy,
  withholdPrivate,
} from "../../../src/features/device/display-hub.js";
import { createEmbodimentHub, embodimentOf } from "../../../src/features/device/embodiment.js";

const PANEL: DisplayCapabilities = {
  catalog: ["face", "caption", "card.approval", "card.choice", "card.message", "status"],
  face: "procedural",
  width: 480,
  height: 480,
  shape: "round",
  color: "rgb565",
  update: "fast",
  pointer: "coarse",
  buttons: 0,
  text: { scripts: ["latin", "cyrillic"], lines: 3, columns: 28 },
};

/** A sink that keeps what it was sent, and whether it was closed. */
function sink(id: string, capabilities: DisplayCapabilities = PANEL, send?: (frame: DisplayFrame) => void) {
  const frames: DisplayFrame[] = [];
  let closed = false;
  const made: HeldSink & { readonly frames: DisplayFrame[]; readonly closed: boolean } = {
    id,
    trust: "local",
    capabilities,
    frames,
    send: (frame) => {
      send?.(frame);
      frames.push(frame);
    },
    close: () => {
      closed = true;
    },
    get closed() {
      return closed;
    },
  };
  return made;
}

describe("the display hub", () => {
  it("gives a sink the scene as it attaches, and every change after, fitted to it", () => {
    let clock = 0;
    const hub = createDisplayHub({ epoch: "e1", now: () => clock });
    hub.dispatch({ kind: "caption", atMs: 0, speaker: "agent", text: "Добро утро", lang: "bg", final: true, ttlMs: 5_000 });
    const latin = sink("latin", { ...PANEL, text: { scripts: ["latin"], lines: 2, columns: 20 } });
    clock = 100;
    expect(hub.attach(latin).ok).toBe(true);
    expect(latin.frames).toEqual([
      expect.objectContaining({
        type: "scene",
        scene: expect.objectContaining({ epoch: "e1", rev: 1, caption: expect.objectContaining({ text: "Dobro utro", ttlMs: 4_900 }) }),
      }),
    ]);
    hub.dispatch({ kind: "status", atMs: 200, muted: true, quiet: false });
    expect(latin.frames.at(-1)).toEqual({ type: "status", status: { rev: 2, muted: true, quiet: false } });
  });

  it(`refuses a sink past ${String(DISPLAY_MAX_SINKS)}, and a second with an id already held`, () => {
    const hub = createDisplayHub({ epoch: "e1", now: () => 0 });
    for (let index = 0; index < DISPLAY_MAX_SINKS; index += 1) expect(hub.attach(sink(`s${String(index)}`)).ok).toBe(true);
    expect(hub.attach(sink("fifth"))).toEqual({ ok: false, reason: "full" });
    expect(hub.attach(sink("s0"))).toEqual({ ok: false, reason: "taken" });
  });

  it("detaches a sink that throws, reports it, and keeps sending to the rest", () => {
    const said: string[] = [];
    const hub = createDisplayHub({ epoch: "e1", now: () => 0, onDiagnostic: (message) => said.push(message) });
    let failing = false;
    const bad = sink("bad", PANEL, () => {
      if (failing) throw new Error("the panel is gone");
    });
    const good = sink("good");
    hub.attach(bad);
    hub.attach(good);
    failing = true;
    hub.dispatch({ kind: "status", atMs: 1, muted: true, quiet: false });
    expect(bad.closed).toBe(true);
    expect(hub.sinks.map((held) => held.id)).toEqual(["good"]);
    expect(said).toEqual(["a screen failed and was detached"]);
    expect(good.frames.at(-1)?.type).toBe("status");
    // Room again for another.
    expect(hub.attach(sink("next")).ok).toBe(true);
  });

  it("is a body of the arbiter: it forwards the cue, attention and the voice", () => {
    let clock = 0;
    const hub = createDisplayHub({ epoch: "e1", now: () => clock });
    const arbiter = createEmbodimentHub();
    attachToArbiter(hub, arbiter);
    const panel = sink("panel");
    hub.attach(panel);
    arbiter.dispatch({ kind: "voiceDirection", azimuthDeg: 30 });
    arbiter.dispatch({ kind: "wake" });
    arbiter.dispatch({ kind: "speechTrack", track: { chunkId: "c1", frameMs: 50, levels: "0123", ageMs: 0 } });
    const types = panel.frames.map((frame) => frame.type);
    expect(types).toContain("attend");
    expect(types).toContain("speech");
    expect(panel.frames.find((frame) => frame.type === "cue")).toMatchObject({ cue: { lifecycle: "listening" } });
    // Attention a hundred times a second reaches a screen at most ten times a second.
    const before = panel.frames.filter((frame) => frame.type === "attend").length;
    for (let step = 0; step < 100; step += 1) {
      clock += 10;
      arbiter.dispatch({ kind: "voiceDirection", azimuthDeg: step % 2 === 0 ? 10 : -10 });
    }
    expect(panel.frames.filter((frame) => frame.type === "attend").length - before).toBeLessThanOrEqual(10);
  });

  it("keeps private frames from a sink the privacy rule holds back, in the scene and after", () => {
    const hub = createDisplayHub({ epoch: "e1", now: () => 0, privacy: (held, isPrivate) => !isPrivate || held.trust === "local" });
    const lan: HeldSink & { frames: DisplayFrame[] } = { ...sink("lan"), trust: "paired" };
    hub.dispatch({
      kind: "caption",
      atMs: 0,
      speaker: "person",
      text: "Call my doctor",
      lang: "en",
      final: true,
      ttlMs: 5_000,
      private: true,
    });
    hub.attach(lan);
    hub.dispatch({
      kind: "caption",
      atMs: 1,
      speaker: "person",
      text: "and my bank",
      lang: "en",
      final: true,
      ttlMs: 5_000,
      private: true,
    });
    expect(JSON.stringify(lan.frames)).not.toContain("doctor");
    expect(JSON.stringify(lan.frames)).not.toContain("bank");
    // It was sent the rest: the scene, and what is not private.
    hub.dispatch({ kind: "caption", atMs: 2, speaker: "agent", text: "Calling now.", lang: "en", final: true, ttlMs: 5_000 });
    expect(lan.frames.map((frame) => frame.type)).toEqual(["scene", "caption"]);
  });

  it("lets a detach handle let go only of its own sink, never a later one under the same id", () => {
    const hub = createDisplayHub({ epoch: "e1", now: () => 0 });
    const first = sink("line:/dev/ttyACM0");
    const attached = hub.attach(first);
    if (!attached.ok) throw new Error("not attached");
    attached.detach();
    const again = sink("line:/dev/ttyACM0");
    expect(hub.attach(again).ok).toBe(true);
    attached.detach();
    expect(hub.sinks).toEqual([again]);
    expect(first.closed).toBe(true);
    expect(again.closed).toBe(false);
  });

  it("refuses a sink that fails as it is given the scene", () => {
    const said: string[] = [];
    const hub = createDisplayHub({ epoch: "e1", now: () => 0, onDiagnostic: (message) => said.push(message) });
    const broken = sink("broken", PANEL, () => {
      throw new Error("no panel");
    });
    expect(hub.attach(broken)).toEqual({ ok: false, reason: "failed" });
    expect(hub.sinks).toEqual([]);
    expect(said).toEqual(["a screen failed and was detached"]);
  });
});

describe("each owner's display hub", () => {
  it("is made once, a body of the owner's arbiter, and keeps the last privacy rule and diagnostic given", () => {
    const runtime = {};
    const hub = displayHubOf(runtime);
    expect(displayHubOf(runtime)).toBe(hub);
    const lan: HeldSink & { frames: DisplayFrame[] } = { ...sink("lan"), trust: "paired" };
    hub.attach(lan);
    displayHubOf(runtime, undefined, (held, isPrivate) => !isPrivate || held.trust === "local");
    hub.dispatch({ kind: "caption", atMs: 1, speaker: "person", text: "secret", lang: "en", final: true, ttlMs: 5_000, private: true });
    expect(JSON.stringify(lan.frames)).not.toContain("secret");
    embodimentOf(runtime).dispatch({ kind: "wake" });
    expect(lan.frames.at(-1)).toMatchObject({ type: "cue", cue: { lifecycle: "listening" } });
  });
});

describe("the owner's privacy rule", () => {
  it("sends what is private only to a screen at the device, and only while no one else is present", () => {
    let others = false;
    const rule = screenPrivacy(() => others);
    const local = sink("local");
    const lan: HeldSink = { ...sink("lan"), trust: "paired" };
    expect(rule(local, true)).toBe(true);
    expect(rule(lan, true)).toBe(false);
    expect(rule(lan, false)).toBe(true);
    others = true;
    expect(rule(local, true)).toBe(false);
    expect(rule(local, false)).toBe(true);
  });

  it("takes only what is private off the screens as someone else arrives", () => {
    const hub = createDisplayHub({ epoch: "e1", now: () => 0 });
    const panel = sink("panel");
    hub.attach(panel);
    const message = {
      cardId: "m1",
      slot: "main",
      kind: "message",
      title: "From Ana",
      body: "the test results",
      confirm: "tap",
      armMs: 0,
      ttlMs: 60_000,
      tainted: true,
    } as const;
    hub.dispatch({
      kind: "caption",
      atMs: 0,
      speaker: "person",
      text: "call my doctor",
      lang: "en",
      final: true,
      ttlMs: 5_000,
      private: true,
    });
    hub.dispatch({ kind: "card", atMs: 0, card: message, private: true });
    withholdPrivate(hub);
    expect(hub.state.caption).toBeUndefined();
    expect(hub.state.cards).toEqual([]);
    expect(panel.frames.slice(-2).map((frame) => frame.type)).toEqual(["clear", "clear"]);
    // What is not private stays.
    hub.dispatch({ kind: "caption", atMs: 1, speaker: "agent", text: "Calling.", lang: "en", final: true, ttlMs: 5_000 });
    withholdPrivate(hub);
    expect(hub.state.caption?.shown.text).toBe("Calling.");
  });

  it("sends a screen on a busy line nothing more after a frame it dropped, then the whole scene again", () => {
    vi.useFakeTimers();
    try {
      const hub = createDisplayHub({ epoch: "e1", now: () => 0 });
      const written: DisplayFrame[] = [];
      let busy = false;
      const detach = attachLineSink(
        hub,
        "line:/dev/ttyACM0",
        { capabilities: PANEL, lineBytes: 480, send: (frame) => !busy && written.push(frame) > 0 },
        () => {},
      );
      expect(written.map((frame) => frame.type)).toEqual(["scene"]);
      busy = true;
      hub.dispatch({ kind: "status", atMs: 1, muted: true, quiet: false });
      busy = false;
      // Dropped: nothing more is sent until the scene is sent again, so no later rev hides the one it missed.
      hub.dispatch({ kind: "caption", atMs: 2, speaker: "agent", text: "Hello", lang: "en", final: true, ttlMs: 5_000 });
      expect(written.map((frame) => frame.type)).toEqual(["scene"]);
      vi.advanceTimersByTime(LINE_SCREEN_RESYNC_MS);
      const again = written.at(-1);
      expect(again?.type).toBe("scene");
      expect(again?.type === "scene" ? again.scene : undefined).toMatchObject({ rev: hub.state.rev, status: { muted: true } });
      expect(hub.sinks.map((held) => held.id)).toEqual(["line:/dev/ttyACM0"]);
      detach();
      expect(hub.sinks).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
