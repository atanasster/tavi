import { valueWords, type ControlView, type ShownDay } from "@tavi/contracts";
import { useState, type KeyboardEvent, type PointerEvent } from "react";

import { translateCore, useLocale } from "../../lib/i18n.js";
import { localTime, whenLocal } from "../../lib/time.js";

/**
 * What the home kept of one reading over its last 24 hours, under its row: a line of each ten minutes' average over the
 * band from their lowest to their highest. Every figure is one that the home kept. Ten minutes in which nothing was heard
 * are a gap, and nothing is drawn across it.
 *
 * It is as wide as what was kept, and an hour at least: a home that began an hour ago has an hour drawn, and not a sliver at
 * the end of an empty day. Each ten minutes stand at the time that they began, which is the time that the words say of
 * them, so the newest are at the plot's right edge.
 */

/** The plot's own units: two across for each ten minutes, so that its lines fall on whole ones. */
const ACROSS = 2;
const HEIGHT = 64;
/** Room above the highest and under the lowest, for the line's own width. */
const EDGE = 4;
/** The least that a plot is as wide as. */
const LEAST_MS = 3_600_000;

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

/** The lowest and the highest of all that was heard. */
function extentOf(steps: ShownDay["steps"]): { readonly low: number; readonly high: number } | undefined {
  let found: { low: number; high: number } | undefined;
  for (const step of steps) {
    if (step === null) continue;
    const [low, , high] = step;
    found ??= { low, high };
    found.low = Math.min(found.low, low);
    found.high = Math.max(found.high, high);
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
  const heard = steps.flatMap((one, place) => (one === null ? [] : [place]));
  const [oldest] = heard;
  if (extent === undefined || oldest === undefined) return null;

  // An average is of many readings, and is said no finer than a hundredth.
  const said = (value: number): string => valueWords(translateCore, locale, view, Math.round(value * 100) / 100);
  const iso = (at: number): string => new Date(from + at * stepMs).toISOString();
  const clock = (at: number): string => localTime(iso(at), timeZone);
  const newest = steps.length - 1;
  /** A time of the day before is said with its day: the plot ends today. */
  const when = (at: number): string => whenLocal(iso(at), timeZone, from + newest * stepMs);
  // From the first that was kept, or the hour that ends with the newest where less than that was.
  const start = Math.max(0, Math.min(oldest, newest + 1 - Math.ceil(LEAST_MS / stepMs)));
  const span = extent.high - extent.low;
  const y = (value: number): number => (span === 0 ? HEIGHT / 2 : EDGE + ((extent.high - value) / span) * (HEIGHT - 2 * EDGE));
  const width = Math.max(1, newest - start) * ACROSS;
  const x = (at: number): number => (at - start) * ACROSS;
  /** Within the plot: half of ten minutes to either side of the newest would be past its edge. */
  const within = (across: number): number => Math.min(width, Math.max(0, across));

  const lines: string[] = [];
  const bands: string[] = [];
  for (const run of runsOf(steps)) {
    const [first] = run;
    if (first === undefined) continue;
    if (run.length === 1) {
      // Ten minutes alone are a bar as long as they are: a point would be lost on the plot.
      const [left, right] = [within(x(first.at) - ACROSS / 2), within(x(first.at) + ACROSS / 2)];
      const [low, mean, high] = first.step;
      lines.push(`M${String(left)} ${String(y(mean))}H${String(right)}`);
      if (low !== high) bands.push(`M${String(left)} ${String(y(high))}H${String(right)}V${String(y(low))}H${String(left)}Z`);
      continue;
    }
    lines.push(run.map(({ at, step }, place) => `${place === 0 ? "M" : "L"}${String(x(at))} ${String(y(step[1]))}`).join(""));
    const over = run.map(({ at, step }, place) => `${place === 0 ? "M" : "L"}${String(x(at))} ${String(y(step[2]))}`);
    const under = [...run].reverse().map(({ at, step }) => `L${String(x(at))} ${String(y(step[0]))}`);
    bands.push(`${over.join("")}${under.join("")}Z`);
  }

  /** One ten minutes in words: what it was, and between what where it moved. */
  const saidAt = (at: number, [low, mean, high]: Step): string =>
    low === high
      ? translateCore("control.day.at", { value: said(mean), at: clock(at) })
      : translateCore("control.day.between", { value: said(mean), at: clock(at), low: said(low), high: said(high) });
  const at = pointed === undefined ? undefined : nearestHeard(steps, pointed);
  const step = at === undefined ? undefined : steps[at];
  const only = heard.length === 1 ? steps[oldest] : undefined;
  // While nothing is pointed at, how much of the day this is: all of it, what was kept since some time, or ten minutes alone.
  const whole =
    only != null
      ? saidAt(oldest, only)
      : oldest === 0
        ? translateCore("control.day.whole")
        : translateCore("control.day.since", { at: when(oldest) });
  const readout = at === undefined || step == null ? whole : saidAt(at, step);

  const point = (event: PointerEvent<HTMLDivElement>): void => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0) return;
    const place = start + Math.round(((event.clientX - box.left) / box.width) * (newest - start));
    setPointed(Math.min(newest, Math.max(start, place)));
  };
  const stepBy = (event: KeyboardEvent<HTMLDivElement>): void => {
    // As every slider answers its keys: up is on, and down is back.
    const by = event.key === "ArrowLeft" || event.key === "ArrowDown" ? -1 : event.key === "ArrowRight" || event.key === "ArrowUp" ? 1 : 0;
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
        aria-valuemin={start}
        aria-valuemax={newest}
        aria-valuenow={at ?? heard.at(-1)}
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
      {/* The plot's own edges, in the column that the card's values stand in: its highest at the top line, its lowest at the bottom one. */}
      <p className="day-chart-edge meta" aria-hidden="true">
        <span>{said(extent.high)}</span>
        {span === 0 ? null : <span>{said(extent.low)}</span>}
      </p>
      <p className="day-chart-hours meta" aria-hidden="true">
        <span>{when(start)}</span>
        <span>{clock(newest)}</span>
      </p>
      <p className="day-chart-said meta-base">{readout}</p>
      {/* The same for whoever does not see the plot: each ten minutes that were heard, in words. A table is as large as
          what it holds whatever it is told, so what hides it is around it. */}
      <div className="visually-hidden">
        <table>
          <caption>{label}</caption>
          <thead>
            <tr>
              <th scope="col">{translateCore("control.day.table.when")}</th>
              <th scope="col">{translateCore("control.day.table.mean")}</th>
              <th scope="col">{translateCore("control.day.table.low")}</th>
              <th scope="col">{translateCore("control.day.table.high")}</th>
            </tr>
          </thead>
          <tbody>
            {steps.map((one, place) =>
              one === null ? null : (
                <tr key={place}>
                  <th scope="row">{when(place)}</th>
                  <td>{said(one[1])}</td>
                  <td>{said(one[0])}</td>
                  <td>{said(one[2])}</td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
