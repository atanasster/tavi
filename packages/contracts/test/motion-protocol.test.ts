import { describe, expect, it } from "vitest";

import {
  ControllerMotionFrameSchema,
  decodeMotionLine,
  encodeMotionFrame,
  MOTION_MAX_LINE,
  motionChecksum,
  OwnerMotionFrameSchema,
} from "../src/motion-protocol.js";

describe("the motion controller's line protocol", () => {
  it("checks each line with CRC-16/CCITT-FALSE", () => {
    // The algorithm's published check value.
    expect(motionChecksum("123456789")).toBe("29B1");
  });

  it("reads back what it writes", () => {
    const goal = { type: "goal", goal: { goal: "turn", goalId: "g1", degrees: -90 } } as const;
    const line = encodeMotionFrame(7, goal);
    expect(line).toMatch(/^1 7 goal \{.*\}\*[0-9A-F]{4}$/);
    expect(decodeMotionLine(line, OwnerMotionFrameSchema)).toEqual({ ok: true, seq: 7, frame: goal });
    const status = { type: "status", goalId: "g1", outcome: "limit" } as const;
    expect(decodeMotionLine(encodeMotionFrame(1, status), ControllerMotionFrameSchema)).toEqual({ ok: true, seq: 1, frame: status });
  });

  it("refuses a line whose checksum fails, of another version, or malformed", () => {
    const line = encodeMotionFrame(3, { type: "stop" });
    const flipped = line.replace("stop", "stoq");
    expect(decodeMotionLine(flipped, OwnerMotionFrameSchema)).toEqual({ ok: false, error: "checksum" });
    const body = "2 3 stop {}";
    expect(decodeMotionLine(`${body}*${motionChecksum(body)}`, OwnerMotionFrameSchema)).toEqual({ ok: false, error: "version", seq: 3 });
    for (const bad of ["1 3 dance {}", '1 3 goal {"goal":"fly"}', "1 x stop {}", "1 3 stop [1]"])
      expect(decodeMotionLine(`${bad}*${motionChecksum(bad)}`, OwnerMotionFrameSchema), bad).toMatchObject({
        ok: false,
        error: "malformed",
      });
    expect(decodeMotionLine("no star", OwnerMotionFrameSchema)).toEqual({ ok: false, error: "malformed" });
    expect(decodeMotionLine(`${"x".repeat(MOTION_MAX_LINE)}*0000`, OwnerMotionFrameSchema)).toEqual({ ok: false, error: "malformed" });
  });

  it("takes only the frames each side sends", () => {
    // A controller never sends a goal, and the owner never a status.
    expect(decodeMotionLine(encodeMotionFrame(1, { type: "stop" }), ControllerMotionFrameSchema).ok).toBe(false);
    expect(decodeMotionLine(encodeMotionFrame(1, { type: "status", goalId: "g", outcome: "done" }), OwnerMotionFrameSchema).ok).toBe(false);
  });
});
