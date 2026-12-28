import type { ToolCard, TranscriptEntry } from "@tavi/client/browser";
import { expect, it } from "vitest";

import { sessionSteps, withRecorded } from "../../../src/features/chat/recorded-steps.js";
import { durationBand } from "../../../src/features/transcript/ToolCards.js";

const card = (callId: string, more: Partial<ToolCard> = {}): ToolCard => ({
  kind: "tool",
  key: `a:${callId}`,
  attemptId: "a",
  callId,
  toolName: "web_search",
  status: "completed",
  ...more,
});

it("marks only the 50% and 75% duration thresholds", () => {
  expect(durationBand(499, 1000)).toBe("");
  expect(durationBand(500, 1000)).toBe("notable");
  expect(durationBand(749, 1000)).toBe("notable");
  expect(durationBand(750, 1000)).toBe("major");
  expect(durationBand(undefined, 1000)).toBe("");
  expect(durationBand(100, undefined)).toBe("");
  expect(durationBand(100, 0)).toBe("");
});

const turn = (id: string, transcript: TranscriptEntry[], tools?: ToolCard[]) => ({
  id,
  run: { transcript },
  ...(tools === undefined ? {} : { recordedHistory: { tools } }),
});
const stepsOf = (tools: ToolCard[]) => sessionSteps([turn("r", [], tools)]).steps;

it("joins what the record kept of a call with the line shown for it, under the shown key", () => {
  const shown: TranscriptEntry[] = [card("c", { key: "saved:0" }), { kind: "text", key: "t", attemptId: "a", blockId: "b", text: "Done" }];
  const steps = stepsOf([card("c", { input: { q: "kept" }, model: "m" })]);
  const joined = withRecorded(shown, steps);
  expect(joined[0]).toMatchObject({ key: "saved:0", input: { q: "kept" }, model: "m" });
  expect(joined[1]).toBe(shown[1]);
  // The same shown card and record give the same joined object: the step block is not drawn again.
  expect(withRecorded(shown, steps)[0]).toBe(joined[0]);
});

it("lets a later record finish a call whose stream ended mid-dispatch", () => {
  const shown: TranscriptEntry[] = [card("c", { status: "running" })];
  expect(withRecorded(shown, stepsOf([card("c", { status: "completed", output: 1 })]))[0]).toMatchObject({
    status: "completed",
    output: 1,
  });
});

it("hands back the same entries when the record adds nothing", () => {
  const shown: TranscriptEntry[] = [card("c")];
  expect(withRecorded(shown, undefined)).toBe(shown);
  expect(withRecorded(shown, stepsOf([card("other")]))).toBe(shown);
});

it("sets a whole-task record against every turn on the page, not only the turn that carries it", () => {
  // The record is the task's; an earlier turn of it shows one of its calls.
  const turns = [turn("first", [card("c")]), turn("second", [], [card("c", { input: 1 }), card("d")])];
  const steps = sessionSteps(turns);
  expect(steps.unshown.get("second")?.map((step) => step.callId)).toEqual(["d"]);
  expect(steps.unshown.has("first")).toBe(false);
  // The earlier turn's card gets what the record kept of it.
  expect(withRecorded(turns[0]!.run.transcript, steps.steps)[0]).toMatchObject({ input: 1 });
});

it("leaves a call two records hold to the later turn, once", () => {
  const steps = sessionSteps([turn("first", [], [card("d")]), turn("second", [], [card("d"), card("d")])]);
  expect(steps.unshown.has("first")).toBe(false);
  expect(steps.unshown.get("second")).toHaveLength(1);
});

it("answers the same objects while the records and what is unshown stand", () => {
  const record = [card("c"), card("d")];
  const before = sessionSteps([turn("r", [], record)]);
  const after = sessionSteps([turn("r", [{ kind: "text", key: "t", attemptId: "a", blockId: "b", text: "more" }], record)], before);
  expect(after.steps).toBe(before.steps);
  expect(after.unshown.get("r")).toBe(before.unshown.get("r"));
  expect(sessionSteps([turn("r", [])]).steps).toBeUndefined();
});
