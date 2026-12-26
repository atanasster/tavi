import {
  type DisplayCapabilities,
  type DisplayCard,
  type DisplayFrame,
  type DisplayScene,
  DisplayFrameSchema,
  utf8Bytes,
} from "@tavi/contracts";
import { EVAL_PANEL as PANEL } from "../../../../../evals/display/eval.js";
import { describe, expect, it } from "vitest";

import { cutToBytes, cutToLines, fitToSink, transliterate } from "../../../src/features/device/display-fit.js";

const TWO_BY_SIXTEEN: DisplayCapabilities = {
  ...PANEL,
  catalog: ["caption", "status"],
  face: "none",
  color: "mono",
  pointer: "none",
  text: { scripts: ["latin"], lines: 2, columns: 16 },
};
const EINK: DisplayCapabilities = { ...PANEL, update: "slow", pointer: "none", color: "gray4" };

const caption = (text: string, lang: "en" | "bg" = "en"): DisplayFrame => ({
  type: "caption",
  caption: { rev: 1, speaker: "agent", text, lang, final: true, ttlMs: 5_000 },
});

describe("transliteration", () => {
  it("writes Bulgarian in Latin letters by the streamlined system", () => {
    expect(transliterate("Здравей, свят")).toBe("Zdravey, svyat");
    expect(transliterate("щастие и България")).toBe("shtastie i Balgaria");
    expect(transliterate("ЩЕ ДОЙДА")).toBe("SHTE DOYDA");
    expect(transliterate("Жълто")).toBe("Zhalto");
    expect(transliterate("McDonald's")).toBe("McDonald's");
    expect(transliterate("НОЖ и ПЛАЖ")).toBe("NOZH i PLAZH");
    expect(transliterate("Ия и ИЯ")).toBe("Ia i IA");
    // A letter of another Cyrillic alphabet is spelled where it can be, and never left as a glyph the screen lacks.
    expect(transliterate("Київ")).toBe("Kiyiv");
    expect(transliterate("ѣ")).toBe("?");
  });
});

describe("cutting text", () => {
  it("cuts at a word to the lines and columns, with an ellipsis where it was cut", () => {
    expect(cutToLines("The weather is sunny today and warm", 2, 16)).toBe("The weather is sunny today and…");
    expect(cutToLines("The weather is sunny today and warmer", 2, 15)).toBe("The weather is sunny today…");
    expect(cutToLines("Short one", 2, 16)).toBe("Short one");
    expect(cutToLines("Supercalifragilisticexpialidocious", 1, 10)).toBe("Supercali…");
  });

  it("cuts no character in half", () => {
    expect(cutToLines("ab😀😀😀😀 x", 1, 4)).toBe("ab…");
    expect(cutToLines("ab😀😀😀😀 x", 1, 5)).toBe("ab😀…");
    expect(cutToBytes("ab😀😀", 8)).toBe("ab…");
  });

  it("cuts at a word to bytes, counted as UTF-8", () => {
    expect(cutToBytes("ясно и просто", 11)).toBe("ясно…");
    expect(cutToBytes("ясно и просто", 10)).toBe("ясн…");
    expect(utf8Bytes(cutToBytes("я".repeat(50), 21))).toBeLessThanOrEqual(21);
    expect(cutToBytes("fits", 10)).toBe("fits");
  });
});

describe("fitting a frame to a screen", () => {
  it("gives a screen with no Cyrillic its captions in Latin", () => {
    const fitted = fitToSink(caption("Добро утро", "bg"), TWO_BY_SIXTEEN);
    expect(fitted).toMatchObject({ type: "caption", caption: { text: "Dobro utro" } });
    expect(fitToSink(caption("Добро утро", "bg"), PANEL)).toMatchObject({ caption: { text: "Добро утро" } });
  });

  it("gives a 2×16 screen two lines cut at a word", () => {
    const fitted = fitToSink(caption("It will rain this afternoon so take an umbrella"), TWO_BY_SIXTEEN);
    expect(fitted?.type === "caption" ? fitted.caption.text : undefined).toBe("It will rain this afternoon…");
  });

  it("sends a screen that does not animate no attention and no speech, nor a scene's gaze", () => {
    const attend: DisplayFrame = { type: "attend", rev: 2, gaze: { azimuthDeg: 10, weight: 1 } };
    const speech: DisplayFrame = { type: "speech", rev: 3, track: { chunkId: "c", frameMs: 50, levels: "1", ageMs: 0 } };
    expect(fitToSink(attend, EINK)).toBeUndefined();
    expect(fitToSink(speech, EINK)).toBeUndefined();
    expect(fitToSink(attend, PANEL)).toEqual(attend);
    const scene: DisplayFrame = {
      type: "scene",
      scene: {
        epoch: "e",
        rev: 4,
        cue: { lifecycle: "idle", affect: { expression: "neutral" } },
        expressive: true,
        gaze: attend.gaze,
        cards: [],
      },
    };
    const slow = fitToSink(scene, EINK);
    expect(slow).toMatchObject({ scene: { rev: 4 } });
    expect(slow?.type === "scene" ? slow.scene.gaze : "missing").toBeUndefined();
  });

  it("sends a speech track's mouth shapes only to a screen that draws them, and drops them from a line too short", () => {
    const shaped: DisplayFrame = { type: "speech", rev: 3, track: { chunkId: "c", frameMs: 50, levels: "1357", shapes: "ABCD", ageMs: 0 } };
    const levelsOnly = { type: "speech", rev: 3, track: { chunkId: "c", frameMs: 50, levels: "1357", ageMs: 0 } };
    expect(fitToSink(shaped, PANEL)).toEqual(levelsOnly);
    expect(fitToSink(shaped, { ...PANEL, mouthShapes: true })).toEqual(shaped);
    const long: DisplayFrame = {
      type: "speech",
      rev: 3,
      track: { chunkId: "c", frameMs: 50, levels: "5".repeat(300), shapes: "C".repeat(300), ageMs: 0 },
    };
    const fitted = fitToSink(long, { ...PANEL, mouthShapes: true }, { lineBytes: 480 });
    expect(fitted?.type === "speech" ? fitted.track : undefined).toEqual({ chunkId: "c", frameMs: 50, levels: "5".repeat(300), ageMs: 0 });
    expect(DisplayFrameSchema.safeParse(fitted).success).toBe(true);
  });

  it("sends nothing for a catalog entry the screen lacks", () => {
    const card: DisplayFrame = {
      type: "card",
      card: {
        rev: 5,
        cardId: "a1",
        slot: "approval",
        kind: "approval",
        title: "Send it?",
        confirm: "hold",
        armMs: 300,
        ttlMs: 60_000,
        tainted: false,
      },
    };
    expect(fitToSink(card, TWO_BY_SIXTEEN)).toBeUndefined();
    expect(fitToSink(card, PANEL)).toEqual(card);
    expect(fitToSink({ type: "attend", rev: 2, gaze: { azimuthDeg: 0, weight: 1 } }, TWO_BY_SIXTEEN)).toBeUndefined();
    expect(fitToSink(caption("Hi"), { ...PANEL, catalog: ["face"] })).toBeUndefined();
    // A clear always passes: it removes what the screen may have.
    expect(fitToSink({ type: "clear", clear: { rev: 9, what: "all" } }, { ...PANEL, catalog: ["face"] })).toBeDefined();
  });

  it("cuts a frame to the bytes its line carries, and leaves it valid", () => {
    const wide = { ...PANEL, text: { scripts: ["latin", "cyrillic"] as const, lines: 30, columns: 200 } } as DisplayCapabilities;
    const long = caption("Това е едно дълго изречение, ".repeat(10).trim(), "bg");
    const fitted = fitToSink(long, wide, { lineBytes: 300 });
    expect(fitted).toBeDefined();
    const { type: _type, ...fields } = fitted as DisplayFrame;
    expect(utf8Bytes(JSON.stringify(fields))).toBeLessThanOrEqual(300);
    expect(DisplayFrameSchema.safeParse(fitted).success).toBe(true);
    const card: DisplayFrame = {
      type: "card",
      card: {
        rev: 5,
        cardId: "m1",
        slot: "main",
        kind: "message",
        title: "A note",
        body: "xxxxxxxxx ".repeat(40).trim(),
        confirm: "tap",
        armMs: 0,
        ttlMs: 9_000,
        tainted: true,
      },
    };
    // Room for it on the screen, and not on the line.
    const roomy = { ...PANEL, text: { ...PANEL.text, lines: 20, columns: 40 } };
    const bare = fitToSink(card, roomy, { lineBytes: 200 });
    expect(bare).toMatchObject({ card: { title: "A note" } });
    expect(bare?.type === "card" ? bare.card.body : "kept").toBeUndefined();
  });

  it("cuts a message to the screen's lines, its title first, and never what a person is asked", () => {
    const small = { ...PANEL, text: { ...PANEL.text, lines: 3, columns: 12 } } as DisplayCapabilities;
    const card = (kind: "message" | "approval"): DisplayFrame => ({
      type: "card",
      card: {
        rev: 5,
        slot: "main",
        cardId: "m1",
        kind,
        title: "The washing machine is done",
        body: "Take it out before it creases",
        confirm: "tap",
        armMs: 300,
        ttlMs: 30_000,
        tainted: false,
      },
    });
    // "The washing" and "machine is…": a line is left for the rest.
    expect(fitToSink(card("message"), small)).toMatchObject({ card: { title: "The washing machine is…", body: "Take it out…" } });
    expect(fitToSink(card("approval"), small)).toEqual(card("approval"));
    const line = { ...small, text: { ...small.text, lines: 1 } };
    const fitted = fitToSink(card("message"), line);
    expect(fitted).toMatchObject({ card: { title: "The washing…" } });
    expect(fitted?.type === "card" ? fitted.card.body : "kept").toBeUndefined();
  });

  it("fits a scene: cards and marks the screen has, in its script, and a scene too long for the line still sent", () => {
    const approval = {
      rev: 2,
      cardId: "a1",
      slot: "approval",
      kind: "approval",
      title: "Изпрати ли?",
      confirm: "hold",
      armMs: 300,
      ttlMs: 60_000,
      tainted: false,
    } as const;
    const choice: DisplayCard = {
      rev: 3,
      cardId: "q1",
      slot: "main",
      kind: "choice",
      title: "Q".repeat(120),
      body: "B".repeat(480),
      choices: [
        { id: "a", label: "A".repeat(48) },
        { id: "b", label: "B".repeat(48) },
      ],
      confirm: "tap",
      armMs: 0,
      ttlMs: 60_000,
      tainted: true,
    };
    const body: DisplayScene = {
      epoch: "e",
      rev: 5,
      cue: { lifecycle: "idle", affect: { expression: "neutral" } },
      expressive: true,
      cards: [approval, choice],
      status: { rev: 4, muted: true, quiet: false },
    };
    const scene: DisplayFrame = { type: "scene", scene: body };
    const latinPanel = { ...PANEL, catalog: ["face", "card.approval"], text: { ...PANEL.text, scripts: ["latin"] } } as DisplayCapabilities;
    expect(fitToSink(scene, latinPanel)).toEqual({
      type: "scene",
      scene: { ...body, cards: [{ ...approval, title: "Izprati li?" }], status: undefined },
    });
    const onLine = fitToSink(scene, PANEL, { lineBytes: 300 });
    expect(onLine).toMatchObject({ type: "scene", scene: { rev: 5, cards: [], status: { muted: true } } });
    expect(DisplayFrameSchema.safeParse(onLine).success).toBe(true);
  });

  it("cuts a card's title when its body alone does not make room, and sends no card that cannot fit", () => {
    const card: DisplayFrame = {
      type: "card",
      card: {
        rev: 5,
        cardId: "m1",
        slot: "main",
        kind: "message",
        title: "word ".repeat(24).trim(),
        confirm: "tap",
        armMs: 0,
        ttlMs: 9_000,
        tainted: true,
      },
    };
    const cut = fitToSink(card, PANEL, { lineBytes: 160 });
    expect(cut?.type === "card" ? cut.card.title.endsWith("…") : false).toBe(true);
    expect(fitToSink(card, PANEL, { lineBytes: 60 })).toBeUndefined();
  });
});
