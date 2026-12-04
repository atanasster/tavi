import { describe, expect, it } from "vitest";

import {
  DISPLAY_APPROVAL_ARM_MS,
  DISPLAY_TEXT_BYTES,
  type DisplayCapabilities,
  DisplayCapabilitiesSchema,
  type DisplayCard,
  DisplayCardSchema,
  type DisplayFrame,
  displayFrameRev,
  DisplayFrameSchema,
  DisplayInputSchema,
  type DisplayScene,
  DisplaySceneSchema,
} from "../src/display.js";

// A touch panel, oblong: every catalog entry, a face drawn on it, and room for four lines of text.
const PANEL: DisplayCapabilities = {
  catalog: ["face", "caption", "card.approval", "card.choice", "card.message", "status"],
  face: "procedural",
  width: 800,
  height: 480,
  shape: "rect",
  color: "rgb888",
  pointer: "coarse",
  update: "fast",
  buttons: 0,
  text: { scripts: ["latin", "cyrillic"], columns: 40, lines: 4 },
};

const APPROVAL: DisplayCard = {
  rev: 4,
  cardId: "a1",
  slot: "approval",
  kind: "approval",
  title: "Send the email to Maria?",
  confirm: "hold",
  armMs: 300,
  ttlMs: 60_000,
  tainted: false,
};

const SCENE: DisplayScene = {
  epoch: "e1",
  rev: 5,
  cue: { lifecycle: "speaking", affect: { expression: "happy" } },
  expressive: true,
  gaze: { azimuthDeg: 20, weight: 0.5 },
  caption: { rev: 3, speaker: "agent", text: "Done.", lang: "en", chunkId: "c0", final: true, ttlMs: 8_000 },
  cards: [APPROVAL],
  status: { rev: 2, muted: false, quiet: false },
};

/** One frame of every kind the owner sends. */
const FRAMES: readonly DisplayFrame[] = [
  { type: "scene", scene: SCENE },
  {
    type: "cue",
    rev: 6,
    cue: { lifecycle: "thinking", affect: { expression: "neutral" }, gesture: { kind: "nod", intensity: 0.5, id: "g1" } },
    expressive: true,
  },
  { type: "attend", rev: 7, gaze: { azimuthDeg: -30, elevationDeg: 5, weight: 1 } },
  { type: "speech", rev: 8, track: { chunkId: "c1", frameMs: 50, levels: "013579", ageMs: -40 } },
  { type: "caption", caption: { rev: 9, speaker: "person", text: "Какво е времето?", lang: "bg", final: false, ttlMs: 5_000 } },
  {
    type: "card",
    card: {
      ...APPROVAL,
      rev: 10,
      slot: "main",
      kind: "choice",
      cardId: "q1",
      title: "Which one?",
      choices: [
        { id: "a", label: "Red" },
        { id: "b", label: "Blue" },
      ],
      confirm: "tap",
      armMs: 0,
    },
  },
  { type: "status", status: { rev: 11, muted: true, timer: { endsInMs: 90_000 }, quiet: false } },
  { type: "clear", clear: { rev: 12, what: "card", cardId: "a1" } },
];

describe("a screen's capabilities", () => {
  it("are a strict object of closed sets", () => {
    expect(DisplayCapabilitiesSchema.parse(PANEL)).toEqual(PANEL);
    expect(
      DisplayCapabilitiesSchema.parse({ ...PANEL, maxLine: 1024, encodings: ["json"], reducedMotion: true, widthMm: 72 }).maxLine,
    ).toBe(1024);
    expect(DisplayCapabilitiesSchema.safeParse({ ...PANEL, face: "lottie" }).success).toBe(false);
    expect(DisplayCapabilitiesSchema.safeParse({ ...PANEL, catalog: ["face", "face"] }).success).toBe(false);
    expect(DisplayCapabilitiesSchema.safeParse({ ...PANEL, maxLine: 2048 }).success).toBe(false);
    expect(DisplayCapabilitiesSchema.safeParse({ ...PANEL, maxLine: 256 }).success).toBe(false);
    expect(DisplayCapabilitiesSchema.safeParse({ ...PANEL, text: { ...PANEL.text, scripts: ["arabic"] } }).success).toBe(false);
    expect(DisplayCapabilitiesSchema.safeParse({ ...PANEL, rotation: 90 }).success).toBe(false);
  });
});

describe("the frames", () => {
  it.each(FRAMES.map((frame) => [frame.type, frame] as const))("round-trip a %s frame", (_type, frame) => {
    expect(DisplayFrameSchema.parse(JSON.parse(JSON.stringify(frame)))).toEqual(frame);
  });

  it("each carry the rev they were sent at", () => {
    expect(FRAMES.map(displayFrameRev)).toEqual([5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it("refuse a field they do not have, and a kind outside the set", () => {
    for (const frame of FRAMES) expect(DisplayFrameSchema.safeParse({ ...frame, extra: 1 }).success).toBe(false);
    expect(DisplayFrameSchema.safeParse({ type: "pixels", rev: 1 }).success).toBe(false);
    expect(DisplayFrameSchema.safeParse({ type: "attend", rev: -1, gaze: { azimuthDeg: 0, weight: 1 } }).success).toBe(false);
  });

  it("refuse a caption over its bound in bytes, counted as UTF-8", () => {
    const caption = {
      rev: 1,
      speaker: "agent",
      text: "a".repeat(DISPLAY_TEXT_BYTES.caption),
      lang: "en",
      final: true,
      ttlMs: 1_000,
    } as const;
    expect(DisplayFrameSchema.safeParse({ type: "caption", caption }).success).toBe(true);
    // Cyrillic is two bytes a letter: half as many letters fit.
    const cyrillic = "я".repeat(DISPLAY_TEXT_BYTES.caption / 2 + 1);
    expect(DisplayFrameSchema.safeParse({ type: "caption", caption: { ...caption, text: cyrillic, lang: "bg" } }).success).toBe(false);
    expect(DisplayFrameSchema.safeParse({ type: "caption", caption: { ...caption, text: `${caption.text}a` } }).success).toBe(false);
  });

  it("keep everything shown to a lifetime", () => {
    const caption = { rev: 1, speaker: "agent", text: "Hi", lang: "en", final: true } as const;
    expect(DisplayFrameSchema.safeParse({ type: "caption", caption }).success).toBe(false);
    expect(DisplayFrameSchema.safeParse({ type: "caption", caption: { ...caption, ttlMs: 0 } }).success).toBe(false);
  });
});

describe("a card", () => {
  it("in the approval slot is an approval, never tainted", () => {
    expect(DisplayCardSchema.safeParse(APPROVAL).success).toBe(true);
    expect(DisplayCardSchema.safeParse({ ...APPROVAL, tainted: true }).success).toBe(false);
    expect(DisplayCardSchema.safeParse({ ...APPROVAL, kind: "message" }).success).toBe(false);
    expect(DisplayCardSchema.safeParse({ ...APPROVAL, slot: "main" }).success).toBe(false);
  });

  it("is armed, as an approval, for at least the approval's arming time", () => {
    expect(DisplayCardSchema.safeParse({ ...APPROVAL, armMs: DISPLAY_APPROVAL_ARM_MS }).success).toBe(true);
    expect(DisplayCardSchema.safeParse({ ...APPROVAL, armMs: 0, confirm: "tap" }).success).toBe(false);
  });

  it("asks with two to four distinct choices, and only a choice card has them", () => {
    const choice = { ...APPROVAL, slot: "main", kind: "choice", cardId: "q", confirm: "tap", tainted: true } as const;
    const two = [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ];
    expect(DisplayCardSchema.safeParse({ ...choice, choices: two }).success).toBe(true);
    expect(DisplayCardSchema.safeParse({ ...choice, choices: two.slice(0, 1) }).success).toBe(false);
    expect(
      DisplayCardSchema.safeParse({ ...choice, choices: [...two, ...two.map((c) => ({ ...c, id: `${c.id}2` })), { id: "e", label: "E" }] })
        .success,
    ).toBe(false);
    expect(DisplayCardSchema.safeParse({ ...choice, choices: [two[0], two[0]] }).success).toBe(false);
    expect(DisplayCardSchema.safeParse(choice).success).toBe(false);
    expect(DisplayCardSchema.safeParse({ ...choice, kind: "message", choices: two }).success).toBe(false);
  });

  it("keeps its title and body within their bytes", () => {
    expect(DisplayCardSchema.safeParse({ ...APPROVAL, title: "x".repeat(DISPLAY_TEXT_BYTES.title + 1) }).success).toBe(false);
    expect(DisplayCardSchema.safeParse({ ...APPROVAL, title: "" }).success).toBe(false);
    expect(DisplayCardSchema.safeParse({ ...APPROVAL, body: "x".repeat(DISPLAY_TEXT_BYTES.body + 1) }).success).toBe(false);
  });
});

describe("the scene", () => {
  it("never carries a gesture already past, and holds one card a slot", () => {
    expect(DisplaySceneSchema.safeParse(SCENE).success).toBe(true);
    expect(DisplaySceneSchema.safeParse({ ...SCENE, cue: { ...SCENE.cue, gesture: { kind: "nod", intensity: 1, id: "g" } } }).success).toBe(
      false,
    );
    expect(DisplaySceneSchema.safeParse({ ...SCENE, cards: [APPROVAL, { ...APPROVAL, cardId: "a2" }] }).success).toBe(false);
    const message = { ...APPROVAL, slot: "main", kind: "message", armMs: 0, confirm: "tap" } as const;
    expect(DisplaySceneSchema.safeParse({ ...SCENE, cards: [APPROVAL, { ...message, cardId: "m1" }] }).success).toBe(true);
    expect(DisplaySceneSchema.safeParse({ ...SCENE, cards: [APPROVAL, message] }).success).toBe(false);
  });

  it("clears a card by its id, and nothing else by one", () => {
    expect(DisplayFrameSchema.safeParse({ type: "clear", clear: { rev: 1, what: "all" } }).success).toBe(true);
    expect(DisplayFrameSchema.safeParse({ type: "clear", clear: { rev: 1, what: "caption", cardId: "a1" } }).success).toBe(false);
  });
});

describe("a person's input", () => {
  it("names the rev it was made against, and its card when it answers one", () => {
    expect(DisplayInputSchema.safeParse({ inputId: "i1", rev: 4, action: "wake" }).success).toBe(true);
    expect(DisplayInputSchema.safeParse({ inputId: "i2", rev: 4, action: "accept", cardId: "a1", heldMs: 900 }).success).toBe(true);
    expect(DisplayInputSchema.safeParse({ inputId: "i3", rev: 4, action: "accept" }).success).toBe(false);
    expect(DisplayInputSchema.safeParse({ inputId: "i4", action: "stop" }).success).toBe(false);
    expect(DisplayInputSchema.safeParse({ inputId: "i5", rev: 4, action: "select", cardId: "q1", choiceId: "a" }).success).toBe(true);
    expect(DisplayInputSchema.safeParse({ inputId: "i6", rev: 4, action: "select", cardId: "q1" }).success).toBe(false);
    expect(DisplayInputSchema.safeParse({ inputId: "i7", rev: 4, action: "accept", cardId: "a1", choiceId: "a" }).success).toBe(false);
    expect(DisplayInputSchema.safeParse({ inputId: "i8", rev: 4, action: "approve", cardId: "a1" }).success).toBe(false);
  });
});
