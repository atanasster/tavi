import type { ModelTarget } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { wordedAway, type Wording } from "../../../src/features/things/worded-by.js";

/** Who is named as the one that is given what is noticed of the home. */

const model = (name: string): ModelTarget => ({ connectionId: name.startsWith("local") ? "here" : "there", model: name });
const heartbeat = (more: Partial<Wording> = {}): Wording => ({
  ...{ enabled: true, disabledSources: [], providerId: "tavi.heartbeatagent" },
  providerEgress: { instructions: false, signals: false, ledger: false, memory: false },
  ...more,
});
const named = async (heartbeats: readonly (Wording | undefined)[], fast?: string) =>
  await wordedAway(heartbeats, {
    fast: fast === undefined ? undefined : model(fast),
    isLocal: async (connectionId) => connectionId === "here",
  });

describe("who puts what is noticed of the home into words", () => {
  it("is the heartbeat's own model, else the fast one, and is named only where it runs somewhere else", async () => {
    expect(await named([heartbeat({ model: model("far") })], "local")).toEqual({ is: "model", name: "far" });
    expect(await named([heartbeat({ model: model("local") })], "far")).toBeUndefined();
    expect(await named([heartbeat()], "far")).toEqual({ is: "model", name: "far" });
    // With no fast model there is no check.
    expect(await named([heartbeat()])).toBeUndefined();
  });

  it("is that of any admin, and the one a first heartbeat would have where none is on", async () => {
    expect(await named([heartbeat(), undefined, heartbeat({ model: model("far") })], "local")).toEqual({ is: "model", name: "far" });
    expect(await named([undefined, heartbeat({ enabled: false, model: model("other") })], "far")).toEqual({ is: "model", name: "far" });
    expect(await named([heartbeat({ disabledSources: ["power"], model: model("far") }), heartbeat()], "local")).toBeUndefined();
  });

  it("is a plugin where it may receive signals, whatever its models", async () => {
    const plugin = heartbeat({ providerId: "acme.pulse", model: model("local") });
    expect(await named([plugin], "far")).toBeUndefined();
    const given = { ...plugin, providerEgress: { ...plugin.providerEgress, signals: true } };
    expect(await named([given], "local")).toEqual({ is: "plugin", name: "acme.pulse" });
  });
});
