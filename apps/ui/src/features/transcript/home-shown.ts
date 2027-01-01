import {
  lookedOfAll,
  nowOfAll,
  refKey,
  viewAt,
  type CapabilityRef,
  type CapabilityValue,
  type Catalogue,
  type CatalogueDone,
  type CataloguePayload,
  type CatalogueRead,
  type ControlNow,
  type ControlView,
  type LookedEntry,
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
}

/** What was read so far, by `refKey`, and why the last read failed where it did: what was read before it stands. */
export interface HomeShownNow {
  readonly seen: ReadonlyMap<string, ShownSeen>;
  readonly error?: string;
}

export interface HomeShown {
  readonly subscribe: (listener: () => void) => () => void;
  readonly now: () => HomeShownNow;
  /** Follows `refs` until what it returns is called: they are read at once, with all that others follow, and at each beat. */
  readonly watch: (refs: readonly CapabilityRef[]) => () => void;
  /** Sets one as a person does at a control, and says what is wrong where a thing that was told did not do it. */
  readonly set: (ref: CapabilityRef, value: CapabilityValue) => Promise<Outcome<unknown>>;
  /** Stops every beat: nothing follows any more. */
  readonly close: () => void;
}

export function createHomeShown(
  request: <T>(payload: CataloguePayload) => Promise<Outcome<T>>,
  { beatMs = LIVE_POLL_MS }: { readonly beatMs?: number } = {},
): HomeShown {
  const watched = new Set<readonly CapabilityRef[]>();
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
    const byKey = new Map([...watched].flat().map((ref) => [refKey(ref), ref]));
    if (byKey.size === 0) return;
    const refs = [...byKey.values()];
    const unseen = looksAgain ? refs : refs.filter((ref) => !looked.has(refKey(ref)));
    const looksAll = looksAgain;
    looksAgain = false;
    const began = written;
    reading = true;
    try {
      const [entries, now] = await Promise.all([
        lookedOfAll(unseen, async (part) => await answered<Catalogue>({ action: "look", refs: [...part] })),
        nowOfAll(refs, async (part) => await answered<CatalogueRead>({ action: "read", refs: [...part] })),
      ]);
      for (const ref of unseen) {
        const at = viewAt(entries, ref);
        looked.set(refKey(ref), { entry: at?.entry, view: at?.view });
      }
      // What a press was answered meanwhile is newer than this: the read that it asked for follows.
      if (written !== began) return;
      const seen = new Map(state.seen);
      let changed = state.error !== undefined;
      for (const key of byKey.keys()) {
        const next: ShownSeen = { entry: undefined, view: undefined, ...looked.get(key), now: now.get(key) };
        const before = seen.get(key);
        // One that is as it was keeps what the cards hold of it, and a beat at which nothing moved draws nothing again.
        if (before !== undefined && JSON.stringify(before) === JSON.stringify(next)) continue;
        seen.set(key, next);
        changed = true;
      }
      if (changed) publish({ seen });
    } catch (error) {
      // What was to be looked at anew still is.
      looksAgain ||= looksAll;
      const why = errorMessage(error);
      if (state.error !== why) publish({ seen: state.seen, error: why });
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
    watch: (refs) => {
      watched.add(refs);
      // Looked at anew: what it is called, or who may set it, may have changed while nobody looked.
      looksAgain = true;
      readSoon();
      beat ??= setInterval(() => void read(), beatMs);
      return () => {
        watched.delete(refs);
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
