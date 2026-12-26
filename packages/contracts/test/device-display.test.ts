import { describe, expect, it } from "vitest";

import { DeviceEffectSchema, DevicePayloadSchema, newerDeviceFieldOf } from "../src/device-ipc.js";
import { CLIENT_PROTOCOL_VERSION, ClientEventSchema } from "../src/events.js";

const CAPABILITIES = {
  catalog: ["face", "caption", "card.approval"],
  face: "procedural",
  width: 480,
  height: 480,
  shape: "rect",
  color: "rgb888",
  update: "fast",
  pointer: "coarse",
  buttons: 0,
  text: { scripts: ["latin", "cyrillic"], lines: 3, columns: 30 },
} as const;

const envelope = {
  protocolVersion: CLIENT_PROTOCOL_VERSION,
  epoch: "display",
  sequence: 1,
  runId: "display",
  attemptId: "display",
  at: "2026-12-04T00:00:00Z",
} as const;

describe("a screen on the device's socket", () => {
  it("attaches with its capabilities, and nothing else", () => {
    expect(DevicePayloadSchema.safeParse({ action: "display", capabilities: CAPABILITIES }).success).toBe(true);
    expect(DevicePayloadSchema.safeParse({ action: "display" }).success).toBe(false);
    // Or as the screen of one board of a device that has several, from the protocol that says which.
    const ofBoard = { action: "display", part: "panel", capabilities: CAPABILITIES };
    expect(DevicePayloadSchema.safeParse(ofBoard).success).toBe(true);
    expect(DevicePayloadSchema.safeParse({ ...ofBoard, part: "no name" }).success).toBe(false);
    expect([newerDeviceFieldOf(ofBoard, 14)?.field, newerDeviceFieldOf(ofBoard, 15)]).toEqual(["part", undefined]);
    expect(DevicePayloadSchema.safeParse({ action: "display", capabilities: { ...CAPABILITIES, face: "video" } }).success).toBe(false);
  });

  it("sends a person's input, checked as the frame is", () => {
    expect(DevicePayloadSchema.safeParse({ action: "input", input: { inputId: "i1", rev: 2, action: "wake" } }).success).toBe(true);
    expect(DevicePayloadSchema.safeParse({ action: "input", input: { inputId: "i1", rev: 2, action: "accept" } }).success).toBe(false);
    // The input is nested under its own key, never spread over the payload.
    expect(DevicePayloadSchema.safeParse({ action: "input", inputId: "i1", rev: 2 }).success).toBe(false);
  });

  it("answers an approval by touch as well as by button and voice", () => {
    const decide = { action: "decide", approvalId: "apr_1", approved: true } as const;
    for (const by of ["button", "voice", "touch"]) expect(DevicePayloadSchema.safeParse({ ...decide, by }).success, by).toBe(true);
    expect(DevicePayloadSchema.safeParse({ ...decide, by: "lan" }).success).toBe(false);
  });

  it("tells the sidecar to listen, as a wake word would", () => {
    expect(DeviceEffectSchema.safeParse({ kind: "listen" }).success).toBe(true);
    expect(DeviceEffectSchema.safeParse({ kind: "listen", lang: "en" }).success).toBe(false);
  });
});

describe("a screen's events", () => {
  it("carry the display frames, checked as they are", () => {
    const events = [
      {
        kind: "display.scene",
        scene: { epoch: "e1", rev: 1, cue: { lifecycle: "idle", affect: { expression: "neutral" } }, expressive: true, cards: [] },
      },
      { kind: "display.attend", rev: 2, gaze: { azimuthDeg: 30, weight: 0.5 } },
      { kind: "display.speech", rev: 3, track: { chunkId: "c1", frameMs: 50, levels: "0123", ageMs: 0 } },
      { kind: "display.caption", caption: { rev: 4, speaker: "agent", text: "Hello.", lang: "en", final: true, ttlMs: 5_000 } },
      {
        kind: "display.card",
        card: {
          rev: 5,
          cardId: "a1",
          slot: "approval",
          kind: "approval",
          title: "Send it?",
          confirm: "hold",
          armMs: 300,
          ttlMs: 60_000,
          tainted: false,
        },
      },
      { kind: "display.status", status: { rev: 6, muted: false, quiet: true } },
      { kind: "display.clear", clear: { rev: 7, what: "caption" } },
      { kind: "display.beat" },
    ];
    for (const event of events) expect(ClientEventSchema.safeParse({ ...envelope, ...event }).success, event.kind).toBe(true);
    expect(ClientEventSchema.safeParse({ ...envelope, kind: "display.attend", gaze: { azimuthDeg: 30, weight: 0.5 } }).success).toBe(false);
  });

  it("carry the cue's rev on a screen's subscription, and leave it out on the sidecar's", () => {
    const cue = { ...envelope, kind: "device.cue", cue: { lifecycle: "thinking", affect: { expression: "neutral" } }, expressive: true };
    expect(ClientEventSchema.safeParse(cue).success).toBe(true);
    expect(ClientEventSchema.safeParse({ ...cue, rev: 9 }).success).toBe(true);
    expect(ClientEventSchema.safeParse({ ...cue, rev: -1 }).success).toBe(false);
  });
});
