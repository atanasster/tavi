import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { DISPLAY_PAIRED_MAX, DISPLAY_PAIRING_TRIES, DISPLAY_PAIRING_TTL_MS, type DisplayCapabilities } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EVAL_PANEL } from "../../../../../evals/display/eval.js";
import { createDisplayPairings, pairedCapabilities, pairedScreensPath } from "../../../src/features/device/display-lan.js";

const directories = temporaryDirectories({ prefix: "tavi-display-lan-" });
afterEach(() => directories.cleanup());

// The eval's panel as a tablet: oblong, in full colour, with room for four lines.
const TABLET: DisplayCapabilities = {
  ...EVAL_PANEL,
  width: 1024,
  height: 768,
  shape: "rect",
  color: "rgb888",
  text: { scripts: ["latin", "cyrillic"], lines: 4, columns: 40 },
};

function pairings(at = { now: 1_000_000 }) {
  const path = pairedScreensPath(directories.create());
  return { path, at, pairings: createDisplayPairings({ path, now: () => at.now }) };
}

describe("the screens paired on the LAN", () => {
  it("pairs a screen with a code that works once, and knows it afterwards by its token alone", () => {
    const { path, pairings: paired } = pairings();
    const code = paired.pair("kitchen");
    expect(code?.code).toMatch(/^\d{6}$/);
    expect(code?.expiresInMs).toBe(DISPLAY_PAIRING_TTL_MS);
    const redeemed = paired.redeem(code?.code ?? "");
    expect(redeemed?.name).toBe("kitchen");
    expect(paired.redeem(code?.code ?? "")).toBeUndefined();
    expect(paired.screenOf(redeemed?.token ?? "")).toMatchObject({ name: "kitchen", captions: false, cards: false });
    expect(paired.screenOf("x".repeat(43))).toBeUndefined();
    // Only the token's digest is kept.
    const saved = readFileSync(path, "utf8");
    expect(saved).not.toContain(redeemed?.token ?? "");
    expect(createDisplayPairings({ path, now: () => 0 }).screenOf(redeemed?.token ?? "")?.name).toBe("kitchen");
  });

  it("says which names a code waits for until it is typed or runs out (SER8 DEV-18)", () => {
    const { at, pairings: screens } = pairings();
    const { code } = screens.pair("kitchen") ?? { code: "" };
    expect(screens.waiting()).toEqual([{ name: "kitchen", expiresInMs: DISPLAY_PAIRING_TTL_MS }]);
    screens.redeem(code);
    expect(screens.waiting()).toEqual([]);
    screens.pair("hall");
    at.now += DISPLAY_PAIRING_TTL_MS;
    expect(screens.waiting()).toEqual([]);
  });

  it("lets a code run out, and voids every code waiting after too many wrong ones", () => {
    const { at, pairings: paired } = pairings();
    const late = paired.pair("hall");
    at.now += DISPLAY_PAIRING_TTL_MS;
    expect(paired.redeem(late?.code ?? "")).toBeUndefined();
    const waiting = paired.pair("hall");
    for (let wrong = 0; wrong < DISPLAY_PAIRING_TRIES; wrong += 1) {
      const guess = String((Number(waiting?.code) + 1 + wrong) % 1_000_000).padStart(6, "0");
      expect(paired.redeem(guess)).toBeUndefined();
    }
    expect(paired.redeem(waiting?.code ?? "")).toBeUndefined();
    // A code asked for afresh counts its wrong tries afresh.
    paired.redeem("999999");
    const fresh = paired.pair("hall");
    for (let wrong = 0; wrong < DISPLAY_PAIRING_TRIES - 1; wrong += 1) paired.redeem(fresh?.code === "000000" ? "000001" : "000000");
    expect(paired.redeem(fresh?.code ?? "")?.name).toBe("hall");
  });

  it("pairs no new name past the most it keeps, even with a code given before the others were paired", () => {
    const { pairings: paired } = pairings();
    const late = paired.pair("late");
    for (let index = 0; index < DISPLAY_PAIRED_MAX; index += 1) paired.redeem(paired.pair(`screen-${String(index)}`)?.code ?? "");
    expect(paired.pair("another")).toBeUndefined();
    expect(paired.redeem(late?.code ?? "")).toBeUndefined();
    expect(paired.list()).toHaveLength(DISPLAY_PAIRED_MAX);
  });

  it("pairs a name again with a new token, the old one let go, keeping what it was set to show", () => {
    const { pairings: paired } = pairings();
    const first = paired.redeem(paired.pair("kitchen")?.code ?? "");
    paired.set("kitchen", { captions: true });
    const second = paired.redeem(paired.pair("kitchen")?.code ?? "");
    expect(paired.screenOf(first?.token ?? "")).toBeUndefined();
    expect(paired.screenOf(second?.token ?? "")).toMatchObject({ name: "kitchen", captions: true, cards: false });
    expect(paired.list()).toHaveLength(1);
    expect(paired.remove("kitchen")).toBe(true);
    expect(paired.screenOf(second?.token ?? "")).toBeUndefined();
    expect(paired.remove("kitchen")).toBe(false);
    expect(paired.set("kitchen", { cards: true })).toBeUndefined();
  });

  it("starts with none paired when its file cannot be read, and says so", () => {
    const directory = directories.create();
    const said: string[] = [];
    const path = join(directory, "paired.json");
    writeFileSync(path, "{not json");
    const paired = createDisplayPairings({ path, now: () => 0, onUnreadable: (line) => said.push(line) });
    expect(paired.list()).toEqual([]);
    expect(said).toHaveLength(1);
  });

  it("sends a paired screen the face and the state, captions and cards only as set, and never an approval card", () => {
    const record = { name: "kitchen", tokenDigest: "0".repeat(64), pairedAt: 0, captions: false, cards: false };
    expect(pairedCapabilities(TABLET, record).catalog).toEqual(["face", "status"]);
    expect(pairedCapabilities(TABLET, { ...record, captions: true }).catalog).toEqual(["face", "caption", "status"]);
    expect(pairedCapabilities(TABLET, { ...record, captions: true, cards: true }).catalog).toEqual([
      "face",
      "caption",
      "card.choice",
      "card.message",
      "status",
    ]);
  });
});
