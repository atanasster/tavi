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
  const key = async (name: string): Promise<void> =>
    await act(async () => {
      plot?.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
      await Promise.resolve();
    });
  return { page, plot, said, key };
}

describe("the last day of a reading", () => {
  it("draws a line for each run of ten minutes that was heard, nothing across a gap, and says its lowest and highest", async () => {
    const { page, plot, said } = await drawn(day(HEARD));
    // Three runs: the first three ten minutes, one alone at ten o'clock, and the last.
    expect(page.querySelectorAll("path.day-chart-line")).toHaveLength(3);
    // Only a run of more than one has a band from its lowest to its highest.
    expect(page.querySelectorAll("path.day-chart-band")).toHaveLength(1);
    expect(plot?.getAttribute("aria-label")).toBe("Air sensor: Temperature, the last 24 hours: from 18\u00a0°C to 22\u00a0°C");
    expect(said()).toBe("Lowest 18\u00a0°C at 23:50, highest 22\u00a0°C at 10:00");
    expect([...page.querySelectorAll(".day-chart-hours span")].map((one) => one.textContent)).toEqual([
      "Mon 1 Jun 00:00",
      "12:00",
      "00:00",
    ]);
    const found = await axe.run(page, { rules: { "color-contrast": { enabled: false } } });
    expect(found.violations.map(({ id }) => id)).toEqual([]);
  });

  it("is stepped through with the arrow keys, from the newest and over what was not heard", async () => {
    const { plot, said, key } = await drawn(day(HEARD));
    expect(plot?.tabIndex).toBe(0);
    await key("ArrowLeft");
    expect(said()).toBe("18.5\u00a0°C at 23:50, between 18\u00a0°C and 19\u00a0°C");
    expect(plot?.getAttribute("aria-valuetext")).toBe(said());
    expect(plot?.getAttribute("aria-valuenow")).toBe("143");
    await key("ArrowLeft");
    // Ten minutes in which it did not move are said as one figure.
    expect(said()).toBe("22\u00a0°C at 10:00");
    await key("ArrowRight");
    expect(said()).toBe("18.5\u00a0°C at 23:50, between 18\u00a0°C and 19\u00a0°C");
    // Past the newest there is nothing to step to.
    await key("ArrowRight");
    expect(plot?.getAttribute("aria-valuenow")).toBe("143");
    // Leaving it says the whole day again.
    await act(async () => {
      plot?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await Promise.resolve();
    });
    expect(said()).toBe("Lowest 18\u00a0°C at 23:50, highest 22\u00a0°C at 10:00");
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
    plot.getBoundingClientRect = () => ({ left: 100, width: 288 }) as DOMRect;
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
    await pointer("pointermove", 388);
    expect(said()).toBe("18.5\u00a0°C at 23:50, between 18\u00a0°C and 19\u00a0°C");
    await pointer("pointermove", 20);
    expect(said()).toBe("20\u00a0°C at 00:00, between 19.5\u00a0°C and 20.5\u00a0°C");
    await pointer("pointerout", 500);
    expect(said()).toBe("Lowest 18\u00a0°C at 23:50, highest 22\u00a0°C at 10:00");
  });

  it("draws a day in which it never moved as a level line, and nothing of a day in which nothing was heard", async () => {
    const { page } = await drawn(day({ 10: [21, 21, 21], 11: [21, 21, 21] }));
    const line = page.querySelector("path.day-chart-line")?.getAttribute("d") ?? "";
    expect(line).toBe("M21 32L23 32");
    unmountAll();
    const { page: empty } = await drawn(day({}));
    expect(empty.querySelector(".day-chart")).toBeNull();
  });
});
