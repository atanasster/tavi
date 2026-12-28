import { describe, expect, it } from "vitest";

import {
  digitsThatFit,
  fromDigits,
  HOME_READING_KINDS,
  homeKindOf,
  HomePageSchema,
  HomeShownMeasureSchema,
  inDigits,
  kindsMeasured,
  pageWithoutOthers,
  readingTitle,
} from "../src/index.js";

const reading = homeKindOf("soilMoisture");

describe("a reading that Tavi has no word for", () => {
  it.each([
    [0, 1, 1],
    [3_000, 1, 1],
    [3_000.1, 1, 0],
    [-999.9, 1, 1],
    [-1_000, 1, 0],
    [-9_999, 0, 0],
    [-10_000, 0, -1],
    [30_000, 0, 0],
    [30_001, 0, -1],
    [0.125, 3, 3],
    [1e12, 3, -8],
    [-1e12, 3, -9],
  ])("is told as fine as a board can hold it: %d by %d digits is told by %d", (value, digits, fits) => {
    const by = digitsThatFit(reading, { digits }, value);
    expect(by).toBe(fits);
    const whole = inDigits(value, by);
    expect(whole).toBeGreaterThanOrEqual(-9_999);
    expect(whole).toBeLessThanOrEqual(30_000);
    expect(Math.abs(fromDigits(whole, by) - value)).toBeLessThanOrEqual(0.5 * 10 ** -by);
  });

  it("is as fine as its highest and its lowest both can be", () => {
    expect(digitsThatFit(reading, { digits: 2 }, -150, 20)).toBe(1);
    expect(digitsThatFit(reading, { digits: 2 }, 0, 4_000)).toBe(0);
    for (const kind of HOME_READING_KINDS) expect(digitsThatFit(kind, { digits: 3 }, 0, 1e9)).toBe(kind === "temperature" ? 1 : 0);
  });

  it("has a title that a screen takes, also where only the quantity gives one", () => {
    const quantity = "maxWindSpeedAtTopOfTheMastInKmph";
    const title = readingTitle("en", quantity);
    expect(title).toBe("Max wind speed at top of the mast in kmp");
    expect(HomeShownMeasureSchema.safeParse({ reading: homeKindOf(quantity), title }).success).toBe(true);
  });

  it("is told apart from another that its maker calls the same", () => {
    const measured = (quantity: string, title: string) => ({ is: homeKindOf(quantity), quantity, title });
    const names = kindsMeasured("en", [
      measured("potMoisture", "Moisture"),
      measured("soilHumidity", "Moisture"),
      measured("light", "Light"),
    ]);
    expect(names.map(({ name }) => name)).toEqual(["Moisture (potMoisture)", "Moisture (soilHumidity)", "Light"]);
  });

  it("has its room opened in place of its chart where a screen does not know it", () => {
    const line = HomePageSchema.parse({ page: "span", room: "Balcony", reading, days: 30 });
    expect(pageWithoutOthers(line)).toEqual({ page: "room", room: "Balcony" });
    const known = HomePageSchema.parse({ page: "line", room: "Balcony", reading: "temperature", ago: 1 });
    expect(pageWithoutOthers(known)).toBe(known);
  });
});
