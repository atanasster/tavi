import { MANIFEST_MODEL, MANIFEST_REVISION, MANIFEST_VERSION, canonicalJson } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach } from "vitest";

import type { TaviRuntime } from "../../src/runtime/types.js";

/** What the tests of all that a home has share: a directory a home, whatever a test started, and a board of a kind of its own. */

const directories = temporaryDirectories({ prefix: "tavi-catalogue-" });
/** Whatever stops what a test started, in the order it was started. */
export const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});
export const homeDirectory = (): string => directories.create();

/** A thing of the pretend way in, by its number. */
export const ID = (n: number): string => `fake:home/${String(n)}`;

/**
 * A board that measures the air, and has a cluster of its own that no code of Tavi's knows: a choice, an amount and something
 * to do. `more`: further attributes of that cluster.
 */
export const shedManifest = (more: readonly object[] = []) => ({
  ...{ manifest: MANIFEST_VERSION, model: MANIFEST_MODEL, revision: MANIFEST_REVISION },
  device: { model: "shed" },
  parts: [
    { id: "air", types: ["TemperatureSensor", "HumiditySensor"] },
    { id: "mist", title: "Mist", types: ["Own.Aroma"] },
  ],
  clusters: [
    {
      id: "Aroma",
      attributes: [
        { id: "Scent", title: "Scent", type: "enum", values: ["pine", "citrus"], default: "pine", level: "behaviour" },
        { id: "Strength", title: "Strength", type: "integer", min: 0, max: 10, default: 3, level: "preference" },
        ...more,
      ],
      commands: [{ id: "Puff", says: "One puff now.", does: "write" }],
    },
  ],
});

/** Lets the shed into a running home, with what it says of itself approved, and stands it in the kitchen. */
export async function addShed(devices: TaviRuntime["devices"], manifest: object = shedManifest()): Promise<void> {
  const described = canonicalJson(manifest);
  await devices.add("shed", "Shed", "operator");
  await devices.describe("shed", null, described);
  await devices.approve("shed", null, sha256Hex(described));
  await devices.place("shed", "Kitchen");
}
