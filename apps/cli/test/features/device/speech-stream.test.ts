import { CLIENT_PROTOCOL_VERSION, type ClientEvent, type UnsequencedClientEvent } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { speechStream, type SpokenEvents } from "../../../src/features/device/speech-stream.js";

let sequence = 0;
const event = (body: UnsequencedClientEvent): ClientEvent =>
  ({ protocolVersion: CLIENT_PROTOCOL_VERSION, epoch: "e", sequence: sequence++, at: "2026-12-02T00:00:00.000Z", ...body }) as ClientEvent;
const ids = { runId: "r", attemptId: "a" };
const delta = (text: string, blockId = "b1"): ClientEvent => event({ ...ids, kind: "text.delta", blockId, text });
const started = (): ClientEvent => event({ ...ids, kind: "run.started", threadId: "t", workspaceId: "default" });
/** What was sent, as `block:text` for a chunk and the kind otherwise, with `done` last when the turn ended. */
const said = (spoken: SpokenEvents): string[] => [
  ...spoken.events.map((out) => (out.kind === "speech.chunk" ? `${out.blockId}:${out.text}` : out.kind)),
  ...(spoken.done ? ["done"] : []),
];

describe("speechStream", () => {
  it("says an open piece before a tool starts, never passes a tool's events, and ends with the turn", () => {
    const stream = speechStream("en", { fromStart: false });
    expect(said(stream(delta("Let me check. One mo")))).toEqual(["b1:Let me check."]);
    expect(
      said(stream(event({ ...ids, kind: "tool.started", blockId: "t", callId: "c", toolName: "weather", input: { q: "x" } }))),
    ).toEqual(["b1:One mo"]);
    expect(
      said(stream(event({ ...ids, kind: "tool.completed", callId: "c", toolName: "weather", output: "secret", durationMs: 1 }))),
    ).toEqual([]);
    expect(said(stream(delta("It is 5 °C", "b2")))).toEqual([]);
    expect(said(stream(event({ ...ids, kind: "task.completed", finalText: "It is 5 °C" })))).toEqual([
      "b2:It is five degrees Celsius",
      "task.completed",
      "done",
    ]);
  });

  it("from its start, says nothing of an earlier Home turn still finishing", () => {
    const stream = speechStream("en", { fromStart: true });
    expect(said(stream(delta("The earlier turn's words.")))).toEqual([]);
    expect(said(stream(event({ ...ids, kind: "task.completed", finalText: "x" })))).toEqual([]);
    expect(said(stream(started()))).toEqual(["run.started"]);
    expect(said(stream(delta("Mine. ")))).toEqual(["b1:Mine."]);
  });

  it("from its start, in a Home with turns already, starts at the attempt that replaces the last turn's", () => {
    const stream = speechStream("en", { fromStart: true });
    // A failover inside the earlier turn is not this turn's start.
    expect(said(stream(event({ ...ids, kind: "attempt.replaced", supersededAttemptId: "a", reason: "x", discarded: true })))).toEqual([]);
    expect(said(stream(delta("Not mine. ")))).toEqual([]);
    expect(said(stream(event({ ...ids, kind: "attempt.replaced", supersededAttemptId: "a", reason: "next turn" })))).toEqual([
      "attempt.replaced",
    ]);
    expect(said(stream(delta("Mine. ")))).toEqual(["b1:Mine."]);
  });

  it("drops what a failed-over attempt had not said yet, says a resumed one's, and closes a block when the next begins", () => {
    const stream = speechStream("en", { fromStart: false });
    stream(delta("Half a sente"));
    expect(
      said(stream(event({ ...ids, kind: "attempt.replaced", supersededAttemptId: "a", reason: "failover", discarded: true }))),
    ).toEqual([]);
    // A resume's text stands: it is said.
    stream(delta("Kept"));
    expect(said(stream(event({ ...ids, kind: "attempt.replaced", supersededAttemptId: "a", reason: "resume" })))).toEqual([
      "b1:Kept",
      "attempt.replaced",
    ]);
    stream(delta("First", "b3"));
    expect(said(stream(delta("Second.", "b4")))).toEqual(["b3:First"]);
    expect(said(stream(event({ ...ids, kind: "task.stopped", message: "stopped" })))).toEqual(["b4:Second.", "task.stopped", "done"]);
  });
});
