import { LinkServerMessageSchema, type ClientEvent, type DeviceUtteranceResult, type LinkServerMessage } from "@tavi/contracts";
import { delay } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { boardReplies } from "../../src/features/door/replies.js";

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
  const ask = async (answer: DeviceUtteranceResult | undefined, id = 1, meanwhile = (): void => {}): Promise<void> =>
    await replies.asked({
      id,
      ask: async () => {
        log.push(`ask ${String(id)}`);
        meanwhile();
        return answer;
      },
      tell: (told) => got.push(told),
    });
  const said = (id = 1): string => got.flatMap((message) => (message.type === "reply" && message.id === id ? [message.text] : [])).join("");
  return { replies, got, ask, said, log, stopped: () => goOn() };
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
    replies.cut();
    // A press right after a question is for that question, though the owner has not answered it.
    const first = ask(turn("one"));
    replies.cut();
    replies.cut();
    const next = ask(turn("two"), 2);
    await first;
    await delay(1);
    expect(log).toEqual(["ask 1", "stop"]);
    replies.event(event("task.stopped"), "one");
    expect(got.at(-1)).toEqual({ type: "reply", id: 1, n: 0, text: "", last: true });
    stopped();
    replies.cut();
    await next;
    await delay(1);
    expect(log).toEqual(["ask 1", "stop", "ask 2", "stop"]);
    stopped();
    await delay(1);
    // The turn runs on: a press may try again.
    replies.cut();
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
