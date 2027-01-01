import {
  HOME_CHART_STEPS,
  HOME_HISTORY_STEP_S,
  keptFigure,
  lastDayFrom,
  seriesOf,
  type CapabilityRef,
  type CatalogueDays,
  type CatalogueEntry,
  type ControlDay,
  type ControlNow,
  type HomeHistoryOf,
  type HomeHistoryStretch,
  type HomeThing,
} from "@tavi/contracts";

/**
 * The last 24 hours of capabilities that the home remembers, for a page to draw beside an answer that told of them. Every
 * figure is one that the home kept: nothing is worked out between two of them, and ten minutes in which nothing was heard
 * stay empty. Who is told is what a `read` of the same capability says, judged as things are now: no time is kept of when
 * a device or a room came to be somebody's, so its last day goes with it to whoever has it now.
 */

export interface DaySources {
  readonly nowMs: () => number;
  /** The ten minutes that the home kept of one series from a moment on: undefined where they could not be read. */
  readonly kept: (of: HomeHistoryOf, fromMs: number) => Promise<readonly HomeHistoryStretch[] | undefined>;
}

const STEP_MS = HOME_HISTORY_STEP_S * 1_000;

function stepsOf(of: HomeHistoryOf, stretches: readonly HomeHistoryStretch[], from: number): ControlDay["steps"] {
  const steps: (readonly [number, number, number] | null)[] = Array.from({ length: HOME_CHART_STEPS }, () => null);
  let heard = false;
  for (const { at, low, mean, high } of stretches) {
    const place = Math.floor((at * 1_000 - from) / STEP_MS);
    if (place < 0 || place >= HOME_CHART_STEPS) continue;
    steps[place] = [keptFigure(of.is, low), keptFigure(of.is, mean), keptFigure(of.is, high)];
    heard = true;
  }
  return heard ? steps.map((step) => (step === null ? null : [...step])) : undefined;
}

/**
 * The day of each of `refs`, in their order; `now` is what a `read` of the same said, in the same order. Undefined where
 * what the home keeps could not be read: a day that is left out would say that nothing is remembered.
 */
export async function daysOf(
  { nowMs, kept }: DaySources,
  { entries, things }: { readonly entries: readonly CatalogueEntry[]; readonly things: readonly HomeThing[] },
  refs: readonly CapabilityRef[],
  now: readonly ControlNow[],
): Promise<CatalogueDays | undefined> {
  const from = lastDayFrom(nowMs());
  const days = await Promise.all(
    refs.map(async (ref, place): Promise<ControlDay | undefined> => {
      const untold = now[place]?.untold;
      if (untold !== undefined) return { untold };
      const of = seriesOf(entries, things, ref);
      if (of === undefined) return {};
      const stretches = await kept(of, from);
      if (stretches === undefined) return undefined;
      const steps = stepsOf(of, stretches, from);
      return steps === undefined ? {} : { steps };
    }),
  );
  const read = days.flatMap((day) => (day === undefined ? [] : [day]));
  return read.length === days.length ? { from, stepMs: STEP_MS, days: read } : undefined;
}
