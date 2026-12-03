import { CLIENT_PROTOCOL_VERSION, type ClientEvent, type UnsequencedClientEvent } from "@tavi/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fillerChooser } from "../../../src/features/device/fillers.js";
import { createSpokenReplies } from "../../../src/features/device/heard.js";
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

/** A device's stream in English, on which a lamp may be switched by voice. */
const sentApprovals: string[] = [];
const spoken = (fromStart: boolean) =>
  speechStream("en", { fromStart, voiceApprovable: (toolName) => toolName === "house.lamp", asked: (id) => sentApprovals.push(id) });

describe("speechStream", () => {
  it("passes an approval with what to say and whether a yes may answer it, never the call's input or the rule it saves", () => {
    const stream = spoken(false);
    const asked = (toolName: string) =>
      stream(
        event({
          ...ids,
          kind: "approval.required",
          callId: "c",
          toolName,
          summary: "Open the front door",
          input: { code: "1234" },
          steps: 1,
          approvalId: "approval:1",
          subjects: ["front"],
          allowedScopes: ["once", "session"],
          display: { title: "Open the front door", detail: "code 1234", destructive: true },
        }),
      ).events[0];
    const door = asked("house.door");
    expect(door).toMatchObject({ kind: "approval.required", toolName: "house.door", summary: "Open the front door", input: null });
    expect(door).not.toHaveProperty("subjects");
    expect(door).not.toHaveProperty("allowedScopes");
    expect(door).not.toHaveProperty("voiceApprovable");
    // The card's title and whether it cannot be undone; its other fields are the call's input.
    expect(door).toHaveProperty("display", { title: "Open the front door", destructive: true });
    expect(sentApprovals).toContain("approval:1");
    expect(asked("house.lamp")).toMatchObject({ toolName: "house.lamp", voiceApprovable: true });
  });

  it("says an open piece before a tool starts, never passes a tool's events, and ends with the turn", () => {
    const stream = spoken(false);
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
    const stream = spoken(true);
    expect(said(stream(delta("The earlier turn's words.")))).toEqual([]);
    expect(said(stream(event({ ...ids, kind: "task.completed", finalText: "x" })))).toEqual([]);
    expect(said(stream(started()))).toEqual(["run.started"]);
    expect(said(stream(delta("Mine. ")))).toEqual(["b1:Mine."]);
  });

  it("from its start, in a Home with turns already, starts at the attempt that replaces the last turn's", () => {
    const stream = spoken(true);
    // A failover inside the earlier turn is not this turn's start.
    expect(said(stream(event({ ...ids, kind: "attempt.replaced", supersededAttemptId: "a", reason: "x", discarded: true })))).toEqual([]);
    expect(said(stream(delta("Not mine. ")))).toEqual([]);
    expect(said(stream(event({ ...ids, kind: "attempt.replaced", supersededAttemptId: "a", reason: "next turn" })))).toEqual([
      "attempt.replaced",
    ]);
    expect(said(stream(delta("Mine. ")))).toEqual(["b1:Mine."]);
  });

  it("drops what a failed-over attempt had not said yet, says a resumed one's, and closes a block when the next begins", () => {
    const stream = spoken(false);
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

  it("numbers each chunk of the turn, and notes it with where it ends in its model call's text", () => {
    const replies = createSpokenReplies();
    const stream = speechStream("en", {
      fromStart: false,
      voiceApprovable: () => false,
      asked: () => {},
      spoken: (taskId) => replies.begin(taskId, "device:u1"),
    });
    const indexes = [...stream(delta("Sure. It is ")).events, ...stream(delta("sunny today. Bye")).events].flatMap((out) =>
      out.kind === "speech.chunk" ? [out.chunkIndex] : [],
    );
    expect(indexes).toEqual([0, 1]);
    // The device said the first to its end and three characters of the second: the reply is cut after "Sure.".
    replies.played("r", { chunkIndex: 0, done: true });
    expect(replies.cut("r", { chunkIndex: 1, chars: 3 })?.messages.get("assistant-a")).toBe("Sure. It…");
  });
});

describe("a filler while a tool runs", () => {
  afterEach(() => vi.useRealTimers());
  const tool = (callId: string, toolName = "web_search"): ClientEvent =>
    event({ ...ids, kind: "tool.started", blockId: `t-${callId}`, callId, toolName, input: {} });
  const done = (callId: string): ClientEvent =>
    event({ ...ids, kind: "tool.completed", callId, toolName: "web_search", output: "", durationMs: 1 });
  /** A stream in `language` whose later sends are kept, choosing as `choose` does. */
  const fillerStream = (
    choose = fillerChooser((toolId) => (toolId === "web_search" ? "lookingItUp" : undefined)),
    language: "en" | "bg" = "en",
  ) => {
    const later: SpokenEvents[] = [];
    const stream = speechStream(language, {
      fromStart: false,
      voiceApprovable: () => false,
      asked: () => {},
      filler: { delayMs: 700, choose },
    });
    stream.later?.((spokenNow) => void later.push(spokenNow));
    return { stream, later };
  };

  it("is said once a tool has run 700 ms with nothing said, by the name the tool declares, ephemeral and before the reply's first chunk", () => {
    vi.useFakeTimers();
    const { stream, later } = fillerStream();
    expect(said(stream(tool("c1")))).toEqual([]);
    vi.advanceTimersByTime(699);
    expect(later).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(later.flatMap((spokenNow) => spokenNow.events)).toEqual([
      expect.objectContaining({ kind: "speech.chunk", text: "Let me look that up.", filler: "lookingItUp", chunkIndex: 0, lang: "en" }),
    ]);
    // Once a turn: a second slow tool gets none, and the reply's first chunk is still the first.
    stream(done("c1"));
    stream(tool("c2"));
    vi.advanceTimersByTime(2_000);
    expect(later).toHaveLength(1);
    const reply = stream(delta("It is sunny. "));
    expect(reply.events).toEqual([expect.objectContaining({ kind: "speech.chunk", chunkIndex: 0 })]);
    expect(reply.events[0]).not.toHaveProperty("filler");
  });

  it("is not said for a tool that ends in time, after words were said, or once the device is asked something", () => {
    vi.useFakeTimers();
    const quick = fillerStream();
    quick.stream(tool("c1"));
    vi.advanceTimersByTime(500);
    quick.stream(done("c1"));
    vi.advanceTimersByTime(1_000);
    expect(quick.later).toEqual([]);

    const after = fillerStream();
    after.stream(delta("Let me check. "));
    after.stream(tool("c1"));
    vi.advanceTimersByTime(1_000);
    expect(after.later).toEqual([]);

    const asked = fillerStream();
    asked.stream(tool("c1", "house.door"));
    asked.stream(
      event({
        ...ids,
        kind: "approval.required",
        callId: "c1",
        toolName: "house.door",
        summary: "Open",
        input: {},
        steps: 1,
        approvalId: "approval:9",
      }),
    );
    vi.advanceTimersByTime(1_000);
    expect(asked.later).toEqual([]);
  });

  it("waits for every call of a step running at once, says the phrase of one still running, in the turn's language", () => {
    vi.useFakeTimers();
    const { stream, later } = fillerStream(undefined, "bg");
    // The web search ends in time: the filler is the other call's, from the generic pool.
    stream(tool("c1", "web_search"));
    stream(tool("c2", "notes.find"));
    vi.advanceTimersByTime(300);
    stream(done("c1"));
    vi.advanceTimersByTime(400);
    expect(later.flatMap((spokenNow) => spokenNow.events)).toEqual([
      expect.objectContaining({ text: "Един момент.", filler: "oneMoment", lang: "bg" }),
    ]);
  });
});

describe("fillerChooser", () => {
  it("takes the tool's own phrase, else the generic pool in turn", () => {
    const choose = fillerChooser((toolId) => (toolId === "memory.search" ? "checking" : undefined));
    expect([choose("memory.search"), choose("x"), choose("y"), choose("memory.search"), choose("z"), choose("w")]).toEqual([
      "checking",
      "oneMoment",
      "letMeSee",
      "checking",
      "justASecond",
      "oneMoment",
    ]);
  });
});
