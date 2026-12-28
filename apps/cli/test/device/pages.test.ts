import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import type { DeviceArrange, DeviceFill, DevicePages, DeviceSeen, InvocationContext, AdmissionRecord, TaskRecord } from "@tavi/contracts";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { namedDeviceStateFolder } from "../../src/features/device/named.js";
import { createDevicePages, type PageKind, type PagePerson } from "../../src/features/device/pages.js";
import type { PageCommand } from "../../src/features/device/page-words.js";
import { createReads } from "../../src/features/device/reads.js";

/** The pages that a person asked a device for, and what of them is read, on a clock the test moves. */

const directories = temporaryDirectories({ prefix: "tavi-pages-" });
afterEach(() => directories.cleanup());

const DESK = "desk";
const CHATS: Readonly<Record<string, Partial<TaskRecord>>> = {
  desk: { creationOperationKey: `device:${DESK}:hello` },
  typed: { creationOperationKey: "ui:1" },
};
const asking = (runId = "desk", workspaceId = "default"): InvocationContext =>
  ({ workspaceId, principalId: "operator", runId }) as InvocationContext;
const price = (title: string) => ({ kind: "price" as const, key: title.toUpperCase(), title });

function setUp(directory = directories.create(), holds = 1) {
  const at = {
    now: Date.parse("2026-12-28T10:00:00.000Z"),
    allowed: true,
    holds: holds as number | undefined,
    costs: "1",
    traded: undefined as number | undefined,
    down: false,
    began: [["reply", `device:${DESK}:said`]],
    /** Who is told, as it is looked up. */
    person: async (): Promise<PagePerson> => ({ locale: "en", fahrenheit: false }),
  };
  const warned: string[] = [];
  const timers = new Set<{ readonly ms: number; readonly act: () => void }>();
  const reads: string[] = [];
  const prices: PageKind<string> = {
    source: ({ key }) => ({
      key,
      kind: "price",
      everyMs: { lit: 15_000, dimmed: 60_000 },
      read: async () => {
        reads.push(key);
        if (at.down) throw new Error("the price service is down");
        return at.costs;
      },
    }),
    names: (key) => (key === "BITCOIN" ? ["биткойн"] : []),
    fill: ({ value }) =>
      value === undefined ? undefined : { at: at.traded ?? Math.floor(at.now / 1_000), state: "live", price: { value } },
  };
  /** Told in words, so for somebody. */
  const weather: PageKind<string> = {
    source: ({ key }) => ({ key, kind: "weather", everyMs: { lit: 900_000, dimmed: 900_000 }, read: async () => at.costs }),
    fill: ({ value }, person) =>
      value === undefined || person === undefined
        ? undefined
        : ({ at: Math.floor(at.now / 1_000), state: "live", weather: { line: `${person.locale} ${String(person.fahrenheit)}` } } as never),
  };
  const pages = createDevicePages({
    dataDirectory: directory,
    tasks: {
      get: async (id) => CHATS[id] as TaskRecord | undefined,
      listAdmissions: async () => at.began.map(([kind, operationKey]) => ({ kind, operationKey })) as unknown as readonly AdmissionRecord[],
    },
    kinds: { price: prices as PageKind<unknown>, weather: weather as PageKind<unknown> },
    reads: createReads({
      now: () => new Date(at.now).toISOString(),
      after: (ms, act) => {
        const timer = { ms, act };
        timers.add(timer);
        return () => timers.delete(timer);
      },
    }),
    now: () => new Date(at.now).toISOString(),
    ownerAllowed: () => at.allowed,
    personOf: async () => await at.person(),
    warn: (message) => void warned.push(message),
  });
  /** The glass of the device: the list it was sent last, each page it was told to go to, and what it was told of each thing. */
  const watch = (workspaceId = "default") => {
    const got: { list?: DevicePages; lists: number; readonly went: number[]; readonly fills: DeviceFill[] } = {
      lists: 0,
      went: [],
      fills: [],
    };
    const leave = pages.watch(DESK, workspaceId, {
      holds: () => at.holds,
      pages: ({ go, ...list }) => {
        got.list = list;
        got.lists += 1;
        if (go !== undefined) got.went.push(go);
      },
      fill: (fill) => void got.fills.push(fill),
    });
    const titles = (): string => (got.list?.pages ?? []).map(({ on }) => on.map(({ title }) => title).join("+")).join(" ");
    const page = (title: string) => got.list?.pages.find(({ on }) => on.some((thing) => thing.title === title));
    const thing = (title: string): number => page(title)?.on.find((one) => one.title === title)?.id ?? 0;
    const looks = (light: DeviceSeen["light"], ...what: readonly string[]): boolean => pages.seen(DESK, { light, things: what.map(thing) });
    const does = (what: DeviceArrange): boolean => pages.arrange(DESK, what);
    return { got, leave, titles, page: (title: string) => page(title)?.id ?? 0, thing, looks, does };
  };
  const settles = async (): Promise<void> => await new Promise((resolve) => setImmediate(resolve));
  return { at, directory, pages, reads, settles, timers, warned, watch };
}

describe("the pages of a device", () => {
  it("are told once it said what is looked at, each with what was just read, and the new one is gone to once", async () => {
    const { pages, watch, reads } = setUp();
    const desk = watch();
    expect(desk.got.lists).toBe(0);
    expect(desk.looks("lit")).toBe(true);
    expect(desk.got).toMatchObject({ lists: 1, list: { pages: [] }, went: [] });
    expect(await pages.ask(asking(), price("Apple"), "273")).toEqual({ page: "added" });
    expect(desk.titles()).toBe("Apple");
    expect(desk.got.went).toEqual([desk.page("Apple")]);
    expect(desk.got.fills).toMatchObject([{ id: desk.thing("Apple"), price: { value: "273" } }]);
    expect(await pages.ask(asking(), price("Bitcoin"), "98")).toEqual({ page: "added" });
    expect(await pages.ask(asking(), price("Apple"), "274")).toEqual({ page: "shown" });
    expect(desk.titles()).toBe("Apple Bitcoin");
    expect(desk.got.went.at(-1)).toBe(desk.page("Apple"));
    // Nobody has said that it is looked at: nothing was read but what they asked.
    expect(reads).toEqual([]);
  });

  it("are told in the words of whoever has the device, as they are now", async () => {
    const { at, pages, warned, watch, settles } = setUp();
    const sofia = { kind: "weather" as const, key: "42.70,23.32", title: "Sofia" };
    const says = (locale: "en" | "bg", fahrenheit = false) => {
      at.person = async () => ({ locale, fahrenheit });
    };
    const { got, looks } = watch();
    const last = () => (got.fills.at(-1) as unknown as { weather?: { line: string } } | undefined)?.weather?.line;
    looks("lit");
    await pages.ask(asking(), sofia, "4");
    expect(last()).toBe("en false");
    // Another language since: with the next look, and with the next question.
    says("bg");
    looks("lit", "Sofia");
    await settles();
    expect(last()).toBe("bg false");
    says("en", true);
    await pages.ask(asking(), sofia, "4");
    expect(last()).toBe("en true");
    // Nothing is told twice.
    const told = got.fills.length;
    looks("dimmed", "Sofia");
    await settles();
    expect(got.fills).toHaveLength(told);
    // One that connects anew is told in the words of now, and one whose person could not be looked up waits for the next look.
    says("bg");
    const next = watch();
    next.looks("lit");
    await settles();
    expect((next.got.fills.at(-1) as unknown as { weather: { line: string } }).weather.line).toBe("bg false");
    at.person = async () => await Promise.reject(new Error("away"));
    const third = watch();
    third.looks("lit");
    await settles();
    expect([third.got.fills, new Set(warned)]).toEqual([[], new Set(["whose a device is could not be looked up"])]);
    says("en");
    third.looks("lit", "Sofia");
    await settles();
    expect(third.got.fills).toHaveLength(1);
  });

  it("read what is looked at alone, and nothing for a dark screen or one that is away", async () => {
    const { at, pages, watch, reads, timers, settles } = setUp();
    const desk = watch();
    desk.looks("lit");
    await pages.ask(asking(), price("Apple"), "273");
    await pages.ask(asking(), price("Bitcoin"), "98");
    desk.looks("lit", "Apple");
    const next = async (): Promise<number> => {
      await waitFor(() => timers.size === 1);
      const [timer] = [...timers];
      if (timer === undefined) throw new Error("nothing is due");
      timers.delete(timer);
      at.now += timer.ms;
      timer.act();
      await settles();
      return timer.ms;
    };
    at.costs = "275";
    expect(await next()).toBe(15_000);
    expect(reads).toEqual(["APPLE"]);
    expect(desk.got.fills.at(-1)).toMatchObject({ id: desk.thing("Apple"), price: { value: "275" } });
    desk.looks("dimmed", "Apple");
    expect(await next()).toBe(60_000);
    // The other was not read for all of that: it is, as soon as somebody turns to it.
    desk.looks("lit", "Bitcoin");
    await waitFor(() => reads.at(-1) === "BITCOIN");
    await waitFor(() => timers.size === 1);
    desk.looks("dark", "Bitcoin");
    expect(timers.size).toBe(0);
    desk.looks("lit", "Bitcoin");
    expect(timers.size).toBe(1);
    desk.leave();
    expect(timers.size).toBe(0);
    expect(pages.seen(DESK, { things: [], light: "lit" })).toBe(false);
  });

  it("are told of a price that was read again, also where it is the same, and of none that could not be read", async () => {
    const { at, pages, watch, reads, timers } = setUp();
    const { got, looks } = watch();
    at.traded = 1_796_544_000;
    looks("lit");
    await pages.ask(asking(), price("Apple"), "273");
    at.costs = "273";
    looks("lit", "Apple");
    const again = async (): Promise<number> => {
      const [before, [timer]] = [reads.length, [...timers]];
      if (timer === undefined) throw new Error("nothing is due");
      timers.delete(timer);
      at.now += timer.ms;
      timer.act();
      await waitFor(() => reads.length > before && timers.size === 1);
      return got.fills.length;
    };
    const first = got.fills.length;
    expect(await again()).toBe(first + 1);
    expect(got.fills.at(-1)).toEqual(got.fills.at(-2));
    looks("lit", "Apple");
    expect(got.fills).toHaveLength(first + 1);
    at.down = true;
    expect(await again()).toBe(first + 1);
  });

  it("show what was read a while ago as old, to whoever is told of it before it is read again", async () => {
    const { at, pages, watch } = setUp();
    const first = watch();
    first.looks("lit");
    await pages.ask(asking(), price("Apple"), "273");
    expect(first.got.fills.at(-1)).toMatchObject({ state: "live" });
    first.leave();
    at.now += 80_000;
    const soon = watch();
    soon.looks("dark");
    expect(soon.got.fills).toMatchObject([{ state: "live" }]);
    soon.leave();
    at.now += 20_000;
    const late = watch();
    at.down = true;
    late.looks("lit", "Apple");
    expect(late.got.fills).toMatchObject([{ state: "paused", price: { value: "273" } }]);
  });

  it("are removed and put back at the device, for ten minutes", async () => {
    const { at, pages, watch } = setUp();
    const desk = watch();
    desk.looks("lit");
    for (const title of ["Apple", "Bitcoin", "Tesla"]) await pages.ask(asking(), price(title), "1");
    const bitcoin = desk.page("Bitcoin");
    expect(desk.does({ do: "remove", page: bitcoin })).toBe(true);
    expect(desk.titles()).toBe("Apple Tesla");
    expect(desk.does({ do: "back", page: desk.page("Apple") })).toBe(false);
    expect(desk.does({ do: "back", page: bitcoin })).toBe(true);
    expect(desk.titles()).toBe("Apple Bitcoin Tesla");
    // What it shows is told again with it.
    expect(desk.got.fills.at(-1)?.id).toBe(desk.thing("Bitcoin"));
    expect(desk.does({ do: "back" })).toBe(false);
    desk.does({ do: "remove", page: bitcoin });
    at.now += 11 * 60_000;
    const lists = desk.got.lists;
    expect(desk.does({ do: "back", page: bitcoin })).toBe(false);
    // It thought otherwise: it is told the list as it is.
    expect(desk.got.lists).toBe(lists + 1);
    expect(desk.titles()).toBe("Apple Tesla");
    // Nobody at the device asked for a page to go to.
    expect(desk.got.went).toHaveLength(3);
  });

  it("make room for a seventh by the one not looked at longest, which is said", async () => {
    const { pages, watch } = setUp();
    const desk = watch();
    desk.looks("lit");
    const six = ["A", "B", "C", "D", "E", "F"];
    for (const title of six) {
      await pages.ask(asking(), price(title), "1");
      desk.looks("lit", title);
    }
    desk.looks("lit", "A");
    expect(await pages.ask(asking(), price("G"), "1")).toEqual({ page: "added", removedToMakeRoom: "B" });
    expect(desk.titles()).toBe("A C D E F G");
  });

  it("are there after a restart, in a file of the person's own that has nothing of what was removed", async () => {
    const first = setUp();
    const desk = first.watch();
    desk.looks("lit");
    for (const title of ["Apple", "Bitcoin"]) await first.pages.ask(asking(), price(title), "1");
    desk.does({ do: "remove", page: desk.page("Apple") });
    const file = join(namedDeviceStateFolder(first.directory, DESK), "pages.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).not.toContain("Apple");

    const { pages, watch, reads } = setUp(first.directory);
    const again = watch();
    again.looks("lit");
    expect(again.titles()).toBe("Bitcoin");
    expect(again.got.went).toEqual([]);
    expect(again.got.fills).toEqual([]);
    again.looks("lit", "Bitcoin");
    await waitFor(() => again.got.fills.length === 1);
    expect(reads).toEqual(["BITCOIN"]);
    pages.forget(DESK);
    // Its file goes with the device; what was in memory does here.
    expect(again.does({ do: "back" })).toBe(false);
  });

  it("are for the device's own chat, a screen that has pages, and the person who may act there", async () => {
    const { at, pages, watch } = setUp();
    expect(await pages.ask(asking(), price("Apple"), "1")).toBeUndefined();
    const desk = watch();
    desk.looks("lit");
    expect(await pages.ask(asking("typed"), price("Apple"), "1")).toBeUndefined();
    expect(await pages.ask(asking("desk", "other"), price("Apple"), "1")).toBeUndefined();
    expect(await pages.remove(asking("typed"), { kind: "price" })).toBeUndefined();
    expect(await pages.ask(asking(), price("Apple"), "1")).toBeDefined();
    at.allowed = false;
    const next = watch();
    next.looks("lit");
    expect(next.titles()).toBe("");
    at.holds = undefined;
    expect(next.looks("lit")).toBe(false);
    expect(next.does({ do: "back" })).toBe(false);
    expect(await pages.ask(asking(), price("Apple"), "1")).toBeUndefined();
  });

  it("are not for what a rule, another chat or a worker asks there: no screen lights by itself", async () => {
    const { at, pages, watch } = setUp();
    const desk = watch();
    desk.looks("dark");
    const { got } = desk;
    const lists = got.lists;
    for (const key of ["rule:arrives:1", "ui:2", "device:kitchen:said"]) {
      at.began = [
        ["start", `device:${DESK}:said`],
        ["reply", key],
      ];
      expect(await pages.ask(asking(), price("Apple"), "1")).toMatchObject({ page: "not shown" });
    }
    at.began = [["reply", `device:${DESK}:said`]];
    const worker = { ...asking("worker"), chatTaskId: "desk" } as InvocationContext;
    expect(await pages.ask(worker, price("Apple"), "1")).toMatchObject({ page: "not shown" });
    expect(got).toMatchObject({ lists, went: [] });
    // An approval in between is still the turn that waited.
    at.began = [
      ["reply", `device:${DESK}:said`],
      ["decision", "ui:3"],
    ];
    expect(await pages.ask(asking(), price("Apple"), "1")).toEqual({ page: "added" });
  });

  it("are not doubled by putting back what was asked for again", async () => {
    const { at, pages, watch } = setUp();
    const desk = watch();
    desk.looks("lit");
    await pages.ask(asking(), price("Apple"), "1");
    const first = desk.page("Apple");
    desk.does({ do: "remove", page: first });
    await pages.ask(asking(), price("Apple"), "1");
    expect(desk.does({ do: "back", page: first })).toBe(false);
    expect(desk.titles()).toBe("Apple");
    // Nor on a page that has several.
    at.holds = 4;
    desk.looks("lit", "Apple");
    await pages.ask(asking(), price("Tesla"), "1");
    desk.does({ do: "take", thing: desk.thing("Tesla") });
    await pages.ask(asking(), price("Tesla"), "1");
    expect(desk.does({ do: "back" })).toBe(false);
    expect(desk.titles()).toBe("Apple+Tesla");
  });

  it("are looked at only while a board that has them is there, whichever of the two is told first", async () => {
    const { at, pages, watch, timers, reads } = setUp(undefined, 4);
    const desk = watch();
    desk.looks("lit");
    await pages.ask(asking(), price("Apple"), "1");
    desk.looks("lit", "Apple");
    await pages.ask(asking(), price("Tesla"), "1");
    desk.looks("lit", "Apple", "Tesla");
    expect(timers.size).toBe(1);
    // It leaves, and another board stays: that it is dark was never said.
    at.holds = undefined;
    pages.holdsChanged(DESK);
    expect(timers.size).toBe(0);
    // One comes that has room for less, and what it looks at is said before that.
    const lists = desk.got.lists;
    expect(pages.seen(DESK, { light: "lit", things: [desk.thing("Tesla")] })).toBe(false);
    at.holds = 1;
    pages.holdsChanged(DESK);
    expect(desk.titles()).toBe("Apple Tesla");
    expect(desk.got.lists).toBe(lists + 1);
    expect(timers.size).toBe(1);
    expect(reads).toEqual([]);
  });

  it("stay as they are for a person who may not act there for a while", async () => {
    const { at, pages, watch, directory } = setUp();
    const desk = watch();
    desk.looks("lit");
    for (const title of ["Apple", "Tesla"]) await pages.ask(asking(), price(title), "1");
    const [apple, tesla] = [desk.page("Apple"), desk.page("Tesla")];
    desk.does({ do: "remove", page: apple });
    at.allowed = false;
    // Also on a board that had them.
    desk.looks("lit", "Tesla");
    expect(desk.titles()).toBe("");
    expect(desk.does({ do: "back", page: apple })).toBe(false);
    expect(desk.does({ do: "remove", page: tesla })).toBe(false);
    at.allowed = true;
    const again = setUp(directory).watch();
    again.looks("lit");
    expect(again.titles()).toBe("Tesla");
    expect(desk.does({ do: "back", page: apple })).toBe(true);
    expect(desk.titles()).toBe("Apple Tesla");
  });

  it("are taken off as somebody says so, one or all of a kind", async () => {
    const { pages, watch } = setUp();
    const desk = watch();
    desk.looks("lit");
    for (const title of ["Apple", "Bitcoin", "Tesla"]) await pages.ask(asking(), price(title), "1");
    expect(await pages.remove(asking(), { kind: "price", key: "BITCOIN" })).toBe(1);
    expect(desk.titles()).toBe("Apple Tesla");
    expect(await pages.remove(asking(), { kind: "price", key: "BITCOIN" })).toBe(0);
    expect(await pages.remove(asking(), { kind: "price" })).toBe(2);
    expect(desk.titles()).toBe("");
    // One sentence took them off, and one puts them back.
    expect(desk.does({ do: "back" })).toBe(true);
    expect(desk.titles()).toBe("Apple Tesla");
  });

  it("are removed, put back and kept up as somebody says it, by whatever they call them", async () => {
    const { at, pages, watch } = setUp();
    const { got, looks, titles, page } = watch();
    const says = (command: PageCommand, key?: string) => pages.said(DESK, "default", command, key);
    looks("lit");
    // With no page up that was asked for there is none to remove; and what is on none is the model's to understand.
    expect(says({ do: "remove" })).toEqual({ done: "none is up" });
    await pages.ask(asking(), price("Bitcoin"), "9");
    await pages.ask(asking(), price("Apple"), "9");
    expect(pages.means(DESK, "default", { do: "remove", called: "milk" })).toBe(false);
    expect(says({ do: "remove", called: "milk" })).toBeUndefined();
    expect(pages.means(DESK, "default", { do: "back" })).toBe(false);
    // The one that is up, and one by another of its names.
    looks("lit", "Apple");
    expect(says({ do: "remove" })).toEqual({ done: "removed", page: "Apple" });
    expect(titles()).toBe("Bitcoin");
    expect(pages.means(DESK, "default", { do: "back" })).toBe(true);
    expect(says({ do: "back" })).toEqual({ done: "back", page: "Apple" });
    expect(got.went.at(-1)).toBe(page("Apple"));
    expect(says({ do: "remove", called: "биткойн" })).toEqual({ done: "removed", page: "Bitcoin" });
    expect(says({ do: "back" })).toMatchObject({ done: "back" });
    expect(titles()).toBe("Bitcoin Apple");
    // Kept up, until the clock is again.
    expect(says({ do: "keep", called: "bitcoin" })).toEqual({ done: "stays", page: "Bitcoin" });
    expect(got.list?.rest).toBe(page("Bitcoin"));
    expect(says({ do: "clock" })).toEqual({ done: "clock" });
    expect(got.list).not.toHaveProperty("rest");
    // What is on no page yet is kept up as the same request brings it, and no other does.
    at.began = [["reply", `device:${DESK}:keep`]];
    expect(says({ do: "keep", called: "tesla" }, `device:${DESK}:keep`)).toBeUndefined();
    expect(await pages.ask(asking(), price("Tesla"), "9")).toEqual({ page: "added", staysOnScreen: true });
    expect(got.list?.rest).toBe(page("Tesla"));
    at.began = [["reply", `device:${DESK}:next`]];
    expect(await pages.ask(asking(), price("Nvidia"), "9")).toEqual({ page: "added" });
    expect(got.list?.rest).toBe(page("Tesla"));
    // Of a person who may not act there nothing is changed, and a device without pages has none to speak of.
    at.allowed = false;
    expect(says({ do: "remove", called: "tesla" })).toBeUndefined();
    at.allowed = true;
    expect(pages.has(DESK)).toBe(true);
    at.holds = undefined;
    expect([pages.has(DESK), pages.has(undefined), says({ do: "remove" })]).toEqual([false, false, undefined]);
  });

  it("are put back as far as there is room, and the answer names those alone", async () => {
    const { pages, watch } = setUp();
    const { looks, titles, page, got } = watch();
    const says = (command: PageCommand) => pages.said(DESK, "default", command);
    const asksFor = async (...what: readonly string[]) => {
      for (const one of what) await pages.ask(asking(), price(one), "9");
    };
    looks("lit");
    // Asked for again meanwhile, it is back already, and nothing waits for it any more.
    await asksFor("Bitcoin", "Apple");
    says({ do: "remove", called: "bitcoin" });
    await asksFor("Bitcoin", "Apple");
    expect(says({ do: "back" })).toEqual({ done: "back", page: "Bitcoin" });
    expect([titles(), got.went.at(-1)]).toEqual(["Apple Bitcoin", page("Bitcoin")]);
    expect(says({ do: "back" })).toBeUndefined();
    // All of them removed at once, and four others there since: two have room, and four wait.
    await asksFor("C", "D", "E", "F");
    expect(await pages.remove(asking(), { kind: "price" })).toBe(6);
    await asksFor("G", "H", "I", "J");
    expect(says({ do: "back" })).toEqual({ done: "back", page: "E, F" });
    expect(titles().split(" ")).toHaveLength(6);
    expect(says({ do: "back" })).toEqual({ done: "no room", page: "Apple" });
    says({ do: "remove", called: "j" });
    expect(says({ do: "back" })).toEqual({ done: "back", page: "J" });
  });

  it("are changed once by what is said once", async () => {
    const { pages, watch } = setUp();
    const { looks, titles } = watch();
    looks("lit");
    await pages.ask(asking(), price("Bitcoin"), "9");
    await pages.ask(asking(), price("Apple"), "9");
    looks("lit", "Apple");
    const twice = () => pages.said(DESK, "default", { do: "remove" }, "one");
    expect(twice()).toEqual({ done: "removed", page: "Apple" });
    looks("lit", "Bitcoin");
    expect(twice()).toEqual({ done: "removed", page: "Apple" });
    expect(titles()).toBe("Bitcoin");
    // Another device by that name has heard nothing of it.
    pages.forget(DESK);
    expect(twice()).toEqual({ done: "removed", page: "Bitcoin" });
  });

  it("are put up by a model for whoever is at the device alone", async () => {
    const { at, pages, watch } = setUp();
    const { got, looks, titles } = watch();
    looks("lit");
    await pages.ask(asking(), price("Bitcoin"), "9");
    await pages.ask(asking(), price("Apple"), "9");
    expect(await pages.saidIn(asking(), { do: "remove", called: "apple" })).toEqual({ done: "removed", page: "Apple" });
    const went = got.went.length;
    at.began = [["start", "rule:morning"]];
    expect(await pages.saidIn(asking(), { do: "back" })).toMatchObject({ done: "not done" });
    expect(await pages.saidIn(asking(), { do: "keep", called: "bitcoin" })).toMatchObject({ done: "not done" });
    expect([got.went.length, got.list?.rest, titles()]).toEqual([went, undefined, "Bitcoin"]);
    at.began = [["reply", `device:${DESK}:said`]];
    expect(await pages.saidIn(asking(), { do: "remove", called: "milk" })).toEqual({ done: "nothing by that name", pages: ["Bitcoin"] });
    expect(await pages.saidIn(asking(), { do: "back" })).toEqual({ done: "back", page: "Apple" });
    expect(await pages.saidIn(asking(), { do: "back" })).toEqual({ done: "nothing to put back", pages: ["Bitcoin", "Apple"] });
    expect(await pages.saidIn(asking("typed"), { do: "remove" })).toBeUndefined();
  });

  it("are meant by what is said of them, and not by what is said of something else", async () => {
    const { at, pages, watch } = setUp(undefined, 4);
    const { got, looks, page, does, thing, titles } = watch();
    const says = (command: PageCommand, key?: string) => pages.said(DESK, "default", command, key);
    const means = (command: PageCommand, workspaceId = "default") => pages.means(DESK, workspaceId, command);
    looks("lit");
    await pages.ask(asking(), price("Bitcoin"), "9");
    await pages.ask(asking(), price("Tesla"), "9");
    does({ do: "move", thing: thing("Tesla") });
    expect(titles()).toBe("Bitcoin Tesla");
    says({ do: "keep", called: "bitcoin" });
    expect(got.went.at(-1)).toBe(page("Bitcoin"));
    // Only what is kept is no longer kept.
    expect(means({ do: "clock", called: "tesla" })).toBe(false);
    expect(says({ do: "clock", called: "tesla" })).toBeUndefined();
    expect(got.list?.rest).toBe(page("Bitcoin"));
    expect(means({ do: "clock", called: "bitcoin" })).toBe(true);
    expect(says({ do: "clock", called: "bitcoin" })).toEqual({ done: "clock" });
    expect(got.list).not.toHaveProperty("rest");
    // The same thing on two pages: the one that is up is meant.
    looks("lit", "Tesla");
    await pages.ask(asking(), price("Bitcoin"), "9");
    expect(titles()).toBe("Bitcoin Tesla+Bitcoin");
    const second = got.list?.pages[1]?.on[1]?.id ?? 0;
    pages.seen(DESK, { light: "lit", things: [thing("Tesla"), second] });
    says({ do: "remove", called: "bitcoin" });
    expect(titles()).toBe("Bitcoin Tesla");
    // "It" is the page until something else was spoken of; "the page" still is.
    expect(means({ do: "back", it: true })).toBe(true);
    pages.spokeOf(DESK);
    expect([means({ do: "back", it: true }), means({ do: "back" })]).toEqual([false, true]);
    expect(says({ do: "back", it: true })).toBeUndefined();
    expect(does({ do: "remove", page: page("Tesla") })).toBe(true);
    expect(means({ do: "back", it: true })).toBe(true);
    // Another workspace speaks of its own.
    expect([means({ do: "remove" }, "other"), pages.said(DESK, "other", { do: "remove", called: "bitcoin" })]).toEqual([false, undefined]);
    // Kept is what they named, whatever else the same turn asks for first; and not what the next one does.
    at.began = [["reply", `device:${DESK}:keep`]];
    says({ do: "keep", called: "nvidia" }, `device:${DESK}:keep`);
    await pages.ask(asking(), price("Apple"), "9");
    expect(got.list?.rest).toBe(page("Apple"));
    expect(await pages.ask(asking(), price("Nvidia"), "9")).toMatchObject({ staysOnScreen: true });
    expect(got.list?.rest).toBe(page("Nvidia"));
    looks("lit");
    expect(await pages.ask(asking(), price("Tesla"), "9")).not.toHaveProperty("staysOnScreen");
    says({ do: "keep", called: "oracle" }, `device:${DESK}:keep`);
    pages.forget(DESK);
    expect(await pages.ask(asking(), price("Oracle"), "9")).not.toHaveProperty("staysOnScreen");
  });

  it("have several things each where there is room, and spread out where there is no more", async () => {
    const { at, pages, watch } = setUp(undefined, 4);
    const desk = watch();
    desk.looks("lit");
    await pages.ask(asking(), price("Apple"), "1");
    desk.looks("lit", "Apple");
    expect(await pages.ask(asking(), price("Bitcoin"), "1")).toEqual({ page: "added to this page" });
    expect(desk.titles()).toBe("Apple+Bitcoin");
    expect(desk.does({ do: "swap", thing: desk.thing("Apple"), with: desk.thing("Bitcoin") })).toBe(true);
    expect(desk.titles()).toBe("Bitcoin+Apple");
    expect(desk.does({ do: "take", thing: desk.thing("Apple") })).toBe(true);
    expect(desk.does({ do: "back" })).toBe(true);
    expect(desk.does({ do: "move", thing: desk.thing("Apple") })).toBe(true);
    expect(desk.titles()).toBe("Bitcoin Apple");
    expect(desk.does({ do: "move", thing: desk.thing("Apple"), page: desk.page("Bitcoin") })).toBe(true);
    at.holds = 1;
    const small = watch();
    small.looks("lit");
    expect(small.titles()).toBe("Bitcoin Apple");
  });
});
