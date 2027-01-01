import { valueWords, type ControlView, type ShownDay } from "@tavi/contracts";
import { useState, type KeyboardEvent, type PointerEvent } from "react";

import { translateCore, useLocale } from "../../lib/i18n.js";
import { localTime, whenLocal } from "../../lib/time.js";

/**
 * The last 24 hours of one reading that the home remembers, under its row: a line of each ten minutes' average over the
 * band from their lowest to their highest. Every figure is one that the home kept. Ten minutes in which nothing was heard
 * are a gap, and nothing is drawn across it.
 */

/** The plot's own units: two across for each ten minutes, so that its lines fall on whole ones. */
const ACROSS = 2;
const HEIGHT = 64;
/** Room above the highest and under the lowest, for the line's own width. */
const EDGE = 4;

type Step = readonly [low: number, mean: number, high: number];

/** The parts of the day that were heard, each a run of ten minutes with none missing between them. */
function runsOf(steps: ShownDay["steps"]): readonly (readonly { readonly at: number; readonly step: Step }[])[] {
  const runs: { readonly at: number; readonly step: Step }[][] = [];
  let open: { readonly at: number; readonly step: Step }[] | undefined;
  for (const [at, step] of steps.entries()) {
    if (step === null) {
      open = undefined;
      continue;
    }
    if (open === undefined) {
      open = [];
      runs.push(open);
    }
    open.push({ at, step });
  }
  return runs;
}

/** Which ten minutes were the lowest and which the highest, the first of each. */
function extentOf(
  steps: ShownDay["steps"],
): { readonly low: number; readonly lowAt: number; readonly high: number; readonly highAt: number } | undefined {
  let found: { low: number; lowAt: number; high: number; highAt: number } | undefined;
  for (const [at, step] of steps.entries()) {
    if (step === null) continue;
    const [low, , high] = step;
    found ??= { low, lowAt: at, high, highAt: at };
    if (low < found.low) [found.low, found.lowAt] = [low, at];
    if (high > found.high) [found.high, found.highAt] = [high, at];
  }
  return found;
}

/** The heard ten minutes nearest to `at`, which may itself be a gap. */
function nearestHeard(steps: ShownDay["steps"], at: number): number | undefined {
  for (let away = 0; away < steps.length; away += 1) {
    if (steps[at - away] != null) return at - away;
    if (steps[at + away] != null) return at + away;
  }
  return undefined;
}

export function DayChart({
  day,
  view,
  label,
  timeZone,
}: {
  readonly day: ShownDay;
  readonly view: ControlView;
  /** What the reading is called on this page. */
  readonly label: string;
  readonly timeZone: string | undefined;
}) {
  const locale = useLocale();
  const [pointed, setPointed] = useState<number>();
  const { from, stepMs, steps } = day;
  const extent = extentOf(steps);
  if (extent === undefined) return null;

  // An average is of many readings, and is said no finer than a hundredth.
  const said = (value: number): string => valueWords(translateCore, locale, view, Math.round(value * 100) / 100);
  const clock = (at: number): string => localTime(new Date(from + at * stepMs).toISOString(), timeZone);
  const span = extent.high - extent.low;
  const y = (value: number): number => (span === 0 ? HEIGHT / 2 : EDGE + ((extent.high - value) / span) * (HEIGHT - 2 * EDGE));
  const x = (at: number): number => (at + 0.5) * ACROSS;
  const width = steps.length * ACROSS;

  const lines: string[] = [];
  const bands: string[] = [];
  for (const run of runsOf(steps)) {
    const [first] = run;
    if (first === undefined) continue;
    // Ten minutes alone are a point: a line of no length, which its round ends draw.
    lines.push(
      run.length === 1
        ? `M${String(x(first.at))} ${String(y(first.step[1]))}h0`
        : run.map(({ at, step }, place) => `${place === 0 ? "M" : "L"}${String(x(at))} ${String(y(step[1]))}`).join(""),
    );
    if (run.length > 1) {
      const over = run.map(({ at, step }, place) => `${place === 0 ? "M" : "L"}${String(x(at))} ${String(y(step[2]))}`);
      const under = [...run].reverse().map(({ at, step }) => `L${String(x(at))} ${String(y(step[0]))}`);
      bands.push(`${over.join("")}${under.join("")}Z`);
    }
  }

  const at = pointed === undefined ? undefined : nearestHeard(steps, pointed);
  const step = at === undefined ? undefined : steps[at];
  const range = translateCore("control.day.range", {
    low: said(extent.low),
    lowAt: clock(extent.lowAt),
    high: said(extent.high),
    highAt: clock(extent.highAt),
  });
  const readout =
    at === undefined || step == null
      ? range
      : step[0] === step[2]
        ? translateCore("control.day.at", { value: said(step[1]), at: clock(at) })
        : translateCore("control.day.between", { value: said(step[1]), at: clock(at), low: said(step[0]), high: said(step[2]) });

  const point = (event: PointerEvent<HTMLDivElement>): void => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0) return;
    const place = Math.floor(((event.clientX - box.left) / box.width) * steps.length);
    setPointed(Math.min(steps.length - 1, Math.max(0, place)));
  };
  const stepBy = (event: KeyboardEvent<HTMLDivElement>): void => {
    const heard = steps.flatMap((one, place) => (one === null ? [] : [place]));
    const by = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    const isEnd = event.key === "Home" || event.key === "End";
    if (by === 0 && !isEnd) return;
    event.preventDefault();
    // Either arrow begins at the newest, where nothing is pointed at yet; then on to the next that was heard, over a gap.
    const next =
      event.key === "Home"
        ? heard[0]
        : isEnd || at === undefined
          ? heard.at(-1)
          : by < 0
            ? heard.findLast((place) => place < at)
            : heard.find((place) => place > at);
    if (next !== undefined) setPointed(next);
  };

  return (
    <div className="day-chart">
      <div
        className="day-chart-plot"
        // A chart that is stepped through with the arrow keys, each ten minutes said in words.
        role="slider"
        tabIndex={0}
        aria-label={translateCore("control.day.label", { title: label, low: said(extent.low), high: said(extent.high) })}
        aria-valuemin={0}
        aria-valuemax={steps.length - 1}
        aria-valuenow={at ?? steps.length - 1}
        aria-valuetext={readout}
        onPointerMove={point}
        onPointerDown={point}
        onPointerLeave={() => setPointed(undefined)}
        onBlur={() => setPointed(undefined)}
        onKeyDown={stepBy}
      >
        <svg viewBox={`0 0 ${String(width)} ${String(HEIGHT)}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
          <line className="day-chart-grid" x1={0} x2={width} y1={y(extent.high)} y2={y(extent.high)} />
          <line className="day-chart-grid" x1={0} x2={width} y1={y(extent.low)} y2={y(extent.low)} />
          {bands.map((band) => (
            <path key={band} className="day-chart-band" d={band} />
          ))}
          {lines.map((line) => (
            <path key={line} className="day-chart-line" d={line} />
          ))}
          {at === undefined ? null : <line className="day-chart-at" x1={x(at)} x2={x(at)} y1={0} y2={HEIGHT} />}
        </svg>
      </div>
      <p className="day-chart-hours meta-base" aria-hidden="true">
        {/* It begins on the day before, at the hour at which it ends: the day is said with it. */}
        <span>{whenLocal(new Date(from).toISOString(), timeZone, from + steps.length * stepMs)}</span>
        <span>{clock(steps.length / 2)}</span>
        <span>{clock(steps.length)}</span>
      </p>
      <p className="day-chart-said meta-base">{readout}</p>
    </div>
  );
}
