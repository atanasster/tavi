import { describe, expect, it } from "vitest";

import { INSPECT_TEXT_MAX_BYTES, InspectEventSchema, inspectText, utf8Bytes } from "../src/index.js";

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
