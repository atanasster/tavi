import { describe, expect, it } from "vitest";

import { createSpokenReplies } from "../../../src/features/device/heard.js";

/** A turn of one model call (`a1`) that wrote `text`, sent as chunks ending at `ends`, each said as `spoken`. */
function turnOf(text: string, chunks: readonly { readonly spoken: string; readonly end: number }[], attemptId = "a1") {
  const replies = createSpokenReplies();
  const turn = replies.begin("home", "device:u1");
  turn.text(attemptId, text);
  const indexes = chunks.map((chunk) => turn.chunk({ attemptId, spoken: chunk.spoken, attemptEnd: chunk.end }));
  return { replies, turn, indexes };
}

const TEXT = "Sure. It is sunny today, about 21 °C. Tomorrow it rains.";
const CHUNKS = [
  { spoken: "Sure.", end: 5 },
  { spoken: "It is sunny today, about twenty-one degrees Celsius.", end: 37 },
  { spoken: "Tomorrow it rains.", end: 56 },
];

describe("what the person heard of a spoken reply", () => {
  it("numbers the chunks as they are sent", () => {
    expect(turnOf(TEXT, CHUNKS).indexes).toEqual([0, 1, 2]);
  });

  it("cuts the reply at the chunk the device was saying, back to a word's start, and marks a sentence cut short", () => {
    const { replies } = turnOf(TEXT, CHUNKS);
    // Ten of "It is sunny today, …"'s spoken characters: "It is sunn" — back to "It is".
    const cut = replies.cut("home", { chunkIndex: 1, chars: 10 });
    expect(cut?.messages.get("assistant-a1")).toBe("Sure. It is…");
    expect(cut?.operationKey).toBe("device:u1");
    expect(replies.heardChars("home", "device:u1")).toBe(cut?.chars);
    expect(replies.heardChars("home", "device:other")).toBeUndefined();
    // Read in place, as a prefill does, before the next admission takes it.
    const [messageId, text] = [...(cut?.messages ?? new Map<string, string>())][0] ?? ["", ""];
    expect(replies.heardText("home", messageId)).toBe(text);
    expect(replies.heardText("home", "assistant-none")).toBeUndefined();
    // Taken once, by the next admission.
    expect(replies.takeCorrection("home")).toBe(cut?.messages);
    expect(replies.takeCorrection("home")).toBeUndefined();
    expect(replies.heardText("home", messageId)).toBeUndefined();
  });

  it("stands where the device last said it was, the furthest report winning, when the interrupt says nothing", () => {
    const { replies } = turnOf(TEXT, CHUNKS);
    expect(replies.played("home", { chunkIndex: 1, done: true })).toBe(true);
    expect(replies.played("home", { chunkIndex: 0, done: true })).toBe(true);
    expect(replies.played("home", { chunkIndex: 9, done: true })).toBe(false);
    expect(replies.played("elsewhere", { chunkIndex: 0, done: true })).toBe(false);
    const cut = replies.cut("home");
    // A cut at a sentence's end needs no mark.
    expect(cut?.messages.get("assistant-a1")).toBe("Sure. It is sunny today, about 21 °C.");
    expect(cut?.chars).toBe(37);
  });

  it("cuts nothing once the whole reply was said, and with no report counts every chunk sent as said", () => {
    const whole = turnOf(TEXT, CHUNKS);
    whole.replies.played("home", { chunkIndex: 2, done: true });
    expect(whole.replies.cut("home")).toBeUndefined();
    expect(turnOf(TEXT, CHUNKS).replies.cut("home")).toBeUndefined();
    // Still writing when it was talked over: what was not sent yet goes.
    const writing = turnOf(`${TEXT} And on Friday`, CHUNKS);
    expect(writing.replies.cut("home")?.messages.get("assistant-a1")).toBe(TEXT);
  });

  it("empties a later model call's text, and leaves a failed-over call's chunk uncut", () => {
    const { replies, turn } = turnOf(TEXT, CHUNKS);
    turn.text("a2", "After the tool, more.");
    turn.chunk({ attemptId: "a2", spoken: "After the tool, more.", attemptEnd: 21 });
    const cut = replies.cut("home", { chunkIndex: 0 });
    expect(cut?.messages.get("assistant-a1")).toBe("Sure.");
    expect(cut?.messages.get("assistant-a2")).toBe("");

    const failed = turnOf(TEXT, CHUNKS);
    failed.turn.discard("a1");
    expect(failed.replies.cut("home", { chunkIndex: 1, chars: 3 })).toBeUndefined();
  });

  it("cuts nothing of a reply heard to its end whose last words were never to be said, once the turn ended", () => {
    const text = `${TEXT}\n\n\`\`\`\nnpm test\n\`\`\``;
    const { replies, turn } = turnOf(text, CHUNKS);
    replies.played("home", { chunkIndex: 2, done: true });
    // Still writing: the code block might yet be followed by words.
    expect(replies.cut("home")).toBeDefined();
    turn.end();
    expect(replies.cut("home")).toBeUndefined();
  });

  it("forgets a turn joined partway: the reply stands whole", () => {
    const { replies } = turnOf(TEXT, CHUNKS);
    replies.cut("home", { chunkIndex: 0 });
    replies.forget("home");
    expect(replies.takeCorrection("home")).toBeUndefined();
    expect(replies.cut("home", { chunkIndex: 0 })).toBeUndefined();
    expect(replies.played("home", { chunkIndex: 0, done: true })).toBe(false);
  });
});
