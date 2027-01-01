import {
  daysOfAll,
  lookedOfAll,
  nowOfAll,
  refKey,
  viewAt,
  type CapabilityRef,
  type CapabilityValue,
  type Catalogue,
  type CatalogueDays,
  type CatalogueDone,
  type CataloguePayload,
  type CatalogueRead,
  type ControlNow,
  type ControlView,
  type LookedEntry,
  type Shown,
  type ShownDay,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { createContext } from "react";

import { LIVE_POLL_MS } from "../../hooks/use-poll.js";
import type { Outcome } from "../../lib/ipc.js";
import { outcomeOfDone } from "../../ui/controls/words.js";

/**
 * What the chats on a page show of the home, read by one reader that all of them share: each card says what it shows while
 * it is looked at, and the home is asked once for everything that is, at a beat. Nothing is asked while no card is looked at.
 */

/** One capability that a chat showed, as whoever looks has it: no entry where they have no such thing. */
interface ShownSeen {
  readonly entry: LookedEntry | undefined;
  readonly view: ControlView | undefined;
  readonly now: ControlNow | undefined;
  /** Its last 24 hours, where the answer told of another time and the home remembers it. */
  readonly day?: ShownDay;
}

/** What is remembered of a day grows by the minute at its end, and is asked for again so often. */
const DAY_BEAT_MS = 60_000;

/**
 * What was read so far, by `refKey`, and why the last read failed where it did: what was read before it stands. `dayError`
 * is why the days alone could not be read, where all else was.
 */
export interface HomeShownNow {
  readonly seen: ReadonlyMap<string, ShownSeen>;
  readonly error?: string;
  readonly dayError?: string;
}

export interface HomeShown {
  readonly subscribe: (listener: () => void) => () => void;
  readonly now: () => HomeShownNow;
  /**
   * Follows what a chat showed until what it returns is called: it is read at once, with all that others follow, and at each
   * beat; and of those whose day is to be drawn, the day too.
   */
  readonly watch: (shows: readonly Shown[]) => () => void;
  /** Sets one as a person does at a control, and says what is wrong where a thing that was told did not do it. */
  readonly set: (ref: CapabilityRef, value: CapabilityValue) => Promise<Outcome<unknown>>;
  /** Stops every beat: nothing follows any more. */
  readonly close: () => void;
}

export function createHomeShown(
  request: <T>(payload: CataloguePayload) => Promise<Outcome<T>>,
  { beatMs = LIVE_POLL_MS }: { readonly beatMs?: number } = {},
): HomeShown {
  const watched = new Set<readonly Shown[]>();
  const listeners = new Set<() => void>();
  let state: HomeShownNow = { seen: new Map() };
  let beat: ReturnType<typeof setInterval> | undefined;
  let soon: ReturnType<typeof setTimeout> | undefined;
  let reading = false;
  let again = false;
  /**
   * What each is and whether it may be set changes seldom, so it is looked at when a card comes to be followed, and a beat
   * reads only how things are. What was looked at stands until it is looked at again: a read that is out when a card comes
   * knows nothing newer of the others.
   */
  const looked = new Map<string, Pick<ShownSeen, "entry" | "view">>();
  let looksAgain = false;
  /** The days that were read, whose they were asked for, and when: a beat between two readings of them keeps these. */
  let days: ReadonlyMap<string, ShownDay> = new Map();
  let daysOf: ReadonlySet<string> = new Set();
  let daysAt: number | undefined;
  let dayError: string | undefined;
  /** How many changes the owner has answered: a read that began before one tells of how things were. */
  let written = 0;

  const publish = (next: HomeShownNow): void => {
    state = next;
    for (const listener of listeners) listener();
  };
  const answered = async <T>(payload: CataloguePayload): Promise<T> => {
    const said = await request<T>(payload);
    if (!said.ok) throw new Error(said.message);
    return said.value;
  };
  const read = async (): Promise<void> => {
    if (reading) {
      again = true;
      return;
    }
    const shown = [...watched].flat();
    const byKey = new Map(shown.map(({ ref }) => [refKey(ref), ref]));
    if (byKey.size === 0) return;
    const refs = [...byKey.values()];
    const ofDays = new Map(shown.flatMap(({ ref, day }) => (day === true ? [[refKey(ref), ref] as const] : [])));
    const asksDays =
      ofDays.size > 0 && (daysAt === undefined || Date.now() - daysAt >= DAY_BEAT_MS || [...ofDays.keys()].some((key) => !daysOf.has(key)));
    const unseen = looksAgain ? refs : refs.filter((ref) => !looked.has(refKey(ref)));
    const looksAll = looksAgain;
    looksAgain = false;
    const began = written;
    reading = true;
    try {
      const [entries, now, ofDay] = await Promise.all([
        lookedOfAll(unseen, async (part) => await answered<Catalogue>({ action: "look", refs: [...part] })),
        nowOfAll(refs, async (part) => await answered<CatalogueRead>({ action: "read", refs: [...part] })),
        // A day that could not be read takes nothing else with it: how things are is shown all the same, and why is said.
        asksDays
          ? daysOfAll([...ofDays.values()], async (part) => await answered<CatalogueDays>({ action: "day", refs: [...part] })).then(
              (read) => ({ read }),
              (error: unknown) => ({ why: errorMessage(error) }),
            )
          : undefined,
      ]);
      if (ofDay !== undefined) {
        // One that could not be read keeps the days from before, and is asked for again when the next is due.
        if ("read" in ofDay) days = ofDay.read;
        dayError = "why" in ofDay ? ofDay.why : undefined;
        daysOf = new Set(ofDays.keys());
        daysAt = Date.now();
      }
      for (const ref of unseen) {
        const at = viewAt(entries, ref);
        looked.set(refKey(ref), { entry: at?.entry, view: at?.view });
      }
      // What a press was answered meanwhile is newer than this: the read that it asked for follows.
      if (written !== began) return;
      const seen = new Map(state.seen);
      let changed = state.error !== undefined || state.dayError !== dayError;
      for (const key of byKey.keys()) {
        const day = days.get(key);
        const next: ShownSeen = {
          entry: undefined,
          view: undefined,
          ...looked.get(key),
          now: now.get(key),
          ...(day === undefined ? {} : { day }),
        };
        const before = seen.get(key);
        // One that is as it was keeps what the cards hold of it, and a beat at which nothing moved draws nothing again.
        if (before !== undefined && JSON.stringify(before) === JSON.stringify(next)) continue;
        seen.set(key, next);
        changed = true;
      }
      if (changed) publish({ seen, ...(dayError === undefined ? {} : { dayError }) });
    } catch (error) {
      // What was to be looked at anew still is.
      looksAgain ||= looksAll;
      const why = errorMessage(error);
      if (state.error !== why) publish({ ...state, error: why });
    } finally {
      reading = false;
      if (again) {
        again = false;
        void read();
      }
    }
  };
  /** Several that come to be followed in one drawing are read with one request. */
  const readSoon = (): void => {
    soon ??= setTimeout(() => {
      soon = undefined;
      void read();
    }, 0);
  };
  const stop = (): void => {
    clearInterval(beat);
    clearTimeout(soon);
    beat = undefined;
    soon = undefined;
  };
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    now: () => state,
    watch: (shows) => {
      watched.add(shows);
      // Looked at anew: what it is called, or who may set it, may have changed while nobody looked.
      looksAgain = true;
      readSoon();
      beat ??= setInterval(() => void read(), beatMs);
      return () => {
        watched.delete(shows);
        if (watched.size === 0) stop();
      };
    },
    set: async (ref, value) => {
      const done = await request<CatalogueDone>({ action: "do", ref, value });
      const key = refKey(ref);
      const before = state.seen.get(key);
      // How the owner says it is now stands at once; what else changed with it is read again.
      if (done.ok) {
        written += 1;
        if (before !== undefined) publish({ seen: new Map(state.seen).set(key, { ...before, now: done.value.now }) });
      }
      void read();
      return outcomeOfDone(done);
    },
    close: () => {
      watched.clear();
      stop();
    },
  };
}

/** The page's reader of what its chats show of the home; none above a transcript that is drawn without the app around it. */
export const HomeShownContext = createContext<HomeShown | undefined>(undefined);

/** Opens the home's page, where all of it is. */
export const OpenHomePageContext = createContext<(() => void) | undefined>(undefined);
