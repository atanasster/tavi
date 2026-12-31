import {
  isSameValue,
  partSensorId,
  type Home,
  type HomeSensorFact,
  type SetTrait,
  type ThingDescription,
  type ThingProvider,
  type ThingRefusal,
  type ThingState,
  type ThingTrait,
  type ThingValue,
} from "@tavi/contracts";
import { definedOnly, errorMessage, groupedBy } from "@tavi/contracts/util";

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
  /** The ways in: whether each can be reached now, why not where it said so, and how many things it brings. */
  ways(): readonly {
    readonly by: string;
    readonly isDown: boolean;
    readonly why?: string;
    readonly things: number;
    readonly away: number;
  }[];
  said<Trait extends ThingTrait>(id: string, part: string, trait: Trait): ThingSaid<Trait> | undefined;
  /** What the ways in bring that is in no home yet. */
  brought(home: Home | undefined): readonly ThingDescription[];
  described(id: string): ThingDescription | undefined;
  /** The others that go with it where it is let go of: what one bridge brings. */
  with(id: string): readonly string[];
  /** Tells them all at once, and says of each what became of it. `by`: whose change it is, who may undo it. */
  set(changes: readonly ThingChange[], by?: string): Promise<readonly ThingEnd[]>;
  /** What would put back what `by` changed last, of all that nobody changed since; undefined where there is nothing. A person may take longer to approve it than it is offered for. */
  undoing(by: string, isApproved?: boolean): readonly ThingChange[] | undefined;
  /** Forgets it: what was undone once is not undone again. */
  undone(by: string): void;
  onChange(listener: () => void): () => void;
  /** Hears of nothing any more. */
  close(): Promise<void>;
}

/** Who is told what the parts of the things sense, each by its name (`partSensorId`). */
export interface ThingSensors {
  readonly heard: (sensor: string, fact: HomeSensorFact, ageMs: number | undefined, sinceMs?: number) => void;
  readonly pressed: (sensor: string, isDoorbell: boolean) => void;
  /** They do not answer; they can be reached again; what brings them cannot be reached; they are no more. */
  readonly silent: (sensors: readonly string[]) => void;
  readonly back: (sensors: readonly string[]) => void;
  readonly down: (sensors: readonly string[]) => void;
  readonly gone: (sensors: readonly string[]) => void;
}

export interface HomeThingsOptions {
  readonly monotonicMs: () => number;
  readonly sensors?: ThingSensors;
  /** Hears of each figure that a meter says. */
  readonly onDrawn?: (id: string, part: string) => void;
  readonly warn: (message: string, fields: Readonly<Record<string, unknown>>) => void;
}

interface Attached {
  leave: () => Promise<void>;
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

export function createHomeThings({ monotonicMs, sensors, onDrawn, warn }: HomeThingsOptions): HomeThings {
  const attached = new Map<string, Attached>();
  const known = new Map<string, Known>();
  const waiting = new Map<string, Waiting>();
  const undoable = new Map<string, Undoable>();
  const listeners = new Set<() => void>();
  let telling: ReturnType<typeof setTimeout> | undefined;
  let isClosed = false;

  const tell = (): void => {
    if (telling !== undefined || listeners.size === 0) return;
    telling = setTimeout(() => {
      telling = undefined;
      for (const listener of listeners) listener();
    }, THINGS_TOLD_EVERY_MS);
    telling.unref();
  };

  const ofProvider = (id: string): readonly Known[] => [...known.values()].filter(({ description }) => description.id.startsWith(`${id}/`));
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

  const sensorsOf = ({ id, reads = [], battery }: ThingDescription): readonly string[] => [
    ...new Set([...reads.map(({ part }) => part), ...(battery === undefined ? [] : [battery])].map((part) => partSensorId(id, part))),
  ];
  /** Tells of a thing's sensors, where it has some. */
  const tellSensors = (how: "silent" | "back" | "down" | "gone", its: readonly Known[]): void => {
    const all = its.flatMap(({ description }) => sensorsOf(description));
    if (all.length > 0) sensors?.[how](all);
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
      if (isDown) tellSensors("down", ofProvider(provider.id));
      tell();
    };
    const isIn = (id: string, state: Known["state"]): void =>
      heard(id, () => {
        const its = known.get(id);
        if (its === undefined || its.state === state) return;
        its.state = state;
        tellSensors(state === "there" ? "back" : state === "away" ? "silent" : "gone", [its]);
      });
    return {
      thing: (description) =>
        heard(description.id, () => {
          const its = known.get(description.id);
          const now: Known = { description, state: description.there ? "there" : "away", said: its?.said ?? new Map() };
          known.set(description.id, now);
          if (its?.state !== now.state) tellSensors(description.there ? "back" : "silent", [now]);
        }),
      value: ({ id, part, trait }, value, ageMs = 0) =>
        heard(id, () => {
          const its = known.get(id);
          if (its === undefined) return;
          isIn(id, "there");
          its.said.set(keyOf(part, trait), { value, atMs: monotonicMs() - ageMs });
          if (trait === "power") onDrawn?.(id, part);
          const waits = waiting.get(placeOf({ id, part, trait: trait as SetTrait }));
          if (waits !== undefined && isSameValue(trait, waits.change.value as typeof value, value)) waits.end("done");
        }),
      senses: ({ id, part }, fact, ageMs, sinceMs) => {
        isIn(id, "there");
        heard(id, () => {
          if (known.has(id)) sensors?.heard(partSensorId(id, part), fact, ageMs, sinceMs);
        });
      },
      unsure: ({ id, part }) =>
        heard(id, () => {
          const its = known.get(id);
          if (its === undefined) return;
          // What was counted so far stays counted.
          if (its.said.delete(keyOf(part, "power"))) onDrawn?.(id, part);
          const sensor = partSensorId(id, part);
          if (sensorsOf(its.description).includes(sensor)) sensors?.silent([sensor]);
        }),
      pressed: ({ id, part, isDoorbell }) => heard(id, () => sensors?.pressed(partSensorId(id, part), isDoorbell === true)),
      away: (id) => isIn(id, "away"),
      gone: (id) => isIn(id, "gone"),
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
      if (isClosed) return async () => undefined;
      const controller = new AbortController();
      const one: Attached = { provider, controller, isDown: true, leave: async () => undefined };
      attached.set(provider.id, one);
      const ran = provider.start(hearsOf(one), controller.signal).catch((error: unknown) => {
        if (controller.signal.aborted) return;
        one.isDown = true;
        warn("a way for things to come in stopped", { by: provider.id, error: errorMessage(error) });
      });
      one.leave = async () => {
        controller.abort();
        // Another may have taken its place, and says the things of the same ids.
        if (attached.get(provider.id) === one) {
          attached.delete(provider.id);
          tellSensors("gone", ofProvider(provider.id));
          for (const id of [...known.keys()]) if (id.startsWith(`${provider.id}/`)) known.delete(id);
          for (const { change, refuse } of [...waiting.values()]) if (change.id.startsWith(`${provider.id}/`)) refuse("down");
        }
        tell();
        await ran;
      };
      return one.leave;
    },
    provider: (id) => attachedOf(id)?.provider,
    state,
    ways: () =>
      [...attached.values()].map(({ provider: { id }, isDown, why }) => {
        const its = [...known.keys()].filter((thing) => thing.startsWith(`${id}/`)).map(state);
        const away = its.filter((now) => now === "away").length;
        return { by: id, isDown, ...definedOnly({ why }), things: its.filter((now) => now !== "gone").length, away };
      }),
    said,
    described: (id) => known.get(id)?.description,
    with: (id) => {
      // The bridge may be a thing itself, with what it brings behind it.
      const bridge = known.get(id)?.description.behind ?? id;
      return [...known.values()].flatMap(({ description, state: now }) =>
        now !== "gone" && description.id !== id && (description.behind === bridge || description.id === bridge) ? [description.id] : [],
      );
    },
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
    close: async () => {
      isClosed = true;
      await Promise.all([...attached.values()].map(async ({ leave }) => await leave()));
    },
  };
}
