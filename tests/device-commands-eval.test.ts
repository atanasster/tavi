import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { matchDeviceCommand } from "../apps/cli/src/features/device/commands.js";
import { matchFastIntent } from "../apps/cli/src/features/device/intents.js";
import { homeAsked } from "../apps/cli/src/features/things/spoken.js";
import { scoreCommands, scoreHome, testHalf, type HeldOutEntry, type HomeHeldOut } from "../evals/device-commands/eval.js";
import type { Home } from "../packages/contracts/src/home.js";

/** The device command eval (evals/device-commands): no wrong command on the held-out test half, coverage reported. */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const heldOut = (locale: string): HeldOutEntry[] =>
  JSON.parse(readFileSync(join(root, "evals", "device-commands", `heldout.${locale}.json`), "utf8")) as HeldOutEntry[];

const readJson = <Value>(name: string): Value => JSON.parse(readFileSync(join(root, "evals", "device-commands", name), "utf8")) as Value;
const { home, here } = readJson<{ readonly home: Home; readonly here: string }>("home.json");
/** The call of the home's things that a sentence said in the living room is; both languages are read, whether or not they are acted in yet. */
const homeCall = async (text: string, locale: "en" | "bg") =>
  (await read(text, locale)) === undefined
    ? (await homeAsked(text, [locale], { home, here, canUndo: () => true }, new Set([locale])))?.call
    : undefined;
/** Said before or after a command, each makes it one that is not to be done now, or not all there is of it. */
const CHANGED = {
  en: {
    before: ["don't", "do not", "never", "why did you", "remind me to", "if it rains", "who said", "tomorrow"],
    after: [
      ..."in ten minutes;at seven;and the hall;except the floor lamp;tomorrow;when I leave;or not;for an hour".split(";"),
      ..."and lock the door;by 5;if I'm out;but not the ceiling".split(";"),
    ],
  },
  bg: {
    before: ["не", "недей да", "защо", "напомни ми да", "ако вали", "кой каза", "утре"],
    after: "след десет минути;в седем;и коридора;без голямата лампа;утре;като изляза;или не;за един час;и заключи вратата".split(";"),
  },
} as const;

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

  it.each([
    ["en", 0.95],
    ["bg", 0.95],
  ] as const)("does nothing to a light or a plug that was not plainly asked for, in %s", async (locale, least) => {
    const groups = readJson<HomeHeldOut[]>(`home.${locale}.json`);
    const score = await scoreHome(groups, async (text) => await homeCall(text, locale));
    expect(score.wrong).toEqual([]);
    expect(score.entries).toBeGreaterThanOrEqual(400);
    expect(score.covered / score.commands).toBeGreaterThanOrEqual(least);
  });

  it.each(["en", "bg"] as const)("does nothing on a command that more was said with, in %s", async (locale) => {
    const said = readJson<HomeHeldOut[]>(`home.${locale}.json`).flatMap((group) => (group.means === null ? [] : group.said));
    const { before, after } = CHANGED[locale];
    const done: string[] = [];
    for (const text of said.map((one) => one.replace(/[.!?]$/u, "")))
      for (const changed of [...before.map((words) => `${words} ${text}`), ...after.map((words) => `${text} ${words}`)])
        if ((await homeCall(changed, locale)) !== undefined) done.push(changed);
    expect(done).toEqual([]);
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
