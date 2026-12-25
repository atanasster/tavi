import { describe, expect, it } from "vitest";

import {
  ControllerMotionFrameSchema,
  decodeMotionLine,
  encodeMotionFrame,
  MOTION_MAX_LINE,
  MOTION_NO_LIMITS,
  motionChecksum,
  motionLineReader,
  OwnerMotionFrameSchema,
  expressiveEnvelope,
  motionBeatMs,
} from "../src/motion-protocol.js";

describe("the motion controller's line protocol", () => {
  it("checks each line with CRC-16/CCITT-FALSE", () => {
    // The algorithm's published check value.
    expect(motionChecksum("123456789")).toBe("29B1");
  });

  it("reads back what it writes", () => {
    const goal = { type: "goal", goal: { goal: "turn", goalId: "g1", degrees: -90 } } as const;
    const line = encodeMotionFrame(7, goal);
    expect(line).toMatch(/^4 7 goal \{.*\}\*[0-9A-F]{4}$/);
    expect(decodeMotionLine(line, OwnerMotionFrameSchema)).toEqual({ ok: true, seq: 7, version: 4, frame: goal });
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
    const body = "5 3 stop {}";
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

  it("says a version it does not speak is one before it reads the fields, which may be anything there", () => {
    const line = (body: string) => `${body}*${motionChecksum(body)}`;
    expect(decodeMotionLine(line("9 5 hello {bad}"), ControllerMotionFrameSchema)).toEqual({ ok: false, error: "version", seq: 5 });
    expect(decodeMotionLine(line("3 5 hello {bad}"), ControllerMotionFrameSchema)).toEqual({ ok: false, error: "malformed", seq: 5 });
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

  it("holds expressive motion inside the smaller of the controller's envelope and the owner's cap", () => {
    expect(expressiveEnvelope({ panDeg: 30, tiltDeg: 5, speedDegS: 60 })).toEqual({ panDeg: 20, tiltDeg: 5, speedDegS: 30 });
    const reflex = {
      type: "reflex",
      faceVoice: false,
      stopOnPickup: true,
      expressive: true,
      envelope: { panDeg: 20, tiltDeg: 10, speedDegS: 30 },
    } as const;
    expect(decodeMotionLine(encodeMotionFrame(2, reflex, 3), OwnerMotionFrameSchema, 3)).toMatchObject({ ok: true, frame: reflex });
  });

  it("beats at a third of a version 3 controller's deadman, and every 200 ms for an older one", () => {
    expect(motionBeatMs(undefined)).toBe(200);
    expect(motionBeatMs(300)).toBe(100);
    expect(motionBeatMs(500)).toBe(166);
  });

  it("reads version 3's cues and answers only on a version 3 line", () => {
    const cue = { type: "cue", lifecycle: "thinking", gesture: { kind: "nod", intensity: 0.4, id: "n1" } } as const;
    expect(decodeMotionLine(encodeMotionFrame(9, cue, 3), OwnerMotionFrameSchema)).toEqual({ ok: true, seq: 9, version: 3, frame: cue });
    const attend = { type: "attend", azimuthDeg: -30, weight: 0.6 } as const;
    expect(decodeMotionLine(encodeMotionFrame(10, attend, 3), OwnerMotionFrameSchema)).toMatchObject({ ok: true, frame: attend });
    const speech = { type: "speech", chunkId: "c1", frameMs: 50, levels: "0369", ageMs: 40 } as const;
    expect(decodeMotionLine(encodeMotionFrame(11, speech, 3), OwnerMotionFrameSchema)).toMatchObject({ ok: true, frame: speech });
    expect(decodeMotionLine(encodeMotionFrame(12, cue, 2), OwnerMotionFrameSchema)).toEqual({ ok: false, error: "malformed", seq: 12 });
    expect(decodeMotionLine(encodeMotionFrame(12, cue, 3), OwnerMotionFrameSchema, 2)).toEqual({ ok: false, error: "version", seq: 12 });
    const hello = {
      type: "hello",
      version: 3,
      limits: { panDeg: 90, tiltDeg: 30, turnDeg: 0, moveCm: 0 },
      deadmanMs: 300,
      envelope: { panDeg: 20, tiltDeg: 10, speedDegS: 30 },
      cues: ["lifecycle", "gesture", "attend"],
    } as const;
    expect(decodeMotionLine(encodeMotionFrame(1, hello, 1), ControllerMotionFrameSchema)).toMatchObject({ ok: true, frame: hello });
    const answered = { type: "beat", n: 42 } as const;
    expect(decodeMotionLine(encodeMotionFrame(2, answered, 3), ControllerMotionFrameSchema)).toMatchObject({ ok: true, frame: answered });
    const fault = { type: "telemetry", moving: false, fault: "stall" } as const;
    expect(decodeMotionLine(encodeMotionFrame(3, fault, 3), ControllerMotionFrameSchema)).toMatchObject({ ok: true, frame: fault });
    const timed = { type: "goal", goal: { goal: "look_at", goalId: "g1", panDeg: 10, tiltDeg: 0, durationMs: 800 } } as const;
    expect(decodeMotionLine(encodeMotionFrame(13, timed, 3), OwnerMotionFrameSchema)).toMatchObject({ ok: true, frame: timed });
  });

  it("carries a screen on version 4, and on no earlier line", () => {
    const caption = {
      type: "caption",
      caption: { rev: 3, speaker: "agent", text: "Здравей.", lang: "bg", chunkId: "c1", final: true, ttlMs: 8_000 },
    } as const;
    expect(decodeMotionLine(encodeMotionFrame(5, caption, 4), OwnerMotionFrameSchema)).toEqual({
      ok: true,
      seq: 5,
      version: 4,
      frame: caption,
    });
    expect(decodeMotionLine(encodeMotionFrame(5, caption, 3), OwnerMotionFrameSchema)).toEqual({ ok: false, error: "malformed", seq: 5 });
    expect(decodeMotionLine(encodeMotionFrame(5, caption, 4), OwnerMotionFrameSchema, 3)).toEqual({ ok: false, error: "version", seq: 5 });
    const marks = { type: "status", status: { rev: 4, muted: true, quiet: false } } as const;
    expect(decodeMotionLine(encodeMotionFrame(6, marks, 4), OwnerMotionFrameSchema)).toMatchObject({ ok: true, frame: marks });
    expect(decodeMotionLine(encodeMotionFrame(6, marks, 3), OwnerMotionFrameSchema)).toEqual({ ok: false, error: "malformed", seq: 6 });
    const clear = { type: "clear", clear: { rev: 4, what: "all" } } as const;
    expect(decodeMotionLine(encodeMotionFrame(6, clear, 4), OwnerMotionFrameSchema)).toMatchObject({ ok: true, frame: clear });
    const input = { type: "input", input: { inputId: "i1", rev: 4, action: "stop" } } as const;
    expect(decodeMotionLine(encodeMotionFrame(7, input, 4), ControllerMotionFrameSchema)).toMatchObject({ ok: true, frame: input });
    expect(decodeMotionLine(encodeMotionFrame(7, input, 3), ControllerMotionFrameSchema)).toEqual({
      ok: false,
      error: "malformed",
      seq: 7,
    });
    // The owner never sends an input, nor the controller a caption.
    expect(decodeMotionLine(encodeMotionFrame(8, input, 4), OwnerMotionFrameSchema).ok).toBe(false);
    expect(decodeMotionLine(encodeMotionFrame(8, caption, 4), ControllerMotionFrameSchema).ok).toBe(false);
  });

  it("lets a version 4 screen with no motors leave out its limits, and no earlier controller", () => {
    const display = {
      catalog: ["face", "caption"],
      face: "procedural",
      width: 360,
      height: 360,
      shape: "round",
      color: "rgb565",
      update: "fast",
      pointer: "coarse",
      buttons: 0,
      text: { scripts: ["latin"], lines: 2, columns: 20 },
      maxLine: 1024,
    } as const;
    const screen = { type: "hello", version: 4, display } as const;
    expect(decodeMotionLine(encodeMotionFrame(1, screen, 1), ControllerMotionFrameSchema)).toMatchObject({ ok: true, frame: screen });
    expect(decodeMotionLine(encodeMotionFrame(1, { type: "hello", version: 3 }, 1), ControllerMotionFrameSchema).ok).toBe(false);
    expect(
      decodeMotionLine(encodeMotionFrame(1, { ...screen, version: 3, limits: MOTION_NO_LIMITS }, 1), ControllerMotionFrameSchema).ok,
    ).toBe(false);
    const both = { ...screen, limits: { panDeg: 90, tiltDeg: 30, turnDeg: 0, moveCm: 0 } } as const;
    expect(decodeMotionLine(encodeMotionFrame(1, both, 1), ControllerMotionFrameSchema)).toMatchObject({ ok: true, frame: both });
  });

  it("reads a line as long as the screen says, counted in bytes", () => {
    const text = "я".repeat(280);
    const caption = { type: "caption", caption: { rev: 3, speaker: "agent", text, lang: "bg", final: true, ttlMs: 8_000 } } as const;
    const line = encodeMotionFrame(5, caption, 4);
    // Fewer characters than the default line, more bytes.
    expect(line.length).toBeLessThan(MOTION_MAX_LINE);
    expect(decodeMotionLine(line, OwnerMotionFrameSchema)).toEqual({ ok: false, error: "malformed" });
    expect(decodeMotionLine(line, OwnerMotionFrameSchema, 4, 1024)).toMatchObject({ ok: true, frame: caption });
    const lines: string[] = [];
    const read = motionLineReader((read) => lines.push(read), 1024);
    read(`${"z".repeat(900)}\n`);
    expect(lines).toEqual(["z".repeat(900)]);
    // Past the screen's line it is dropped whole, and the reader reads on.
    read(`${"w".repeat(1030)}\nafter\n`);
    expect(lines).toEqual(["z".repeat(900), "after"]);
    // Under the screen's line in characters, over it in bytes.
    const longer = `${"я".repeat(520)}*0000`;
    expect(longer.length).toBeLessThan(1024);
    expect(decodeMotionLine(longer, OwnerMotionFrameSchema, 4, 1024)).toEqual({ ok: false, error: "malformed" });
  });
});
