import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { boardBells } from "../../src/features/door/bells.js";
import type { ToSay } from "../../src/features/door/mouth.js";

const SAYS_MS = 1_000;

/** A device's bells, over a mouth that takes a second to say anything. */
function bells(dueMs: readonly number[] = []) {
  const kept: (readonly number[])[] = [];
  const beganMs = Date.now();
  const said: string[] = [];
  const told: string[] = [];
  const log: string[] = [];
  const rung: string[] = [];
  const state = { speaks: true, says: true, talking: false, answering: false };
  let queue: ToSay[] = [];
  let silentSinceMs = Number.NEGATIVE_INFINITY;
  const next = (): void => {
    const [one] = queue;
    if (one === undefined) return void (silentSinceMs = Date.now());
    one.started?.();
    said.push(`${"text" in one.what ? one.what.text : `chime ${String(one.what.sound.length)}`} ${String((Date.now() - beganMs) / 1_000)}`);
    setTimeout(() => {
      if (queue[0] !== one) return;
      queue.shift();
      one.over?.({ began: true, whole: true, chars: 0 });
      next();
    }, SAYS_MS);
  };
  const mouth = {
    silentMs: () => (queue.length > 0 ? 0 : Date.now() - silentSinceMs),
    say: (one: ToSay) => {
      queue.push(one);
      if (queue.length === 1) next();
      return () => {
        const at = queue.indexOf(one);
        if (at < 0) return;
        queue.splice(at, 1);
        one.over?.({ began: at === 0, whole: false, chars: 0 });
        if (at === 0) next();
      };
    },
    hush: () => {
      const [stopped, ...rest] = queue;
      queue = [];
      silentSinceMs = Date.now();
      stopped?.over?.({ began: true, whole: false, chars: 0 });
      for (const one of rest) one.over?.({ began: false, whole: false, chars: 0 });
    },
  };
  const mine = boardBells({
    mouth,
    speaks: () => state.speaks,
    says: () => state.says,
    talking: () => state.talking,
    answering: () => state.answering,
    timerWords: () => ({ text: "Time is up.", lang: "en" }),
    said: (noticeId) => told.push(noticeId),
    rings: (on) => rung.push(`${on ? "rings" : "quiet"} ${String((Date.now() - beganMs) / 1_000)}`),
    kept: { dueMs, changed: (now) => kept.push(now) },
    log: (line) => log.push(line),
    nowMs: () => Date.now(),
  });
  const timer = (seconds: number): void => mine.take([{ kind: "timer.set", seconds }]);
  const remind = (noticeId: string): void => mine.remind({ noticeId, say: `Mind ${noticeId}.`, lang: "en" });
  /** Has it say `text` for a chat, and keeps how that ended. */
  const ends: string[] = [];
  const announce = (text: string, ttlMs = 30_000) => mine.announce({ say: text, lang: "en" }, ttlMs, (how) => ends.push(`${text} ${how}`));
  return { mine, mouth, said, told, rung, kept, log, state, timer, remind, ends, announce };
}

const seconds = async (count: number): Promise<void> => void (await vi.advanceTimersByTimeAsync(count * 1_000));

describe("a timer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("plays a short tone at once for what needs no words, and none where there is no speaker", () => {
    const { mine, said, state } = bells();
    mine.take([{ kind: "chime", name: "done" }]);
    expect(said).toEqual([expect.stringMatching(/^chime \d+ 0$/)]);
    state.speaks = false;
    mine.take([{ kind: "chime", name: "done" }]);
    expect(said).toHaveLength(1);
  });

  it("chimes and says so, and chimes on for a minute when nobody comes", async () => {
    const { mine, said, timer } = bells();
    timer(10);
    expect(mine.waits()).toBe(true);
    await seconds(9.9);
    expect(said).toEqual([]);
    await seconds(20);
    expect(said).toEqual(["chime 17920 10", "Time is up. 11", "chime 17920 14", "chime 17920 18", "chime 17920 22", "chime 17920 26"]);
    await seconds(200);
    expect([said.length, said.at(-1), mine.waits()]).toEqual([18, "chime 17920 66", false]);
  });

  it("says that it rings from its first chime until a press, or until nobody came", async () => {
    const { mine, rung, timer, state } = bells();
    state.talking = true;
    timer(1);
    timer(100);
    await seconds(2);
    // Not before it is heard: somebody talks.
    expect(rung).toEqual([]);
    state.talking = false;
    await seconds(8);
    expect(rung.length).toBe(1);
    mine.hush();
    expect(rung.at(-1)).toBe("quiet 10");
    await seconds(170);
    expect(rung.slice(2)).toEqual(["rings 100", "quiet 160"]);
    timer(1);
    await seconds(2);
    mine.forget();
    expect(rung.slice(4)).toEqual(["rings 181", "quiet 182"]);
  });

  it("is stopped by a press, which does no more then, and by no other", async () => {
    const { mine, said, timer } = bells();
    timer(5);
    timer(60);
    expect(mine.hush()).toBe(false);
    await seconds(5.5);
    expect(mine.hush()).toBe(true);
    expect(mine.hush()).toBe(false);
    await seconds(50);
    expect([said, mine.waits()]).toEqual([["chime 17920 5"], true]);
    await seconds(6);
    expect(said.length).toBe(3);
  });

  it("rings still when it ran out while a reminder was said that a press stopped", async () => {
    const { mine, said, timer, remind } = bells();
    timer(1);
    remind("one");
    await seconds(1.5);
    expect(mine.hush()).toBe(true);
    await seconds(2.5);
    expect(said.map((one) => one.replace(/ [\d.]+$/u, ""))).toEqual(["chime 5120", "Mind one.", "chime 17920", "Time is up."]);
  });

  it("is one ring with another that runs out while it rings: a press stops both", async () => {
    const { mine, said, timer } = bells();
    timer(1);
    timer(2);
    // The second has run out, and waits for the words of the first to end.
    await seconds(2.5);
    expect(mine.hush()).toBe(true);
    await seconds(60);
    expect([said.length, mine.waits()]).toEqual([2, false]);
  });

  it("is let go again: what rings, else the last that was set", async () => {
    const { mine, said, timer } = bells();
    timer(5);
    timer(10);
    mine.take([{ kind: "timer.cancel" }]);
    await seconds(5.1);
    mine.take([{ kind: "timer.cancel" }]);
    await seconds(60);
    expect([said, mine.waits()]).toEqual([["chime 17920 5"], false]);
  });

  it("waits for a person who talks and for what is being said, and for a speaker for no more than an hour", async () => {
    const { mine, mouth, said, state, timer } = bells();
    timer(1);
    state.talking = true;
    await seconds(3);
    state.talking = false;
    mouth.say({ what: { text: "A reply.", lang: "en" } });
    await seconds(1.5);
    expect(said).toEqual(["A reply. 3"]);
    await seconds(0.3);
    expect(said[1]).toMatch(/^chime 17920 4\.[78]/u);
    mine.hush();
    Object.assign(state, { speaks: false, says: false });
    timer(1);
    await seconds(60);
    state.speaks = true;
    await seconds(1.5);
    // Without speech it chimes, and says nothing.
    expect(said.slice(2).map((one) => one.split(" ")[0])).toEqual(["chime"]);
    mine.hush();
    state.speaks = false;
    timer(1);
    await seconds(3_700);
    expect(mine.waits()).toBe(false);
  });

  it("is one of thirty-two at most, and rings no more once the device is let go", async () => {
    const { mine, said, log, timer } = bells();
    for (let at = 0; at < 33; at += 1) timer(100);
    expect(log).toEqual(["a timer was not kept: as many as there may be run already"]);
    mine.close();
    await seconds(200);
    expect([said, vi.getTimerCount()]).toEqual([[], 0]);
  });

  it("is told of as it is set and gone, and one that ran before rings when it is due, or is let go an hour after", async () => {
    const startMs = Date.now();
    const { mine, said, kept, timer } = bells([startMs - 61 * 60_000, startMs - 60_000, startMs + 90_000]);
    expect(kept).toEqual([]);
    await seconds(1);
    expect(said).toHaveLength(2);
    expect(kept).toEqual([[startMs - 60_000, startMs + 90_000]]);
    expect(mine.hush()).toBe(true);
    timer(30);
    mine.take([{ kind: "timer.cancel" }]);
    const later = startMs + 90_000;
    expect(kept.slice(1)).toEqual([[later], [later, startMs + 31_000], [later]]);
    await seconds(90);
    expect(said.slice(2)[0]).toMatch(/^chime .* 90/);
    mine.forget();
    expect([kept.at(-1), mine.waits()]).toEqual([[], false]);
  });

  it("takes up no more timers than it keeps, the latest set", async () => {
    const startMs = Date.now();
    const { mine, kept } = bells(Array.from({ length: 33 }, (_, at) => startMs + (at === 1 ? 500 : 100_000 + at)));
    await seconds(1);
    mine.hush();
    expect([kept.at(-1)?.length, kept.at(-1)?.includes(startMs + 100_000)]).toEqual([31, false]);
  });

  it("may be set for longer than Node's own timers run", async () => {
    const { said, timer } = bells();
    timer(30 * 24 * 60 * 60);
    await seconds(29 * 24 * 60 * 60);
    expect(said).toEqual([]);
    await seconds(24 * 60 * 60 + 0.5);
    expect(said.length).toBe(1);
  });
});

describe("what a chat has it say", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("waits until nobody talks, is said after a chime, one after another, and its end is told", async () => {
    const { said, ends, state, announce } = bells();
    state.talking = true;
    announce("One.");
    announce("Two.");
    await seconds(5);
    expect([said, ends]).toEqual([[], []]);
    state.talking = false;
    await seconds(20);
    expect(said.map((one) => one.replace(/ [\d.]+$/u, ""))).toEqual(["chime 5120", "One.", "chime 5120", "Two."]);
    expect(ends).toEqual(["One. whole", "Two. whole"]);
  });

  it("is not begun once its time is over, and is then said no more", async () => {
    const { said, ends, state, announce } = bells();
    state.answering = true;
    announce("Late.", 3_000);
    await seconds(4);
    expect(ends).toEqual(["Late. late"]);
    state.speaks = false;
    announce("Unheard.", 3_000);
    await seconds(4);
    expect(ends[1]).toBe("Unheard. mute");
    state.speaks = true;
    state.answering = false;
    await seconds(10);
    expect(said).toEqual([]);
  });

  it("is stopped by a press, and taken back by its chat before it began or while it is said", async () => {
    const { mine, said, ends, state, announce } = bells();
    announce("One.");
    await seconds(1.5);
    expect(mine.hush()).toBe(true);
    expect(mine.hush()).toBe(false);
    expect(ends).toEqual(["One. cut"]);
    state.talking = true;
    const drop = announce("Two.");
    drop();
    state.talking = false;
    const stop = announce("Three.");
    await seconds(20);
    expect(said.some((one) => one.startsWith("Two."))).toBe(false);
    stop();
    expect(ends).toEqual(["One. cut", "Three. whole"]);
  });

  it("failed when its last speaker went while it was said", async () => {
    const { ends, state, announce } = bells();
    announce("One.");
    await seconds(1.5);
    state.speaks = false;
    await seconds(5);
    expect(ends).toEqual(["One. failed"]);
  });
});

describe("a reminder", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is said once, after a chime of its own, and the next after it", async () => {
    const { said, told, remind } = bells();
    remind("one");
    remind("one");
    remind("two");
    await seconds(1.5);
    remind("one");
    expect(told).toEqual(["one"]);
    await seconds(10);
    expect(said.map((one) => one.replace(/ [\d.]+$/u, ""))).toEqual(["chime 5120", "Mind one.", "chime 5120", "Mind two."]);
    expect(told).toEqual(["one", "two"]);
  });

  it("waits for the answer to what was asked, a minute at most, and for a voice", async () => {
    const { said, state, remind } = bells();
    state.answering = true;
    remind("one");
    await seconds(59);
    expect(said).toEqual([]);
    await seconds(3);
    expect(said.length).toBe(2);
    Object.assign(state, { answering: false, says: false });
    remind("two");
    await seconds(60);
    expect(said.length).toBe(2);
    state.says = true;
    await seconds(3);
    expect(said.at(-1)).toMatch(/^Mind two\./u);
  });

  it("is not said once it was answered on a screen, or no further", async () => {
    const { mine, said, told, state, remind } = bells();
    state.answering = true;
    remind("one");
    mine.settled("one");
    state.answering = false;
    await seconds(5);
    expect(said).toEqual([]);
    remind("two");
    await seconds(0.5);
    mine.settled("two");
    await seconds(5);
    expect([said.length, told, mine.hush()]).toEqual([1, [], false]);
  });

  it("is stopped by a press while it is said, and has been said when it had begun", async () => {
    const { mine, told, said, remind } = bells();
    remind("one");
    await seconds(1.2);
    expect([mine.hush(), told]).toEqual([true, ["one"]]);
    await seconds(10);
    expect([mine.hush(), said.length]).toEqual([false, 2]);
  });
});

describe("what a card asks", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const asks = (say: string) => ({ say, lang: "en" as const });

  it("is said once nobody talks, and not when it is over by then", async () => {
    const { mine, said, state } = bells();
    state.talking = true;
    mine.card(asks("Add milk?"));
    await seconds(2);
    expect(said).toEqual([]);
    mine.card(undefined);
    state.talking = false;
    await seconds(2);
    expect(said).toEqual([]);
    mine.card(asks("Add eggs?"));
    expect(said).toEqual(["Add eggs? 4"]);
  });

  it("stops as the card goes or another comes, and nothing else does", async () => {
    const { mine, mouth, said } = bells();
    mouth.say({ what: { text: "A reply.", lang: "en" } });
    mine.card(asks("Add milk?"));
    mine.card(asks("Add eggs?"));
    await seconds(1.5);
    expect(said).toEqual(["A reply. 0", "Add eggs? 1"]);
    mine.card(undefined);
    expect(mouth.silentMs()).toBe(0);
    await seconds(1);
    expect(mouth.silentMs()).toBe(1_000);
  });
});
