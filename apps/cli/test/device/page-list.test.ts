import { DEVICE_PAGES_MAX, fillsPage } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import {
  askedFor,
  type AskedWhere,
  fitted,
  moveTo,
  named,
  NO_PAGES,
  type PageList,
  type PageSubject,
  putBack,
  shownWith,
  thingsOf,
  removePage,
  restOn,
  swapped,
  takeOff,
} from "../../src/features/device/page-list.js";

/** The rules of a list of pages, with nothing around them. */

const price = (title: string): PageSubject => ({ kind: "price", key: title.toUpperCase(), title });
const never = (): undefined => undefined;
const where = (more: Partial<AskedWhere> = {}): AskedWhere => ({ holds: 1, up: undefined, used: never, ...more });

/** `Apple Bitcoin+Tesla`: the pages in order, with how often the room of each thing was halved where it is not whole. */
const shown = (list: PageList): string => {
  for (const { on } of list.pages) expect(fillsPage(on.map(({ deep }) => deep))).toBe(true);
  const ids = list.pages.flatMap(({ id, on }) => [id, ...on.map((thing) => thing.id)]);
  expect(new Set(ids).size).toBe(ids.length);
  return list.pages.map(({ on }) => on.map(({ title, deep }) => `${title}${deep === 0 ? "" : String(deep)}`).join("+")).join(" ");
};
/** Asks for each in turn, each time from the page that the one before it is on. */
const after = (titles: readonly string[], more: Partial<AskedWhere> = {}, from: PageList = NO_PAGES): PageList => {
  let list = from;
  let up = more.up;
  for (const title of titles) {
    const asked = askedFor(list, price(title), where({ ...more, up }));
    if (asked.how === "no-room") throw new Error("no room");
    list = asked.list;
    up = asked.page.id;
  }
  return list;
};
const idOf = (list: PageList, title: string): number => list.pages.flatMap(({ on }) => on).find((thing) => thing.title === title)?.id ?? 0;
const pageAt = (list: PageList, at: number): number => list.pages[at]?.id ?? 0;

describe("the pages of a small screen, one thing on each", () => {
  it("has one page for each thing, after those there are, and never two for the same", () => {
    const list = after(["Apple", "Bitcoin", "Apple"]);
    expect(shown(list)).toBe("Apple Bitcoin");
    const again = askedFor(list, { ...price("Apple"), title: "Apple Inc." }, where());
    expect(again).toMatchObject({ how: "there", page: { id: pageAt(list, 0), on: [{ title: "Apple Inc." }] } });
  });

  it("lets the page that was not looked at longest make room for a seventh, and says which", () => {
    const list = after(["A", "B", "C", "D", "E", "F"]);
    expect(list.pages).toHaveLength(DEVICE_PAGES_MAX);
    const seen = new Map([pageAt(list, 0), pageAt(list, 2), pageAt(list, 1)].map((id, at) => [id, at + 1]));
    const used = (page: number): number | undefined => seen.get(page) ?? 9;
    const asked = askedFor(list, price("G"), where({ used }));
    expect(asked).toMatchObject({ how: "new", instead: { on: [{ title: "A" }] } });
    expect("list" in asked && shown(asked.list)).toBe("B C D E F G");
    // Its number is not given to another, also once they begin again: it can be put back.
    const wrapped = askedFor({ ...list, last: 0xefff - 2 }, price("G"), where());
    if (!("list" in wrapped) || wrapped.instead === undefined) throw new Error("one made room");
    expect([...wrapped.list.pages.map(({ id }) => id), wrapped.page.on[0]?.id]).not.toContain(wrapped.instead.id);
    // Nobody saw any since the server began: the first goes.
    expect(askedFor(list, price("G"), where())).toMatchObject({ instead: { on: [{ title: "A" }] } });
  });

  it("goes back to the clock when the page it went back to is removed, and to that page once it is put back", () => {
    const list = restOn(after(["A", "B", "C"]), 4);
    expect(list?.rest).toBe(4);
    const gone = list && removePage(list, 4);
    expect(gone && shown(gone.list)).toBe("A C");
    expect(gone?.list.rest).toBeUndefined();
    const back = gone?.removed && putBack(gone.list, gone.removed, 1);
    expect(back && shown(back.list)).toBe("A B C");
    expect(back?.list.rest).toBe(4);
    expect(restOn(NO_PAGES, 9)).toBeUndefined();
    expect(removePage(NO_PAGES, 9)).toBeUndefined();
  });

  it("gives no number twice while anything can still mean the one before", () => {
    const list = after(["A"]);
    const gone = removePage(list, pageAt(list, 0));
    const next = askedFor({ ...NO_PAGES, last: 0 }, price("B"), where({ removed: gone?.removed && [gone.removed] }));
    const used = list.pages.flatMap(({ id, on }) => [id, ...on.map((thing) => thing.id)]);
    if (!("list" in next)) throw new Error("no page");
    for (const { id, on } of next.list.pages) for (const one of [id, ...on.map((thing) => thing.id)]) expect(used).not.toContain(one);
    // It begins again from 1 after the last there is.
    const wrapped = askedFor({ ...list, last: 0xfeff }, price("B"), where());
    expect("list" in wrapped && shown(wrapped.list)).toBe("A B");
  });
});

describe("the pages of a large screen, several things on each", () => {
  const large = { holds: 4 };

  it("halves the largest for what is asked for there, and the newest of several as large", () => {
    expect(shown(after(["A"], large))).toBe("A");
    expect(shown(after(["A", "B"], large))).toBe("A1+B1");
    expect(shown(after(["A", "B", "C"], large))).toBe("A1+B2+C2");
    expect(shown(after(["A", "B", "C", "D"], large))).toBe("A2+D2+B2+C2");
  });

  it("begins another page when that one is full, and says so", () => {
    const list = after(["A", "B", "C", "D"], large);
    const asked = askedFor(list, price("E"), where({ ...large, up: pageAt(list, 0) }));
    expect(asked).toMatchObject({ how: "full" });
    expect("list" in asked && shown(asked.list)).toBe("A2+D2+B2+C2 E");
  });

  it("from the clock goes to the page that has it, else to the last that was used and has room", () => {
    const two = askedFor(after(["A"], large), price("B"), where({ ...large, fresh: true }));
    if (!("list" in two)) throw new Error("no page");
    const { list } = two;
    expect(shown(list)).toBe("A B");
    expect(askedFor(list, price("A"), where(large))).toMatchObject({ how: "there", page: { id: pageAt(list, 0) } });
    const used = (page: number): number => (page === pageAt(list, 1) ? 2 : 1);
    const asked = askedFor(list, price("C"), where({ ...large, used }));
    expect("list" in asked && shown(asked.list)).toBe("A B1+C1");
  });

  it("puts on this page too what another has, and never throws away what somebody arranged", () => {
    const list = after(["A"], large);
    const second = askedFor(list, price("B"), where({ ...large, fresh: true }));
    if (!("list" in second)) throw new Error("no page");
    const both = askedFor(second.list, price("A"), where({ ...large, up: second.page.id }));
    expect("list" in both && shown(both.list)).toBe("A B1+A1");
    let full = NO_PAGES;
    for (let page = 0; page < DEVICE_PAGES_MAX; page += 1) {
      const asked = askedFor(full, price(`P${String(page)}`), where({ holds: 2, fresh: true }));
      if (!("list" in asked)) throw new Error("no page");
      full = after([`Q${String(page)}`], { holds: 2, up: asked.page.id }, asked.list);
    }
    expect(askedFor(full, price("R"), where({ holds: 2, up: pageAt(full, 0) }))).toEqual({ how: "no-room" });
    expect(askedFor(full, price("R"), where({ holds: 2, fresh: true }))).toEqual({ how: "no-room" });
  });

  it("gives the room of what is taken off to the one it was halved with, and puts it back as it was", () => {
    const list = after(["A", "B", "C", "D"], large);
    const taken = takeOff(list, idOf(list, "B"));
    expect(taken && shown(taken.list)).toBe("A2+D2+C1");
    const back = taken?.removed && putBack(taken.list, taken.removed, 4);
    expect(back && shown(back.list)).toBe("A2+D2+B2+C2");
    // Something else has its place meanwhile.
    const other = taken && after(["E"], { ...large, up: pageAt(taken.list, 0) }, taken.list);
    expect(other && taken.removed && putBack(other, taken.removed, 4)).toBeUndefined();
    expect(takeOff(list, 9_999)).toBeUndefined();
  });

  it("lets a page go with the last thing on it, and has it again with that", () => {
    const list = after(["A"], large);
    const taken = takeOff(list, idOf(list, "A"));
    expect(taken?.list.pages).toEqual([]);
    const back = taken?.removed && putBack(taken.list, taken.removed, 4);
    expect(back && shown(back.list)).toBe("A");
    // Its page went after it was taken off.
    const two = after(["A", "B"], large);
    const off = takeOff(two, idOf(two, "B"));
    const gone = off && removePage(off.list, pageAt(two, 0));
    expect(gone && off.removed && shown(putBack(gone.list, off.removed, 4)?.list ?? NO_PAGES)).toBe("B");
  });

  it("moves a thing to another page or to one of its own, and swaps two", () => {
    const list = after(["A", "B", "C"], large);
    const own = moveTo(list, idOf(list, "A"), undefined, 4);
    expect(own && shown(own)).toBe("B1+C1 A");
    const back = own && moveTo(own, idOf(own, "B"), pageAt(own, 1), 4);
    expect(back && shown(back)).toBe("C A1+B1");
    expect(moveTo(list, idOf(list, "A"), pageAt(list, 0), 4)).toBeUndefined();
    expect(moveTo(list, idOf(list, "A"), 9_999, 4)).toBeUndefined();
    expect(moveTo(list, 9_999, undefined, 4)).toBeUndefined();
    const turned = swapped(list, idOf(list, "A"), idOf(list, "C"));
    expect(turned && shown(turned)).toBe("C1+B2+A2");
    expect(own && swapped(own, idOf(own, "A"), idOf(own, "B"))).toBeUndefined();
    const called = named(list, pageAt(list, 0), "Money");
    expect(called?.pages[0]?.name).toBe("Money");
    expect(named(list, 9_999, "Money")).toBeUndefined();
  });

  it("spreads its pages out for a screen that has room for less", () => {
    const list = after(["A", "B", "C", "D"], large);
    expect(shown(fitted(list, 1))).toBe("A D B C");
    // Of what there is no page for, nothing is lost: it is there again on larger glass.
    const full = {
      ...list,
      pages: [...list.pages, ...[90, 91, 92].map((id) => ({ id, on: [{ ...price(`X${id}`), id: id + 100, deep: 0 }] }))],
    };
    const least = fitted(full, 1);
    expect(thingsOf(least)).toHaveLength(thingsOf(full).length);
    expect(shownWith(least, 1).pages.map(({ on }) => on.map(({ deep }) => deep))).toEqual(least.pages.map(() => [0]));
    expect(shown(fitted(list, 2))).toBe("A1+D1 B C");
    expect(fitted(list, 4)).toEqual(list);
  });
});
