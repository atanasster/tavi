import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import type { DeviceArrange, DeviceFill, DevicePages, DeviceSeen, InvocationContext, AdmissionRecord, TaskRecord } from "@tavi/contracts";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { namedDeviceStateFolder } from "../../src/features/device/named.js";
import { createDevicePages, type PageKind } from "../../src/features/device/pages.js";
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
  };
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
    fill: ({ value }) =>
      value === undefined ? undefined : { at: at.traded ?? Math.floor(at.now / 1_000), state: "live", price: { value } },
  };
  const pages = createDevicePages({
    dataDirectory: directory,
    tasks: {
      get: async (id) => CHATS[id] as TaskRecord | undefined,
      listAdmissions: async () => at.began.map(([kind, operationKey]) => ({ kind, operationKey })) as unknown as readonly AdmissionRecord[],
    },
    kinds: { price: prices as PageKind<unknown> },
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
    warn: (message) => {
      throw new Error(message);
    },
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
  return { at, directory, pages, reads, settles, timers, watch };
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
