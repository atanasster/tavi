import { REAL_DEVICE_TIME } from "./device-time.js";

/**
 * When a value that a screen shows is read again: only while a screen that is lit shows it, seldom on one that is dimmed, and not at all
 * for one that is dark, for a page nobody turned to or for a device that is away. One reading serves every screen that
 * shows the same thing, and its last value stays, so that a page somebody comes back to has it until the new one is there.
 *
 * What is in view is known here and nowhere else: it is in no file, log or report.
 */

/** How a screen is: `dark` is one that shows nothing. */
export type ScreenLight = "lit" | "dimmed" | "dark";

export interface ReadSource<Value> {
  /** What is read, the same for every screen that shows it. */
  readonly key: string;
  /** Those of one kind that are due together are read together, and a slow kind does not hold up the others. */
  readonly kind: string;
  readonly everyMs: { readonly lit: number; readonly dimmed: number };
  readonly read: (signal: AbortSignal) => Promise<Value>;
  /** How long a value stays as it is, where that is longer: a price whose market is closed. */
  restsMs?(value: Value): number | undefined;
}

/** What is known of a source: its last value, if there was one, and how many readings were missed since. */
export interface Reading<Value> {
  readonly value?: Value;
  readonly missed: number;
  /** When that value was read. */
  readonly readAt?: number;
}

/** One screen: what it shows, asked again before each reading, and until when that holds (`Infinity`: for good). */
interface Viewer {
  readonly wants: () => { readonly sources: readonly ReadSource<unknown>[]; readonly light: ScreenLight; readonly untilMs: number };
  /** Something it shows may have changed. */
  readonly told: () => void;
}

export interface Reads {
  /** A screen is there. Answers how to say that it shows something else now, and that it is gone. */
  watch(viewer: Viewer): { readonly changed: () => void; readonly gone: () => void };
  last<Value>(source: ReadSource<Value>): Reading<Value> | undefined;
  /** Somebody has just read it, for something else: a screen that shows it next has it at once. */
  knows<Value>(source: ReadSource<Value>, value: Value): void;
  /** Its last value is not new enough any more: read it as soon as it is in view. */
  again(key: string): void;
}

export interface ReadsDependencies {
  readonly now: () => string;
  /** Runs `act` once after `ms`, and answers how to call it off; absent, a real timer. */
  readonly after?: (ms: number, act: () => void) => () => void;
}

/**
 * One that is due this soon after a reading is read with it, so that a device is told of both at once. Its last value is
 * then still older than a reader keeps one (`QUOTE_KEPT_MS`), so that it is given a new one.
 */
const TOGETHER_MS = 5_000;
/** One that was missed is tried again so soon, however seldom it is read. */
const MISSED_AGAIN_MS = 60_000;
/** A timer may fire a moment before its time. */
const EARLY_MS = 50;
/** So many values are kept of what is in view no more. */
const KEPT_MOST = 200;

const soon = (ms: number, act: () => void): (() => void) => {
  const timer = REAL_DEVICE_TIME.setTimeout(act, ms);
  timer.unref?.();
  return () => REAL_DEVICE_TIME.clearTimeout(timer);
};

interface Kept extends Reading<unknown> {
  /** When it was read last, or it was tried. */
  readonly triedAt: number;
}
interface Wanted {
  readonly source: ReadSource<unknown>;
  readonly dueMs: number;
}

export function createReads(deps: ReadsDependencies): Reads {
  const after = deps.after ?? soon;
  const viewers = new Set<Viewer>();
  const kept = new Map<string, Kept>();
  const reading = new Map<string, AbortController>();
  let callOff = (): void => {};
  const nowMs = (): number => Date.parse(deps.now());

  const dueOf = (source: ReadSource<unknown>, light: "lit" | "dimmed"): number => {
    const last = kept.get(source.key);
    if (last === undefined) return 0;
    // Only a reading that said so makes it slow: one that was missed is tried again soon.
    const rests = last.missed === 0 && last.value !== undefined ? source.restsMs?.(last.value) : undefined;
    const every = rests ?? source.everyMs[light];
    return last.triedAt + (last.missed === 0 ? every : Math.min(every, MISSED_AGAIN_MS));
  };
  /** Everything in view, each once, due when the first of its screens wants it; and the first time that a screen's list ends. */
  const inView = (): { readonly wanted: ReadonlyMap<string, Wanted>; readonly untilMs: number } => {
    const wanted = new Map<string, Wanted>();
    let first = Number.POSITIVE_INFINITY;
    for (const viewer of viewers) {
      const { sources, light, untilMs } = viewer.wants();
      first = Math.min(first, untilMs);
      if (light === "dark") continue;
      for (const source of sources) {
        const dueMs = Math.min(dueOf(source, light), wanted.get(source.key)?.dueMs ?? Number.POSITIVE_INFINITY);
        wanted.set(source.key, { source, dueMs });
      }
    }
    return { wanted, untilMs: first };
  };

  const keep = (key: string, what: Reading<unknown>): void => {
    kept.delete(key);
    kept.set(key, { ...what, triedAt: nowMs() });
    const [oldest] = kept.keys();
    if (kept.size > KEPT_MOST && oldest !== undefined) kept.delete(oldest);
  };
  const readOne = async (source: ReadSource<unknown>): Promise<void> => {
    const mine = new AbortController();
    reading.set(source.key, mine);
    const before = kept.get(source.key);
    let next: Reading<unknown>;
    try {
      const value = await source.read(mine.signal);
      next = { value, missed: 0, readAt: nowMs() };
    } catch {
      // Why is no concern of a screen: that it is old is, and it says that.
      next = { ...before, missed: (before?.missed ?? 0) + 1 };
    }
    // One that was let go of has another in its place, or none.
    if (reading.get(source.key) !== mine) return;
    reading.delete(source.key);
    keep(source.key, next);
  };

  const step = (): void => {
    callOff();
    const { wanted } = inView();
    for (const [key, one] of reading) {
      if (wanted.has(key)) continue;
      reading.delete(key);
      one.abort();
    }
    const now = nowMs();
    const idle = [...wanted.values()].filter(({ source }) => !reading.has(source.key));
    const kinds = new Set(idle.filter(({ dueMs }) => dueMs <= now + EARLY_MS).map(({ source }) => source.kind));
    for (const kind of kinds) {
      const batch = idle.filter(({ source, dueMs }) => source.kind === kind && dueMs <= now + TOGETHER_MS);
      void Promise.all(batch.map(async ({ source }) => await readOne(source))).then(() => {
        tell();
        step();
      });
    }
    schedule();
  };
  const tell = (): void => {
    for (const viewer of viewers) viewer.told();
  };
  const schedule = (): void => {
    callOff();
    const { wanted, untilMs } = inView();
    let next = untilMs;
    for (const { source, dueMs } of wanted.values()) if (!reading.has(source.key)) next = Math.min(next, dueMs);
    if (!Number.isFinite(next)) return;
    callOff = after(Math.max(0, next - nowMs()), () => {
      if (nowMs() + EARLY_MS >= untilMs) tell();
      step();
    });
  };

  return {
    watch(viewer) {
      viewers.add(viewer);
      return {
        changed: () => {
          viewer.told();
          step();
        },
        gone: () => {
          if (viewers.delete(viewer)) step();
        },
      };
    },
    last: <Value>(source: ReadSource<Value>) => kept.get(source.key) as Reading<Value> | undefined,
    knows: ({ key }, value) => keep(key, { value, missed: 0, readAt: nowMs() }),
    again(key) {
      const last = kept.get(key);
      if (last !== undefined) kept.set(key, { ...last, triedAt: Number.NEGATIVE_INFINITY });
    },
  };
}
