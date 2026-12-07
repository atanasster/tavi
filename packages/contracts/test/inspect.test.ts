import { describe, expect, it } from "vitest";

import {
  INSPECT_TEXT_MAX_BYTES,
  InspectEventSchema,
  IpcInspectSchema,
  inspectLabel,
  inspectText,
  PRIVATE_STATE_KEYS,
  utf8Bytes,
} from "../src/index.js";

describe("inspectText", () => {
  it("keeps a short, clean text as it is", () => {
    expect(inspectText("gpt-5-mini")).toBe("gpt-5-mini");
  });

  it("scrubs a credential-shaped value", () => {
    const scrubbed = inspectText("model api_key=sk-live-1234567890abcdef");
    expect(scrubbed).not.toContain("sk-live-1234567890abcdef");
  });

  it("cuts to the byte limit at a character boundary, and the result parses", () => {
    for (const text of ["x".repeat(1000), "é".repeat(400), "😀".repeat(200), `${"a".repeat(255)}😀`]) {
      const cut = inspectText(text);
      expect(utf8Bytes(cut)).toBeLessThanOrEqual(INSPECT_TEXT_MAX_BYTES);
      expect(utf8Bytes(cut)).toBeGreaterThan(INSPECT_TEXT_MAX_BYTES - 4);
      expect(text.startsWith(cut)).toBe(true);
      expect(InspectEventSchema.safeParse({ kind: "heartbeat.tick", at: "2026-12-06T10:00:00.000Z", outcome: cut }).success).toBe(true);
    }
  });
});

describe("the inspector frame", () => {
  const frame = {
    type: "inspect",
    subscriptionId: "inspect-1",
    seq: 1,
    at: "2026-12-06T10:00:00.000Z",
    dropped: 0,
    event: { kind: "heartbeat.tick", at: "2026-12-06T10:00:00.000Z", outcome: "ok" },
  };

  it("is strict: a key it does not declare fails the parse instead of being dropped", () => {
    expect(IpcInspectSchema.safeParse(frame).success).toBe(true);
    expect(IpcInspectSchema.safeParse({ ...frame, reasoning: "secret" }).success).toBe(false);
  });

  it("carries a device line with no private-state key, whatever its value", () => {
    const line = (key: string) => ({ kind: "sensor.decision", line: { source: "radar", [key]: 1 } });
    expect(InspectEventSchema.safeParse(line("confidence")).success).toBe(true);
    // A key that merely starts with one of the names is an ordinary key.
    expect(InspectEventSchema.safeParse(line("reasoningMs")).success).toBe(true);
    for (const key of PRIVATE_STATE_KEYS) expect(InspectEventSchema.safeParse(line(key)).success).toBe(false);
  });
});

describe("a label on the feed", () => {
  const label = {
    integrity: "untrusted" as const,
    sources: ["web" as const],
    principals: ["host:example.com"],
    confidentiality: "public" as const,
    refs: [
      { source: "web" as const, ref: "call-1", host: "example.com", title: "What the page says of itself", at: "2026-12-06T10:00:00.000Z" },
    ],
  };
  const changed = (shown: unknown) =>
    InspectEventSchema.safeParse({ kind: "label.changed", workspaceId: "default", taskId: "task-1", label: shown });

  it("says where its content came from and when, never what a source says of itself", () => {
    expect(changed(label).success).toBe(false);
    const shown = inspectLabel(label);
    expect(changed(shown).success).toBe(true);
    expect(shown.refs).toEqual([{ source: "web", ref: "call-1", host: "example.com", at: "2026-12-06T10:00:00.000Z" }]);
    expect(JSON.stringify(shown)).not.toContain("What the page says");
  });
});
