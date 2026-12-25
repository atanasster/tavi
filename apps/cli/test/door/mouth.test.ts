import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { boardMouth, type SaidSoFar, type ToSay } from "../../src/features/door/mouth.js";
import type { Speaking } from "../../src/features/door/speech.js";

type OnSound = Parameters<Speaking["say"]>[2];
interface Asked {
  readonly text: string;
  readonly sound: OnSound;
  readonly fail: (error: Error) => void;
  dropped: boolean;
}

/** So many milliseconds of sound, each sample `value`. */
const ms = (length: number, value = 1): Int16Array => new Int16Array(length * 16).fill(value);

function mouth() {
  const asked: Asked[] = [];
  const played: { atMs: number; value: number; last: boolean }[] = [];
  const seen: string[] = [];
  const log: string[] = [];
  const lights: boolean[] = [];
  let hushes = 0;
  const speech: Speaking = {
    say: (text, _lang, sound) => {
      let fail = (_error: Error): void => {};
      const done = new Promise<void>((_, reject) => (fail = reject));
      const one: Asked = { text, sound, fail: (error) => fail(error), dropped: false };
      asked.push(one);
      return { done, drop: () => void (one.dropped = true) };
    },
  };
  const beganMs = Date.now();
  const mine = boardMouth({
    speakers: () => [
      {
        play: (sound, last) =>
          played.push({ atMs: Date.now() - beganMs, value: new DataView(sound.buffer).getInt16(sound.length - 2, true), last }),
        hush: () => void (hushes += 1),
      },
    ],
    speech,
    saw: (sounds) => lights.push(sounds),
    log: (line) => log.push(line),
    nowMs: () => Date.now(),
  });
  const say = (text: string, more: Partial<ToSay> = {}): (() => void) =>
    mine.say({
      what: { text, lang: "en" },
      started: () => seen.push(`${text} from ${String(Date.now() - beganMs)}`),
      over: ({ began, whole, chars }: SaidSoFar) =>
        seen.push(`${text} ${whole ? "whole" : began ? "cut" : "unsaid"} ${String(chars)} at ${String(Date.now() - beganMs)}`),
      ...more,
    });
  return { mine, say, asked, played, seen, log, lights, hushes: () => hushes };
}

describe("what a device's speakers say", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is sent a third of a second ahead of what sounds, in frames, with silence at its end", async () => {
    const { mine, say, asked, played, seen, lights } = mouth();
    say("One, two.");
    expect([mine.silentMs(), played, lights]).toEqual([0, [], []]);
    asked[0]?.sound({ samples: ms(500), chars: 4, last: false });
    await vi.advanceTimersByTimeAsync(20);
    expect([played.length, lights]).toEqual([15, [true]]);
    await vi.advanceTimersByTimeAsync(100);
    expect(played.length).toBe(20);
    // Not a whole number of frames.
    asked[0]?.sound({ samples: ms(510, 2), chars: 9, last: true });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(played.length).toBe(52);
    expect(played.map(({ last }) => last).lastIndexOf(false)).toBe(50);
    expect(played.at(-1)).toMatchObject({ value: 0, last: true });
    // Until a person has heard it, however soon it was sent.
    expect(seen).toEqual(["One, two. from 20", "One, two. whole 9 at 1040"]);
    expect([mine.silentMs(), lights]).toEqual([1_080, [true, false]]);
  });

  it("says one thing after another, the next made while one sounds and the rest not yet", async () => {
    const { say, asked, seen } = mouth();
    for (const text of ["a", "b", "c"]) say(text);
    expect(asked.map(({ text }) => text)).toEqual(["a", "b"]);
    asked[1]?.sound({ samples: ms(200), chars: 1, last: true });
    asked[0]?.sound({ samples: ms(200), chars: 1, last: true });
    await vi.advanceTimersByTimeAsync(20);
    // All of the first is sent.
    await vi.advanceTimersByTimeAsync(20);
    expect(asked.map(({ text }) => text)).toEqual(["a", "b", "c"]);
    asked[2]?.sound({ samples: ms(100), chars: 1, last: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(seen).toEqual(["a from 20", "a whole 1 at 220", "b from 220", "b whole 1 at 420", "c from 420", "c whole 1 at 520"]);
  });

  it("goes on where it was when what makes its sound was slower than it", async () => {
    const { say, asked, seen, lights } = mouth();
    say("ab");
    asked[0]?.sound({ samples: ms(100), chars: 1, last: false });
    await vi.advanceTimersByTimeAsync(1_000);
    asked[0]?.sound({ samples: ms(100), chars: 2, last: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(seen).toEqual(["ab from 20", "ab whole 2 at 1120"]);
    expect(lights).toEqual([true, false]);
  });

  it("stops at once, says how much was heard, and lets go of the rest", async () => {
    const { mine, say, asked, played, seen, hushes } = mouth();
    say("One, two, three.");
    say("Four.");
    say("Five.");
    asked[0]?.sound({ samples: ms(400), chars: 4, last: false });
    asked[0]?.sound({ samples: ms(400), chars: 9, last: false });
    // Sent past the first clause's end, and heard to before it.
    await vi.advanceTimersByTimeAsync(300);
    mine.hush();
    expect(seen).toEqual(["One, two, three. from 20", "One, two, three. cut 0 at 300", "Four. unsaid 0 at 300", "Five. unsaid 0 at 300"]);
    expect([asked.map(({ dropped }) => dropped), hushes()]).toEqual([[true, true], 1]);
    const sent = played.length;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(played.length).toBe(sent);
    mine.hush();
    expect(hushes()).toBe(1);
    say("Six, seven.");
    asked[2]?.sound({ samples: ms(400), chars: 4, last: false });
    asked[2]?.sound({ samples: ms(400), chars: 11, last: true });
    await vi.advanceTimersByTimeAsync(500);
    mine.hush();
    expect(seen.at(-1)).toBe("Six, seven. cut 4 at 1800");
  });

  it("takes back one thing and says the rest, from where it was", async () => {
    const { mine, say, asked, played, seen, lights, hushes } = mouth();
    say("a");
    const [dropB, dropC] = [say("b"), say("c")];
    say("d");
    asked[0]?.sound({ samples: ms(200, 1), chars: 1, last: true });
    asked[1]?.sound({ samples: ms(200, 2), chars: 1, last: true });
    // Some of the second was sent already, behind what sounds; the third waits to be.
    await vi.advanceTimersByTimeAsync(100);
    expect(played.at(-1)?.value).toBe(2);
    dropC();
    expect(hushes()).toBe(0);
    dropB();
    expect([hushes(), asked[1]?.dropped]).toEqual([1, true]);
    asked.at(-1)?.sound({ samples: ms(100, 4), chars: 1, last: true });
    const again = played.length;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(new Set(played.slice(again).map(({ value }) => value))).toEqual(new Set([4, 0]));
    expect(seen).toEqual(["a from 20", "c unsaid 0 at 100", "b unsaid 0 at 100", "a whole 1 at 220", "d from 220", "d whole 1 at 320"]);
    expect(lights).toEqual([true, false]);
    // One that is over already takes nothing with it.
    const dropE = say("e");
    asked.at(-1)?.sound({ samples: ms(400, 5), chars: 1, last: true });
    await vi.advanceTimersByTimeAsync(100);
    dropB();
    expect(hushes()).toBe(1);
    dropE();
    expect([hushes(), mine.silentMs() === 0, seen.at(-1)]).toEqual([2, true, "e cut 0 at 1200"]);
    const sent = played.length;
    await vi.advanceTimersByTimeAsync(500);
    expect([played.length, mine.silentMs()]).toEqual([sent, 500]);
  });

  it("says what there is of something whose making failed, and goes on", async () => {
    const { say, asked, seen, log } = mouth();
    say("ab");
    say("cd");
    say("ef");
    asked[0]?.sound({ samples: ms(100), chars: 1, last: false });
    asked[0]?.fail(new Error("the speech engine stopped"));
    asked[1]?.fail(new Error("the speech engine stopped"));
    await vi.advanceTimersByTimeAsync(200);
    asked[2]?.sound({ samples: ms(100), chars: 2, last: true });
    await vi.advanceTimersByTimeAsync(200);
    expect(seen.map((line) => line.replace(/ (at|from) .*/u, ""))).toEqual(["ab", "ab cut 1", "cd unsaid 0", "ef", "ef whole 2"]);
    expect(log).toEqual(Array.from({ length: 2 }, () => "something was not said aloud: the speech engine stopped"));
  });

  it("plays a sound that is made already, and hands over all there was of one", async () => {
    const { mine, seen, asked, say } = mouth();
    const made: number[] = [];
    mine.say({ what: { sound: ms(40) }, made: (sound) => made.push(sound.length), over: ({ whole }) => seen.push(String(whole)) });
    say("ab", { made: (sound, chars) => made.push(sound.length, chars) });
    asked[0]?.sound({ samples: ms(20), chars: 1, last: false });
    await vi.advanceTimersByTimeAsync(80);
    asked[0]?.sound({ samples: ms(20), chars: 2, last: true });
    await vi.advanceTimersByTimeAsync(80);
    expect(made).toEqual([640, 640, 1]);
    expect(seen[0]).toBe("true");
  });
});
