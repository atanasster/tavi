import { describe, expect, it } from "vitest";

import {
  ControllerMotionFrameSchema,
  decodeMotionLine,
  encodeMotionFrame,
  MOTION_MAX_LINE,
  motionChecksum,
  motionLineReader,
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
    expect(line).toMatch(/^2 7 goal \{.*\}\*[0-9A-F]{4}$/);
    expect(decodeMotionLine(line, OwnerMotionFrameSchema)).toEqual({ ok: true, seq: 7, version: 2, frame: goal });
    const status = { type: "status", goalId: "g1", outcome: "limit" } as const;
    expect(decodeMotionLine(encodeMotionFrame(1, status, 1), ControllerMotionFrameSchema)).toEqual({
      ok: true,
      seq: 1,
      version: 1,
      frame: status,
    });
    const telemetry = { type: "telemetry", panDeg: 20, tiltDeg: -5, event: "pickup", batteryPct: 80, charging: false } as const;
    expect(decodeMotionLine(encodeMotionFrame(2, telemetry), ControllerMotionFrameSchema)).toMatchObject({ ok: true, frame: telemetry });
    const reflex = { type: "reflex", faceVoice: false, stopOnPickup: true } as const;
    expect(decodeMotionLine(encodeMotionFrame(3, reflex), OwnerMotionFrameSchema)).toMatchObject({ ok: true, frame: reflex });
  });

  it("refuses a line whose checksum fails, of another version, or malformed", () => {
    const line = encodeMotionFrame(3, { type: "stop" });
    const flipped = line.replace("stop", "stoq");
    expect(decodeMotionLine(flipped, OwnerMotionFrameSchema)).toEqual({ ok: false, error: "checksum" });
    const body = "3 3 stop {}";
    expect(decodeMotionLine(`${body}*${motionChecksum(body)}`, OwnerMotionFrameSchema)).toEqual({ ok: false, error: "version", seq: 3 });
    // A version 1 controller reads no version 2 line, and a version 1 line has no telemetry.
    expect(decodeMotionLine(encodeMotionFrame(3, { type: "stop" }), OwnerMotionFrameSchema, 1)).toEqual({
      ok: false,
      error: "version",
      seq: 3,
    });
    expect(decodeMotionLine(encodeMotionFrame(4, { type: "telemetry", panDeg: 0 }, 1), ControllerMotionFrameSchema)).toEqual({
      ok: false,
      error: "malformed",
      seq: 4,
    });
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

  it("cuts lines across chunks, drops one too long up to its newline, and reads on after it", () => {
    const lines: string[] = [];
    const read = motionLineReader((line) => lines.push(line));
    read("1 1 be");
    read("at {}*0000\r\n2 2 stop {}*0000\n");
    expect(lines).toEqual(["1 1 beat {}*0000", "2 2 stop {}*0000"]);
    const long = "x".repeat(MOTION_MAX_LINE + 10);
    read(long.slice(0, 300));
    read(long.slice(300));
    read("still the long line\nafter\n");
    expect(lines.slice(2)).toEqual(["after"]);
    read(`${"y".repeat(MOTION_MAX_LINE)}\n`);
    expect(lines.at(-1)).toBe("y".repeat(MOTION_MAX_LINE));
  });
});
