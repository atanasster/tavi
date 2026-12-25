import { LinkServerMessageSchema, type ClientEvent, type DeviceUtteranceResult, type LinkServerMessage } from "@tavi/contracts";
import { delay } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { boardReplies, type Aloud } from "../../src/features/door/replies.js";

const event = (kind: string, more: object = {}): ClientEvent => ({ kind, ...more }) as unknown as ClientEvent;
const chunk = (text: string, more: object = {}): ClientEvent => event("speech.chunk", { text, ...more });
const turn = (subscriptionId?: string): DeviceUtteranceResult => ({
  kind: "turn",
  taskId: "t1",
  created: true,
  replay: false,
  ...(subscriptionId === undefined ? {} : { subscriptionId }),
});

/** A device's replies, with an owner that answers each question as it is told to. */
function device() {
  const log: string[] = [];
  let goOn = (): void => {};
  const replies = boardReplies(
    async () => {
      log.push("stop");
      await new Promise<void>((resolve) => (goOn = resolve));
    },
    () => {},
  );
  const got: LinkServerMessage[] = [];
  const aloud: Aloud[] = [];
  const ask = async (answer: DeviceUtteranceResult | undefined, id = 1, meanwhile = (): void => {}): Promise<void> =>
    await replies.asked({
      id,
      ask: async () => {
        log.push(`ask ${String(id)}`);
        meanwhile();
        return answer;
      },
      tell: (told) => got.push(told),
      aloud: (said) => aloud.push(said),
    });
  const said = (id = 1): string => got.flatMap((message) => (message.type === "reply" && message.id === id ? [message.text] : [])).join("");
  return { replies, got, aloud, ask, said, log, stopped: () => goOn() };
}

describe("a reply to typed words", () => {
  it("is what the owner says, joined by spaces, with what it waits for and without its fillers", async () => {
    const { replies, got, ask, said } = device();
    // Some of it may come before the owner's answer has been read.
    await ask(turn("sub"), 7, () => replies.event(chunk("It is\n ten"), "sub"));
    replies.event(chunk("One moment.", { filler: "looking" }), "sub");
    replies.event(chunk(" past\tthree. "), "sub");
    replies.event(chunk("Somebody else's."), "other");
    replies.event(chunk("Nobody's."), undefined);
    replies.event(event("approval.required", { summary: "Open the door?" }), "sub");
    replies.event(event("task.completed"), "sub");
    replies.event(chunk("Too late."), "sub");
    expect(got).toEqual([
      { type: "said", id: 7, result: "turn" },
      { type: "reply", id: 7, n: 0, text: "It is ten", last: false },
      { type: "reply", id: 7, n: 1, text: " past three.", last: false },
      { type: "reply", id: 7, n: 2, text: " Open the door?", last: false },
      { type: "reply", id: 7, n: 3, text: "", last: true },
    ]);
    expect(said(7)).toBe("It is ten past three. Open the door?");
  });

  it("is in pieces the link takes, cut between characters", async () => {
    const { replies, got, ask, said } = device();
    const long = `${"Ю".repeat(300)}${'"\\'.repeat(200)}${"🦉".repeat(200)}`;
    const cut = "🦉".slice(0, 1);
    await ask(turn("sub"));
    replies.event(chunk(`${long}${cut}`), "sub");
    replies.event(event("task.stopped"), "sub");
    expect(said()).toBe(`${long}\u{FFFD}`);
    expect(got.length).toBeGreaterThan(5);
    for (const message of got) expect(LinkServerMessageSchema.safeParse(message).success).toBe(true);
    for (const message of got)
      if (message.type === "reply") expect(Buffer.byteLength(JSON.stringify(message.text))).toBeLessThanOrEqual(514);
  });

  it("says what became of words that began no turn", async () => {
    for (const [answer, told] of [
      [{ kind: "intent", intent: "time.now", text: "Ten past.", lang: "en", effects: [] }, ["answered", "Ten past.", ""]],
      [{ kind: "muted" }, ["muted"]],
      [{ kind: "ignored", reason: "direction" }, ["ignored"]],
      [undefined, ["failed"]],
      [turn(), ["turn", ""]],
    ] as const) {
      const { got, ask } = device();
      await ask(answer as DeviceUtteranceResult | undefined);
      expect(got.map((message) => (message.type === "said" ? message.result : message.type === "reply" ? message.text : ""))).toEqual(told);
    }
  });

  it("ends when a press has stopped it, and the next question waits for that", async () => {
    const { replies, got, ask, log, stopped } = device();
    // Nothing is under way: there is nothing to stop.
    replies.cut(false);
    // A press right after a question is for that question, though the owner has not answered it.
    const first = ask(turn("one"));
    replies.cut(false);
    replies.cut(false);
    const next = ask(turn("two"), 2);
    await first;
    await delay(1);
    expect(log).toEqual(["ask 1", "stop"]);
    replies.event(event("task.stopped"), "one");
    expect(got.at(-1)).toEqual({ type: "reply", id: 1, n: 0, text: "", last: true });
    stopped();
    replies.cut(false);
    await next;
    await delay(1);
    expect(log).toEqual(["ask 1", "stop", "ask 2", "stop"]);
    stopped();
    await delay(1);
    // The turn runs on: a press may try again.
    replies.cut(false);
    await delay(1);
    expect(log.at(-1)).toBe("stop");
    expect(log).toHaveLength(5);
  });

  it("ends when something else is asked while it waits for an approval, and goes on when that is given", async () => {
    const { replies, got, ask, said } = device();
    await ask(turn("one"));
    await ask(turn("two"), 2);
    for (const subscription of ["one", "two"]) replies.event(event("approval.required", { summary: "Add milk?" }), subscription);
    replies.event(event("attempt.replaced", { discarded: true }), "one");
    replies.event(event("approval.settled"), "one");
    for (const subscription of ["one", "two"]) {
      replies.event(event("attempt.replaced"), subscription);
      replies.event(chunk("Added."), subscription);
    }
    replies.event(event("task.completed"), "one");
    expect([said(1), said(2)]).toEqual(["Add milk? Added.", "Add milk?"]);
    expect(got.filter((message) => message.type === "reply" && message.last)).toHaveLength(2);
  });

  it("loses nothing of a question that waited for another's answer", async () => {
    const { replies, ask, said } = device();
    const first = ask(turn("one"), 1, () => replies.event(chunk("One."), "one"));
    await Promise.all([first, ask(turn("two"), 2, () => replies.event(chunk("Two."), "two"))]);
    expect([said(1), said(2)]).toEqual(["One.", "Two."]);
  });

  it("keeps nothing that came for somebody else", async () => {
    const { replies, got, ask } = device();
    await ask({ kind: "muted" }, 1, () => replies.event(chunk("Not yours."), "later"));
    await ask(turn("later"), 2);
    replies.event(event("task.completed"), "later");
    expect(got.at(-1)).toEqual({ type: "reply", id: 2, n: 0, text: "", last: true });
  });

  it("ends where it is when the owner goes away, before its answer is read or after", async () => {
    const { replies, got, ask } = device();
    await ask(turn("one"));
    replies.event(chunk("Once upon"), "one");
    replies.lost();
    expect(got.at(-1)).toEqual({ type: "reply", id: 1, n: 1, text: "", last: true });
    await ask(turn("two"), 2, () => replies.lost());
    expect(got.at(-1)).toEqual({ type: "reply", id: 2, n: 0, text: "", last: true });
    const told = got.length;
    replies.event(chunk("a time"), "one");
    replies.event(chunk("a time"), "two");
    expect(got).toHaveLength(told);
  });

  it("is given to so many questions at once, and a board that asks on is told that they failed", async () => {
    const { got, ask, log } = device();
    for (let id = 1; id <= 6; id += 1) await ask(turn(`sub-${String(id)}`), id);
    expect(log).toHaveLength(4);
    expect(got.slice(-2)).toEqual([5, 6].map((id) => ({ type: "said", id, result: "failed" })));
  });
});

describe("a reply said aloud", () => {
  it("is each of its parts as the owner counts them, its fillers, and what a card does not say itself", async () => {
    const { replies, aloud, ask } = device();
    await ask(turn("sub"));
    replies.event(chunk("One moment.", { lang: "en", filler: "oneMoment", chunkIndex: 0 }), "sub");
    replies.event(chunk("Still at it.", { lang: "en", phrase: "stillWorking", chunkIndex: 0 }), "sub");
    replies.event(chunk("Десет е.", { lang: "bg", chunkIndex: 0 }), "sub");
    replies.event(event("approval.required", { summary: "Open the door?" }), "sub");
    replies.event(event("approval.required", { summary: "Open the gate?", onCard: true }), "sub");
    replies.event(chunk("That failed.", { lang: "en", phrase: "turnFailed", chunkIndex: 1 }), "sub");
    expect(aloud).toEqual([
      { text: "One moment.", lang: "en", filler: true },
      { text: "Still at it.", lang: "en", filler: true },
      { text: "Десет е.", lang: "bg", part: { taskId: "t1", chunkIndex: 0 } },
      { text: "Open the door?" },
      { text: "That failed.", lang: "en" },
    ]);
  });

  it("is an answer that came at once, unless that has no words", async () => {
    const { aloud, ask } = device();
    for (const text of ["Ten past.", ""])
      await ask({ kind: "intent", intent: "time.now", text, lang: "en", effects: [] } as unknown as DeviceUtteranceResult);
    expect(aloud).toEqual([{ text: "Ten past.", lang: "en" }]);
  });

  it("is over with a press, for what was asked before it alone, and goes on as text", async () => {
    const { replies, aloud, ask, said, stopped } = device();
    await ask(turn("one"));
    replies.event(chunk("One.", { chunkIndex: 0 }), "one");
    expect(replies.answering()).toBe(true);
    const asking = ask(turn("two"), 2);
    replies.cut(false);
    const after = ask(turn("three"), 3);
    await asking;
    await delay(1);
    stopped();
    await after;
    for (const subscription of ["one", "two", "three"]) {
      replies.event(chunk("More.", { chunkIndex: 1 }), subscription);
      replies.event(event("task.completed"), subscription);
    }
    expect(aloud.map(({ text }) => text)).toEqual(["One.", "More."]);
    expect([said(1), said(2), said(3), replies.answering()]).toEqual(["One. More.", "More.", "More.", false]);
  });

  it("is told to the owner as stopped though its turn is over, when it sounded still", async () => {
    const { replies, log, stopped } = device();
    replies.cut(false);
    replies.cut(true);
    await delay(1);
    expect(log).toEqual(["stop"]);
    stopped();
  });
});
