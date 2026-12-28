import { DEVICE_PAGES_MAX, type DeviceThingKind } from "@tavi/contracts";

/**
 * The pages a person asked a device for, as a list: what is asked for joins one, makes one, or finds the one it is on, and what
 * is removed can be put back. No I/O and no clock. Each function answers another list and leaves its own as it was.
 *
 * How the things of a page share its room is one number for each, how often its room was halved (`deep`): in reading order
 * these say it all, whatever glass the page is on (tavi-display's `core/grid`).
 */

/** What a page can show: `key` says which one of its kind, so that asking again finds it. */
export interface PageSubject {
  readonly kind: DeviceThingKind;
  readonly key: string;
  readonly title: string;
}
export interface PageThing extends PageSubject {
  readonly id: number;
  readonly deep: number;
}
export interface ListedPage {
  readonly id: number;
  readonly name?: string | undefined;
  readonly on: readonly PageThing[];
}
export interface PageList {
  readonly pages: readonly ListedPage[];
  /** The page that is up again when nobody was there for a while; without one, the device's clock. */
  readonly rest?: number | undefined;
  /** The number that was given last: none is used twice while anything could still mean the one before. */
  readonly last: number;
}

export const NO_PAGES: PageList = { pages: [], last: 0 };

/** What was removed last: a whole page and where it stood, or one thing and the page it was on. */
export type Removed =
  | { readonly page: ListedPage; readonly at: number; readonly rested: boolean }
  | { readonly thing: PageThing; readonly page: ListedPage; readonly at: number };

/* ---------- how a page is halved ---------- */

type Half = PageThing | { readonly a: Half; readonly b: Half };
const isThing = (half: Half): half is PageThing => "id" in half;

/** The halves of a page, from how deep each of its things is. */
function halvesOf(on: readonly PageThing[]): Half | undefined {
  let at = 0;
  const half = (deep: number): Half | undefined => {
    const next = on[at];
    if (next === undefined || next.deep < deep) return undefined;
    if (next.deep === deep) {
      at += 1;
      return next;
    }
    const [a, b] = [half(deep + 1), half(deep + 1)];
    return a === undefined || b === undefined ? undefined : { a, b };
  };
  return half(0);
}
const inOrder = (half: Half, deep = 0): readonly PageThing[] =>
  isThing(half) ? [{ ...half, deep }] : [...inOrder(half.a, deep + 1), ...inOrder(half.b, deep + 1)];
/** The one it shared its room with has all of it again. */
const without = (half: Half, id: number): Half | undefined => {
  if (isThing(half)) return half.id === id ? undefined : half;
  const [a, b] = [without(half.a, id), without(half.b, id)];
  return a === undefined || b === undefined ? (a ?? b) : { a, b };
};

/** With one more: it has half of the largest room, and of several as large that of the newest, so that what was there first stays large. */
function withOne(on: readonly PageThing[], thing: PageThing): readonly PageThing[] {
  const [most] = [...on].sort((a, b) => a.deep - b.deep || b.id - a.id);
  if (most === undefined) return [{ ...thing, deep: 0 }];
  const deep = most.deep + 1;
  return on.flatMap((one) =>
    one === most
      ? [
          { ...most, deep },
          { ...thing, deep },
        ]
      : [one],
  );
}
function withoutOne(on: readonly PageThing[], id: number): readonly PageThing[] {
  const all = halvesOf(on);
  const left = all === undefined ? undefined : without(all, id);
  return left === undefined ? [] : inOrder(left);
}

/* ---------- the list ---------- */

const same = (one: PageSubject, other: PageSubject): boolean => one.kind === other.kind && one.key === other.key;
export const thingsOf = (list: PageList): readonly PageThing[] => list.pages.flatMap(({ on }) => on);
export const pageOf = (list: PageList, thing: number): ListedPage | undefined =>
  list.pages.find(({ on }) => on.some(({ id }) => id === thing));

/** A screen gives numbers from here on to the pages that are made there, until it is told of them. */
const SCREENS_OWN = 0xf000;
/** A number that nothing has, nor what can still be put back. */
function nextId(list: PageList, removed: readonly Removed[]): number {
  const taken = new Set([
    ...list.pages.flatMap(({ id, on }) => [id, ...on.map((thing) => thing.id)]),
    ...removed.flatMap(({ page }) => [page.id, ...page.on.map(({ id }) => id)]),
  ]);
  let next = list.last;
  do next = next + 1 >= SCREENS_OWN ? 1 : next + 1;
  while (taken.has(next));
  return next;
}

const put = (list: PageList, page: ListedPage): PageList => ({
  ...list,
  pages: list.pages.some(({ id }) => id === page.id) ? list.pages.map((one) => (one.id === page.id ? page : one)) : [...list.pages, page],
});
const drop = (list: PageList, page: number): PageList => ({
  pages: list.pages.filter(({ id }) => id !== page),
  rest: list.rest === page ? undefined : list.rest,
  last: list.last,
});

export interface AskedWhere {
  /** How many things one page has room for. */
  readonly holds: number;
  /** The page that is looked at, and none for one of the device's own. */
  readonly up: number | undefined;
  /** When a page was last looked at, by its number; higher is later, and undefined for one that nobody saw since the server began. */
  readonly used: (page: number) => number | undefined;
  /** What is asked for goes on a page of its own: somebody asked for a new one. */
  readonly fresh?: boolean | undefined;
  /** What can still be put back. */
  readonly removed?: readonly Removed[] | undefined;
}
/** What came of asking: where it is now, and what a person is to be told of that. */
export type Asked =
  | {
      readonly list: PageList;
      readonly page: ListedPage;
      /** It was there already; it joined a page; it has one of its own, and that since the page that was up is `full`. */
      readonly how: "there" | "joined" | "new" | "full";
      /** The page that made room for it. */
      readonly instead?: ListedPage;
    }
  | { readonly how: "no-room" };

/** Somebody asked for `subject`: it is on a page now, and that is the one to show. */
export function askedFor(list: PageList, subject: PageSubject, where: AskedWhere): Asked {
  const { holds, up, used, fresh, removed = [] } = where;
  const has = (page: ListedPage): boolean => page.on.some((one) => same(one, subject));
  const there = (page: ListedPage): Asked => {
    // Its name may be another by now: a language was changed, a company has a new one.
    const on = page.on.map((one) => (same(one, subject) ? { ...one, title: subject.title } : one));
    return { list: put(list, { ...page, on }), page: { ...page, on }, how: "there" };
  };
  const id = nextId(list, removed);
  const thing: PageThing = { ...subject, id, deep: 0 };
  // Its number is none that any page had until now, nor that of the one that makes room, which can be put back.
  const onNew = (from: PageList, how: "new" | "full"): Extract<Asked, { list: PageList }> => {
    const page = { id: nextId({ ...list, last: id }, removed), on: [thing] };
    return { list: { ...put(from, page), last: page.id }, page, how };
  };
  const joins = (page: ListedPage): Asked => {
    const joined = { ...page, on: withOne(page.on, thing) };
    return { list: { ...put(list, joined), last: id }, page: joined, how: "joined" };
  };
  const room = list.pages.length < DEVICE_PAGES_MAX;
  const already = list.pages.find(has);
  if (holds === 1) {
    if (already !== undefined) return there(already);
    if (room) return onNew(list, "new");
    // One that nobody looked at since the server began was looked at before any that somebody did.
    const [oldest] = [...list.pages].sort((a, b) => (used(a.id) ?? 0) - (used(b.id) ?? 0));
    if (oldest === undefined) return { how: "no-room" };
    return { ...onNew(drop(list, oldest.id), "new"), instead: oldest };
  }
  // These pages were arranged by hand: nothing on them makes room by itself.
  if (fresh === true) return room ? onNew(list, "new") : { how: "no-room" };
  const here = list.pages.find((page) => page.id === up);
  if (here !== undefined && has(here)) return there(here);
  if (here !== undefined && here.on.length < holds) return joins(here);
  if (already !== undefined) return there(already);
  if (here === undefined) {
    const [last] = list.pages.filter(({ on }) => on.length < holds).sort((a, b) => (used(b.id) ?? 0) - (used(a.id) ?? 0));
    if (last !== undefined) return joins(last);
  }
  return room ? onNew(list, here === undefined ? "new" : "full") : { how: "no-room" };
}

export interface Rearranged {
  readonly list: PageList;
  readonly removed?: Removed | undefined;
}

export function removePage(list: PageList, id: number): Rearranged | undefined {
  const at = list.pages.findIndex((page) => page.id === id);
  const page = list.pages[at];
  return page === undefined ? undefined : { list: drop(list, id), removed: { page, at, rested: list.rest === id } };
}

/** Takes one thing off its page; with the last of them the page goes. */
export function takeOff(list: PageList, id: number): Rearranged | undefined {
  const page = pageOf(list, id);
  const thing = page?.on.find((one) => one.id === id);
  if (page === undefined || thing === undefined) return undefined;
  const on = withoutOne(page.on, id);
  if (on.length === 0) return removePage(list, page.id);
  return { list: put(list, { ...page, on }), removed: { thing, page, at: list.pages.indexOf(page) } };
}

/** What was removed, where it was: also where the room it had is another's by now, or its page went after it. Not where somebody asked for it again meanwhile. */
export function putBack(
  list: PageList,
  removed: Removed,
  holds: number,
): { readonly list: PageList; readonly page: ListedPage } | undefined {
  const into = (page: ListedPage): { readonly list: PageList; readonly page: ListedPage } => {
    const pages = [...list.pages];
    pages.splice(removed.at, 0, page);
    return { list: { ...list, pages }, page };
  };
  const room = list.pages.length < DEVICE_PAGES_MAX;
  if (!("thing" in removed)) {
    const [only, second] = removed.page.on;
    const again = only !== undefined && second === undefined && thingsOf(list).some((one) => same(one, only));
    if (!room || again) return undefined;
    const back = into(removed.page);
    return removed.rested ? { ...back, list: { ...back.list, rest: removed.page.id } } : back;
  }
  const { thing, page: was } = removed;
  const page = list.pages.find(({ id }) => id === was.id);
  if (page === undefined) return room ? into({ ...was, on: [{ ...thing, deep: 0 }] }) : undefined;
  if (page.on.length >= holds || page.on.some((one) => same(one, thing))) return undefined;
  const left = withoutOne(was.on, thing.id);
  // Nothing else happened on its page: it is as it was.
  const untouched = left.length === page.on.length && left.every(({ id, deep }, n) => page.on[n]?.id === id && page.on[n].deep === deep);
  const back = { ...page, on: untouched ? was.on : withOne(page.on, thing) };
  return { list: put(list, back), page: back };
}

/** Moves a thing to `to`, or to a page of its own. */
export function moveTo(list: PageList, id: number, to: number | undefined, holds: number): PageList | undefined {
  const from = pageOf(list, id);
  const thing = from?.on.find((one) => one.id === id);
  if (from === undefined || thing === undefined || from.id === to) return undefined;
  const target = list.pages.find((page) => page.id === to);
  if (to !== undefined && (target === undefined || target.on.length >= holds)) return undefined;
  const on = withoutOne(from.on, id);
  const left = on.length === 0 ? drop(list, from.id) : put(list, { ...from, on });
  if (target !== undefined) {
    // One of each is enough on a page: that it is there already is what was wanted.
    if (target.on.some((one) => same(one, thing))) return left;
    return put(left, { ...target, on: withOne(target.on, thing) });
  }
  if (left.pages.length >= DEVICE_PAGES_MAX) return undefined;
  const page = { id: nextId(list, []), on: [{ ...thing, deep: 0 }] };
  return { ...put(left, page), last: page.id };
}

/** Two things of one page in each other's places. */
export function swapped(list: PageList, one: number, other: number): PageList | undefined {
  const page = pageOf(list, one);
  const [a, b] = [one, other].map((id) => page?.on.find((thing) => thing.id === id));
  if (page === undefined || a === undefined || b === undefined || a === b) return undefined;
  const on = page.on.map((thing) => (thing === a ? { ...b, deep: a.deep } : thing === b ? { ...a, deep: b.deep } : thing));
  return put(list, { ...page, on });
}

export const restOn = (list: PageList, page: number | undefined): PageList | undefined =>
  page === undefined || list.pages.some(({ id }) => id === page) ? { ...list, rest: page } : undefined;
export const named = (list: PageList, id: number, name: string | undefined): PageList | undefined => {
  const page = list.pages.find((one) => one.id === id);
  return page === undefined ? undefined : put(list, { ...page, name });
};

/** The list for glass that has room for `holds` things on a page: those over go on pages after it, as far as there is room for these. The others stay where they are. */
export function fitted(list: PageList, holds: number): PageList {
  let fits = list;
  for (const page of list.pages) for (const thing of page.on.slice(holds)) fits = moveTo(fits, thing.id, undefined, holds) ?? fits;
  return fits;
}
/** What of it such glass shows: the first of each page, and nothing of the rest, which is there again on glass that has room for it. */
export const shownWith = (list: PageList, holds: number): PageList => ({
  ...list,
  pages: list.pages.map((page) => ({ ...page, on: page.on.slice(holds).reduce((on, { id }) => withoutOne(on, id), page.on) })),
});
