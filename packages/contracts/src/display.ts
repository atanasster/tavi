import { z } from "zod";

import { utf8Bytes } from "./content-label.js";
import { EmbodimentCueSchema, EmbodimentGazeSchema, SpeechTrackSchema } from "./embodiment.js";
import { SUPPORTED_LOCALES } from "./i18n.js";
import { canvasCoreEnglish, type CanvasCoreT } from "./locales/core-canvas.js";

/**
 * A device's screens. The owner keeps one scene for the device (the agent's cue, where it attends, the speech track
 * playing, the caption, a card in each slot) and every screen is a sink of it:
 *
 * - a **rendering** sink (the board's panel, a microcontroller's display, a page on a tablet) is sent the scene's
 *   changes as small frames and draws them at its own rate, blending the face itself;
 * - a **drawn-for** sink (an e-ink frame that polls, an LED matrix that takes pixels) is told the scene changed, and a
 *   plugin turns it into what the panel takes, at the panel's pace.
 *
 * The owner decides, a few times a second and only on events; it never sends a frame of animation. A sink says what it
 * can show in its capabilities (`DisplayCapabilitiesSchema`) and is sent only what fits them and what it may show.
 *
 * The rules every sink keeps, which `tavi device check-display` tests:
 *
 * 1. A frame whose `rev` is at or below the last one seen in this `epoch` is dropped.
 * 2. An `input` names the `rev` it was made against; the owner refuses one whose card is gone or was replaced since.
 * 3. A card cannot be tapped for `armMs` after it appears; the first touch on a dimmed screen only wakes it.
 * 4. `confirm: "hold"` needs `DISPLAY_HOLD_MS` on the target; lifting or sliding off cancels.
 * 5. Everything shown has a `ttlMs`, and the sink removes it when it runs out, owner or no owner.
 * 6. A sink that hears nothing for `DISPLAY_LIVENESS_MS` shows that it is disconnected, never a face that looks alive.
 */

/** The most sinks the owner holds at once. */
export const DISPLAY_MAX_SINKS = 4;
/** How long a sink may hear nothing before it shows that it is disconnected. */
export const DISPLAY_LIVENESS_MS = 3_000;
/** How long a `confirm: "hold"` card must be held before it counts. */
export const DISPLAY_HOLD_MS = 800;
/** How long an approval card cannot be tapped after it appears. */
export const DISPLAY_APPROVAL_ARM_MS = 300;
/** The most `attend` frames a sink is sent a second: one more is dropped, never queued. */
export const DISPLAY_ATTEND_PER_SECOND = 10;
/** The longest line a serial screen reads unless it says more (`maxLine`), and the most it may say. */
export const DISPLAY_DEFAULT_LINE = 512;
export const DISPLAY_LONGEST_LINE = 1024;
/** The longest anything shown may stay without being said again. */
export const DISPLAY_MAX_TTL_MS = 3_600_000;

/** What a sink can show. */
export const DISPLAY_CATALOG = ["face", "caption", "card.approval", "card.choice", "card.message", "status"] as const;
export type DisplayCatalogEntry = (typeof DISPLAY_CATALOG)[number];
/**
 * `procedural`: blends the face table (`face.ts`); `glyph`: one picture a mood; `none`: no face. A glyph screen's
 * pictures are its own, for good: tavi names the states and moods they stand for (the cue's `lifecycle` and
 * `affect.expression`) and defines no set of pictures, since an e-paper frame, an LED matrix and a plugin's screen each
 * draw in their own way.
 */
export const DISPLAY_FACES = ["procedural", "glyph", "none"] as const;
export type DisplayFaceKind = (typeof DISPLAY_FACES)[number];
export const DISPLAY_SHAPES = ["rect", "round"] as const;
export const DISPLAY_COLORS = ["mono", "gray4", "rgb565", "rgb888"] as const;
/** `fast`: it animates; `slow`: e-ink, a few changes a minute; `none`: it polls, and is drawn for. */
export const DISPLAY_UPDATES = ["fast", "slow", "none"] as const;
export type DisplayUpdate = (typeof DISPLAY_UPDATES)[number];
export const DISPLAY_POINTERS = ["none", "coarse"] as const;
/** The scripts a sink has glyphs for: Latin and Cyrillic need no shaping. */
export const DISPLAY_SCRIPTS = ["latin", "cyrillic"] as const;
export type DisplayScript = (typeof DISPLAY_SCRIPTS)[number];
export const DISPLAY_ENCODINGS = ["json"] as const;
/**
 * How far a sink is trusted, by how it is attached: `local` (the device's socket, or a serial line: someone is at the
 * device) may answer an approval the device was asked; `paired` (the LAN) may wake, stop and select; `readonly` sends
 * nothing.
 */
export const DISPLAY_TRUST = ["local", "paired", "readonly"] as const;
export type DisplayTrust = (typeof DISPLAY_TRUST)[number];

/**
 * The night ceiling's floor: however a lesson set it, a lit screen keeps at least this share of its backlight at night,
 * so an error, an approval or the disconnected state can still be read.
 */
export const DISPLAY_NIGHT_FLOOR_PCT = 5;

/** The most text a sink is sent, in UTF-8 bytes. Fitting the encoded frame to a sink's line is done when it is sent. */
export const DISPLAY_TEXT_BYTES = { caption: 600, title: 120, body: 480, label: 48 } as const;

const boundedText = (bytes: number, min = 0) =>
  z
    .string()
    .min(min)
    .refine((text) => utf8Bytes(text) <= bytes, `at most ${String(bytes)} bytes`);

const DisplayIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/);
const RevSchema = z.number().int().nonnegative();
const TtlSchema = z.number().int().min(1).max(DISPLAY_MAX_TTL_MS);

/** How much text a screen holds: its lines, and how many characters fit on one. */
export const ScreenGridSchema = z.strictObject({
  lines: z.number().int().min(1).max(32),
  columns: z.number().int().min(4).max(200),
});
export type ScreenGrid = z.infer<typeof ScreenGridSchema>;

/** One size a sink draws its text at, and the grid it holds at that size. */
export const DisplayTextSizeSchema = z.strictObject({ px: z.number().int().min(6).max(200), ...ScreenGridSchema.shape });
export type DisplayTextSize = z.infer<typeof DisplayTextSizeSchema>;

export const DisplayCapabilitiesSchema = z
  .strictObject({
    catalog: z
      .array(z.enum(DISPLAY_CATALOG))
      .max(DISPLAY_CATALOG.length)
      .refine((entries) => new Set(entries).size === entries.length, "catalog entries are unique"),
    face: z.enum(DISPLAY_FACES),
    width: z.number().int().min(1).max(8192),
    height: z.number().int().min(1).max(8192),
    shape: z.enum(DISPLAY_SHAPES),
    /** The panel's width, in millimetres. */
    widthMm: z.number().positive().max(10_000).optional(),
    color: z.enum(DISPLAY_COLORS),
    update: z.enum(DISPLAY_UPDATES),
    pointer: z.enum(DISPLAY_POINTERS),
    buttons: z.number().int().min(0).max(16),
    text: z.strictObject({
      scripts: z.array(z.enum(DISPLAY_SCRIPTS)).min(1).max(DISPLAY_SCRIPTS.length),
      ...ScreenGridSchema.shape,
      /**
       * Every size it draws text at, smallest first, each with its grid. The first is its default size, whose grid is
       * `lines` and `columns` above. Absent, it has one size, and a learned text size changes nothing on it.
       */
      sizes: z
        .array(DisplayTextSizeSchema)
        .min(1)
        .max(8)
        .refine(
          (sizes) => sizes.every((size, index) => index === 0 || size.px > (sizes[index - 1]?.px ?? 0)),
          "sizes are smallest first, each once",
        )
        .optional(),
    }),
    /** On a serial line: the longest line it reads, `DISPLAY_DEFAULT_LINE` unless it says more. */
    maxLine: z.number().int().min(DISPLAY_DEFAULT_LINE).max(DISPLAY_LONGEST_LINE).optional(),
    /** The encodings it reads; absent, JSON alone. A later binary one is asked for here. */
    encodings: z.array(z.enum(DISPLAY_ENCODINGS)).min(1).max(DISPLAY_ENCODINGS.length).optional(),
    /** The sink draws the mouth's shapes (`MOUTH_SHAPES`): it is sent a speech track's `shapes`, others are not. */
    mouthShapes: z.boolean().optional(),
    /** The sink asks for stillness: the face only changes state, never moves on its own. */
    reducedMotion: z.boolean().optional(),
    /** The sink takes `prefs`: the text size the owner chose from `text.sizes`, and the night ceiling of its light. */
    preferences: z.boolean().optional(),
  })
  .refine(
    (capabilities) =>
      capabilities.text.sizes === undefined ||
      (capabilities.text.sizes[0]?.lines === capabilities.text.lines && capabilities.text.sizes[0]?.columns === capabilities.text.columns),
    "the first text size is the default one, whose grid is text.lines and text.columns",
  );
export type DisplayCapabilities = z.infer<typeof DisplayCapabilitiesSchema>;

export const DisplayCaptionSchema = z.strictObject({
  rev: RevSchema,
  speaker: z.enum(["agent", "person"]),
  text: boundedText(DISPLAY_TEXT_BYTES.caption),
  lang: z.enum(SUPPORTED_LOCALES),
  /** The speech track's chunk, so a sentence appears as it starts to sound. */
  chunkId: SpeechTrackSchema.shape.chunkId.optional(),
  /** False while the person's words are still a partial. */
  final: z.boolean(),
  ttlMs: TtlSchema,
});
export type DisplayCaption = z.infer<typeof DisplayCaptionSchema>;

export const DISPLAY_CARD_SLOTS = ["approval", "main"] as const;
export type DisplayCardSlot = (typeof DISPLAY_CARD_SLOTS)[number];
export const DISPLAY_CARD_KINDS = ["approval", "choice", "message"] as const;
export type DisplayCardKind = (typeof DISPLAY_CARD_KINDS)[number];

export const DisplayChoiceSchema = z.strictObject({ id: DisplayIdSchema, label: boundedText(DISPLAY_TEXT_BYTES.label, 1) });
export type DisplayChoice = z.infer<typeof DisplayChoiceSchema>;

/**
 * A card: an approval (only ever in the `approval` slot, never tainted, made from the approval the device is told),
 * a question with two to four choices, or a short message. `tainted` marks text from outside (a tool's output, a
 * message): plain text, and never in the approval slot.
 */
export const DisplayCardSchema = z
  .strictObject({
    rev: RevSchema,
    cardId: DisplayIdSchema,
    slot: z.enum(DISPLAY_CARD_SLOTS),
    kind: z.enum(DISPLAY_CARD_KINDS),
    title: boundedText(DISPLAY_TEXT_BYTES.title, 1),
    body: boundedText(DISPLAY_TEXT_BYTES.body).optional(),
    choices: z.array(DisplayChoiceSchema).min(2).max(4).optional(),
    confirm: z.enum(["tap", "hold"]),
    armMs: z.number().int().min(0).max(5_000),
    ttlMs: TtlSchema,
    tainted: z.boolean(),
  })
  .refine((card) => (card.kind === "approval") === (card.slot === "approval"), "an approval and only an approval takes the approval slot")
  .refine((card) => card.slot !== "approval" || !card.tainted, "a tainted card never takes the approval slot")
  .refine(
    (card) => card.kind !== "approval" || card.armMs >= DISPLAY_APPROVAL_ARM_MS,
    "an approval is armed for at least DISPLAY_APPROVAL_ARM_MS",
  )
  .refine((card) => (card.kind === "choice") === (card.choices !== undefined), "a choice card, and only one, has choices")
  .refine(
    (card) => card.choices === undefined || new Set(card.choices.map((choice) => choice.id)).size === card.choices.length,
    "choice ids are unique",
  );
export type DisplayCard = z.infer<typeof DisplayCardSchema>;

export const DisplayStatusSchema = z.strictObject({
  rev: RevSchema,
  muted: z.boolean(),
  /** A running timer: how long until it ends, from when the frame was sent. */
  timer: z.strictObject({ endsInMs: z.number().int().min(0).max(86_400_000) }).optional(),
  quiet: z.boolean(),
});
export type DisplayStatus = z.infer<typeof DisplayStatusSchema>;

export const DisplayClearSchema = z
  .strictObject({
    rev: RevSchema,
    what: z.enum(["caption", "card", "all"]),
    /** For `card`: which; absent, every card. */
    cardId: DisplayIdSchema.optional(),
  })
  .refine((clear) => clear.what === "card" || clear.cardId === undefined, "only a card is cleared by its id");
export type DisplayClear = z.infer<typeof DisplayClearSchema>;

/**
 * What the person's approved preferences ask of a sink (`DEVICE_PREFERENCE_KEYS`), sent only to one that says it takes
 * them (`preferences`): `textPx`, one of its own `text.sizes`, the owner chose for it; `nightMaxBacklightPct`, the most
 * of its light it keeps at night, never under `DISPLAY_NIGHT_FLOOR_PCT`. A field absent is the sink's own default.
 */
export const DisplayPrefsSchema = z.strictObject({
  rev: RevSchema,
  textPx: DisplayTextSizeSchema.shape.px.optional(),
  nightMaxBacklightPct: z.number().int().min(DISPLAY_NIGHT_FLOOR_PCT).max(100).optional(),
});
export type DisplayPrefs = z.infer<typeof DisplayPrefsSchema>;

/** The cue's levels: a scene never carries a gesture already past. */
const SceneCueSchema = EmbodimentCueSchema.omit({ gesture: true });

/**
 * The whole scene now, sent on attach and after a reconnect. `epoch` is new at each owner start; `rev` counts up
 * with every change. Never a gesture or speech already past.
 */
export const DisplaySceneSchema = z
  .strictObject({
    epoch: DisplayIdSchema,
    rev: RevSchema,
    cue: SceneCueSchema,
    expressive: z.boolean(),
    gaze: EmbodimentGazeSchema.optional(),
    caption: DisplayCaptionSchema.optional(),
    cards: z.array(DisplayCardSchema).max(DISPLAY_CARD_SLOTS.length),
    status: DisplayStatusSchema.optional(),
    prefs: DisplayPrefsSchema.optional(),
  })
  .refine((scene) => new Set(scene.cards.map((card) => card.slot)).size === scene.cards.length, "one card a slot")
  .refine((scene) => new Set(scene.cards.map((card) => card.cardId)).size === scene.cards.length, "card ids are unique");
export type DisplayScene = z.infer<typeof DisplaySceneSchema>;

/**
 * The frames that carry the scene's own state, the same on every transport: on a serial line they follow version 3's
 * `cue`, `attend` and `speech`, which a head is sent too.
 */
export const DISPLAY_STATE_FRAMES = [
  z.strictObject({ type: z.literal("scene"), scene: DisplaySceneSchema }),
  z.strictObject({ type: z.literal("caption"), caption: DisplayCaptionSchema }),
  z.strictObject({ type: z.literal("card"), card: DisplayCardSchema }),
  z.strictObject({ type: z.literal("status"), status: DisplayStatusSchema }),
  z.strictObject({ type: z.literal("clear"), clear: DisplayClearSchema }),
  z.strictObject({ type: z.literal("prefs"), prefs: DisplayPrefsSchema }),
] as const;

/** What the owner sends a sink, on a serial line or as `display.*` events on the device's socket. */
export const DisplayFrameSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("cue"), rev: RevSchema, cue: EmbodimentCueSchema, expressive: z.boolean() }),
  z.strictObject({ type: z.literal("attend"), rev: RevSchema, gaze: EmbodimentGazeSchema }),
  z.strictObject({ type: z.literal("speech"), rev: RevSchema, track: SpeechTrackSchema }),
  ...DISPLAY_STATE_FRAMES,
]);
export type DisplayFrame = z.infer<typeof DisplayFrameSchema>;
export type DisplayFrameType = DisplayFrame["type"];

/** The rev a frame was sent at. */
export function displayFrameRev(frame: DisplayFrame): number {
  switch (frame.type) {
    case "scene":
      return frame.scene.rev;
    case "caption":
      return frame.caption.rev;
    case "card":
      return frame.card.rev;
    case "status":
      return frame.status.rev;
    case "clear":
      return frame.clear.rev;
    case "prefs":
      return frame.prefs.rev;
    default:
      return frame.rev;
  }
}

export const DISPLAY_INPUT_ACTIONS = ["wake", "stop", "accept", "decline", "cancel", "select"] as const;
export type DisplayInputAction = (typeof DISPLAY_INPUT_ACTIONS)[number];

/**
 * What a person did on a sink: woke it, stopped the agent, or answered a card. It names the `rev` it was made against,
 * and `inputId` makes a resend harmless. `heldMs` is how long a `hold` card was held.
 */
export const DisplayInputSchema = z
  .strictObject({
    inputId: DisplayIdSchema,
    rev: RevSchema,
    action: z.enum(DISPLAY_INPUT_ACTIONS),
    cardId: DisplayIdSchema.optional(),
    choiceId: DisplayIdSchema.optional(),
    heldMs: z.number().int().min(0).max(60_000).optional(),
  })
  .refine(
    (input) => !["accept", "decline", "cancel", "select"].includes(input.action) || input.cardId !== undefined,
    "an answer names its card",
  )
  .refine((input) => (input.action === "select") === (input.choiceId !== undefined), "a select, and only a select, names a choice");
export type DisplayInput = z.infer<typeof DisplayInputSchema>;

/**
 * One screen the owner holds. A rendering sink is sent each frame; a drawn-for sink is told the scene changed, and
 * reads it when it is ready. Input never comes back through the sink: it goes through the owner's one gate.
 */
export interface DisplaySink {
  /** Where it is attached: `socket:1`, `line:/dev/ttyACM0`, `lan:kitchen`, `plugin:trmnl`. */
  readonly id: string;
  readonly trust: DisplayTrust;
  readonly capabilities: DisplayCapabilities;
  send(frame: DisplayFrame): void;
  close(): void;
}

/**
 * A plugin's screen (`provides: ["display"]`): what it can show, reviewed before its code runs. It is given the
 * scene fitted to these capabilities and only what a screen away from the device may show; it never shows an
 * approval. With `input`, a person at it may wake, stop and answer a question, as a paired screen may; approving the
 * version allows it. Without, it only shows (`readonly`).
 */
export const PluginDisplayDeclarationSchema = z.strictObject({
  capabilities: DisplayCapabilitiesSchema.refine(
    (capabilities) => !capabilities.catalog.includes("card.approval"),
    "a plugin's screen never shows an approval card",
  ),
  input: z.boolean().optional(),
});
export type PluginDisplayDeclaration = z.infer<typeof PluginDisplayDeclarationSchema>;

/** What the person is shown when they review a plugin's screen: what it is shown, and whether a person may answer on it. */
export function describeDisplayDeclaration(display: PluginDisplayDeclaration, t: CanvasCoreT = canvasCoreEnglish): string {
  const shown = display.capabilities.catalog.filter((entry) => entry !== "face" && entry !== "status");
  const shows = shown.length === 0 ? t("plugin.display.nothingMore") : shown.join(", ");
  return t(display.input === true ? "plugin.display.describeInput" : "plugin.display.describe", { shows });
}
