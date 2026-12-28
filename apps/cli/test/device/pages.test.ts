import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  DevicePageNameSchema,
  type DeviceArrange,
  type DeviceFill,
  type DevicePages,
  type DeviceSeen,
  type InvocationContext,
  type AdmissionRecord,
  type TaskRecord,
} from "@tavi/contracts";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { namedDeviceStateFolder } from "../../src/features/device/named.js";
import { createDevicePages, OWN_DEVICE, type PageKind, type PagePerson } from "../../src/features/device/pages.js";
import { matchPageCommand, type PageCommand } from "../../src/features/device/page-words.js";
import { createReads } from "../../src/features/device/reads.js";

/** The pages that a person asked a device for, and what of them is read, on a clock the test moves. */

const directories = temporaryDirectories({ prefix: "tavi-pages-" });
afterEach(() => directories.cleanup());

const DESK = "desk";
const CHATS: Readonly<Record<string, Partial<TaskRecord>>> = {
  desk: { creationOperationKey: `device:${DESK}:hello` },
  typed: { creationOperationKey: "ui:1" },
  home: { creationOperationKey: "home", chatKind: "home" },
};
const asking = (runId = "desk", workspaceId = "default"): InvocationContext =>
  ({ workspaceId, principalId: "operator", runId }) as InvocationContext;
const price = (title: string) => ({ kind: "price" as const, key: title.toUpperCase(), title });

function setUp(directory = directories.create(), holds = 1) {
  const at = {
    now: Date.parse("2026-12-28T10:00:00.000Z"),
    allowed: true as boolean | ((principalId: string) => boolean),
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
    ownerAllowed: (_workspaceId, principalId) => (typeof at.allowed === "boolean" ? at.allowed : at.allowed(principalId)),
    personOf: async () => await at.person(),
    warn: (message) => void warned.push(message),
  });
  /** The glass of the device: the list it was sent last, each page it was told to go to, and what it was told of each thing. */
  const watch = (workspaceId = "default", of: { readonly device?: string; readonly by?: object; readonly holds?: number } = {}) => {
    const device = of.device ?? DESK;
    const got: { list?: DevicePages; lists: number; readonly went: number[]; readonly fills: DeviceFill[] } = {
      lists: 0,
      went: [],
      fills: [],
    };
    const leave = pages.watch(device, workspaceId, {
      by: of.by,
      holds: () => of.holds ?? at.holds,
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
    const looks = (light: DeviceSeen["light"], ...what: readonly string[]): boolean =>
      pages.seen(device, { light, things: what.map(thing) }, of.by);
    const does = (what: DeviceArrange): boolean => pages.arrange(device, what, of.by);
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
    // "Put it back" means that one. Another is removed to make room for it, and is the next to be put back.
    const says = (command: PageCommand) => pages.said(DESK, "default", command);
    expect(says({ do: "back" })).toEqual({ done: "no room", page: "B" });
    expect(says({ do: "remove", called: "c" })).toEqual({ done: "removed", page: "C" });
    expect(says({ do: "back" })).toEqual({ done: "back", page: "B" });
    expect(desk.titles().split(" ").toSorted()).toEqual(["A", "B", "D", "E", "F", "G"]);
    expect(says({ do: "back" })).toEqual({ done: "no room", page: "C" });
    // One that was asked for again meanwhile waits for nothing.
    await pages.ask(asking(), price("C"), "1");
    says({ do: "remove", called: "c" });
    expect(says({ do: "back" })).toEqual({ done: "back", page: "C" });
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
    expect(says({ do: "back" })).toEqual({ done: "no room", page: "D" });
    says({ do: "remove", called: "j" });
    expect(says({ do: "back" })).toEqual({ done: "back", page: "D" });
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

  it("take what is asked for in one breath on the page that came up for the first of it", async () => {
    const { at, pages, watch } = setUp(undefined, 4);
    const desk = watch();
    desk.looks("lit");
    await pages.ask(asking(), price("Apple"), "1");
    desk.looks("lit", "Apple");
    pages.said(DESK, "default", { do: "new" });
    // The glass is still turning to it when the next is asked for.
    await pages.ask(asking(), price("Bitcoin"), "1");
    expect(await pages.ask(asking(), price("Tesla"), "1")).toEqual({ page: "added to this page" });
    expect(desk.titles()).toBe("Apple Bitcoin+Tesla");
    // Somebody who is somewhere else since then means that; and so does a glass that never went there.
    desk.looks("lit", "Apple");
    await pages.ask(asking(), price("Oracle"), "1");
    expect(desk.titles()).toBe("Apple+Oracle Bitcoin+Tesla");
    pages.said(DESK, "default", { do: "new" });
    await pages.ask(asking(), price("Nvidia"), "1");
    at.now += 11_000;
    await pages.ask(asking(), price("Intel"), "1");
    expect(desk.titles()).toMatch(/Intel.* Bitcoin/u);
  });

  it("take it there too where the glass was dark, which lights before the page is in its place", async () => {
    const { pages, watch } = setUp(undefined, 4);
    const desk = watch();
    desk.looks("lit");
    await pages.ask(asking(), price("Apple"), "1");
    desk.looks("lit", "Apple");
    desk.looks("dark", "Apple");
    pages.said(DESK, "default", { do: "new" });
    await pages.ask(asking(), price("Sofia"), "1");
    desk.looks("lit", "Apple");
    await pages.ask(asking(), price("London"), "1");
    expect(desk.titles()).toBe("Apple Sofia+London");
  });

  it("are what was looked at last, and not what only dimmed", async () => {
    const { pages, watch } = setUp(undefined, 4);
    const [wall, desk] = [watch("default", { by: { on: "wall" } }), watch("default", { by: { on: "desk" } })];
    wall.looks("lit");
    desk.looks("lit");
    await pages.ask(asking(), price("Apple"), "1");
    wall.looks("lit", "Apple");
    pages.said(DESK, "default", { do: "new" });
    await pages.ask(asking(), price("Tesla"), "1");
    desk.looks("lit", "Tesla");
    wall.looks("lit");
    wall.looks("lit", "Apple");
    desk.looks("dimmed", "Tesla");
    expect(pages.said(DESK, "default", { do: "remove" })).toEqual({ done: "removed", page: "Apple" });
    expect(wall.titles()).toBe("Tesla");
  });

  it("begin with an empty one that somebody made at the glass, for as long as that is up", async () => {
    const { pages, watch } = setUp(undefined, 4);
    const desk = watch();
    desk.looks("lit");
    await pages.ask(asking(), price("Apple"), "1");
    desk.looks("lit", "Apple");
    // It is the glass's own until something is on it: nobody is told of it.
    const told = desk.got.lists;
    desk.looks("lit");
    expect(desk.does({ do: "new" })).toBe(true);
    expect(desk.got.lists).toBe(told);
    expect(await pages.ask(asking(), price("Bitcoin"), "1")).toEqual({ page: "added" });
    expect(desk.titles()).toBe("Apple Bitcoin");
    // The next one joins that page.
    desk.looks("lit", "Bitcoin");
    expect(await pages.ask(asking(), price("Tesla"), "1")).toEqual({ page: "added to this page" });
    // One that was left with nothing on it is over: what is asked for joins the page that is up.
    desk.looks("lit");
    desk.does({ do: "new" });
    desk.looks("lit", "Apple");
    expect(await pages.ask(asking(), price("Oracle"), "1")).toEqual({ page: "added to this page" });
    expect(desk.titles()).toBe("Apple+Oracle Bitcoin+Tesla");
    // And so is one whose screen left.
    desk.looks("lit");
    desk.does({ do: "new" });
    desk.leave();
    const next = watch();
    next.looks("lit", "Apple");
    expect(await pages.ask(asking(), price("Nvidia"), "1")).toEqual({ page: "added to this page" });
  });

  it("begin with one by voice, which is for what is asked for within two minutes", async () => {
    const { at, pages, watch } = setUp(undefined, 4);
    const desk = watch();
    const says = (command: PageCommand) => pages.said(DESK, "default", command);
    desk.looks("lit");
    await pages.ask(asking(), price("Apple"), "1");
    desk.looks("lit", "Apple");
    expect(pages.means(DESK, "default", { do: "new" })).toBe(true);
    expect(says({ do: "new" })).toEqual({ done: "goes on a new page" });
    // A glass that turns meanwhile does not end it: nothing empty is there to be left.
    desk.looks("lit");
    desk.looks("lit", "Apple");
    expect(await pages.ask(asking(), price("Bitcoin"), "1")).toEqual({ page: "added" });
    desk.looks("lit", "Apple");
    says({ do: "new" });
    at.now += 121_000;
    expect(await pages.ask(asking(), price("Tesla"), "1")).toEqual({ page: "added to this page" });
    // Six are the most.
    for (const title of ["Oracle", "Nvidia", "Intel", "Cisco"]) {
      says({ do: "new" });
      await pages.ask(asking(), price(title), "1");
    }
    expect(desk.got.list?.pages).toHaveLength(6);
    expect(says({ do: "new" })).toEqual({ done: "no new page" });
    expect(desk.does({ do: "new" })).toBe(false);
  });

  it("have one more by voice on small glass, however many there are: the one used longest ago makes room", async () => {
    const { pages, watch } = setUp();
    const desk = watch();
    desk.looks("lit");
    for (const title of ["Apple", "Bitcoin", "Tesla", "Oracle", "Nvidia", "Intel"]) await pages.ask(asking(), price(title), "1");
    expect(desk.got.list?.pages).toHaveLength(6);
    expect(pages.said(DESK, "default", { do: "new" })).toEqual({ done: "goes on a new page" });
    expect(await pages.ask(asking(), price("Cisco"), "1")).toMatchObject({ page: "added" });
    expect(desk.titles()).toContain("Cisco");
  });

  it("have none for what is typed in the device's chat, or done there by a rule", async () => {
    const { at, pages, watch } = setUp(undefined, 4);
    const desk = watch();
    desk.looks("lit");
    await pages.ask(asking(), price("Apple"), "1");
    desk.looks("lit", "Apple");
    at.began = [["reply", "ui:7"]];
    expect(await pages.saidIn(asking(), { do: "new" })).toMatchObject({ done: "not done" });
    at.began = [["reply", `device:${DESK}:said`]];
    expect(await pages.ask(asking(), price("Bitcoin"), "1")).toEqual({ page: "added to this page" });
  });

  it("are called what somebody calls them, which is a name of theirs from then on, also after a restart", async () => {
    const directory = directories.create();
    const { pages, watch } = setUp(directory, 4);
    const desk = watch();
    const says = (command: PageCommand) => pages.said(DESK, "default", command);
    desk.looks("lit");
    expect(says({ do: "name", name: "Money" })).toEqual({ done: "no name" });
    await pages.ask(asking(), price("Apple"), "1");
    desk.looks("lit", "Apple");
    await pages.ask(asking(), price("Bitcoin"), "1");
    expect(says({ do: "name", name: "Money" })).toEqual({ done: "called", page: "Money" });
    expect(desk.got.list?.pages).toMatchObject([{ name: "Money" }]);
    // Whatever a model writes, it is one line that a screen can be told.
    expect(says({ do: "name", name: " My\n\tmoney\u0007 " })).toEqual({ done: "called", page: "My money" });
    expect(says({ do: "name", name: "\n\u0007" })).toEqual({ done: "no name" });
    for (const { name } of desk.got.list?.pages ?? []) expect(DevicePageNameSchema.safeParse(name).success).toBe(true);
    // Longer than a page has room for.
    expect(says({ do: "name", name: "All that I want to know of money" })?.page?.length).toBeLessThanOrEqual(24);
    says({ do: "name", name: "Money" });
    const next = setUp(directory, 4);
    const again = next.watch();
    again.looks("lit");
    expect(again.got.list?.pages).toMatchObject([{ name: "Money" }]);
    // Said by its name, all of it goes; and back with its name.
    expect(next.pages.means(DESK, "default", { do: "remove", called: "money" })).toBe(true);
    expect(next.pages.said(DESK, "default", { do: "remove", called: "money" })).toEqual({ done: "removed", page: "Money" });
    expect(again.titles()).toBe("");
    expect(next.pages.said(DESK, "default", { do: "back" })).toEqual({ done: "back", page: "Money" });
    expect(again.titles()).toBe("Apple+Bitcoin");
    // A name that is no name any more is left out, and no page with it.
    const file = join(namedDeviceStateFolder(directory, DESK), "pages.json");
    writeFileSync(file, readFileSync(file, "utf8").replace('"Money"', String.raw`"Mo\nney"`));
    const third = setUp(directory, 4).watch();
    third.looks("lit");
    expect([third.titles(), third.got.list?.pages[0]?.name]).toEqual(["Apple+Bitcoin", undefined]);
  });

  it.each([
    ["The kids", "Remove the kids", "en"],
    ["Home page", "Remove Home page", "en"],
    ["The weather", "Delete the weather", "en"],
    ["Времето в Рим", "Махни времето в Рим", "bg"],
  ] as const)("called %s go when somebody says so", async (name, says, locale) => {
    const { pages, watch } = setUp(undefined, 4);
    const desk = watch();
    desk.looks("lit");
    await pages.ask(asking(), price("Apple"), "1");
    desk.looks("lit", "Apple");
    pages.said(DESK, "default", { do: "name", name });
    const command = matchPageCommand(says, locale);
    if (command === undefined) throw new Error("it is no command");
    expect(pages.means(DESK, "default", command)).toBe(true);
    expect(pages.said(DESK, "default", command)).toEqual({ done: "removed", page: name });
  });

  it("are the same on each screen of a device, and what is read is what is looked at on any", async () => {
    const { pages, watch, reads, timers } = setUp();
    const [wall, desk] = [watch("default", { by: { on: "wall" }, holds: 6 }), watch("default", { by: { on: "desk" }, holds: 4 })];
    wall.looks("lit");
    desk.looks("lit");
    for (const title of ["Apple", "Bitcoin", "Tesla", "Oracle", "Nvidia"]) {
      await pages.ask(asking(), price(title), "1");
      wall.looks("lit", "Apple");
      desk.looks("dark");
    }
    // A page has room for as much as the smaller of them shows.
    expect([wall.titles(), desk.titles()]).toEqual(Array(2).fill("Apple+Oracle+Bitcoin+Tesla Nvidia"));
    expect(timers.size).toBe(1);
    // "This page" is the one on the screen where something was looked at last.
    desk.looks("lit", "Nvidia");
    expect(pages.said(DESK, "default", { do: "remove" })).toEqual({ done: "removed", page: "Nvidia" });
    expect(wall.titles()).toBe("Apple+Oracle+Bitcoin+Tesla");
    // An empty page is that of one screen: the other, looked at meanwhile, does not end it.
    desk.looks("lit");
    desk.does({ do: "new" });
    wall.looks("lit", "Apple");
    expect(await pages.ask(asking(), price("Intel"), "1")).toEqual({ page: "added" });
    // One that leaves takes nothing of the other's with it, and leaves its room.
    desk.leave();
    wall.looks("lit", "Apple");
    expect(await pages.ask(asking(), price("Cisco"), "1")).toEqual({ page: "added to this page" });
    wall.leave();
    expect([timers.size, pages.has(DESK)]).toEqual([0, false]);
    expect(reads.length).toBeLessThan(6);
  });

  it("are read for whichever of its screens they are looked at on, and for no other", async () => {
    const { at, pages, watch, reads, timers, settles } = setUp(undefined, 1);
    const [wall, desk] = [watch("default", { by: { on: "wall" } }), watch("default", { by: { on: "desk" } })];
    wall.looks("lit");
    desk.looks("lit");
    for (const title of ["Apple", "Nvidia", "Tesla"]) await pages.ask(asking(), price(title), "1");
    const passes = async (): Promise<readonly string[]> => {
      reads.length = 0;
      at.now += 16_000;
      for (const timer of [...timers]) {
        timers.delete(timer);
        timer.act();
      }
      await settles();
      return reads.toSorted();
    };
    wall.looks("dark");
    desk.looks("lit", "Nvidia");
    await passes();
    expect(await passes()).toEqual(["NVIDIA"]);
    wall.looks("lit", "Apple");
    await passes();
    expect(await passes()).toEqual(["APPLE", "NVIDIA"]);
  });

  it("are listed, named and removed by whoever looks after the device, which lights nothing", async () => {
    const { at, pages, watch } = setUp(undefined, 4);
    const desk = watch();
    expect(pages.shown(DESK)).toEqual({ pages: [], connected: true });
    expect(pages.change(DESK, 1, "remove")).toBe(false);
    desk.looks("lit");
    await pages.ask(asking(), price("Apple"), "1");
    desk.looks("lit", "Apple");
    pages.said(DESK, "default", { do: "new" });
    await pages.ask(asking(), price("Bitcoin"), "1");
    pages.said(DESK, "default", { do: "keep", called: "bitcoin" });
    const [first, second] = pages.shown(DESK).pages.map(({ id }) => id);
    if (first === undefined || second === undefined) throw new Error("there are two pages");
    desk.looks("dark");
    expect(pages.change(DESK, first, { name: " My\nmoney " })).toBe(true);
    expect(pages.shown(DESK)).toEqual({
      pages: [
        { id: first, name: "My money", on: [{ kind: "price", title: "Apple" }] },
        { id: second, on: [{ kind: "price", title: "Bitcoin" }], rests: true },
      ],
      connected: true,
    });
    expect(desk.got.list?.pages[0]?.name).toBe("My money");
    expect(desk.got.list?.go).toBeUndefined();
    expect(pages.change(DESK, first, { name: null })).toBe(true);
    expect(pages.shown(DESK).pages[0]).toEqual({ id: first, on: [{ kind: "price", title: "Apple" }] });
    expect(pages.change(DESK, second, "remove")).toBe(true);
    expect(desk.titles()).toBe("Apple");
    expect([desk.got.list?.go, desk.got.list?.rest]).toEqual([undefined, undefined]);
    // A name of nothing is none, and takes none away.
    expect(pages.change(DESK, first, { name: " \u0001 " })).toBe(false);
    expect(pages.change(DESK, second, "remove")).toBe(false);
    expect(pages.change(DESK, second, { name: "Gone" })).toBe(false);
    // Whoever is at the device can have it back.
    expect(pages.said(DESK, "default", { do: "back" })).toMatchObject({ done: "back" });
    expect(desk.got.list?.rest).toBe(second);
    desk.leave();
    expect(pages.shown(DESK)).toMatchObject({ pages: [{}, {}], connected: false });
    // Of one who may not act there any more nothing is said, and nothing changed.
    at.allowed = false;
    expect(pages.shown(DESK).pages).toEqual([]);
    expect(pages.change(DESK, first, "remove")).toBe(false);
  });

  it("are those of the owner's own device in Home, for what is said to it alone", async () => {
    const directory = directories.create();
    const { at, pages, watch } = setUp(directory, 4);
    const own = watch("default", { device: OWN_DEVICE });
    own.looks("lit");
    // Typed in Home, by somebody who looks at that: nothing goes on the screen, and nothing is said of one.
    at.began = [["reply", "ui:7"]];
    expect(await pages.ask(asking("home"), price("Apple"), "1")).toBeUndefined();
    // A named device's words are none of its own.
    at.began = [["reply", `device:${DESK}:said`]];
    expect(await pages.ask(asking("home"), price("Apple"), "1")).toBeUndefined();
    at.began = [["reply", "device:9f1c"]];
    expect(await pages.ask(asking("home"), price("Apple"), "1")).toEqual({ page: "added" });
    expect(own.titles()).toBe("Apple");
    expect(statSync(join(directory, "device-state", "pages.json")).mode & 0o777).toBe(0o600);
    // Another person's Home is not this screen's.
    const other = { ...asking("home"), principalId: "guest" } as InvocationContext;
    expect(await pages.ask(other, price("Bitcoin"), "1")).toBeUndefined();
    expect(pages.has(OWN_DEVICE)).toBe(true);
    expect(pages.has(DESK)).toBe(false);
    // One who may not act here any more holds it from nobody: it begins anew.
    at.allowed = (principalId) => principalId === "guest";
    expect(await pages.ask(other, price("Bitcoin"), "1")).toEqual({ page: "added" });
    expect(own.titles()).toBe("Bitcoin");
  });
});
