import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { matchDeviceCommand } from "../apps/cli/src/features/device/commands.js";
import { matchFastIntent } from "../apps/cli/src/features/device/intents.js";
import { scoreCommands, testHalf, type HeldOutEntry } from "../evals/device-commands/eval.js";

/** The device command eval (evals/device-commands): no wrong command on the held-out test half, coverage reported. */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const heldOut = (locale: string): HeldOutEntry[] =>
  JSON.parse(readFileSync(join(root, "evals", "device-commands", `heldout.${locale}.json`), "utf8")) as HeldOutEntry[];

/** What the owner does with an utterance: a fast intent first, then the command model. */
async function read(text: string, locale: "en" | "bg"): Promise<unknown> {
  const intent = matchFastIntent(text, locale);
  if (intent !== undefined) return { kind: "intent", intent };
  return await matchDeviceCommand(text, locale);
}

describe("the device command eval", () => {
  it("reads no English utterance as a command it does not mean, on either half", async () => {
    const score = await scoreCommands(heldOut("en"), async (text) => await read(text, "en"));
    expect(score.wrong).toEqual([]);
    // Reported, and held so a change that loses commands is seen: the plan's bar is 80% of command utterances.
    expect(score.covered / score.commands).toBeGreaterThanOrEqual(0.8);
  });

  it("reads no Bulgarian utterance as a command it does not mean (reported until a native speaker reviews the set)", async () => {
    const score = await scoreCommands(testHalf(heldOut("bg")), async (text) => await read(text, "bg"));
    expect(score.wrong).toEqual([]);
  });

  it("reads no utterance of either language as camera.look that does not mean it: a look now takes a picture at once", async () => {
    for (const locale of ["en", "bg"] as const) {
      const falseLooks: string[] = [];
      for (const entry of heldOut(locale)) {
        const got = (await read(entry.text, locale)) as { readonly kind?: string } | undefined;
        if (got?.kind === "camera.look" && entry.cls !== "camera.look") falseLooks.push(entry.text);
      }
      expect(falseLooks, locale).toEqual([]);
    }
  });

  it("ships weights trained on the templates as they are now", () => {
    for (const locale of ["en", "bg"]) {
      const templates = readFileSync(join(root, "scripts", "device-commands", `${locale}.json`), "utf8");
      const weights = JSON.parse(
        readFileSync(join(root, "apps", "cli", "src", "features", "device", "command-weights", `${locale}.json`), "utf8"),
      ) as { templates: string };
      expect(weights.templates, `${locale}: run node scripts/train-device-commands.ts`).toBe(
        createHash("sha256").update(templates).digest("hex"),
      );
    }
  });
});
