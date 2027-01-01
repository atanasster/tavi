import { TranscriptTurnSchema, type TranscriptTurn } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import {
  FAST_INTENT_TIMER_MAX_SECONDS,
  answerFastIntent,
  matchFastIntent,
  recordFastIntentTurn,
  spokenDuration,
} from "../../src/features/device/intents.js";

const now = new Date("2026-12-02T14:05:00.000Z");

describe("matchFastIntent", () => {
  it("matches the English intents, with a wake word, punctuation and please around them", () => {
    expect(matchFastIntent("Stop!", "en")).toEqual({ kind: "stop" });
    expect(matchFastIntent("Tavi, never mind.", "en")).toEqual({ kind: "stop" });
    expect(matchFastIntent("What time is it?", "en")).toEqual({ kind: "time" });
    expect(matchFastIntent("hey tavi what’s the date", "en")).toEqual({ kind: "date" });
    expect(matchFastIntent("Set a timer for 5 minutes, please", "en")).toEqual({ kind: "timer.set", seconds: 300 });
    expect(matchFastIntent("timer for twenty five seconds", "en")).toEqual({ kind: "timer.set", seconds: 25 });
    expect(matchFastIntent("start a timer for an hour", "en")).toEqual({ kind: "timer.set", seconds: 3600 });
    expect(matchFastIntent("set the timer for 2 minutes", "en")).toEqual({ kind: "timer.set", seconds: 120 });
    expect(matchFastIntent("set a timer for half an hour", "en")).toEqual({ kind: "timer.set", seconds: 1800 });
    expect(matchFastIntent("Cancel the timer", "en")).toEqual({ kind: "timer.cancel" });
    expect(matchFastIntent("stop the timer", "en")).toEqual({ kind: "timer.cancel" });
    expect(matchFastIntent("Louder", "en")).toEqual({ kind: "volume", step: 1 });
    expect(matchFastIntent("turn it down", "en")).toEqual({ kind: "volume", step: -1 });
    expect(matchFastIntent("Say that again?", "en")).toEqual({ kind: "repeat" });
  });

  it("matches the Bulgarian intents", () => {
    expect(matchFastIntent("Стоп!", "bg")).toEqual({ kind: "stop" });
    expect(matchFastIntent("Тави, спри.", "bg")).toEqual({ kind: "stop" });
    expect(matchFastIntent("Колко е часът?", "bg")).toEqual({ kind: "time" });
    expect(matchFastIntent("коя дата сме", "bg")).toEqual({ kind: "date" });
    expect(matchFastIntent("Пусни таймер за 10 минути", "bg")).toEqual({ kind: "timer.set", seconds: 600 });
    expect(matchFastIntent("нагласи таймер за пет минути, моля", "bg")).toEqual({ kind: "timer.set", seconds: 300 });
    expect(matchFastIntent("таймер за четиридесет и пет секунди", "bg")).toEqual({ kind: "timer.set", seconds: 45 });
    expect(matchFastIntent("пусни таймер за половин час", "bg")).toEqual({ kind: "timer.set", seconds: 1800 });
    expect(matchFastIntent("пусни таймер за дванайсет минути", "bg")).toEqual({ kind: "timer.set", seconds: 720 });
    expect(matchFastIntent("звука нагоре", "bg")).toEqual({ kind: "volume", step: 1 });
    expect(matchFastIntent("спри таймера", "bg")).toEqual({ kind: "timer.cancel" });
    expect(matchFastIntent("По-силно", "bg")).toEqual({ kind: "volume", step: 1 });
    expect(matchFastIntent("по-тихо", "bg")).toEqual({ kind: "volume", step: -1 });
    // "Тихо!" alone is "quiet!": a stop, not a volume step.
    expect(matchFastIntent("Тихо!", "bg")).toEqual({ kind: "stop" });
    expect(matchFastIntent("Кажи пак", "bg")).toEqual({ kind: "repeat" });
  });

  it("leaves everything else to the model, a sentence that only starts like an intent included", () => {
    for (const [text, locale] of [
      ["stop the car if it starts raining", "en"],
      ["what time is it in Tokyo", "en"],
      ["set a timer for 3 days", "en"],
      ["set a timer for many minutes", "en"],
      ["remind me to call mum at five", "en"],
      ["please", "en"],
      ["half an hour", "en"],
      // A one-word answer to a question the device asked is not an intent.
      ["time", "en"],
      ["the date", "en"],
      ["again", "en"],
      ["часът", "bg"],
      ["датата", "bg"],
      ["половин час", "bg"],
      ["", "en"],
      ["колко е часът в Токио", "bg"],
      ["спри да пускаш музика в кухнята", "bg"],
      ["моля", "bg"],
      ["Stop!", "bg"],
      ["Стоп!", "en"],
      [`stop ${"x".repeat(80)}`, "en"],
    ] as const) {
      expect(matchFastIntent(text, locale), `${locale}: ${text}`).toBeUndefined();
    }
    expect(matchFastIntent(`set a timer for ${FAST_INTENT_TIMER_MAX_SECONDS / 3600 + 1} hours`, "en")).toBeUndefined();
  });
});

describe("answerFastIntent", () => {
  it("says the time and date in the person's zone and language", () => {
    const berlin = { now, timeZone: "Europe/Berlin" };
    expect(answerFastIntent({ kind: "time" }, { ...berlin, locale: "en" })).toEqual({
      intent: { kind: "time" },
      text: "It's 3:05 PM.",
      effects: [],
    });
    expect(answerFastIntent({ kind: "time" }, { ...berlin, locale: "bg" }).text).toBe("Часът е 15:05.");
    expect(answerFastIntent({ kind: "date" }, { ...berlin, locale: "en" }).text).toBe("Today is Wednesday, December 2.");
    expect(answerFastIntent({ kind: "date" }, { ...berlin, locale: "bg" }).text).toBe("Днес е сряда, 2 декември.");
    // Midnight and noon on each clock, and a zone whose date is not UTC's.
    const at = (iso: string, timeZone: string, locale: "en" | "bg") =>
      answerFastIntent({ kind: "time" }, { now: new Date(iso), timeZone, locale }).text;
    expect(at("2026-12-02T00:00:00.000Z", "UTC", "en")).toBe("It's 12:00 AM.");
    expect(at("2026-12-02T12:00:00.000Z", "UTC", "en")).toBe("It's 12:00 PM.");
    expect(at("2026-12-02T00:00:00.000Z", "UTC", "bg")).toBe("Часът е 0:00.");
    const tokyo = { now: new Date("2026-12-02T20:30:00.000Z"), timeZone: "Asia/Tokyo", locale: "en" } as const;
    expect(answerFastIntent({ kind: "date" }, tokyo).text).toBe("Today is Thursday, December 3.");
    expect(answerFastIntent({ kind: "time" }, tokyo).text).toBe("It's 5:30 AM.");
  });

  it("stops without a word, and says what it did for a timer or the volume", () => {
    const at = { now, timeZone: "UTC", locale: "en" } as const;
    expect(answerFastIntent({ kind: "stop" }, at)).toEqual({ intent: { kind: "stop" }, text: "", effects: [{ kind: "interrupt" }] });
    expect(answerFastIntent({ kind: "timer.set", seconds: 5400 }, at)).toEqual({
      intent: { kind: "timer.set", seconds: 5400 },
      text: "Timer set for 1 hour and 30 minutes.",
      effects: [{ kind: "timer.set", seconds: 5400 }],
    });
    expect(answerFastIntent({ kind: "timer.cancel" }, at).effects).toEqual([{ kind: "timer.cancel" }]);
    expect(answerFastIntent({ kind: "volume", step: -1 }, { ...at, locale: "bg" })).toMatchObject({
      text: "По-тихо.",
      effects: [{ kind: "volume", step: -1 }],
    });
    expect(answerFastIntent({ kind: "repeat" }, { ...at, lastReply: "It's sunny." }).text).toBe("It's sunny.");
    expect(answerFastIntent({ kind: "repeat" }, at).text).toBe("I haven't said anything yet.");
  });

  it("says a duration with each language's plurals", () => {
    expect(spokenDuration(61, "en")).toBe("1 minute and 1 second");
    expect(spokenDuration(7200, "en")).toBe("2 hours");
    expect(spokenDuration(3661, "en")).toBe("1 hour, 1 minute and 1 second");
    expect(spokenDuration(3660, "bg")).toBe("1 час и 1 минута");
    expect(spokenDuration(125, "bg")).toBe("2 минути и 5 секунди");
  });
});

describe("recordFastIntentTurn", () => {
  it("saves an answered intent as a turn of its own, purpose intent, and never a bare stop", async () => {
    const appended: { taskId: string; admissionId?: string; turn: TranscriptTurn }[] = [];
    const transcripts = { append: async (input: (typeof appended)[number]) => (appended.push(input), appended.length) };
    const answer = answerFastIntent({ kind: "time" }, { now, timeZone: "UTC", locale: "en" });
    const input = { taskId: "chat-1", admissionId: "adm-1", prompt: "what time is it", answer, createdAt: now.toISOString() };
    expect(await recordFastIntentTurn(transcripts, input)).toBe(1);
    expect(appended[0]).toMatchObject({
      taskId: "chat-1",
      admissionId: "adm-1",
      turn: {
        admissionKind: "reply",
        prompt: "what time is it",
        items: [{ kind: "text", text: "It's 2:05 PM." }],
        outcome: { status: "completed", finalText: "It's 2:05 PM." },
        purpose: "intent",
      },
    });
    // Not held to messaging: an intent saved inside a model turn costs that turn's memory nothing.
    expect(appended[0]?.turn.channel).toBeUndefined();
    const stop = answerFastIntent({ kind: "stop" }, { now, timeZone: "UTC", locale: "en" });
    expect(await recordFastIntentTurn(transcripts, { ...input, admissionId: "adm-2", prompt: "stop", answer: stop })).toBeUndefined();
    expect(appended).toHaveLength(1);
  });

  it("keeps what of the home a plain sentence was about after its line, each once, and nothing where it was about none", async () => {
    const appended: TranscriptTurn[] = [];
    const transcripts = { append: async ({ turn }: { turn: TranscriptTurn }) => appended.push(turn) };
    const lamp = { ref: { entry: "fake:home/1", sort: "set" as const, name: "onOff" } };
    const input = {
      taskId: "chat-1",
      admissionId: "adm-1",
      prompt: "lights on",
      answer: { text: "Done: Hall lamp." },
      createdAt: now.toISOString(),
    };
    await recordFastIntentTurn(transcripts, { ...input, shows: [lamp, lamp] });
    await recordFastIntentTurn(transcripts, { ...input, admissionId: "adm-2", shows: [] });
    expect(appended.map(({ items }) => items)).toEqual([
      [
        { kind: "text", text: "Done: Hall lamp." },
        { kind: "controls", shows: [lamp] },
      ],
      [{ kind: "text", text: "Done: Hall lamp." }],
    ]);
    expect(appended.every((turn) => TranscriptTurnSchema.safeParse(turn).success)).toBe(true);
  });
});
