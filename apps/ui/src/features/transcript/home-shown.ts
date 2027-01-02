import {
  daysOfAll,
  isAsSet,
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
import { definedOnly, errorMessage } from "@tavi/contracts/util";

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

const NONE_OUT: ReadonlySet<string> = new Set();

/** What is remembered of a day grows by the minute at its end, and is asked for again so often. */
const DAY_BEAT_MS = 60_000;
/** What a thing is called, and whether it may be set, is asked anew this often while its card is open. */
const LOOK_BEAT_MS = 60_000;

const minuteOf = (ms: number): number => Math.floor(ms / 60_000);

/** What a press here did, in the owner's line, and the value that it left: the line stands while that is how it is. */
interface Did {
  readonly words: string;
  readonly value: CapabilityValue;
}

/**
 * What was read so far, by `refKey`, and why the last read failed where it did: what was read before it stands. `dayError`
 * is why the days alone could not be read, where all else was. `dayOut`: the days, by `refKey`, that were asked for the
 * first time and are not answered yet; how things are is shown meanwhile. `at`: when the home last answered how things are, by this
 * page's clock. `did`: what a press here did, by `refKey`, for as long as that is how it is. `zone`: the time zone that the
 * home writes its times in, as it said when it was looked at, so that a card's own times are in the zone of the owner's.
 */
interface HomeShownNow {
  readonly seen: ReadonlyMap<string, ShownSeen>;
  readonly at?: number;
  readonly zone?: string;
  readonly did: ReadonlyMap<string, string>;
  readonly error?: string;
  readonly dayError?: string;
  readonly dayOut?: ReadonlySet<string>;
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
  /** Reads anew now, as somebody asks who was told that the home could not be read. */
  readonly again: () => void;
  /** Stops every beat: nothing follows any more. */
  readonly close: () => void;
}

export function createHomeShown(
  request: <T>(payload: CataloguePayload) => Promise<Outcome<T>>,
  { beatMs = LIVE_POLL_MS }: { readonly beatMs?: number } = {},
): HomeShown {
  const watched = new Set<readonly Shown[]>();
  const listeners = new Set<() => void>();
  let state: HomeShownNow = { seen: new Map(), did: new Map() };
  /** What each press here did, until something else is so. */
  const did = new Map<string, Did>();
  const didWords = (): ReadonlyMap<string, string> => new Map([...did].map(([key, { words }]) => [key, words]));
  let beat: ReturnType<typeof setInterval> | undefined;
  let soon: ReturnType<typeof setTimeout> | undefined;
  let reading = false;
  let again = false;
  /**
   * What each is and whether it may be set changes seldom, so it is looked at when a card comes to be followed and once a
   * minute after that, for a name that was given meanwhile; a beat reads only how things are. What was looked at stands
   * until it is looked at again: a read that is out when a card comes knows nothing newer of the others.
   */
  const looked = new Map<string, Pick<ShownSeen, "entry" | "view">>();
  let looksAgain = false;
  let lookedAt: number | undefined;
  /** The days that were read, whose they were asked for, and when: a beat between two readings of them keeps these. */
  let days: ReadonlyMap<string, ShownDay> = new Map();
  let daysOf: ReadonlySet<string> = new Set();
  let daysAt: number | undefined;
  let dayError: string | undefined;
  /** How many changes the owner has answered: a read that began before one tells of how things were. */
  let written = 0;
  let zone: string | undefined;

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
    const looksAll = looksAgain || lookedAt === undefined || Date.now() - lookedAt >= LOOK_BEAT_MS;
    const unseen = looksAll ? refs : refs.filter((ref) => !looked.has(refKey(ref)));
    looksAgain = false;
    const began = written;
    reading = true;
    try {
      const look = lookedOfAll(unseen, async (part) => {
        const said = await answered<Catalogue>({ action: "look", refs: [...part] });
        zone = said.written?.zone ?? zone;
        return said;
      }).catch((error: unknown) => {
        // How things are is worth having under the names from before, where each of them was looked at once.
        if (refs.some((ref) => !looked.has(refKey(ref)))) throw error;
        return undefined;
      });
      const nowAt = nowOfAll(refs, async (part) => await answered<CatalogueRead>({ action: "read", refs: [...part] }));
      // A day that could not be read takes nothing else with it: how things are is shown all the same, and why is said.
      const ofDay = asksDays
        ? daysOfAll([...ofDays.values()], async (part) => await answered<CatalogueDays>({ action: "day", refs: [...part] })).then(
            (read) => ({ read }),
            (error: unknown) => ({ why: errorMessage(error) }),
          )
        : undefined;
      const [entries, now] = await Promise.all([look, nowAt]);
      if (looksAll) lookedAt = Date.now();
      if (entries !== undefined)
        for (const ref of unseen) {
          const at = viewAt(entries, ref);
          looked.set(refKey(ref), { entry: at?.entry, view: at?.view });
        }
      /** Puts what was read in the cards' hands, where something of it changed. */
      const drawn = (out: ReadonlySet<string>): void => {
        const seen = new Map(state.seen);
        const at = Date.now();
        // The time that a card says it was read at is written to the minute.
        let changed =
          state.error !== undefined ||
          state.dayError !== dayError ||
          (state.dayOut?.size ?? 0) !== out.size ||
          [...out].some((key) => state.dayOut?.has(key) !== true) ||
          state.zone !== zone ||
          state.at === undefined ||
          minuteOf(state.at) !== minuteOf(at);
        for (const [key, press] of did) {
          // Not read this time, its card being looked at no more: nothing is known of it either way.
          if (!now.has(key)) continue;
          // Changed from elsewhere since, or in use no more: what the press here did is how it is no more.
          if (now.get(key)?.idle !== true && isAsSet(looked.get(key)?.view, press.value, now.get(key)?.value)) continue;
          did.delete(key);
          changed = true;
        }
        for (const key of byKey.keys()) {
          const before = seen.get(key);
          // A card that comes back into view has its day read anew, and keeps the one that it held meanwhile: a chart that
          // went and came would move all that stands under it.
          const day = days.get(key) ?? (out.has(key) ? before?.day : undefined);
          const next: ShownSeen = {
            entry: undefined,
            view: undefined,
            ...looked.get(key),
            now: now.get(key),
            ...(day === undefined ? {} : { day }),
          };
          // One that is as it was keeps what the cards hold of it, and a beat at which nothing moved draws nothing again.
          if (before !== undefined && JSON.stringify(before) === JSON.stringify(next)) continue;
          seen.set(key, next);
          changed = true;
        }
        if (changed) publish({ seen, at, did: didWords(), ...definedOnly({ zone, dayError }), ...(out.size === 0 ? {} : { dayOut: out }) });
      };
      // How things are is not held back for what is remembered of them, which takes the home longer to read: one chart
      // would keep every card of the chat waiting. What a press was answered meanwhile is newer than this read, and the
      // read that it asked for follows.
      // Said of each day that was not asked for at the last reading, and of no other: one that the home does not
      // remember has none at every beat, and is not said to be read whenever another card's is.
      const out = new Set([...ofDays.keys()].filter((key) => !daysOf.has(key)));
      if (ofDay !== undefined && written === began) drawn(out);
      if (ofDay !== undefined) {
        const told = await ofDay;
        // One that could not be read keeps the days from before, and is asked for again when the next is due.
        if ("read" in told) days = told.read;
        dayError = "why" in told ? told.why : undefined;
        daysOf = new Set(ofDays.keys());
        daysAt = Date.now();
      }
      // After a press the read that it asked for follows, and draws the days that came here.
      if (written === began) drawn(NONE_OUT);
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
        // What was not done, and what waits for its device, has words of its own and no line of what was done.
        if (done.value.did === undefined) did.delete(key);
        else did.set(key, { words: done.value.did, value });
        if (before !== undefined)
          publish({ ...state, seen: new Map(state.seen).set(key, { ...before, now: done.value.now }), at: Date.now(), did: didWords() });
      }
      void read();
      return outcomeOfDone(done);
    },
    again: () => void read(),
    close: () => {
      watched.clear();
      stop();
    },
  };
}
