import type { LinkHeader, LinkServerMessage } from "@tavi/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { boardEars, type BoardEarsOptions, type EarBoard, type HeardTurn } from "../../src/features/door/ears.js";

type Heard = Awaited<ReturnType<NonNullable<ReturnType<BoardEarsOptions<EarBoard>["speech"]>>["hear"]>>;

const SLOT = 3;
const frame = (slot = SLOT, last = false): LinkHeader => ({ channel: "sound-in", slot, last, tick: 0, ageMs: 0, ref: 0 });
/** So many milliseconds of sound, each sample `value`. */
const sound = (ms: number, value = 1): Uint8Array => {
  const bytes = new Uint8Array(ms * 32);
  const view = new DataView(bytes.buffer);
  for (let at = 0; at < bytes.length; at += 2) view.setInt16(at, value, true);
  return bytes;
};

function ears({ own = true, hear }: { own?: boolean; hear?: (sound: Int16Array) => Promise<Heard> } = {}) {
  const sent: string[] = [];
  const saw: string[] = [];
  const heard: HeardTurn[] = [];
  const log: string[] = [];
  const turns: Int16Array[] = [];
  const state = { muted: false, speech: true };
  const board = (name: string): EarBoard => ({
    send: (message: LinkServerMessage) => {
      if (message.type === "listen") sent.push(`${name}:${message.on ? "on" : "off"}`);
    },
  });
  const [button, other] = [board("button"), board("other")];
  const microphone = own ? button : other;
  const mine = boardEars<EarBoard>({
    presses: () => 0,
    microphone: () => ({ board: microphone, slot: SLOT }),
    speech: () =>
      state.speech
        ? {
            hear: async (turn) => {
              turns.push(turn);
              return await (hear?.(turn) ?? Promise.resolve({ text: "call slatina", lang: "en" as const, voicedMs: 100 }));
            },
          }
        : undefined,
    muted: () => state.muted,
    hints: () => ({ revision: 1, phrases: [{ phrase: "Zlatina", soundsLike: ["Slatina"] }] }),
    heard: async (words) => void heard.push(words),
    saw: (_turn, seen) => saw.push(seen),
    log: (line) => log.push(line),
    nowMs: () => Date.now(),
  });
  /** As a microphone does: 20 ms every 20 ms. */
  const speak = async (ms: number, from = microphone): Promise<void> => {
    for (let at = 0; at < ms; at += 20) {
      await vi.advanceTimersByTimeAsync(20);
      mine.frame(from, frame(), sound(20));
    }
  };
  return { mine, button, other, microphone, sent, saw, heard, log, turns, state, speak };
}

const lengths = (turns: readonly Int16Array[]): readonly number[] => turns.map((turn) => turn.length / 16);

describe("what is heard while a button is held", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is asked for as it goes down, and is one turn's words once it is let go and its tail has come", async () => {
    const { mine, button, sent, saw, heard, turns, speak } = ears();
    expect(mine.down(button, "talk")).toBe(true);
    await speak(400);
    mine.up(button, "talk", true);
    expect([mine.listens(), sent]).toEqual([true, ["button:on"]]);
    await speak(200);
    expect(sent).toEqual(["button:on", "button:off"]);
    expect(lengths(turns)).toEqual([520]);
    expect(heard).toEqual([
      { text: "call Zlatina", lang: "en", timing: { endpointMs: 420, sttMs: 0 }, endedMs: expect.any(Number), presses: 0 },
    ]);
    expect([mine.listens(), saw]).toEqual([false, ["listens", "makes-out", "over"]]);
  });

  it("ends with its tail though no more sound comes", async () => {
    const { mine, button, turns, speak } = ears();
    mine.down(button, "talk");
    await speak(300);
    mine.up(button, "talk", true);
    await vi.advanceTimersByTimeAsync(179);
    expect(turns).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(lengths(turns)).toEqual([300]);
    // Or with the frame its board says is the last.
    mine.down(button, "talk");
    await speak(300);
    mine.up(button, "talk", true);
    mine.frame(button, frame(SLOT, true), sound(20));
    await vi.advanceTimersByTimeAsync(0);
    expect(lengths(turns)).toEqual([300, 320]);
  });

  it("goes on when the finger slipped, with a microphone that is told again", async () => {
    const { mine, button, sent, turns, speak } = ears({ own: false });
    mine.down(button, "talk");
    await speak(300);
    mine.up(button, "talk", true);
    await speak(60);
    mine.down(button, "talk");
    await speak(300);
    expect([sent, turns]).toEqual([["other:on", "other:on"], []]);
    mine.up(button, "talk", true);
    await speak(140);
    expect(lengths(turns)).toEqual([780]);
  });

  it("keeps what was said before the finger slipped, however soon it lets go again", async () => {
    const { mine, button, turns, speak } = ears();
    mine.down(button, "talk");
    await speak(300);
    mine.up(button, "talk", true);
    await speak(60);
    mine.down(button, "talk");
    await speak(100);
    mine.up(button, "talk", false);
    await speak(140);
    expect(lengths(turns)).toEqual([580]);
  });

  it("is dropped at a tap, at the mute switch, and with a board it needs", async () => {
    for (const [own, ends] of [
      [true, ({ mine, button }) => mine.up(button, "talk", false)],
      [true, ({ mine }) => mine.drop()],
      [true, ({ mine, button }) => mine.left(button)],
      [false, ({ mine, button }) => mine.left(button)],
      [false, ({ mine, other }) => mine.left(other)],
    ] as const satisfies readonly (readonly [boolean, (of: ReturnType<typeof ears>) => void])[]) {
      const of = ears({ own });
      of.mine.down(of.button, "talk");
      await of.speak(100);
      ends(of);
      await of.speak(300);
      expect([of.turns, of.saw, of.sent.length, of.mine.listens()]).toEqual([[], ["listens", "over"], 2, false]);
    }
  });

  it("is still heard when the board whose button was let go is gone, and another has the microphone", async () => {
    const { mine, button, turns, speak } = ears({ own: false });
    mine.down(button, "talk");
    await speak(300);
    mine.up(button, "talk", true);
    mine.left(button);
    await speak(140);
    expect(lengths(turns)).toEqual([420]);
  });

  it("takes no longer than a turn may be, nor sound faster than a room makes it, nor any that was not asked for", async () => {
    const { mine, button, other, turns, sent, speak } = ears();
    mine.frame(button, frame(), sound(100));
    mine.down(button, "talk");
    // All at once: two seconds of it.
    mine.frame(button, frame(), sound(1_000));
    mine.frame(button, frame(), sound(1_000));
    mine.frame(button, frame(), sound(1_000));
    mine.frame(other, frame(), sound(20));
    mine.frame(button, frame(SLOT + 1), sound(20));
    await vi.advanceTimersByTimeAsync(37_999);
    expect(turns).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect([lengths(turns), sent]).toEqual([[2_000], ["button:on", "button:off"]]);
    // It is held still, and let go of a turn that is over.
    mine.up(button, "talk", true);
    await speak(200);
    expect(turns.length).toBe(1);
  });

  it("holds no more for a turn sent in crumbs", async () => {
    const { mine, button, turns, speak } = ears();
    mine.down(button, "talk");
    for (let at = 0; at < 1_000; at += 1) mine.frame(button, frame(), sound(1).subarray(0, 2));
    for (let at = 0; at < 100; at += 1) mine.frame(button, frame(), new Uint8Array(0));
    await speak(300);
    mine.up(button, "talk", true);
    await speak(140);
    expect([turns[0]?.length, turns[0]?.every((sample) => sample === 1)]).toEqual([1_000 + 420 * 16, true]);
  });

  it("reads a frame wherever it lies in memory", async () => {
    const { mine, button, turns } = ears();
    mine.down(button, "talk");
    const shifted = new Uint8Array(641);
    shifted.set(sound(20, -2), 1);
    mine.frame(button, frame(), shifted.subarray(1));
    mine.up(button, "talk", true);
    await vi.advanceTimersByTimeAsync(200);
    expect([...new Set(turns[0])]).toEqual([-2]);
  });

  it("begins no turn while muted, with no microphone, or with nothing to hear by", () => {
    const { mine, button, state, saw, sent } = ears();
    state.muted = true;
    expect(mine.down(button, "talk")).toBe(false);
    Object.assign(state, { muted: false, speech: false });
    expect(mine.down(button, "talk")).toBe(false);
    expect([sent, saw]).toEqual([[], ["muted"]]);
  });

  it("leaves another board's button out of a turn that is going on", async () => {
    const { mine, button, other, turns, sent, speak } = ears();
    mine.down(button, "talk");
    mine.down(other, "talk");
    await speak(300);
    mine.up(other, "talk", true);
    await speak(300);
    // Nor does the same board's other button end it.
    mine.down(button, "second");
    mine.up(button, "second", false);
    expect([turns, sent, mine.listens()]).toEqual([[], ["button:on"], true]);
  });

  it("asks nothing when nobody spoke, and says what went wrong with no word of it", async () => {
    const quiet = ears({ hear: async () => ({ text: "", voicedMs: 0 }) });
    const broken = ears({
      hear: async () => {
        throw new Error("the speech engine stopped");
      },
    });
    for (const { mine, button, speak } of [quiet, broken]) {
      mine.down(button, "talk");
      await speak(300);
      mine.up(button, "talk", true);
      await speak(140);
    }
    expect([quiet.heard, quiet.saw, quiet.log]).toEqual([[], ["listens", "makes-out", "over"], []]);
    expect([broken.heard, broken.saw]).toEqual([[], ["listens", "makes-out", "lost"]]);
    expect(broken.log).toEqual(["a turn was not heard: the speech engine stopped"]);
  });

  it("makes out four at once, and loses the one after", async () => {
    const { mine, button, turns, saw, speak } = ears({ hear: async () => await new Promise(() => undefined) });
    for (let turn = 0; turn < 5; turn += 1) {
      mine.down(button, "talk");
      await speak(300);
      mine.up(button, "talk", true);
      await speak(140);
    }
    expect([turns.length, saw.at(-1)]).toEqual([4, "lost"]);
  });
});
