import { BARGE_IN_MIN_SPEECH_MS } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { bargeInRefusal, isBackchannel } from "../../../src/features/device/barge-in.js";

describe("isBackchannel", () => {
  it("is only listening words, alone or together, in each language", () => {
    for (const said of ["mm-hm", "Mm-hmm.", "mhmm", "uh huh", "Yeah, yeah.", "okay got it", "uh-huh right"])
      expect(isBackchannel(said, "en")).toBe(true);
    for (const said of ["Аха.", "да, да", "аха, ясно", "мхм добре", "ok"]) expect(isBackchannel(said, "bg")).toBe(true);
  });

  it("is not a word that asks for something, nor another language's backchannel, nor nothing", () => {
    for (const said of ["yeah but stop", "wait", "no", "what?", ""]) expect(isBackchannel(said, "en")).toBe(false);
    expect(isBackchannel("а колко е часът", "bg")).toBe(false);
    expect(isBackchannel("а?", "bg")).toBe(false);
    expect(isBackchannel("аха", "en")).toBe(false);
  });
});

describe("bargeInRefusal", () => {
  it("lets through speech that is long enough or says something, and holds back a backchannel or a click", () => {
    expect(bargeInRefusal({ speechMs: BARGE_IN_MIN_SPEECH_MS }, "en")).toBeUndefined();
    expect(bargeInRefusal({ speechMs: 50, transcript: "stop that" }, "en")).toBeUndefined();
    expect(bargeInRefusal({ speechMs: 2_000, transcript: "mm-hm" }, "en")).toBe("backchannel");
    expect(bargeInRefusal({ speechMs: BARGE_IN_MIN_SPEECH_MS - 1 }, "en")).toBe("short");
    expect(bargeInRefusal({ speechMs: 100, transcript: "  " }, "bg")).toBe("short");
  });
});
