import { describe, expect, it } from "vitest";

import { captionTtlMs, createDisplayCaptions, heardPart } from "../../../src/features/device/display-captions.js";
import { createDisplayHub } from "../../../src/features/device/display-hub.js";
import { speechChunkId } from "../../../src/features/device/speech-track.js";

function captioned() {
  let clock = 0;
  const hub = createDisplayHub({ epoch: "e1", now: () => clock });
  const captions = createDisplayCaptions(hub);
  return {
    hub,
    captions,
    advance: (ms: number) => {
      clock += ms;
    },
    caption: () => hub.state.caption?.shown,
  };
}

describe("the screens' captions", () => {
  it("shows a chunk of the reply as it begins to sound, not as it is sent, with its speech track's id", () => {
    const { hub, captions, caption } = captioned();
    captions.sent("task-1", 0, "It is sunny today.", "en");
    captions.sent("task-1", 1, "Take a hat.", "en");
    expect(caption()).toBeUndefined();
    captions.started("task-1", 0);
    expect(caption()).toEqual({
      speaker: "agent",
      text: "It is sunny today.",
      lang: "en",
      final: true,
      chunkId: speechChunkId("task-1", 0),
    });
    captions.started("task-1", 1);
    expect(caption()?.text).toBe("Take a hat.");
    // A chunk never sent, or started twice, shows nothing new.
    const rev = hub.state.rev;
    captions.started("task-1", 7);
    captions.started("task-1", 0);
    expect(caption()?.text).toBe("Take a hat.");
    expect(hub.state.rev).toBe(rev);
  });

  it("keeps a caption up long enough to say and to read", () => {
    const { hub, captions, advance } = captioned();
    captions.sent("t", 0, "Short.", "en");
    captions.started("t", 0);
    const ends = hub.state.caption?.endsAtMs ?? 0;
    expect(ends).toBe(captionTtlMs("Short."));
    advance(ends);
    hub.dispatch({ kind: "tick", atMs: hub.now() });
    expect(hub.state.caption).toBeUndefined();
  });

  it("shows the person's words as heard and as said, private", () => {
    const { hub, captions } = captioned();
    captions.person("  what time  ", "en", false);
    expect(hub.state.caption).toMatchObject({ shown: { speaker: "person", text: "what time", final: false }, private: true });
    captions.person("what time is it", "en", true);
    expect(hub.state.caption).toMatchObject({ shown: { text: "what time is it", final: true }, private: true });
    captions.person("   ", "en", true);
    expect(hub.state.caption?.shown.text).toBe("what time is it");
  });

  it("on a barge-in keeps only what was heard of the chunk being said, and shows nothing after it", () => {
    const { captions, caption } = captioned();
    captions.sent("t", 0, "The forecast says rain this afternoon.", "en");
    captions.sent("t", 1, "Take an umbrella.", "en");
    captions.started("t", 0);
    captions.bargeIn({ taskId: "t", chunkIndex: 0, chars: 20 });
    expect(caption()).toMatchObject({ text: "The forecast says…", chunkId: speechChunkId("t", 0) });
    // The rest of the reply never sounds: its caption is not shown.
    captions.started("t", 1);
    expect(caption()?.text).toBe("The forecast says…");
  });

  it("on a barge-in leaves the person's words standing, and a chunk heard whole as it was", () => {
    const first = captioned();
    first.captions.sent("t", 0, "The forecast says rain.", "en");
    first.captions.started("t", 0);
    first.captions.person("stop", "en", false);
    first.captions.bargeIn({ taskId: "t", chunkIndex: 0, chars: 5 });
    expect(first.caption()).toMatchObject({ speaker: "person", text: "stop" });

    const second = captioned();
    second.captions.sent("t", 0, "The forecast says rain.", "en");
    second.captions.started("t", 0);
    const rev = second.hub.state.rev;
    second.captions.bargeIn({ taskId: "t", chunkIndex: 0 });
    expect(second.hub.state.rev).toBe(rev);
    // Not told what was heard, or told of another chunk: the caption stands, and the rest of the reply is not shown.
    for (const heard of [undefined, { taskId: "t", chunkIndex: 3, chars: 1 }]) {
      const other = captioned();
      other.captions.sent("t", 0, "The forecast says rain.", "en");
      other.captions.sent("t", 1, "Take an umbrella.", "en");
      other.captions.started("t", 0);
      other.captions.bargeIn(heard);
      other.captions.started("t", 1);
      expect(other.caption()?.text).toBe("The forecast says rain.");
    }
    // Nothing heard of it at all: the caption goes.
    const third = captioned();
    third.captions.sent("t", 0, "The forecast says rain.", "en");
    third.captions.started("t", 0);
    third.captions.bargeIn({ taskId: "t", chunkIndex: 0, chars: 2 });
    expect(third.caption()).toBeUndefined();
  });
});

describe("what was heard of a chunk", () => {
  it("is cut at a word, with an ellipsis", () => {
    expect(heardPart("The forecast says rain.", 12)).toBe("The forecast…");
    expect(heardPart("The forecast says rain.", 14)).toBe("The forecast…");
    expect(heardPart("The forecast says rain.", 2)).toBe("");
    expect(heardPart("The forecast says rain.", 99)).toBe("The forecast says rain.");
  });
});
