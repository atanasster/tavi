import {
  LinkServerMessageSchema,
  type ClientEvent,
  type DevicePayload,
  type DeviceSettingsResult,
  type HomeChart,
  type LinkCapabilityKind,
  type LinkServerMessage,
} from "@tavi/contracts";
import { delay, waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { boardScreens, type Screen } from "../../src/features/door/screens.js";

const NOON = Date.parse("2026-07-01T09:00:00.000Z");

/** A device's screens, with an owner that takes what it is told unless it is `away`. */
function device() {
  const asked: DevicePayload[] = [];
  const log: string[] = [];
  const changes = { asks: 0, pages: 0 };
  /** `answer`: what a chart it is asked for is, or undefined as it is away. */
  const owner = { away: false, recorded: true, taken: true, answer: undefined as HomeChart | undefined };
  const wire = { open: true };
  const clock = { ms: 0, wall: NOON };
  const boards: Screen[] = [];
  const screens = boardScreens({
    onCard: () => {},
    onPage: () => void changes.pages++,
    screens: () => boards,
    ask: (async (payload: DevicePayload) => {
      asked.push(payload);
      if (payload.action === "chart") return owner.answer;
      if (payload.action === "switch") return { taken: owner.taken };
      return owner.away ? undefined : { recorded: owner.recorded };
    }) as never,
    log: (line) => log.push(line),
    onAsks: () => void changes.asks++,
    nowMs: () => clock.ms,
    wallMs: () => clock.wall,
  });
  const join = (...kinds: LinkCapabilityKind[]) => joinAs(false, ...kinds);
  /** `any`: its pages of the home have also what Tavi has no word for. */
  const joinAs = (any: boolean, ...kinds: LinkCapabilityKind[]) => joinWith({ any }, ...kinds);
  /** `things`: also what the home draws, and the lights of its room. */
  const joinWith = ({ any = false, things = false }, ...kinds: LinkCapabilityKind[]) => {
    const got: LinkServerMessage[] = [];
    const board = {
      shows: (kind: LinkCapabilityKind) => kinds.includes(kind),
      takesAny: () => any,
      takesThings: () => things,
      send: (message: LinkServerMessage) => {
        expect(LinkServerMessageSchema.safeParse(message).success).toBe(true);
        if (!wire.open) return false;
        got.push(message);
        return true;
      },
    };
    boards.push(board);
    screens.joined(board);
    return { board, got };
  };
  const event = (kind: string, more: object): void => screens.event({ kind, ...more } as unknown as ClientEvent);
  const settings = (timezone = "Europe/Sofia", language = "bg"): void =>
    screens.settings({ language, device: { timezone } } as unknown as DeviceSettingsResult);
  /** What a press of the confirm button `agoMs` ago says yes to. */
  const press = (agoMs = 0) => screens.confirmAt(clock.ms - agoMs);
  const pass = (ms: number): void => {
    clock.ms += ms;
    clock.wall += ms;
  };
  return { screens, asked, log, changes, owner, wire, clock, join, joinAs, joinWith, event, settings, pass, press };
}

const NOTICE = {
  noticeId: "fire-0001",
  notice: "reminder",
  say: "Call Ana.",
  text: "Call\n Ana",
  lang: "en",
  dueAt: new Date(NOON).toISOString(),
};
const ASK = { cardId: "card-0001", card: "ask", title: "Open the door?", say: "Open the door?", lang: "en", seconds: 60 };

describe("the time on a board", () => {
  it("is the household's, told once it is known, each hour, and when it is another", () => {
    const { screens, join, settings, pass, clock } = device();
    const { got } = join("clock");
    const other = join("text");
    expect(got).toEqual([]);
    settings();
    const first = { type: "clock", unix: NOON / 1_000, offsetMin: 180, lang: "bg" };
    expect(got).toEqual([first]);
    pass(59 * 60_000);
    screens.tellTime();
    expect(got).toHaveLength(1);
    pass(60_000);
    screens.tellTime();
    expect(got.at(-1)).toEqual({ ...first, unix: NOON / 1_000 + 3_600 });
    settings("Europe/London", "en");
    expect(got.at(-1)).toMatchObject({ offsetMin: 60, lang: "en" });
    clock.wall += 5_000;
    screens.tellTime();
    expect(got).toHaveLength(4);
    expect(other.got).toEqual([]);
  });
});

describe("a reminder on a board", () => {
  it("is shown, is said by that, and is answered there", async () => {
    const { screens, asked, join, event } = device();
    const { board, got } = join("remind");
    const plain = join("card");
    event("device.notice", NOTICE);
    expect(got).toEqual([{ type: "remind", id: "fire-0001", text: "Call Ana", due: NOON / 1_000 }]);
    expect(screens.answer(board, { type: "answer", id: "fire-0001", answer: "later" })).toBe(true);
    expect(screens.answer(plain.board, { type: "answer", id: "fire-0001", answer: "done" })).toBe(false);
    await waitFor(() => asked.length === 2);
    expect(asked).toEqual([
      { action: "notice", noticeId: "fire-0001", answer: "said" },
      { action: "notice", noticeId: "fire-0001", answer: "later" },
    ]);
    expect(plain.got).toEqual([]);
    event("device.notice", { ...NOTICE, text: "🙂".repeat(90) });
    expect(got.at(-1)).toMatchObject({ text: `${"🙂".repeat(79)}…` });
  });

  it("waits for a screen that is away, but not for hours", async () => {
    const { asked, join, event, pass } = device();
    event("device.notice", NOTICE);
    event("device.notice", { ...NOTICE, noticeId: "fire-0002", dueAt: new Date(NOON - 5 * 3_600_000).toISOString() });
    pass(2 * 3_600_000);
    expect(asked).toEqual([]);
    const { got } = join("remind");
    expect(got.map((message) => "id" in message && message.id)).toEqual(["fire-0001"]);
    await waitFor(() => asked.length === 1);
    expect(join("remind").got).toEqual([]);
  });

  it("waits when the board it was sent to is gone, and makes room for new ones by letting the oldest go", async () => {
    const { asked, wire, join, event } = device();
    join("remind");
    wire.open = false;
    for (let n = 10; n < 27; n += 1) event("device.notice", { ...NOTICE, noticeId: `fire-00${String(n)}` });
    expect(asked).toEqual([]);
    wire.open = true;
    const { got } = join("remind");
    expect(got.map((message) => "id" in message && message.id)).toEqual(Array.from({ length: 16 }, (_, n) => `fire-00${String(n + 11)}`));
  });

  it("keeps the newest answers when many are refused", async () => {
    const { screens, asked, owner, join, settings } = device();
    const { board } = join("remind");
    owner.away = true;
    for (let n = 10; n < 27; n += 1) screens.answer(board, { type: "answer", id: `fire-00${String(n)}`, answer: "done" });
    await waitFor(() => asked.length >= 16);
    await new Promise((resolve) => setImmediate(resolve));
    expect(screens.owes()).toBe(true);
    asked.length = 0;
    owner.away = false;
    settings();
    await waitFor(() => !screens.owes());
    expect(asked).toHaveLength(16);
    expect(asked.at(-1)).toMatchObject({ noticeId: "fire-0026" });
  });

  it("keeps its answer for an owner that is away", async () => {
    const { screens, asked, owner, join, event, settings } = device();
    const { board } = join("remind");
    event("device.notice", NOTICE);
    await waitFor(() => asked.length === 1);
    owner.away = true;
    screens.answer(board, { type: "answer", id: "fire-0001", answer: "done" });
    await waitFor(() => asked.length === 2);
    owner.away = false;
    settings();
    await waitFor(() => asked.length === 3);
    expect(asked.at(-1)).toEqual({ action: "notice", noticeId: "fire-0001", answer: "done" });
    settings();
    await new Promise((resolve) => setImmediate(resolve));
    expect(asked).toHaveLength(3);
  });
});

describe("a yes from the confirm button", () => {
  it("is to a card that asks, once a person can have read it, and to none of what cannot be undone", async () => {
    const { screens, asked, changes, join, event, pass, press } = device();
    event("device.card", ASK);
    // Nobody was shown it.
    expect(screens.asks()).toBe(false);
    join("card");
    event("device.card", { ...ASK, cardId: "card-0002", card: "careful" });
    pass(1_000);
    expect([screens.asks(), press()]).toEqual([false, undefined]);
    event("device.card", { ...ASK, cardId: "card-0003" });
    expect(screens.asks()).toBe(true);
    pass(299);
    press()?.();
    expect(asked).toEqual([]);
    pass(1);
    // One made while there was no card to say yes to is an ordinary press, and one that was too soon stays that.
    expect(press(301)).toBeUndefined();
    press(1)?.();
    expect(asked).toEqual([]);
    const [first, second] = [press(), press()];
    first?.();
    second?.();
    expect(asked).toEqual([{ action: "card", cardId: "card-0003", answer: "yes" }]);
    // Three came, one was answered, and a screen came to the first: each was another card than the last.
    expect([screens.asks(), changes.asks]).toEqual([false, 5]);
    event("device.card", { ...ASK, cardId: "card-0004", seconds: 5 });
    pass(5_000);
    expect([screens.asks(), press(), asked.length]).toEqual([false, undefined, 1]);
  });

  it("is to the card that was up as the button was pressed, and to none that took its place", () => {
    const { asked, join, event, pass, press } = device();
    join("card");
    event("device.card", ASK);
    pass(1_000);
    const yes = press();
    event("device.card", { ...ASK, cardId: "card-0002" });
    pass(1_000);
    yes?.();
    expect(asked).toEqual([]);
  });

  it("waits until a card that came with no screen there has been on one for long enough", () => {
    const { asked, join, event, pass, press } = device();
    event("device.card", ASK);
    pass(10_000);
    join("card");
    press()?.();
    pass(200);
    // It is on a screen already: another one changes nothing.
    join("card");
    pass(100);
    expect(asked).toEqual([]);
    press()?.();
    expect(asked).toHaveLength(1);
  });
});

describe("a card on a board", () => {
  it("is shown to each screen for cards, a late one for what is left of it, and answered once", async () => {
    const { screens, asked, join, event, pass } = device();
    const first = join("card");
    event("device.card", ASK);
    pass(20_500);
    const second = join("card");
    const shown = { type: "card", id: "card-0001", card: "ask", title: "Open the door?" };
    expect(first.got).toEqual([{ ...shown, seconds: 60 }]);
    expect(second.got).toEqual([{ ...shown, seconds: 39 }]);
    expect(screens.answer(join("remind").board, { type: "answer", id: "card-0001", answer: "yes" })).toBe(false);
    screens.answer(second.board, { type: "answer", id: "card-0002", answer: "yes" });
    screens.answer(second.board, { type: "answer", id: "card-0001", answer: "yes" });
    screens.answer(first.board, { type: "answer", id: "card-0001", answer: "no" });
    expect(first.got.at(-1)).toEqual({ type: "card", id: "card-0001", card: "gone" });
    await waitFor(() => asked.length === 1);
    expect(asked).toEqual([{ action: "card", cardId: "card-0001", answer: "yes" }]);
  });

  it("goes as the owner says, or as the owner goes, and its answer is kept for nobody", () => {
    const { screens, asked, join, event } = device();
    const { board, got } = join("card");
    event("device.card", ASK);
    event("device.card", { cardId: "card-0009", card: "gone", lang: "en" });
    expect(got).toHaveLength(1);
    event("device.card", { cardId: "card-0001", card: "gone", lang: "en" });
    expect(got.at(-1)).toMatchObject({ card: "gone" });
    event("device.card", ASK);
    screens.lost();
    expect(got.at(-1)).toMatchObject({ card: "gone" });
    screens.answer(board, { type: "answer", id: "card-0001", answer: "yes" });
    expect(asked).toEqual([]);
  });

  it("is not shown cut short", () => {
    const { log, join, event } = device();
    const { got } = join("card");
    event("device.card", { ...ASK, title: "Open\nthe door?" });
    expect(got).toEqual([]);
    expect(log).toEqual(["a card came that no board can show whole; what it asks waits in the app"]);
  });
});

describe("numbers kept in view", () => {
  it("are shown as they change, to a board that comes later too, and as old with the owner away", () => {
    const { screens, join, event } = device();
    const { got } = join("live");
    const at = new Date(NOON).toISOString();
    const apple = { title: "AAPL", value: "201.10", state: "live", at };
    event("device.live", {
      numbers: [
        { ...apple, change: "1.2", up: true },
        { ...apple, value: "a\nb" },
      ],
    });
    const shown = { title: "AAPL", value: "201.10", change: "1.2", up: true, state: "live", at: NOON / 1_000 };
    expect(got).toEqual([{ type: "live", numbers: [shown] }]);
    expect(join("live").got).toEqual(got);
    screens.lost();
    screens.lost();
    expect(got).toHaveLength(2);
    expect(got.at(-1)).toEqual({ type: "live", numbers: [{ ...shown, state: "paused" }] });
    event("device.live", { numbers: [] });
    expect(got.at(-1)).toEqual({ type: "live", numbers: [] });
    expect(join("live").got).toEqual([]);
  });
});

describe("the home's sensors", () => {
  const AT = NOON / 1_000;
  const kitchen = { name: "Kitchen", picture: "pot", temperature: 21.4, humidity: 48, who: "nobody" };
  const home = {
    rooms: [kitchen],
    doors: [{ name: "Front door", open: true, since: AT - 300 }],
    alarms: [
      { name: "Sink", is: "water", state: "fine", heard: AT - 600 },
      { name: "Boiler", is: "co", state: "alarm", heard: AT - 600, since: AT - 60 },
    ],
  };

  it("go to the boards that have pages for them, whole, and to one that comes later", () => {
    const { join, event } = device();
    const { got } = join("home");
    const other = join("live").got;
    // Nobody has said how the home is, and the board may still show what it was sent before this door was started.
    expect(got).toEqual([{ type: "home", n: 0, of: 1 }]);
    event("device.home", home);
    expect(got.slice(1)).toEqual([{ type: "home", n: 0, of: 1, ...home }]);
    expect(join("home").got).toEqual(got.slice(1));
    // Nothing is shown any more.
    event("device.home", { rooms: [], doors: [], alarms: [] });
    expect(got.at(-1)).toEqual({ type: "home", n: 0, of: 1 });
    expect(join("home").got).toEqual([{ type: "home", n: 0, of: 1 }]);
    expect(other).toEqual([]);
  });

  it("go in pieces that a board has room for, with nothing left out", () => {
    const { join, event } = device();
    const { got } = join("home");
    const many = {
      rooms: Array.from({ length: 12 }, (_, n) => ({ ...kitchen, name: `${"щ".repeat(30)}${String(n + 10)}`, lost: { temperature: AT } })),
      doors: Array.from({ length: 16 }, (_, n) => ({ name: `${"щ".repeat(30)}${String(n + 10)}`, open: false, lost: AT })),
      alarms: Array.from({ length: 16 }, (_, n) => ({ name: `Sensor ${String(n)}`, is: "smoke", state: "lost", heard: 0, battery: 3 })),
    };
    event("device.home", many);
    const pieces = got.slice(1) as Extract<LinkServerMessage, { readonly type: "home" }>[];
    expect(pieces.length).toBeGreaterThan(3);
    pieces.forEach((piece, n) => {
      expect(piece).toMatchObject({ n, of: pieces.length });
      expect(Buffer.byteLength(JSON.stringify(piece))).toBeLessThanOrEqual(1_024);
    });
    expect({
      rooms: pieces.flatMap(({ rooms = [] }) => rooms),
      doors: pieces.flatMap(({ doors = [] }) => doors),
      alarms: pieces.flatMap(({ alarms = [] }) => alarms),
    }).toEqual(many);
  });

  it("say once, with the first piece, what is comfortable, also while the owner is away", () => {
    const { screens, join, event } = device();
    const { got } = join("home");
    const comfortable = { temperature: [18, 22.5] };
    event("device.home", { ...home, comfortable });
    expect(got.at(-1)).toEqual({ type: "home", n: 0, of: 1, ...home, comfortable });
    screens.lost();
    expect(got.at(-1)).toMatchObject({ comfortable });
  });

  it("bring the last day of what is kept, each when it is another than before, and all of them to a board that comes later", () => {
    const { join, event } = device();
    const { got } = join("home");
    const day = (value: number) => ({ room: "Kitchen", reading: "temperature", day: Array.from({ length: 48 }, () => value) });
    const damp = { ...day(48), reading: "humidity" };
    const kept = ["temperature", "humidity"];
    const spark = (of: object) => ({ type: "spark", ...of });
    event("device.home", { ...home, kept, days: [day(210), damp] });
    const [whole] = got.slice(1);
    expect(whole).toEqual({ type: "home", n: 0, of: 1, ...home, kept });
    expect(got.slice(2)).toEqual([spark(day(210)), spark(damp)]);
    // Ten minutes later one of them is another; the home is as it was.
    event("device.home", { ...home, kept, days: [day(211), damp] });
    expect(got.slice(4)).toEqual([spark(day(211))]);
    expect(join("home").got).toEqual([whole, spark(day(211)), spark(damp)]);
    // None of it is kept any more: the home says so, and a board drops them with it.
    event("device.home", home);
    expect(got.slice(5)).toEqual([{ type: "home", n: 0, of: 1, ...home }]);
    expect(join("home").got).toHaveLength(1);
  });

  it("open the page that answers a question on each board that has it, and say so only where one does", () => {
    const { join, event, changes, wire } = device();
    const page = { page: "span", room: "Kitchen", reading: "temperature", days: 7 };
    const lamp = join("live").got;
    event("device.page", page);
    expect([lamp, changes.pages]).toEqual([[], 0]);
    const { got } = join("home");
    event("device.page", page);
    expect(got.at(-1)).toEqual({ type: "page", ...page });
    event("device.page", { page: "house" });
    expect(got.at(-1)).toEqual({ type: "page", page: "house" });
    expect(changes.pages).toBe(2);
    // It answers what was asked then: a board that comes later is not turned to it.
    expect(join("home").got.some(({ type }) => type === "page")).toBe(false);
    wire.open = false;
    event("device.page", page);
    expect(changes.pages).toBe(2);
  });

  it("have a chart, sent to the board whose person opened it, and of two the last", async () => {
    const { screens, join, asked, owner, wire } = device();
    const [mine, other, lamp] = [join("home"), join("home"), join("live")];
    const day = Array.from({ length: 144 }, (_, step) => (step < 100 ? 200 + step : null));
    owner.answer = { day };
    const ask = { room: "Kitchen", reading: "temperature", ago: 0 } as const;
    expect(screens.open(lamp.board, { type: "open", id: 1, ...ask })).toBe(false);
    for (const [id, ago] of [
      [2, 0],
      [3, 1],
      [4, 2],
    ] as const)
      expect(screens.open(mine.board, { type: "open", id, ...ask, ago })).toBe(true);
    await waitFor(() => mine.got.length > 1);
    expect(mine.got.slice(1)).toEqual([{ type: "chart", id: 4, n: 0, of: 1, day }]);
    expect(asked).toEqual([
      { action: "chart", ...ask },
      { action: "chart", ...ask, ago: 2 },
    ]);
    expect(other.got).toHaveLength(1);
    // Nothing is known of it: that is an answer. With the owner away there is none.
    owner.answer = {};
    screens.open(mine.board, { type: "open", id: 5, ...ask });
    await waitFor(() => mine.got.length > 2);
    expect(mine.got.at(-1)).toEqual({ type: "chart", id: 5, n: 0, of: 1 });
    owner.answer = undefined;
    screens.open(mine.board, { type: "open", id: 6, ...ask });
    await waitFor(() => asked.length === 4);
    await delay(20);
    expect(mine.got).toHaveLength(3);
    // The owner went between two that were asked for: the one before is not sent for the last.
    owner.answer = { day };
    screens.open(mine.board, { type: "open", id: 7, ...ask });
    screens.open(mine.board, { type: "open", id: 8, ...ask, ago: 1 });
    owner.answer = undefined;
    await waitFor(() => asked.length === 6);
    await delay(20);
    expect(mine.got).toHaveLength(3);
    // A board that left while its chart was read is asked for no more, and the next one that opens is served.
    owner.answer = { day };
    screens.open(mine.board, { type: "open", id: 9, ...ask });
    wire.open = false;
    await delay(20);
    wire.open = true;
    expect(mine.got).toHaveLength(3);
    screens.open(other.board, { type: "open", id: 1, ...ask });
    await waitFor(() => other.got.length === 2);
    expect(other.got.at(-1)).toMatchObject({ type: "chart", id: 1 });
  });

  it("have what the home draws and the lights of the room, on a board with pages for them, and a finger's switch goes to the owner", async () => {
    const { screens, asked, owner, log, changes, join, joinWith, event } = device();
    const [mine, before] = [joinWith({ things: true }, "home"), join("home")];
    const lights = [
      { id: 7, name: "Ceiling", on: true, level: 60 },
      { id: 8, name: "Shelf" },
    ];
    const drawn = { power: { watts: 1_948, today: 4.21 }, draws: [{ name: "Kettle", watts: 1_840 }], lightsIn: "Hall", lights };
    event("device.home", { rooms: [], doors: [], alarms: [], ...drawn });
    expect(mine.got.at(-1)).toMatchObject({ type: "home", ...drawn });
    expect(JSON.stringify(before.got)).not.toMatch(/watts|lights/u);
    event("device.page", { page: "lights" });
    expect(mine.got.at(-1)).toEqual({ type: "page", page: "lights" });
    expect(before.got.some(({ type }) => type === "page")).toBe(false);
    expect(changes.pages).toBe(1);

    expect(screens.switched(mine.board, { type: "switch", light: 7, on: false })).toBe(true);
    expect(screens.switched(before.board, { type: "switch", light: 7, on: false })).toBe(false);
    expect(asked).toEqual([{ action: "switch", light: 7, on: false }]);
    owner.taken = false;
    screens.switched(mine.board, { type: "switch", light: 9, on: true });
    await waitFor(() => log.length === 1);
    expect(log[0]).not.toMatch(/Ceiling|Shelf|9/u);

    // Once the owner is away nobody knows which is on, nor what is drawn.
    screens.lost();
    expect(mine.got.at(-1)).toMatchObject({
      lightsIn: "Hall",
      lights: [
        { id: 7, name: "Ceiling" },
        { id: 8, name: "Shelf" },
      ],
    });
    expect(JSON.stringify(mine.got.at(-1))).not.toMatch(/watts|"on"|level/u);
  });

  it("are not said to be closed, dry or empty once the owner is away", () => {
    const { screens, join, event } = device();
    const { got } = join("home");
    event("device.home", { ...home, rooms: home.rooms.map((room) => ({ ...room, was: "1".repeat(96) })) });
    screens.lost();
    expect(got.at(-1)).toEqual({
      type: "home",
      n: 0,
      of: 1,
      rooms: [{ name: "Kitchen", picture: "pot", temperature: 21.4, humidity: 48, lost: { temperature: AT, humidity: AT } }],
      doors: [{ name: "Front door", open: false, lost: AT }],
      alarms: [{ name: "Sink", is: "water", state: "lost", heard: AT - 600 }, home.alarms[1]],
    });
  });

  describe("with a reading that Tavi has no word for", () => {
    const reading = "of:pressureHpa";
    const roof = { name: "Roof", picture: "room", others: [{ reading, now: 1_013, digits: 0 }] };
    const measured = {
      ...home,
      rooms: [{ ...kitchen, others: roof.others }, roof],
      measures: [{ reading, title: "Air pressure", unit: "hPa" }],
    };

    it("go again with its name in the household's language, to a board that has pages for it", () => {
      const { join, joinAs, event, settings } = device();
      const [any, before] = [joinAs(true, "home").got, join("home").got];
      event("device.home", measured);
      const count = before.length;
      settings("Europe/Sofia", "bg");
      expect(any.at(-1)).toMatchObject({ measures: [{ reading, title: "Налягане", unit: "hPa" }] });
      expect(before).toHaveLength(count);
      expect(JSON.stringify(before)).not.toContain(reading);
    });

    it("are not said to be so now once the owner is away", () => {
      const { screens, joinAs, event } = device();
      const { got } = joinAs(true, "home");
      event("device.home", measured);
      screens.lost();
      expect(got.at(-1)).toMatchObject({ rooms: [{ others: [{ reading, now: 1_013, lost: AT }] }, { others: [{ lost: AT }] }] });
    });

    it("have its room opened on a board from before, where that shows it, which stands in for no answer", () => {
      const { changes, join, joinAs, event } = device();
      const before = join("home").got;
      event("device.home", measured);
      event("device.page", { page: "line", room: "Kitchen", reading });
      expect(before.at(-1)).toEqual({ type: "page", page: "room", room: "Kitchen" });
      const count = before.length;
      event("device.page", { page: "line", room: "Roof", reading });
      expect(before).toHaveLength(count);
      expect(changes.pages).toBe(0);
      const any = joinAs(true, "home").got;
      event("device.page", { page: "line", room: "Roof", reading });
      expect(any.at(-1)).toEqual({ type: "page", page: "line", room: "Roof", reading });
      expect(changes.pages).toBe(1);
    });
  });
});
