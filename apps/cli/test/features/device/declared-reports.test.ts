import { canonicalJson, type DeviceRecord } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { reportRefusal } from "../../../src/features/device/declared.js";

/** What a named device is told of a report that its approved manifest does not declare. */

const MANIFEST = canonicalJson({ manifest: 1, device: { model: "ear" } });
const registry = { manifests: async () => [{ part: null, approved: MANIFEST, waiting: null }] };
const refusal = async (kind: "button.pressed" | "env.reading" | "device.reading", data?: Record<string, unknown>) => {
  const device = { id: "hall", handle: "hall", parts: [] } as unknown as DeviceRecord;
  const answer = await reportRefusal(registry, device, { action: "sensor", kind, ...(data === undefined ? {} : { data }) } as never);
  return answer?.ok === false ? answer.error.message : undefined;
};

describe("a report that is not declared", () => {
  it.each([
    ["button.pressed", { button: "talk" }, "hall may not report its button talk"],
    ["env.reading", { quantity: "temperatureC" }, "hall may not report its temperatureC"],
    ["device.reading", { reading: "soil" }, "hall may not report its soil"],
  ] as const)("names what a %s was of", async (kind, data, words) => {
    expect(await refusal(kind, data)).toContain(words);
  });

  it.each(["button.pressed", "env.reading", "device.reading"] as const)("has words for a malformed %s too", async (kind) => {
    expect(await refusal(kind)).toMatch(/^hall may not report its (buttons|reading): /);
  });
});
