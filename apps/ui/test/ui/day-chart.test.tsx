// @vitest-environment jsdom
import { HOME_CHART_STEPS, viewOf, type ControlView, type ShownDay } from "@tavi/contracts";
import axe from "axe-core";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { DayChart } from "../../src/ui/controls/DayChart.js";
import { mountSettled, unmountAll } from "../support/dom.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => unmountAll());

/** The last 24 hours of a reading as the page draws them: from the kept figures alone. */

const VIEW = viewOf(
  { id: "fake:1" },
  { name: "temperature", sort: "read", type: "number", of: "temperatureC", unit: "Cel" },
) as ControlView;
const FROM = Date.parse("2026-06-01T00:00:00.000Z");
const STEP_MS = 600_000;
type Step = [number, number, number];
/** A day with these of its ten minutes heard, and the rest not. */
const day = (heard: Readonly<Record<number, Step>>): ShownDay => ({
  from: FROM,
  stepMs: STEP_MS,
  steps: Array.from({ length: HOME_CHART_STEPS }, (_, at) => heard[at] ?? null),
});
const HEARD = { 0: [19.5, 20, 20.5], 1: [20, 20.5, 21], 2: [20.5, 21, 21.5], 60: [22, 22, 22], 143: [18, 18.5, 19] } satisfies Record<
  number,
  Step
>;

async function drawn(of: ShownDay) {
  const page = await mountSettled(<DayChart day={of} view={VIEW} label="Air sensor: Temperature" timeZone="UTC" />);
  const plot = page.querySelector<HTMLElement>('[role="slider"]');
  const said = (): string => page.querySelector(".day-chart-said")?.textContent ?? "";
  const texts = (selector: string): (string | null)[] => [...page.querySelectorAll(selector)].map((one) => one.textContent);
  const paths = (selector: string): (string | null)[] => [...page.querySelectorAll(selector)].map((one) => one.getAttribute("d"));
  const key = async (name: string): Promise<void> =>
    await act(async () => {
      plot?.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
      await Promise.resolve();
    });
  return { page, plot, said, texts, paths, key };
}

describe("the last day of a reading", () => {
  it("draws each ten minutes that were heard as a bar, a run of them joined, nothing across a gap, and labels its four edges", async () => {
    const { page, plot, said, texts, paths } = await drawn(day(HEARD));
    // Three runs: the first three ten minutes, one alone at ten o'clock, and the last.
    expect(page.querySelectorAll("path.day-chart-line")).toHaveLength(3);
    // Each ten minutes are a bar as long as they are, at their average, and from one to the next it goes straight up:
    // nothing slopes between two averages. The first, at the plot's left edge, is half of one.
    expect(paths("path.day-chart-line")[0]).toBe("M0 32H1V25H3V18H5");
    // Ten minutes alone are a bar too, and the newest, at the plot's right edge, half of one.
    expect(paths("path.day-chart-line").slice(1)).toEqual(["M119 4H121", "M285 53H286"]);
    // A band from the lowest to the highest of a run, and of ten minutes alone in which it moved.
    expect(page.querySelectorAll("path.day-chart-band")).toHaveLength(2);
    expect(plot?.getAttribute("aria-label")).toBe("Air sensor: Temperature, the last 24 hours: from 18\u00a0°C to 22\u00a0°C");
    // Its highest at the top line and its lowest at the bottom one; when it begins and when it ends under it.
    expect(texts(".day-chart-edge span")).toEqual(["22\u00a0°C", "18\u00a0°C"]);
    expect(texts(".day-chart-hours span")).toEqual(["00:00", "23:50"]);
    // One line of words: the whole day was kept.
    expect(said()).toBe("The last 24 hours");
    // Each ten minutes that were heard, for whoever does not see the plot.
    expect(texts(".visually-hidden > table thead th")).toEqual(["When", "Average", "Lowest", "Highest"]);
    expect(texts(".visually-hidden > table tbody tr")).toEqual([
      "00:0020\u00a0°C19.5\u00a0°C20.5\u00a0°C",
      "00:1020.5\u00a0°C20\u00a0°C21\u00a0°C",
      "00:2021\u00a0°C20.5\u00a0°C21.5\u00a0°C",
      "10:0022\u00a0°C22\u00a0°C22\u00a0°C",
      "23:5018.5\u00a0°C18\u00a0°C19\u00a0°C",
    ]);
    expect(page.querySelector("table caption")?.textContent).toBe("Air sensor: Temperature");
    const found = await axe.run(page, { rules: { "color-contrast": { enabled: false } } });
    expect(found.violations.map(({ id }) => id)).toEqual([]);
  });

  it("is as wide as what the home kept, an hour at least, and says since when", async () => {
    // Forty minutes kept: the hour that ends with the newest is drawn, and they fill its right part.
    const young = await drawn(day({ 140: [20, 20, 20], 141: [20, 20.5, 21], 142: [21, 21, 21], 143: [21, 21.5, 22] }));
    expect(young.said()).toBe("Kept since 23:20");
    expect(young.texts(".day-chart-hours span")).toEqual(["23:00", "23:50"]);
    expect(young.page.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 10 64");
    expect(young.paths("path.day-chart-line")[0]?.startsWith("M3 ")).toBe(true);
    expect(young.paths("path.day-chart-line")[0]).toMatch(/H10$/);
    expect([young.plot?.getAttribute("aria-valuemin"), young.plot?.getAttribute("aria-valuemax")]).toEqual(["138", "143"]);
    unmountAll();
    // Half of a day kept: from its first ten minutes on.
    const half = await drawn(day(Object.fromEntries(Array.from({ length: 72 }, (_, at) => [72 + at, [20, 20, 20] satisfies Step]))));
    expect(half.said()).toBe("Kept since 12:00");
    expect(half.texts(".day-chart-hours span")).toEqual(["12:00", "23:50"]);
    expect(half.paths("path.day-chart-line")[0]?.startsWith("M0 32H1V32H3")).toBe(true);
    // It never moved: one label beside its one level line.
    expect(half.texts(".day-chart-edge span")).toEqual(["20\u00a0°C"]);
    unmountAll();
    // Ten minutes alone are said as they are, and no lowest and highest at one time.
    const one = await drawn(day({ 143: [22.6, 22.8, 23.4] }));
    expect(one.said()).toBe("22.8\u00a0°C at 23:50, between 22.6\u00a0°C and 23.4\u00a0°C");
    expect(one.paths("path.day-chart-line")).toEqual(["M9 46H10"]);
    expect(one.paths("path.day-chart-band")).toEqual(["M9 4H10V60H9Z"]);
    expect(one.texts(".day-chart-hours span")).toEqual(["23:00", "23:50"]);
  });

  it("says the day of a beginning that was the day before", async () => {
    // As an owner sends it: the newest ten minutes are those of now, and the oldest began ten minutes later the day before.
    const kept: ShownDay = { ...day(HEARD), from: FROM + 37 * STEP_MS };
    const { texts } = await drawn(kept);
    expect(texts(".day-chart-hours span")).toEqual(["Mon 1 Jun 06:10", "06:00"]);
    expect(texts(".visually-hidden > table tbody th")).toEqual([
      "Mon 1 Jun 06:10",
      "Mon 1 Jun 06:20",
      "Mon 1 Jun 06:30",
      "Mon 1 Jun 16:10",
      "06:00",
    ]);
  });

  it("is stepped through with the arrow keys, from the newest and over what was not heard", async () => {
    const { page, plot, said, key } = await drawn(day(HEARD));
    expect(plot?.tabIndex).toBe(0);
    expect(page.querySelector(".day-chart-at")).toBeNull();
    await key("ArrowLeft");
    expect(said()).toBe("18.5\u00a0°C at 23:50, between 18\u00a0°C and 19\u00a0°C");
    expect(plot?.getAttribute("aria-valuetext")).toBe(said());
    expect(plot?.getAttribute("aria-valuenow")).toBe("143");
    // A line stands at the ten minutes that are said.
    expect(page.querySelector(".day-chart-at")?.getAttribute("x1")).toBe("286");
    await key("ArrowLeft");
    // Ten minutes in which it did not move are said as one figure.
    expect(said()).toBe("22\u00a0°C at 10:00");
    await key("ArrowRight");
    expect(said()).toBe("18.5\u00a0°C at 23:50, between 18\u00a0°C and 19\u00a0°C");
    // Down is back and up is on, as of every slider.
    await key("ArrowDown");
    expect(said()).toBe("22\u00a0°C at 10:00");
    await key("ArrowUp");
    expect(plot?.getAttribute("aria-valuenow")).toBe("143");
    // Past the newest there is nothing to step to.
    await key("ArrowRight");
    expect(plot?.getAttribute("aria-valuenow")).toBe("143");
    // Leaving it says the whole day again.
    await act(async () => {
      plot?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await Promise.resolve();
    });
    expect(said()).toBe("The last 24 hours");
  });

  it("begins at the newest with either arrow, and goes to its first and its last with Home and End", async () => {
    const { plot, said, key } = await drawn(day(HEARD));
    await key("ArrowRight");
    expect(plot?.getAttribute("aria-valuenow")).toBe("143");
    expect(said()).toBe("18.5\u00a0°C at 23:50, between 18\u00a0°C and 19\u00a0°C");
    await key("Home");
    expect(plot?.getAttribute("aria-valuenow")).toBe("0");
    expect(said()).toBe("20\u00a0°C at 00:00, between 19.5\u00a0°C and 20.5\u00a0°C");
    // Before the oldest there is nothing to step to.
    await key("ArrowLeft");
    expect(plot?.getAttribute("aria-valuenow")).toBe("0");
    await key("End");
    expect(plot?.getAttribute("aria-valuenow")).toBe("143");
    // A key that is no step of it is left to the page.
    const other = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    plot?.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);
  });

  it("reads the ten minutes under the pointer, the nearest that was heard over a gap, and the whole day once it leaves", async () => {
    const { plot, said } = await drawn(day(HEARD));
    if (plot == null) throw new Error("no plot");
    // The plot is stretched to its row: here two across for each ten minutes, from 100 on.
    plot.getBoundingClientRect = () => ({ left: 100, width: 286 }) as DOMRect;
    const pointer = async (type: string, clientX: number): Promise<void> =>
      await act(async () => {
        plot.dispatchEvent(new MouseEvent(type, { clientX, bubbles: true }));
        await Promise.resolve();
      });
    await pointer("pointermove", 100);
    expect(said()).toBe("20\u00a0°C at 00:00, between 19.5\u00a0°C and 20.5\u00a0°C");
    // Over ten minutes in which nothing was heard, the nearest that were.
    await pointer("pointermove", 100 + 30 * 2);
    expect(said()).toBe("21\u00a0°C at 00:20, between 20.5\u00a0°C and 21.5\u00a0°C");
    // At and past its right edge, the last.
    await pointer("pointermove", 386);
    expect(said()).toBe("18.5\u00a0°C at 23:50, between 18\u00a0°C and 19\u00a0°C");
    await pointer("pointermove", 20);
    expect(said()).toBe("20\u00a0°C at 00:00, between 19.5\u00a0°C and 20.5\u00a0°C");
    await pointer("pointerout", 500);
    expect(said()).toBe("The last 24 hours");
  });

  it("reads the ten minutes under the pointer of a plot that begins later than the day", async () => {
    // Forty minutes kept, so the last hour is drawn: six ten minutes, of which the first two were not heard.
    const kept = Object.fromEntries([140, 141, 142, 143].map((at) => [at, [at - 120, at - 120, at - 120] satisfies Step]));
    const { plot, said } = await drawn(day(kept));
    if (plot == null) throw new Error("no plot");
    // Twenty across for each ten minutes, from 100 on.
    plot.getBoundingClientRect = () => ({ left: 100, width: 100 }) as DOMRect;
    const pointer = async (clientX: number): Promise<void> =>
      await act(async () => {
        plot.dispatchEvent(new MouseEvent("pointermove", { clientX, bubbles: true }));
        await Promise.resolve();
      });
    // At its left edge, where nothing was heard: the oldest that was.
    await pointer(100);
    expect(said()).toBe("20\u00a0°C at 23:20");
    await pointer(160);
    expect(said()).toBe("21\u00a0°C at 23:30");
    await pointer(200);
    expect(said()).toBe("23\u00a0°C at 23:50");
  });

  it("draws a day in which it never moved as a level line, and nothing of a day in which nothing was heard", async () => {
    const { paths } = await drawn(day({ 10: [21, 21, 21], 11: [21, 21, 21] }));
    expect(paths("path.day-chart-line")).toEqual(["M0 32H1V32H3"]);
    unmountAll();
    const { page: empty } = await drawn(day({}));
    expect(empty.querySelector(".day-chart")).toBeNull();
  });
});
