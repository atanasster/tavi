import type { ContentLabel, DisplayFrame } from "@tavi/contracts";
import { ToolRegistry } from "@tavi/runtime";
import { EVAL_PANEL as PANEL } from "../../../../../evals/display/eval.js";
import { describe, expect, it, vi } from "vitest";

import { createDisplayHub, type HeldSink, screenPrivacy } from "../../../src/features/device/display-hub.js";
import { choiceHeard, type DisplayAnswer, registerDisplayTools } from "../../../src/features/device/display-tools.js";

/**
 * `display.show` and `display.ask`: offered only while a screen that can show them is attached; a question is
 * answered by a tap or by voice, whichever comes first, and only once; neither is an approval, and neither reaches a
 * screen the privacy rules hold back.
 */

const PUBLIC: ContentLabel = { integrity: "trusted", sources: [], principals: [], confidentiality: "public", refs: [] };

function setup() {
  let now = 0;
  let others = false;
  const privacy = screenPrivacy(() => others);
  const hub = createDisplayHub({ now: () => now, privacy });
  const tools = new ToolRegistry();
  const questions = registerDisplayTools(tools, { hub, mayShow: privacy });
  const screens: Record<string, DisplayFrame[]> = {};
  const attach = (id: string, trust: HeldSink["trust"], capabilities = PANEL, more: Pick<HeldSink, "lineBytes"> = {}) => {
    screens[id] = [];
    return hub.attach({ id, trust, capabilities, ...more, send: (frame) => screens[id]?.push(frame), close: () => undefined });
  };
  const call = async (id: string, input: unknown, label: ContentLabel = PUBLIC, signal = new AbortController().signal) =>
    await tools.get(id)?.handler({ input, contextLabel: label, signal, context: {} as never });
  const offered = async () => (await tools.listOffered({ workspaceId: "w" })).map((tool) => tool.id);
  const cardOn = (id: string) => {
    const frames = screens[id] ?? [];
    const last = [...frames].reverse().find((frame) => frame.type === "card" || frame.type === "clear");
    return last?.type === "card" ? last.card : undefined;
  };
  return {
    hub,
    questions,
    attach,
    call,
    offered,
    cardOn,
    advance: (ms: number) => {
      now += ms;
    },
    othersCome: () => {
      others = true;
    },
  };
}

describe("the display tools", () => {
  it("are offered only while a screen that can show them is attached", async () => {
    const { attach, offered } = setup();
    expect(await offered()).toEqual([]);
    const glyph = attach("plugin:frame", "readonly", { ...PANEL, catalog: ["face", "status"] });
    expect(await offered()).toEqual([]);
    if (glyph.ok) glyph.detach();
    attach("socket:1", "local");
    expect([...(await offered())].sort()).toEqual(["display.ask", "display.show"]);
  });

  it("say so when a message is cut by what a screen is sent, though its grid would hold it", async () => {
    const roomy = { ...PANEL, text: { ...PANEL.text, lines: 32, columns: 40 } };
    const cut = { shown: true, screens: 1, note: "Cut to fit: it is more than the screen is sent." };
    const line = setup();
    line.attach("serial:1", "local", roomy, { lineBytes: 300 });
    expect(await line.call("display.show", { title: "Tea", text: "word ".repeat(70).trim() })).toEqual(cut);
    expect(await line.call("display.show", { title: "Tea", text: "It is ready." })).toEqual({ shown: true, screens: 1 });
    const { attach, call } = setup();
    attach("socket:1", "local", { ...roomy, text: { ...roomy.text, scripts: ["latin", "cyrillic"] } });
    expect(await call("display.show", { title: "Чай", text: "дума ".repeat(80).trim() })).toEqual(cut);
  });

  it("asks once: the first tap ends the question, and a second answers nothing", async () => {
    const { attach, call, cardOn, questions, advance } = setup();
    attach("socket:1", "local");
    const asked = call("display.ask", { question: "Which room?", choices: ["Kitchen", "Hall"] });
    await Promise.resolve();
    const card = cardOn("socket:1");
    expect(card).toMatchObject({ slot: "main", kind: "choice", title: "Which room?", tainted: false });
    expect(card?.choices).toEqual([
      { id: "c1", label: "Kitchen" },
      { id: "c2", label: "Hall" },
    ]);
    advance(400);
    const cardId = card?.cardId ?? "";
    expect(questions.answerCard(cardId, { inputId: "t1", rev: 9, action: "select", cardId, choiceId: "c2" })).toBe(true);
    expect(questions.answerByVoice("kitchen")).toBe(false);
    expect(questions.answerCard(cardId, { inputId: "t2", rev: 9, action: "select", cardId, choiceId: "c1" })).toBe(false);
    expect(await asked).toEqual({ answer: "accept", choice: "Hall", by: "touch" });
    expect(cardOn("socket:1")).toBeUndefined();
  });

  it("takes an answer said aloud, in either language, and cancel said as cancel", async () => {
    const { attach, call, questions } = setup();
    attach("socket:1", "local");
    const asked = call("display.ask", { question: "Коя стая?", choices: ["Кухня", "Хол"] });
    await Promise.resolve();
    expect(questions.answerByVoice("в кухнята")).toBe(false);
    expect(questions.answerByVoice("Хол, моля.")).toBe(true);
    expect(await asked).toEqual({ answer: "accept", choice: "Хол", by: "voice" });
    expect(choiceHeard("never mind", ["Kitchen", "Hall"])).toBe("cancel");
    expect(choiceHeard("the kitchen or the hall", ["Kitchen", "Hall"])).toBeUndefined();
    expect(choiceHeard("the hall", ["Kitchen", "Hall"])).toBe(1);
    // One choice inside another: the longer one said is the longer one.
    expect(choiceHeard("hall upstairs", ["Hall", "Hall upstairs"])).toBe(1);
    expect(choiceHeard("the hall", ["Hall", "Hall upstairs"])).toBe(0);
  });

  it("ends a question said off with cancel, and dismisses a message only by its cancel", async () => {
    const { attach, call, cardOn, questions } = setup();
    attach("socket:1", "local");
    const asked = call("display.ask", { question: "Which room?", choices: ["Kitchen", "Hall"] });
    await Promise.resolve();
    expect(questions.answerByVoice("never mind")).toBe(true);
    expect(await asked).toEqual({ answer: "cancel", by: "voice" });
    await call("display.show", { title: "Tea is ready" });
    const message = cardOn("socket:1")?.cardId ?? "";
    expect(questions.answerCard(message, { inputId: "t1", rev: 9, action: "select", cardId: message, choiceId: "c1" })).toBe(false);
    expect(questions.answerCard(message, { inputId: "t2", rev: 9, action: "cancel", cardId: message })).toBe(true);
    expect(cardOn("socket:1")).toBeUndefined();
  });

  it("ends a private question as someone comes in, and a question whose card went answers no word", async () => {
    const { attach, call, hub, questions, othersCome } = setup();
    attach("socket:1", "local");
    const personal = call(
      "display.ask",
      { question: "Your results?", choices: ["Read", "Later"] },
      { ...PUBLIC, confidentiality: "personal" },
    );
    await Promise.resolve();
    othersCome();
    questions.withholdPrivate();
    expect(await personal).toEqual({ answer: "cancel", reason: "withheld" });
    const cleared = call("display.ask", { question: "Which room?", choices: ["Kitchen", "Hall"] });
    await Promise.resolve();
    const [card] = hub.state.cards;
    hub.dispatch({ kind: "clearCard", atMs: 0, cardId: card?.shown.cardId ?? "" });
    expect(questions.answerByVoice("kitchen")).toBe(false);
    expect(await cleared).toEqual({ answer: "cancel", reason: "withheld" });
  });

  it("asks nothing for a turn already stopped, and leaves the question waiting where it was", async () => {
    const { attach, call, cardOn, questions } = setup();
    attach("socket:1", "local");
    const first = call("display.ask", { question: "Which room?", choices: ["Kitchen", "Hall"] });
    await Promise.resolve();
    const stopped = new AbortController();
    stopped.abort();
    expect(await call("display.ask", { question: "Sure?", choices: ["Yes", "No"] }, PUBLIC, stopped.signal)).toEqual({
      answer: "cancel",
      reason: "stopped",
    });
    expect(cardOn("socket:1")?.title).toBe("Which room?");
    expect(questions.answerByVoice("hall")).toBe(true);
    expect(await first).toMatchObject({ choice: "Hall" });
  });

  it("ends a question as cancelled when no one answers in time, it is stopped, or another card takes its place", async () => {
    const { attach, call, questions } = setup();
    attach("socket:1", "local");
    const stopped = new AbortController();
    const asked = call("display.ask", { question: "Which room?", choices: ["Kitchen", "Hall"] }, PUBLIC, stopped.signal);
    await Promise.resolve();
    stopped.abort();
    expect(await asked).toEqual({ answer: "cancel", reason: "stopped" });
    expect(questions.waiting).toBe(false);
    const replaced = call("display.ask", { question: "Which room?", choices: ["Kitchen", "Hall"] });
    await Promise.resolve();
    expect(await call("display.show", { title: "Tea is ready" })).toEqual({ shown: true, screens: 1 });
    // Whoever shows it is told that not all of it is there, and how much would be.
    const text = "word ".repeat(60).trim();
    const { lines, columns } = PANEL.text;
    expect(await call("display.show", { title: "Tea is ready", text })).toEqual({
      shown: true,
      screens: 1,
      note: `Cut to fit: the screen holds ${String(lines)} lines of ${String(columns)} characters.`,
    });
    expect((await replaced) as DisplayAnswer).toEqual({ answer: "cancel", reason: "replaced" });
    vi.useFakeTimers();
    try {
      const unanswered = call("display.ask", { question: "Which room?", choices: ["Kitchen", "Hall"], seconds: 10 });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await unanswered).toEqual({ answer: "cancel", reason: "expired" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("marks what a tainted conversation asks, and keeps what a personal one asks off a screen away from the device", async () => {
    const { attach, call, cardOn, othersCome } = setup();
    attach("socket:1", "local");
    attach("lan:hall", "paired");
    await call("display.show", { title: "From the page" }, { ...PUBLIC, integrity: "untrusted" });
    expect(cardOn("socket:1")).toMatchObject({ kind: "message", tainted: true });
    expect(cardOn("lan:hall")).toMatchObject({ kind: "message", tainted: true });
    await call("display.show", { title: "Your results are in" }, { ...PUBLIC, confidentiality: "personal" });
    expect(cardOn("socket:1")).toMatchObject({ title: "Your results are in" });
    expect(cardOn("lan:hall")?.title).toBe("From the page");
    othersCome();
    expect(await call("display.show", { title: "Your results are in" }, { ...PUBLIC, confidentiality: "personal" })).toEqual({
      shown: false,
      note: "No screen here may show this now.",
    });
  });

  it("refuses a question it cannot ask: one choice, five, or the same twice", async () => {
    const { attach, call } = setup();
    attach("socket:1", "local");
    await expect(call("display.ask", { question: "Sure?", choices: ["Yes"] })).rejects.toThrow();
    await expect(call("display.ask", { question: "Sure?", choices: ["a", "b", "c", "d", "e"] })).rejects.toThrow();
    await expect(call("display.ask", { question: "Sure?", choices: ["Yes", "yes!"] })).rejects.toThrow();
  });
});
