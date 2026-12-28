import type { DevicePages, DeviceSeen, LinkServerMessage } from "@tavi/contracts";
import { waitFor } from "@tavi/test-support";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { describe, expect, it } from "vitest";

import { boardPages } from "../../src/features/door/board-pages.js";
import type { Screen } from "../../src/features/door/screens.js";
import { greenhouse, joined } from "../support/door-home.js";
import { dialDoor, type LinkClient } from "../support/link-client.js";
import { quoted, quotedPrices } from "../support/quoted-prices.js";

/** The pages a person asked a device for, between its boards and its owner. */

const page = (id: number, title: string) => ({ id, on: [{ id: id + 100, kind: "price" as const, title, deep: 0 }] });
const fill = (id: number, value = "1") => ({ id, at: 1_796_544_000, state: "live" as const, price: { value } });

/** The door's part alone, with an owner that may be away. */
function device() {
  const owner = { away: false, taken: true, refuses: 0 };
  const at = { now: 0 };
  const asked: { readonly action: string; readonly [field: string]: unknown }[] = [];
  const log: string[] = [];
  const boards: (Screen & { readonly got: LinkServerMessage[] })[] = [];
  const pages = boardPages({
    screens: () => boards,
    ask: (async (payload: (typeof asked)[number]) => {
      if (owner.away) return undefined;
      if (payload.action === "arrange" && owner.refuses > 0) return void (owner.refuses -= 1);
      asked.push(payload);
      return { taken: owner.taken };
    }) as never,
    log: (line) => void log.push(line),
    nowMs: () => at.now,
    retryMs: 5,
  });
  pages.again();
  const joins = (has = true) => {
    const got: LinkServerMessage[] = [];
    const board = { got, shows: (kind: string) => has && kind === "pages", send: (message: LinkServerMessage) => got.push(message) > 0 };
    boards.push(board as never);
    return board as unknown as (typeof boards)[number];
  };
  const leaves = (board: Screen): void => {
    boards.splice(boards.indexOf(board as never), 1);
    pages.left();
  };
  const owns = (list: DevicePages): void => pages.pages({ kind: "device.pages", ...list } as never);
  const fills = (one: ReturnType<typeof fill>): void => pages.fill({ kind: "device.fill", fill: one } as never);
  const looks = (board: Screen, light: DeviceSeen["light"], ...things: number[]): boolean =>
    pages.seen(board, { type: "seen", things, light });
  const did = (action: string) => asked.filter((one) => one.action === action);
  return { at, owner, asked, log, pages, joins, leaves, owns, fills, looks, did };
}

describe("the pages of a device, at the door", () => {
  it("say which rooms are looked at on the boards that are lit, each once", async () => {
    const { joins, pages, did } = device();
    const [near, far] = [joins(), joins()];
    const at = (board: Screen, light: DeviceSeen["light"], ...rooms: readonly string[]) =>
      pages.seen(board, { type: "seen", things: [], light, ...(rooms.length === 0 ? {} : { home: rooms.map((room) => ({ room })) }) });
    const last = async () => {
      await new Promise((resolve) => void setImmediate(resolve));
      return did("seen").at(-1);
    };
    at(near, "lit", "Balcony");
    expect(await last()).toEqual({ action: "seen", things: [], light: "lit", home: [{ room: "Balcony" }] });
    at(far, "dimmed", "Hall");
    expect(await last()).toMatchObject({ home: [{ room: "Balcony" }] });
    at(far, "lit", "Hall", "Balcony");
    expect(await last()).toMatchObject({ home: [{ room: "Balcony" }, { room: "Hall" }] });
    at(near, "lit");
    at(far, "lit");
    expect(await last()).toEqual({ action: "seen", things: [], light: "lit" });
  });

  it("are as old as they are for a board that comes later: what it is sent once more is not new", async () => {
    const { at, joins, owns, fills, looks } = device();
    owns({ pages: [page(1, "Apple"), page(2, "Tesla")] });
    fills(fill(101));
    fills({ ...fill(102), state: "closed" as never });
    const states = (): unknown[] => {
      const board = joins();
      looks(board, "lit", 101);
      return board.got.flatMap((one) => (one.type === "fill" ? [one.state] : []));
    };
    at.now = 89_000;
    expect(states()).toEqual(["live", "closed"]);
    at.now = 91_000;
    expect(states()).toEqual(["paused", "closed"]);
    at.now = 16 * 60_000;
    expect(states()).toEqual(["paused", "paused"]);
  });

  it("go to a board once it said what it shows, whole, and a page to go to once", async () => {
    const { joins, owns, fills, looks } = device();
    owns({ pages: [page(1, "Apple")], go: 1 });
    fills(fill(101));
    const board = joins();
    const plain = joins(false);
    expect(board.got).toEqual([]);
    expect(looks(board, "lit")).toBe(true);
    expect(looks(plain, "lit")).toBe(false);
    // It was asked for before this board was here: nothing jumps there.
    expect(board.got).toEqual([
      { type: "pages", n: 0, of: 1, pages: [page(1, "Apple")] },
      { type: "fill", ...fill(101) },
    ]);
    owns({ pages: [page(1, "Apple"), page(2, "Bitcoin")], go: 2, rest: 1 });
    expect(board.got.at(-1)).toMatchObject({ type: "pages", go: 2, rest: 1 });
    looks(board, "lit", 102);
    expect(board.got).toHaveLength(3);
    const second = joins();
    looks(second, "lit");
    // What is no more is told to no board that comes later.
    expect(second.got.filter(({ type }) => type === "fill")).toHaveLength(1);
    owns({ pages: [] });
    const third = joins();
    looks(third, "lit");
    expect(third.got).toEqual([{ type: "pages", n: 0, of: 1, pages: [] }]);
    expect(plain.got).toEqual([]);
  });

  it("are looked at on all of its boards together, and on none that is dark or gone", async () => {
    const { joins, leaves, looks, did } = device();
    const [one, other] = [joins(), joins()];
    looks(one, "lit", 101);
    looks(other, "dimmed", 101, 102);
    const last = () => did("seen").at(-1);
    await waitFor(() => (last()?.["things"] as number[] | undefined)?.length === 2);
    expect(last()).toEqual({ action: "seen", things: [101, 102], light: "lit" });
    looks(one, "dark", 101);
    await waitFor(() => last()?.["light"] === "dimmed");
    looks(other, "dark", 102);
    await waitFor(() => last()?.["light"] === "dark");
    expect(last()?.["things"]).toEqual([]);
    looks(one, "lit", 101);
    await waitFor(() => last()?.["light"] === "lit");
    leaves(one);
    await waitFor(() => last()?.["light"] === "dark");
    const said = did("seen").length;
    looks(other, "dark", 102);
    await new Promise((resolve) => setImmediate(resolve));
    expect(did("seen")).toHaveLength(said);
  });

  it("are changed at a board in the order it was done, also with nobody there to take it, and no older list comes between", async () => {
    const { owner, pages, joins, owns, looks, did, log } = device();
    const board = joins();
    owns({ pages: [page(1, "Apple"), page(2, "Bitcoin")] });
    looks(board, "lit", 101);
    await waitFor(() => did("seen").length === 1);
    owner.away = true;
    pages.lost();
    expect(pages.arrange(board, { type: "arrange", do: "remove", page: 1 })).toBe(true);
    pages.arrange(board, { type: "arrange", do: "remove", page: 2 });
    expect(pages.arrange(joins(false), { type: "arrange", do: "back" })).toBe(false);
    const before = board.got.length;
    // The owner comes back, and says first what it had.
    owns({ pages: [page(1, "Apple"), page(2, "Bitcoin")], go: 2 });
    expect(board.got).toHaveLength(before);
    owner.away = false;
    pages.again();
    owns({ pages: [] });
    await waitFor(() => board.got.length > before);
    expect(did("arrange")).toEqual([
      { action: "arrange", do: "remove", page: 1 },
      { action: "arrange", do: "remove", page: 2 },
    ]);
    expect(board.got.slice(before).map((message) => "pages" in message && message.pages)).toEqual([[]]);
    // It is told again what is looked at: the owner began anew.
    expect(did("seen")).toHaveLength(2);
    owner.taken = false;
    pages.arrange(board, { type: "arrange", do: "back" });
    await waitFor(() => log.length === 1);
    owner.away = true;
    pages.lost();
    for (let n = 0; n < 17; n += 1) pages.arrange(board, { type: "arrange", do: "remove", page: n + 1 });
    owner.away = false;
    pages.again();
    await waitFor(() => did("arrange").length === 19);
    expect(did("arrange")[3]).toMatchObject({ page: 2 });
    // Nothing in the log says what was on them.
    expect(log.join("\n")).not.toMatch(/Apple|Bitcoin|\d/u);
  });
});

const FILLED = ["pages", "fill"];
describe("what is on the pages of a device, at the door", () => {
  const set = () => {
    const has = device();
    const board = has.joins();
    has.owns({ pages: [page(1, "Apple")] });
    has.fills(fill(101));
    has.looks(board, "lit", 101);
    const kinds = (from: number) => board.got.slice(from).map(({ type }) => type);
    return { ...has, board, kinds };
  };

  it("comes after the list that has it, also when a page is put back", async () => {
    const { pages, board, owns, fills, kinds, did } = set();
    owns({ pages: [] });
    const before = board.got.length;
    pages.arrange(board, { type: "arrange", do: "back", page: 1 });
    // The owner tells both before it answers.
    owns({ pages: [page(1, "Apple")] });
    fills(fill(101));
    expect(board.got).toHaveLength(before);
    await waitFor(() => board.got.length > before);
    expect(kinds(before)).toEqual(FILLED);
    expect(did("arrange")).toHaveLength(1);
    // And as a board says at once what was done while it was away.
    const second = device();
    second.owns({ pages: [page(1, "Apple"), page(2, "Tesla")] });
    second.fills(fill(101));
    const late = second.joins();
    second.pages.arrange(late, { type: "arrange", do: "remove", page: 2 });
    second.looks(late, "lit", 101);
    await waitFor(() => late.got.length > 0);
    expect(late.got.map(({ type }) => type)).toEqual(FILLED);
  });

  it("is not held up by an owner that does not answer once, or that never takes it", async () => {
    const { pages, board, owns, owner, did, log } = set();
    owner.refuses = 1;
    pages.arrange(board, { type: "arrange", do: "remove", page: 1 });
    await waitFor(() => did("arrange").length === 1);
    expect(log).toEqual([]);
    owner.refuses = 3;
    pages.arrange(board, { type: "arrange", do: "back" });
    owns({ pages: [page(1, "Apple"), page(2, "Tesla")] });
    await waitFor(() => log.length === 1);
    expect(board.got.findLast(({ type }) => type === "pages")).toMatchObject({ pages: [{ id: 1 }, { id: 2 }] });
    expect(did("arrange")).toHaveLength(1);
    // What came too fast to be taken is put right.
    const before = board.got.length;
    pages.missed(board);
    expect(board.got.length).toBeGreaterThan(before);
  });

  it("is gone to only for whoever has just asked for it", async () => {
    const { at, pages, board, owns, owner } = set();
    const both = { pages: [page(1, "Apple"), page(2, "Tesla")] };
    const goes = () => board.got.flatMap((one) => ("go" in one && one.go !== undefined ? [one.go] : []));
    // The owner goes away before it took what was done, and is back an hour later.
    owner.away = true;
    pages.arrange(board, { type: "arrange", do: "take", thing: 9 });
    owns({ ...both, go: 2 });
    pages.lost();
    at.now += 3_600_000;
    owner.away = false;
    pages.again();
    await waitFor(
      () =>
        board.got.findLast(({ type }) => type === "pages")?.type === "pages" &&
        board.got.some((one) => JSON.stringify(one).includes("Tesla")),
    );
    expect(goes()).toEqual([]);
    // Within a moment it is.
    owner.refuses = 1;
    pages.arrange(board, { type: "arrange", do: "take", thing: 9 });
    owns({ ...both, go: 2 });
    await waitFor(() => goes().length === 1);
    owner.refuses = 1;
    pages.arrange(board, { type: "arrange", do: "take", thing: 9 });
    owns({ ...both, go: 1 });
    at.now += 10_000;
    const before = board.got.length;
    await waitFor(() => board.got.length > before);
    expect(goes()).toEqual([2]);
  });

  it("is not turned back by a swap whose answer was lost", async () => {
    const { pages, board, asked, owner } = set();
    owner.refuses = 1;
    pages.arrange(board, { type: "arrange", do: "swap", thing: 1, with: 2 });
    pages.arrange(board, { type: "arrange", do: "take", thing: 9 });
    pages.lost();
    pages.again();
    await waitFor(() => asked.some((one) => one["do"] === "take"));
    expect(asked.some((one) => one["do"] === "swap")).toBe(false);
  });
});

/** What a board shows: the pages it was told last, and what they show. */
const listOn = (
  board: LinkClient,
): readonly { readonly id: number; readonly on: readonly { readonly id: number; readonly title: string }[] }[] =>
  (board.messages.findLast(({ type }) => type === "pages")?.["pages"] ?? []) as never;
const titles = (board: LinkClient): string =>
  listOn(board)
    .map(({ on }) => on.map(({ title }) => title).join("+"))
    .join(" ");
const thingOf = (board: LinkClient, title: string): number =>
  listOn(board)
    .flatMap(({ on }) => on)
    .find((thing) => thing.title === title)?.id ?? 0;
const pageOf = (board: LinkClient, title: string): number => listOn(board).find(({ on }) => on.some((one) => one.title === title))?.id ?? 0;

describe("the pages of a board, with a real server and its door", () => {
  const caps = [{ cap: "text" }, { cap: "pages", holds: 1 }];

  it("are asked for, turned, removed and put back, also over a lost connection, and read only in view", { timeout: 60_000 }, async () => {
    const { reads, reader } = quotedPrices();
    const model = createFixtureModel({ turns: [...quoted("Apple"), ...quoted("Tesla")] });
    const home = await greenhouse(model, undefined, undefined, reader);
    let board = await joined(home, "glass", caps);
    board.send({ type: "seen", things: [], light: "lit" });
    await waitFor(() => board.messages.some(({ type }) => type === "pages"));
    expect(titles(board)).toBe("");

    board.send({ type: "say", id: 1, text: "What does Apple cost?" });
    await waitFor(() => titles(board) === "Apple");
    expect(board.messages.findLast(({ type }) => type === "pages")?.["go"]).toBe(pageOf(board, "Apple"));
    await waitFor(() => board.messages.some((one) => one.type === "fill" && one["id"] === thingOf(board, "Apple")));
    expect(board.messages.findLast(({ type }) => type === "fill")).toMatchObject({ price: { value: "$273.40", change: 12, up: true } });
    await waitFor(() => board.messages.some((one) => one.type === "said" && one["id"] === 1));
    board.send({ type: "say", id: 2, text: "And Tesla?" });
    await waitFor(() => titles(board) === "Apple Tesla");

    // It was read for the answer: turning to it at once reads nothing more.
    const before = reads.length;
    board.send({ type: "seen", things: [thingOf(board, "Apple")], light: "lit" });
    board.send({ type: "seen", things: [thingOf(board, "Tesla")], light: "dark" });
    const [apple, tesla] = [pageOf(board, "Apple"), pageOf(board, "Tesla")];
    board.send({ type: "arrange", do: "remove", page: apple });
    await waitFor(() => titles(board) === "Tesla");
    board.send({ type: "arrange", do: "back", page: apple });
    await waitFor(() => titles(board) === "Apple Tesla");
    expect(reads).toHaveLength(before);

    // The connection is lost, and Tesla removed meanwhile: said as it comes back, before it says what is looked at.
    const token = board.messages.find(({ type }) => type === "paired")?.["token"];
    board.socket.terminate();
    await board.closed;
    board = await dialDoor(home.port, home.root);
    board.send({ type: "hello", link: 1, client: "glass", class: "W", board: "test", caps: caps.length, token });
    for (const capability of caps) board.send({ type: "cap", ...capability });
    await waitFor(() => board.messages.some(({ type }) => type === "welcome"));
    board.send({ type: "arrange", do: "remove", page: tesla });
    board.send({ type: "seen", things: [], light: "lit" });
    await waitFor(() => board.messages.some(({ type }) => type === "pages"));
    // It never had Tesla again.
    expect(board.messages.filter(({ type }) => type === "pages").map((one) => JSON.stringify(one).includes("Tesla"))).toEqual([false]);
    expect(titles(board)).toBe("Apple");
    // It leaves, and a board without pages stays: nothing is read for the one that is away.
    const plain = await joined(home, "plain", [{ cap: "text" }]);
    board.send({ type: "seen", things: [thingOf(board, "Apple")], light: "lit" });
    board.socket.terminate();
    await board.closed;
    const back = await dialDoor(home.port, home.root);
    back.send({ type: "hello", link: 1, client: "glass", class: "W", board: "test", caps: caps.length, token });
    for (const capability of caps) back.send({ type: "cap", ...capability });
    await waitFor(() => back.messages.some(({ type }) => type === "welcome"));
    back.send({ type: "seen", things: [], light: "dark" });
    await waitFor(() => titles(back) === "Apple");
    expect(back.messages.filter(({ type }) => type === "pages").every((one) => one["go"] === undefined)).toBe(true);
    expect(plain.messages.some(({ type }) => type === "pages" || type === "fill")).toBe(false);
    // Another device's chat has no such page.
    expect(board.messages.some(({ type }) => type === "error")).toBe(false);
  });
});
