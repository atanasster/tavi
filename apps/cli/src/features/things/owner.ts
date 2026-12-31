import {
  isSameValue,
  type Home,
  type SetTrait,
  type ThingDescription,
  type ThingProvider,
  type ThingRefusal,
  type ThingState,
  type ThingTrait,
  type ThingValue,
} from "@tavi/contracts";
import { errorMessage, groupedBy } from "@tavi/contracts/util";

/**
 * What an owner knows of the things in its home and does with them, whoever made them: how each is by its own word, and
 * whether what it was told took. The ways they come in by (`ThingProvider`) translate and no more.
 */

/** A thing that has not said the new value by then did not answer. It is not told again. */
const THING_ANSWERS_MS = 2_000;
/** What each was before is kept so long for whoever changed it. */
export const THING_UNDO_MS = 30_000;
/** So many people and chats have something to undo at most. */
const UNDOABLE_MAX = 64;
/** Those who look at a home are told of what changed at most so often, however much its meters say. */
const THINGS_TOLD_EVERY_MS = 250;

/** One value to be set, in the standard's numbers. */
export interface ThingChange {
  readonly id: string;
  readonly part: string;
  readonly trait: SetTrait;
  readonly value: ThingValue;
}
/** `done` once it said so itself; `replaced` where it was told something else meanwhile. */
export type ThingEnd = ThingChange &
  ({ readonly how: "done" | "unanswered" | "replaced" } | { readonly how: "refused"; readonly why: ThingRefusal });

interface ThingSaid<Trait extends ThingTrait = ThingTrait> {
  readonly value: ThingValue<Trait>;
  /** Of `monotonicMs`. */
  readonly atMs: number;
}

export interface HomeThings {
  /** Hears of the things that `provider` brings, until what is returned is called. */
  attach(provider: ThingProvider): () => Promise<void>;
  provider(id: string): ThingProvider | undefined;
  state(id: string): ThingState;
  /** The ways in that cannot be reached now, each with why where it said so. */
  down(): readonly { readonly by: string; readonly why?: string }[];
  said<Trait extends ThingTrait>(id: string, part: string, trait: Trait): ThingSaid<Trait> | undefined;
  /** What the ways in bring that is in no home yet. */
  brought(home: Home | undefined): readonly ThingDescription[];
  described(id: string): ThingDescription | undefined;
  /** Tells them all at once, and says of each what became of it. `by`: whose change it is, who may undo it. */
  set(changes: readonly ThingChange[], by?: string): Promise<readonly ThingEnd[]>;
  /** What would put back what `by` changed last, of all that nobody changed since; undefined where there is nothing. A person may take longer to approve it than it is offered for. */
  undoing(by: string, isApproved?: boolean): readonly ThingChange[] | undefined;
  /** Forgets it: what was undone once is not undone again. */
  undone(by: string): void;
  onChange(listener: () => void): () => void;
}

export interface HomeThingsOptions {
  readonly monotonicMs: () => number;
  readonly warn: (message: string, fields: Readonly<Record<string, unknown>>) => void;
}

interface Attached {
  readonly provider: ThingProvider;
  readonly controller: AbortController;
  isDown: boolean;
  why?: string;
}
interface Known {
  description: ThingDescription;
  state: "there" | "away" | "gone";
  readonly said: Map<string, ThingSaid>;
}
interface Waiting {
  readonly change: ThingChange;
  readonly end: (how: "done" | "replaced") => void;
  readonly refuse: (why: ThingRefusal) => void;
}
interface Undoable {
  readonly atMs: number;
  readonly changes: readonly { readonly set: ThingChange; readonly was: ThingChange }[];
}

/** A lamp in white says a colour with nothing in it. */
export const isColored = (color: ThingValue<"color"> | undefined): boolean => color !== undefined && color.saturation > 0;

/** One trait of one part. */
const keyOf = (part: string, trait: ThingTrait): string => `${trait} ${part}`;
const placeOf = ({ id, part, trait }: Pick<ThingChange, "id" | "part" | "trait">): string => `${id} ${keyOf(part, trait)}`;

export function createHomeThings({ monotonicMs, warn }: HomeThingsOptions): HomeThings {
  const attached = new Map<string, Attached>();
  const known = new Map<string, Known>();
  const waiting = new Map<string, Waiting>();
  const undoable = new Map<string, Undoable>();
  const listeners = new Set<() => void>();
  let telling: ReturnType<typeof setTimeout> | undefined;

  const tell = (): void => {
    if (telling !== undefined || listeners.size === 0) return;
    telling = setTimeout(() => {
      telling = undefined;
      for (const listener of listeners) listener();
    }, THINGS_TOLD_EVERY_MS);
    telling.unref();
  };

  const attachedOf = (id: string): Attached | undefined => attached.get(id.slice(0, id.lastIndexOf("/")));

  const said: HomeThings["said"] = <Trait extends ThingTrait>(id: string, part: string, trait: Trait) =>
    known.get(id)?.said.get(keyOf(part, trait)) as ThingSaid<Trait> | undefined;
  const isNow = ({ id, part, trait, value }: ThingChange): boolean => {
    const now = said(id, part, trait);
    if (now === undefined || !isSameValue(trait, now.value, value)) return false;
    // A lamp in a colour still says the white that it had.
    return trait !== "colorTemp" || !isColored(said(id, part, "color")?.value);
  };
  /** What a lamp shows: a colour, or a white. */
  const shownBy = (id: string, part: string): Pick<ThingChange, "trait" | "value"> | undefined => {
    const [color, white] = [said(id, part, "color"), said(id, part, "colorTemp")];
    if (color !== undefined && (white === undefined || isColored(color.value))) return { trait: "color", value: color.value };
    return white === undefined ? undefined : { trait: "colorTemp", value: white.value };
  };

  const state: HomeThings["state"] = (id) => {
    if (attachedOf(id)?.isDown !== false) return "down";
    return known.get(id)?.state ?? "unknown";
  };

  const hearsOf = (one: Attached): Parameters<ThingProvider["start"]>[0] => {
    const { provider, controller } = one;
    /** Only of its own things, and only while it is heard. */
    const heard = (id: string, take: () => void): void => {
      if (controller.signal.aborted || !id.startsWith(`${provider.id}/`)) return;
      take();
      tell();
    };
    const all = (isDown: boolean, why?: string): void => {
      if (controller.signal.aborted) return;
      one.isDown = isDown;
      if (why === undefined) delete one.why;
      else one.why = why;
      tell();
    };
    return {
      thing: (description) =>
        heard(description.id, () => {
          const its = known.get(description.id);
          known.set(description.id, { description, state: description.there ? "there" : "away", said: its?.said ?? new Map() });
        }),
      value: ({ id, part, trait }, value, ageMs = 0) =>
        heard(id, () => {
          const its = known.get(id);
          if (its === undefined) return;
          its.state = "there";
          its.said.set(keyOf(part, trait), { value, atMs: monotonicMs() - ageMs });
          const waits = waiting.get(placeOf({ id, part, trait: trait as SetTrait }));
          if (waits !== undefined && isSameValue(trait, waits.change.value as typeof value, value)) waits.end("done");
        }),
      away: (id) =>
        heard(id, () => {
          const its = known.get(id);
          if (its !== undefined) its.state = "away";
        }),
      gone: (id) =>
        heard(id, () => {
          const its = known.get(id);
          if (its !== undefined) its.state = "gone";
        }),
      down: (why) => all(true, why),
      back: () => all(false),
    };
  };

  /** Sends one value to all of one way in that are to have it. */
  const send = async (
    id: string,
    trait: SetTrait,
    value: ThingValue,
    to: readonly ThingChange[],
  ): Promise<ReadonlyMap<string, ThingRefusal>> => {
    const one = attached.get(id);
    const all = (why: ThingRefusal): ReadonlyMap<string, ThingRefusal> => new Map(to.map((change) => [placeOf(change), why]));
    if (one === undefined || one.isDown) return all("down");
    try {
      const sent = await one.provider.set(
        to.map(({ id: thing, part }) => ({ id: thing, part })),
        trait,
        value as ThingValue<SetTrait>,
      );
      return new Map(
        sent.flatMap(({ id: thing, part, refused }) => (refused === undefined ? [] : [[placeOf({ id: thing, part, trait }), refused]])),
      );
    } catch (error) {
      warn("a thing could not be told", { by: id, error: errorMessage(error) });
      return all("failed");
    }
  };

  const set: HomeThings["set"] = async (changes, by) => {
    const befores = changes.flatMap((change) => {
      const { id, part, trait } = change;
      const on = said(id, part, "onOff");
      // A lamp that was dark is lit by its new colour: to put it back is to turn it off.
      if (trait !== "onOff" && on?.value === false) return [{ set: change, was: { ...change, trait: "onOff" as const, value: false } }];
      if (trait === "color" || trait === "colorTemp") {
        const shown = shownBy(id, part);
        return shown === undefined ? [] : [{ set: change, was: { ...change, ...shown } }];
      }
      const before = said(id, part, trait);
      return before === undefined ? [] : [{ set: change, was: { ...change, value: before.value } }];
    });
    const wereSo = new Set(changes.filter(isNow).map(placeOf));
    const ends = changes.map(
      (change) =>
        new Promise<ThingEnd>((resolve) => {
          const place = placeOf(change);
          waiting.get(place)?.end("replaced");
          const finish = (end: ThingEnd): void => {
            clearTimeout(timer);
            if (waiting.get(place)?.change === change) waiting.delete(place);
            resolve(end);
          };
          const timer = setTimeout(() => finish({ ...change, how: "unanswered" }), THING_ANSWERS_MS);
          waiting.set(place, {
            change,
            end: (how) => finish({ ...change, how }),
            refuse: (why) => finish({ ...change, how: "refused", why }),
          });
        }),
    );
    const groups = groupedBy(changes, ({ id, trait, value }) => JSON.stringify([id.slice(0, id.lastIndexOf("/")), trait, value]));
    const tells = async (group: readonly ThingChange[]): Promise<void> => {
      const [first] = group;
      if (first === undefined) return;
      const refused = await send(first.id.slice(0, first.id.lastIndexOf("/")), first.trait, first.value, group);
      for (const change of group) {
        const place = placeOf(change);
        const waits = waiting.get(place);
        if (waits?.change !== change) continue;
        const why = refused.get(place);
        if (why !== undefined) waits.refuse(why);
        // It says nothing of what does not change; one that is away says nothing at all.
        else if (wereSo.has(place) && isNow(change) && state(change.id) === "there") waits.end("done");
      }
    };
    // Nobody waits for a way in that never says that it sent it: each change ends by itself.
    for (const group of groups.values()) void tells(group);
    const became = await Promise.all(ends);
    if (by !== undefined) {
      const told = new Set(became.filter(({ how }) => how !== "refused").map(placeOf));
      const kept = befores.filter(({ set: one }) => told.has(placeOf(one)) && !wereSo.has(placeOf(one)));
      if (kept.length > 0) {
        undoable.delete(by);
        undoable.set(by, { atMs: monotonicMs(), changes: kept });
        for (const oldest of undoable.keys()) {
          if (undoable.size <= UNDOABLE_MAX) break;
          undoable.delete(oldest);
        }
      }
    }
    return became;
  };

  return {
    attach: (provider) => {
      const controller = new AbortController();
      const one: Attached = { provider, controller, isDown: true };
      attached.set(provider.id, one);
      const ran = provider.start(hearsOf(one), controller.signal).catch((error: unknown) => {
        if (controller.signal.aborted) return;
        one.isDown = true;
        warn("a way for things to come in stopped", { by: provider.id, error: errorMessage(error) });
      });
      return async () => {
        controller.abort();
        // Another may have taken its place, and says the things of the same ids.
        if (attached.get(provider.id) === one) {
          attached.delete(provider.id);
          for (const id of [...known.keys()]) if (id.startsWith(`${provider.id}/`)) known.delete(id);
          for (const { change, refuse } of [...waiting.values()]) if (change.id.startsWith(`${provider.id}/`)) refuse("down");
        }
        tell();
        await ran;
      };
    },
    provider: (id) => attachedOf(id)?.provider,
    state,
    down: () =>
      [...attached.values()].flatMap(({ provider: { id }, isDown, why }) =>
        isDown ? [{ by: id, ...(why === undefined ? {} : { why }) }] : [],
      ),
    said,
    described: (id) => known.get(id)?.description,
    brought: (home) => {
      const there = new Set((home?.things ?? []).map(({ id }) => id));
      return [...known.values()].flatMap(({ description, state: now }) =>
        now === "gone" || there.has(description.id) ? [] : [description],
      );
    },
    set,
    undoing: (by, isApproved = false) => {
      const last = undoable.get(by);
      if (last === undefined || (!isApproved && monotonicMs() - last.atMs > THING_UNDO_MS)) return undefined;
      const left = last.changes.filter(({ set: one }) => isNow(one)).map(({ was }) => was);
      return left.length === 0 ? undefined : left;
    },
    undone: (by) => void undoable.delete(by),
    onChange: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
