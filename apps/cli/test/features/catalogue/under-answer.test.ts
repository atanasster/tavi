import { CONTROLS_SHOWN_MAX, TOOL_SHOWS_KEY, type Shown } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { drawsDayUnderAnswer, readsUnderAnswer, toldUnderAnswer, UNDER_ANSWER_KEY } from "../../../src/features/catalogue/under-answer.js";

const shown = (count: number, { day = false, sort = "read" as "read" | "set" } = {}): Shown[] =>
  Array.from({ length: count }, (_, at) => ({
    ref: { entry: `matter:home/${String(at)}`, sort, name: sort === "set" ? "onOff" : "power" },
    ...(day ? { day: true as const } : {}),
  }));

describe("what a model is told stands under its answer", () => {
  it("is told where a person reads the answer on a page or in a terminal, and nowhere else", () => {
    expect(readsUnderAnswer({ frontEnd: "web" }, undefined)).toBe(true);
    expect(readsUnderAnswer({ frontEnd: "ipc" }, undefined)).toBe(true);
    // What the home began itself, as a heartbeat or a reminder, was typed nowhere.
    expect(readsUnderAnswer({}, undefined)).toBe(false);
    // A worker hands its answer to the model that asked it, though it carries that chat's front end.
    expect(readsUnderAnswer({ frontEnd: "web", memoryScopeRestricted: true }, undefined)).toBe(false);
    expect(readsUnderAnswer({ frontEnd: "ipc" }, "hall")).toBe(false);
    expect(readsUnderAnswer({ frontEnd: "ipc", heldChannel: "messaging" }, undefined)).toBe(false);
    expect(readsUnderAnswer({ frontEnd: "ipc", heldConnectionId: "telegram-1" }, undefined)).toBe(false);
    expect(readsUnderAnswer({ frontEnd: "ipc", scheduleDelivery: { connectionId: "c", destination: "d" } }, undefined)).toBe(false);
  });

  it("says that the person sees it, so that it is not listed again, and what of it is there", () => {
    const said = toldUnderAnswer({ [TOOL_SHOWS_KEY]: shown(2) }, true);
    expect(said[UNDER_ANSWER_KEY]).toBe(
      "The person sees these under your answer, each as it is now. Answer what they asked in a sentence or two, and do not list it all again.",
    );
    expect(said[TOOL_SHOWS_KEY]).toHaveLength(2);
    // A control is promised only of what can be set, and a drawing only of a day that is kept.
    expect(toldUnderAnswer({ [TOOL_SHOWS_KEY]: shown(1, { sort: "set" }) }, true)[UNDER_ANSWER_KEY]).toContain(
      "each as it is now. What can be set there has its control. Answer",
    );
    const charted = toldUnderAnswer({ [TOOL_SHOWS_KEY]: shown(1, { day: true }) }, true, true)[UNDER_ANSWER_KEY];
    expect(charted).toContain(
      "each as it is now. The last 24 hours of each reading that the home keeps, or as much of them as it has kept, are drawn there as a chart,",
    );
    // A model that was told only that something is drawn there said that it cannot draw a chart, and one asked for the
    // last hour that it had none of that. The period is named: what is drawn is the last day, whatever time the answer
    // told of, and a shorter time is in it.
    expect(charted).toContain("a shorter time that they asked about, such as the last hour, is in it:");
    expect(charted).toContain("say that the last 24 hours are under your answer, and never that you cannot draw or give one. Answer");
    // A terminal prints words alone: a person there is not told of a chart that is nowhere.
    const inWords = toldUnderAnswer({ [TOOL_SHOWS_KEY]: shown(1, { day: true }) }, true)[UNDER_ANSWER_KEY];
    expect(inWords).toContain("each as it is now. No chart is drawn here: the web page draws a reading's last 24 hours. Answer");
    expect(inWords).not.toContain("are under your answer");
    expect([drawsDayUnderAnswer({ frontEnd: "web" }), drawsDayUnderAnswer({ frontEnd: "ipc" }), drawsDayUnderAnswer({})]).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("says that not all are there where the answer told of more than stand under one", () => {
    const said = toldUnderAnswer({ [TOOL_SHOWS_KEY]: shown(CONTROLS_SHOWN_MAX + 1) }, true);
    expect(said[UNDER_ANSWER_KEY]).toContain(`up to ${String(CONTROLS_SHOWN_MAX)} of what this answer told of`);
    expect(said[UNDER_ANSWER_KEY]).toContain("is told where the rest is");
    expect(toldUnderAnswer({ [TOOL_SHOWS_KEY]: shown(CONTROLS_SHOWN_MAX) }, true)[UNDER_ANSWER_KEY]).toContain("sees these");
    // It is things that are counted: so many lamps, each by its switch and how bright it is, are all there.
    const dimmed = shown(CONTROLS_SHOWN_MAX, { sort: "set" }).flatMap((one) => [one, { ref: { ...one.ref, name: "level" } }]);
    expect(toldUnderAnswer({ [TOOL_SHOWS_KEY]: dimmed }, true)[UNDER_ANSWER_KEY]).toContain("sees these");
  });

  it("says nothing where nothing is shown, or nobody sees it", () => {
    expect(toldUnderAnswer({}, true)).toEqual({});
    expect(toldUnderAnswer({ [TOOL_SHOWS_KEY]: [] }, true)).not.toHaveProperty(UNDER_ANSWER_KEY);
    expect(toldUnderAnswer({ [TOOL_SHOWS_KEY]: shown(2) }, false)).not.toHaveProperty(UNDER_ANSWER_KEY);
  });
});
