import { refOf, showing, withDays, type Capability, type CatalogueEntry, type Shown, type TOOL_SHOWS_KEY } from "@tavi/contracts";
import { groupedBy } from "@tavi/contracts/util";

import type { ThingsMeant } from "./meant.js";
import { isTold } from "./said.js";

/**
 * What a page shows beside an answer about the home's things: the capabilities that the answer told of, by the catalogue of
 * whoever asked. What that person's catalogue does not have is not shown, whatever the tool told a model.
 */

type Marked = { readonly [TOOL_SHOWS_KEY]?: readonly Shown[] };
/** A thing that an answer was about, and what of it where the answer was about one capability: of no part, every part that has it. */
export interface ShownOf {
  readonly id: string;
  readonly capability?: string | undefined;
  readonly part?: string | undefined;
}

const refsOf = (entry: CatalogueEntry, which: (one: Capability) => boolean): readonly Shown[] =>
  entry.capabilities.filter(which).map((one) => ({ ref: refOf(entry, one) }));

/**
 * The capabilities that stand for each of `of` beside an answer, in the order it told of them. One thing alone is shown
 * by all that was told of it. Of several, those that are all of one group are that group first, and then each by the one
 * capability that it was asked about, or that it is switched by. `onlyNamed`: nothing else stands for a thing that does
 * not have what was asked about, as its switch does not for what it draws.
 */
export function shownThings(
  entries: readonly CatalogueEntry[],
  of: readonly ShownOf[],
  {
    tellsPower,
    isDay = false,
    onlyNamed = false,
  }: { readonly tellsPower: boolean; readonly isDay?: boolean; readonly onlyNamed?: boolean },
): Marked {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const asked = groupedBy(of, ({ id }) => id);
  const theirs = [...asked.keys()].flatMap((id) => byId.get(id) ?? []);
  const told = ({ name, sort }: Capability): boolean => sort === "set" || (sort === "read" && isTold(name, tellsPower));
  /** What one is asked about, where the answer named it and the entry has it. */
  const named = (entry: CatalogueEntry, its: readonly ShownOf[]): readonly Shown[] =>
    refsOf(entry, (one) =>
      its.some(({ capability, part }) => capability === one.name && (part === undefined || part === (one.part ?? ""))),
    );
  /** Else what it is switched by, or the first that is told of it: a lamp that cannot be dimmed is shown as it is. */
  const main = (entry: CatalogueEntry): readonly Shown[] => {
    const first = entry.capabilities.find((one) => one.sort === "set") ?? entry.capabilities.find(told);
    return first === undefined ? [] : refsOf(entry, ({ name, sort }) => name === first.name && sort === first.sort);
  };
  const shownBy = (entry: CatalogueEntry): readonly Shown[] => {
    const its = named(entry, asked.get(entry.id) ?? []);
    return its.length > 0 || onlyNamed ? its : main(entry);
  };
  const marked = (shown: readonly Shown[]): Marked => showing(isDay ? withDays(entries, shown) : shown);
  const [alone] = theirs;
  if (alone !== undefined && theirs.length === 1) {
    const its = named(alone, asked.get(alone.id) ?? []);
    return marked(its.length > 0 || onlyNamed ? its : refsOf(alone, told));
  }
  const names = [...new Set(of.flatMap(({ capability }) => capability ?? []))];
  // Those of a kind in a room are one to say, and so are those of one name: the group that is just these is shown first.
  const together = groupedBy(theirs, ({ room, types }) => JSON.stringify([room ?? null, types[0] ?? null]));
  return marked(
    [...together.values()].flatMap((its) => {
      const ids = new Set(its.map(({ id }) => id));
      const group = entries.find(
        ({ is, members = [] }) => is === "group" && members.length === ids.size && members.every((member) => ids.has(member)),
      );
      // A group is shown by what was asked of all of it, or, where nothing was, by its switch: never by another of its own choosing.
      const first =
        group === undefined
          ? []
          : names.length === 0
            ? main(group)
            : refsOf(group, ({ name, sort }) => sort === "set" && names.includes(name));
      return [...first, ...its.flatMap(shownBy)];
    }),
  );
}

/** All that a change asked about, as it is now: one that was left as it is, that cannot do it or did not answer is no failure. */
export const askedOfChange = (meant: Pick<ThingsMeant, "changes" | "leftOut" | "unable" | "unknown">): readonly ShownOf[] => [
  ...meant.changes.map(({ id, trait, part }) => ({ id, capability: trait, part })),
  ...[...meant.leftOut, ...meant.unable, ...meant.unknown].map(({ id }) => ({ id })),
];
