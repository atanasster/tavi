import {
  type ContentLabel,
  DISPLAY_NIGHT_CEILING_KEY,
  DISPLAY_TEXT_MIN_PX_KEY,
  type DisplayCapabilities,
  DisplayCapabilitiesSchema,
  type DisplayFrame,
  DisplayFrameSchema,
  learnedDisplayPreferences,
  proposedDisplayPreference,
  textSizeFor,
} from "@tavi/contracts";
import { ToolRegistry } from "@tavi/runtime";
import { EVAL_PANEL as PANEL } from "../../../../../evals/display/eval.js";
import { describe, expect, it, vi } from "vitest";

import { createDisplayHub, screenPrivacy } from "../../../src/features/device/display-hub.js";
import { type DisplayPreferenceProposal, registerDisplayTools } from "../../../src/features/device/display-tools.js";

/**
 * Display preferences a lesson sets (`display.text.minPx`, `display.night.maxBacklightPct`): read from approved
 * memories within their floor, sent as `prefs` only to a screen that takes them, fitted to its own sizes, and
 * proposed by `display.prefer` one step at a time, never from a conversation holding text from outside.
 */

const SIZED: DisplayCapabilities = {
  ...PANEL,
  preferences: true,
  text: {
    ...PANEL.text,
    sizes: [
      { px: 20, lines: PANEL.text.lines, columns: PANEL.text.columns },
      { px: 28, lines: 3, columns: 12 },
      { px: 32, lines: 2, columns: 10 },
    ],
  },
};

const PUBLIC: ContentLabel = { integrity: "trusted", sources: [], principals: [], confidentiality: "public", refs: [] };
const OUTSIDE: ContentLabel = { ...PUBLIC, integrity: "untrusted" };

describe("display preferences kept as memories", () => {
  it("reads each key within its floor, the later approval over the earlier", () => {
    expect(
      learnedDisplayPreferences([
        { key: DISPLAY_TEXT_MIN_PX_KEY, value: 24 },
        { key: DISPLAY_TEXT_MIN_PX_KEY, value: 28 },
        { key: DISPLAY_NIGHT_CEILING_KEY, value: 2 },
        { key: DISPLAY_NIGHT_CEILING_KEY, value: 10 },
        { key: "display.textScale", value: 40 },
      ]),
    ).toEqual({ textMinPx: 28, nightMaxBacklightPct: 10 });
    // Under the floor, past the largest, or not a whole number: not applied.
    expect(
      learnedDisplayPreferences([
        { key: DISPLAY_TEXT_MIN_PX_KEY, value: 200 },
        { key: DISPLAY_NIGHT_CEILING_KEY, value: 4 },
        { key: DISPLAY_NIGHT_CEILING_KEY, value: 12.5 },
      ]),
    ).toEqual({});
  });

  it("draws at the nearest size not smaller, or the largest, and at the default with nothing learned", () => {
    const sizes = SIZED.text.sizes;
    expect(textSizeFor(sizes, 24)).toBe(28);
    expect(textSizeFor(sizes, 28)).toBe(28);
    expect(textSizeFor(sizes, 64)).toBe(32);
    expect(textSizeFor(sizes, undefined)).toBeUndefined();
    expect(textSizeFor(undefined, 24)).toBeUndefined();
  });

  it("proposes one step at a time, and nothing past the last step or under the floor", () => {
    const px = [20, 28, 32];
    expect(proposedDisplayPreference("text-larger", {}, px)).toEqual({ key: DISPLAY_TEXT_MIN_PX_KEY, value: 28 });
    expect(proposedDisplayPreference("text-larger", { textMinPx: 28 }, px)).toEqual({ key: DISPLAY_TEXT_MIN_PX_KEY, value: 32 });
    expect(proposedDisplayPreference("text-larger", { textMinPx: 32 }, px)).toBeUndefined();
    expect(proposedDisplayPreference("text-smaller", { textMinPx: 32 }, px)).toEqual({ key: DISPLAY_TEXT_MIN_PX_KEY, value: 28 });
    expect(proposedDisplayPreference("text-smaller", {}, px)).toBeUndefined();
    // A learned 24 px is drawn at 28: larger is 32, not 28 again.
    expect(proposedDisplayPreference("text-larger", { textMinPx: 24 }, px)).toEqual({ key: DISPLAY_TEXT_MIN_PX_KEY, value: 32 });
    expect(proposedDisplayPreference("text-larger", {}, [])).toBeUndefined();
    expect(proposedDisplayPreference("night-dimmer", {}, px)).toEqual({ key: DISPLAY_NIGHT_CEILING_KEY, value: 20 });
    expect(proposedDisplayPreference("night-dimmer", { nightMaxBacklightPct: 10 }, px)).toEqual({
      key: DISPLAY_NIGHT_CEILING_KEY,
      value: 5,
    });
    expect(proposedDisplayPreference("night-dimmer", { nightMaxBacklightPct: 5 }, px)).toBeUndefined();
    expect(proposedDisplayPreference("night-brighter", { nightMaxBacklightPct: 50 }, px)).toEqual({
      key: DISPLAY_NIGHT_CEILING_KEY,
      value: 100,
    });
    expect(proposedDisplayPreference("night-brighter", { nightMaxBacklightPct: 100 }, px)).toBeUndefined();
  });

  it("refuses sizes out of order, and a first size that is not the default grid", () => {
    expect(DisplayCapabilitiesSchema.safeParse(SIZED).success).toBe(true);
    const sizes = SIZED.text.sizes ?? [];
    expect(DisplayCapabilitiesSchema.safeParse({ ...SIZED, text: { ...SIZED.text, sizes: [...sizes].reverse() } }).success).toBe(false);
    expect(DisplayCapabilitiesSchema.safeParse({ ...SIZED, text: { ...SIZED.text, sizes: sizes.slice(1) } }).success).toBe(false);
  });
});

describe("display preferences on the screens", () => {
  function setup() {
    const hub = createDisplayHub({ now: () => 0, privacy: screenPrivacy(() => false) });
    const screens: Record<string, DisplayFrame[]> = {};
    const attach = (id: string, capabilities: DisplayCapabilities) => {
      screens[id] = [];
      hub.attach({ id, trust: "local", capabilities, send: (frame) => screens[id]?.push(frame), close: () => undefined });
    };
    return { hub, screens, attach };
  }

  it("tells a screen that takes them its own size and the ceiling, and keeps them from one that does not", () => {
    const { hub, screens, attach } = setup();
    attach("socket:1", SIZED);
    attach("socket:2", PANEL);
    hub.dispatch({ kind: "prefs", atMs: 1, prefs: { textMinPx: 24, nightMaxBacklightPct: 10 } });
    const sent = screens["socket:1"]?.at(-1);
    expect(sent).toEqual({ type: "prefs", prefs: { rev: 1, textPx: 28, nightMaxBacklightPct: 10 } });
    expect(DisplayFrameSchema.safeParse(sent).success).toBe(true);
    expect(screens["socket:2"]?.some((frame) => frame.type === "prefs")).toBe(false);
    // The same preferences again change nothing and send nothing.
    hub.dispatch({ kind: "prefs", atMs: 2, prefs: { textMinPx: 24, nightMaxBacklightPct: 10 } });
    expect(screens["socket:1"]?.filter((frame) => frame.type === "prefs")).toHaveLength(1);
  });

  it("gives a screen attaching later the preferences in its scene, and cuts its caption to that size's grid", () => {
    const { hub, screens, attach } = setup();
    hub.dispatch({ kind: "prefs", atMs: 1, prefs: { textMinPx: 32 } });
    attach("socket:1", SIZED);
    attach("socket:2", PANEL);
    const scene = screens["socket:1"]?.[0];
    expect(scene?.type === "scene" ? scene.scene.prefs : undefined).toEqual({ rev: 1, textPx: 32 });
    const other = screens["socket:2"]?.[0];
    expect(other?.type === "scene" ? other.scene.prefs : "none").toBeUndefined();
    hub.dispatch({
      kind: "caption",
      atMs: 2,
      speaker: "agent",
      text: "one two three four five six seven eight nine ten eleven twelve",
      lang: "en",
      final: true,
      ttlMs: 5_000,
    });
    const cut = screens["socket:1"]?.at(-1);
    const lines = cut?.type === "caption" ? cut.caption.text : "";
    // Two lines of ten columns at 32 px: no more than that reaches the screen.
    expect(lines.length).toBeLessThanOrEqual(2 * 10 + 1);
    // A larger size learned while the caption is up: it is sent again, cut to the new grid.
    hub.dispatch({ kind: "prefs", atMs: 3, prefs: { textMinPx: 28 } });
    const again = screens["socket:1"]?.at(-1);
    expect(again?.type).toBe("caption");
    expect(again?.type === "caption" ? again.caption.text.length : 0).toBeLessThanOrEqual(3 * 12 + 1);
    const wide = screens["socket:2"]?.filter((frame) => frame.type === "caption")[0];
    expect(wide?.type === "caption" ? wide.caption.text.length : 0).toBeGreaterThan(lines.length);
  });
});

describe("display.prefer", () => {
  function setup() {
    const hub = createDisplayHub({ now: () => 0, privacy: screenPrivacy(() => false) });
    const tools = new ToolRegistry();
    const proposed: DisplayPreferenceProposal[] = [];
    const proposePreference = vi.fn(async (proposal: DisplayPreferenceProposal) => {
      if (proposed.some((one) => one.key === proposal.key)) return false;
      proposed.push(proposal);
      return true;
    });
    registerDisplayTools(tools, { hub, mayShow: () => true, proposePreference });
    const attach = (id: string, capabilities: DisplayCapabilities) =>
      hub.attach({ id, trust: "local", capabilities, send: () => undefined, close: () => undefined });
    const call = async (input: unknown, label: ContentLabel = PUBLIC, turnLabel?: ContentLabel) =>
      await tools.get("display.prefer")?.handler({
        input,
        contextLabel: label,
        ...(turnLabel === undefined ? {} : { turnLabel }),
        signal: new AbortController().signal,
        context: {} as never,
      });
    const offered = async () => (await tools.listOffered({ workspaceId: "w" })).map((tool) => tool.id);
    return { hub, attach, call, offered, proposed };
  }

  it("is offered only while a screen that takes preferences is attached", async () => {
    const { attach, offered } = setup();
    attach("socket:1", PANEL);
    expect(await offered()).not.toContain("display.prefer");
    attach("socket:2", SIZED);
    expect(await offered()).toContain("display.prefer");
  });

  it("proposes the next size up from what is in force, and changes nothing itself", async () => {
    const { hub, attach, call, proposed } = setup();
    attach("socket:1", SIZED);
    expect(await call({ change: "text-larger" })).toMatchObject({ proposed: true, key: DISPLAY_TEXT_MIN_PX_KEY, value: 28 });
    expect(hub.state.prefs).toBeUndefined();
    hub.dispatch({ kind: "prefs", atMs: 1, prefs: { textMinPx: 32 } });
    expect(await call({ change: "text-larger" })).toMatchObject({ proposed: false });
    expect(proposed).toEqual([{ key: DISPLAY_TEXT_MIN_PX_KEY, value: 28, change: "text-larger" }]);
  });

  it("says so when nothing was filed, as one under the same key still waits", async () => {
    const { attach, call, proposed } = setup();
    attach("socket:1", SIZED);
    expect(await call({ change: "night-dimmer" })).toMatchObject({ proposed: true });
    expect(await call({ change: "night-dimmer" })).toMatchObject({ proposed: false });
    expect(proposed).toHaveLength(1);
  });

  it("proposes nothing when called outside a turn from a conversation holding text from outside", async () => {
    const { attach, call, proposed } = setup();
    attach("socket:1", SIZED);
    expect(await call({ change: "night-dimmer" }, OUTSIDE)).toMatchObject({ proposed: false });
    expect(proposed).toEqual([]);
  });

  it("proposes a wish spoken in a clean turn after an earlier turn read text from outside, marked as following it", async () => {
    const { attach, call, proposed } = setup();
    attach("socket:1", SIZED);
    expect(await call({ change: "text-larger" }, OUTSIDE, PUBLIC)).toMatchObject({
      proposed: true,
      key: DISPLAY_TEXT_MIN_PX_KEY,
      followsRead: true,
    });
    expect(proposed).toHaveLength(1);
    expect(proposed[0]?.provenance).toMatchObject({ integrity: "untrusted" });
  });

  it("proposes a wish in a conversation that read nothing from outside without the mark", async () => {
    const { attach, call, proposed } = setup();
    attach("socket:1", SIZED);
    const answer = await call({ change: "text-larger" }, PUBLIC, PUBLIC);
    expect(answer).toMatchObject({ proposed: true });
    expect(answer).not.toHaveProperty("followsRead");
    expect(proposed[0]).not.toHaveProperty("provenance");
  });

  it("proposes nothing in a turn that read text from outside", async () => {
    const { attach, call, proposed } = setup();
    attach("socket:1", SIZED);
    expect(await call({ change: "night-dimmer" }, OUTSIDE, OUTSIDE)).toMatchObject({
      proposed: false,
      note: expect.stringContaining("this turn read text from outside"),
    });
    expect(proposed).toEqual([]);
  });
});
