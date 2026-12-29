import { canonicalJson, type DeviceManifestClaim, type DeviceRecord } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { reportRefusal } from "../../../src/features/device/declared.js";

/** What a named device is told of a report that its approved manifest does not declare. */

const MANIFEST = canonicalJson({ manifest: 1, device: { model: "ear" } });
const registryOf = (approved: string, waiting: string | null = null, named: readonly DeviceManifestClaim[] = []) => ({
  manifests: async () => [{ part: null, approved, waiting }],
  named: () => named,
});
const refusal = async (
  kind: "button.pressed" | "env.reading" | "device.reading" | "device.state",
  data?: Record<string, unknown>,
  registry = registryOf(MANIFEST),
) => {
  const device = { id: "hall", handle: "hall", parts: [] } as unknown as DeviceRecord;
  const answer = await reportRefusal(registry, device, { action: "sensor", kind, ...(data === undefined ? {} : { data }) } as never);
  return answer?.ok === false ? answer.error.message : undefined;
};

describe("a report that is not declared", () => {
  it.each([
    ["button.pressed", { button: "talk" }, "hall may not report its button talk"],
    ["env.reading", { quantity: "temperatureC" }, "hall may not report its temperatureC"],
    ["device.reading", { reading: "soil" }, "hall may not report its soil"],
    ["device.state", { state: "sink", on: true }, "hall may not report its sink"],
  ] as const)("names what a %s was of", async (kind, data, words) => {
    expect(await refusal(kind, data)).toContain(words);
  });

  it.each(["button.pressed", "env.reading", "device.reading", "device.state"] as const)(
    "has words for a malformed %s too",
    async (kind) => {
      expect(await refusal(kind)).toMatch(/^hall may not report its (buttons|reading|sensor): /);
    },
  );
});

describe("how a sensor is that says a state", () => {
  const probe = (kind: string, ...more: readonly object[]) =>
    canonicalJson({ manifest: 1, device: { model: "probe" }, events: [{ id: "sink", kind }, ...more] });
  const says = async (state: string, ...manifests: readonly [string, string?]) =>
    await refusal("device.state", { state, on: true }, registryOf(...manifests));

  it("is believed of a sensor that its approved manifest declares, on a board of its parts too", async () => {
    expect(await says("sink", probe("safety.water"))).toBeUndefined();
    const parted = canonicalJson({
      manifest: 1,
      device: { model: "probe" },
      parts: [{ id: "stand", events: [{ id: "hatch", kind: "contact.door" }] }],
    });
    expect(await says("hatch", parted)).toBeUndefined();
    // A button is among its events too, and is no sensor that says a state.
    expect(await says("b1", probe("safety.water", { id: "b1", kind: "button.pressed" }))).toContain("hall may not report its b1");
  });

  it("is not believed once new firmware makes something else of the sensor, until somebody approves that", async () => {
    const [water, door] = [probe("safety.water"), probe("contact.door")];
    expect(await says("sink", water, door)).toContain("its sink is something else now");
    expect(await says("sink", water, canonicalJson({ manifest: 1, device: { model: "probe" } }))).toContain("something else now");
    // It named other firmware, whose text is still being asked for: what the sensor is by now is not known.
    const unread = registryOf(water, null, [{ digest: "5e".repeat(32), bytes: 640 }]);
    expect(await refusal("device.state", { state: "sink", on: false }, unread)).toContain("has not said yet what it is now");
    // Another sensor beside it changes nothing of this one.
    expect(await says("sink", water, probe("safety.water", { id: "hatch", kind: "contact.door" }))).toBeUndefined();
  });
});
