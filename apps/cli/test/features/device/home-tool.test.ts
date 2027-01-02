import {
  catalogueOf,
  HOME_POWER,
  HOME_SHOWS,
  type DeviceHome,
  type Home,
  type HomeChart,
  type HomeShow,
  type InvocationContext,
} from "@tavi/contracts";
import { ToolRegistry } from "@tavi/runtime";
import { describe, expect, it } from "vitest";

import { UNDER_ANSWER_KEY } from "../../../src/features/catalogue/under-answer.js";
import type { HomeSubject } from "../../../src/features/device/home-ask.js";
import {
  HOME_TOOL_ID,
  opensPageOf,
  opensPowerOf,
  registerHomeTool,
  type HomeToolDependencies,
} from "../../../src/features/device/home-tool.js";

/** `home.sensors`: what it says of now and of before, why it says nothing of before, and what is on the screen for it. */

const NOW = Date.parse("2026-12-08T10:03:00.000Z");
const HOME: DeviceHome = {
  rooms: [
    { name: "Bedroom", picture: "bed", temperature: 19.4, who: "nobody" },
    { name: "Kitchen", picture: "pot", temperature: 23.1, humidity: 41 },
  ],
  doors: [],
  alarms: [],
};
/** The home's own sensors, as what is shown beside an answer is read from them. */
const SENSED: Home = {
  rooms: [
    { id: "r1", name: "Bedroom" },
    { id: "r2", name: "Kitchen" },
  ],
  things: [
    { id: "ha:home/bed", kind: "sensor", room: "Bedroom", has: [{ is: "temperature" }] },
    { id: "ha:home/pot", kind: "sensor", room: "Kitchen", has: [{ is: "temperature" }, { is: "humidity" }] },
  ],
  history: { kinds: ["temperature"], keep: "month" },
};
const CHART: HomeChart = { day: [194, null, 201], past: [null, [180, 210, 195], [190, 220, 205]], hours: [] } as unknown as HomeChart;

function home({
  may = HOME_SHOWS,
  chart = CHART,
  months = { months: [], outOf: 13 },
  night,
  up,
  hasScreen = true,
  deviceId = "hall",
  warmed = 23.1,
  stopped = false,
  hasSensors = false,
}: {
  may?: readonly HomeShow[];
  chart?: HomeChart | undefined;
  months?: Awaited<ReturnType<HomeToolDependencies["screens"]["months"]>>;
  night?: Awaited<ReturnType<HomeToolDependencies["screens"]["night"]>>;
  up?: HomeSubject;
  hasScreen?: boolean;
  /** Whose chat asks; "": of no device. */
  deviceId?: string;
  /** How warm the kitchen is once it was measured again. */
  warmed?: number;
  /** Whoever asked stops it while it is measured. */
  stopped?: boolean;
  /** The home has sensors of its own in its rooms, which stand beside an answer. */
  hasSensors?: boolean;
} = {}) {
  const asked: unknown[] = [];
  const opened: unknown[] = [];
  const measured: unknown[] = [];
  const asking = new AbortController();
  let kitchen = 23.1;
  const screens: HomeToolDependencies["screens"] = {
    tells: (workspaceId, deviceId) => workspaceId === "default" && (deviceId === undefined || may.length > 0),
    view: async (workspaceId) =>
      workspaceId === "default"
        ? {
            home: { ...HOME, rooms: HOME.rooms.map((room) => (room.name === "Kitchen" ? { ...room, temperature: kitchen } : room)) },
            may,
            remembered: [{ room: "Bedroom", reading: "temperature" }],
          }
        : undefined,
    remembered: async (_workspaceId, deviceId, ask) => {
      asked.push({ deviceId, ...ask });
      return chart;
    },
    months: async () => months,
    night: async (_workspaceId, deviceId, ask) => {
      asked.push({ deviceId, ...ask, night: true });
      return night;
    },
    zoneOf: async () => "Europe/Sofia",
    behind: (workspaceId, deviceId, of) => [{ sensor: JSON.stringify([workspaceId, deviceId, of]), is: "temperature", heardAt: undefined }],
    subject: () => up,
    open: (deviceId, _workspaceId, page, kinds, subject) => {
      opened.push({ deviceId, page, kinds, subject });
      return hasScreen;
    },
  };
  const tools = new ToolRegistry();
  registerHomeTool(tools, {
    screens,
    deviceOf: async () => deviceId || undefined,
    shown: async () =>
      hasSensors ? { entries: catalogueOf({ home: SENSED, devices: [] }), things: SENSED.things } : { entries: [], things: [] },
    now: () => NOW,
    fresh: async (sensors) => {
      if (stopped) asking.abort();
      measured.push(...sensors.map(({ sensor }) => JSON.parse(sensor)));
      kitchen = warmed;
    },
  });
  const tool = tools.get(HOME_TOOL_ID);
  const context = { workspaceId: "default", principalId: "operator", runId: "chat" } as InvocationContext;
  return {
    ...{ asked, opened, measured },
    describes: tool?.description ?? "",
    ask: async (input: unknown, from: Partial<InvocationContext> = {}) =>
      (await tool?.handler({ input, context: { ...context, ...from }, signal: asking.signal } as never)) as Record<string, unknown>,
    offered: async (from: object) => (await tools.listOffered({ workspaceId: "default", ...from })).length === 1,
  };
}

describe("the page of a device that was asked about by its name", () => {
  const nursery = {
    name: "Nursery",
    picture: "bed",
    temperature: 20.5,
    others: [{ reading: "of:rootThirst", now: 12, digits: 0 }],
  } as const;
  const shows = (
    may: readonly HomeShow[] = ["temperature", "of:rootThirst"],
    devices = [{ name: "Fern", room: "Nursery" }],
    remembered: readonly { readonly room: string; readonly reading: "of:rootThirst" }[] = [],
  ) => {
    const opened: unknown[] = [];
    const measures = [{ reading: "of:rootThirst", title: "Root thirst", unit: "mT" }] as const;
    const view = async (workspaceId: string) =>
      workspaceId === "default" ? { home: { ...HOME, rooms: [...HOME.rooms, nursery], measures }, may, remembered, devices } : undefined;
    const screens = { view, open: (...asked: unknown[]) => (opened.push(asked[2]), true) } as unknown as Parameters<typeof opensPageOf>[0];
    return {
      opened,
      open: async (of: object, workspaceId = "default") =>
        await opensPageOf(screens, { workspaceId }, { deviceId: "hall", name: "Fern", ...of }),
    };
  };

  it("is of the room it measures in, for all of it or one reading, whatever that is", async () => {
    const { opened, open } = shows();
    for (const quantity of [undefined, "temperatureC", "rootThirst"]) expect(await open({ quantity })).toBe("the page of Nursery");
    expect(opened).toEqual(Array.from({ length: 3 }, () => ({ page: "room", room: "Nursery" })));
  });

  it("is of its own room alone, whatever else is called like it, and of none where it measures in two", async () => {
    const beside = [
      { name: "Bedroom", room: "Nursery" },
      { name: "All", room: "Nursery" },
      { name: "Twin", room: "Nursery" },
      { name: "Twin", room: "Kitchen" },
    ];
    const { opened, open } = shows(undefined, beside);
    expect(await open({ name: "Bedroom" })).toBe("the page of Nursery");
    expect(await open({ name: "All" })).toBe("the page of Nursery");
    expect(opened).toHaveLength(2);
    for (const name of ["Kitchen sensor", "Twin"]) expect(await open({ name })).toBeUndefined();
    expect(opened).toHaveLength(2);
  });

  it("is told of without what its maker calls the reading", async () => {
    const { open } = shows(undefined, undefined, [{ room: "Nursery", reading: "of:rootThirst" }]);
    expect(await open({ quantity: "rootThirst" })).toBe("the chart of it in Nursery");
  });

  it("is none where it may not be shown, it is in no room, or it is another workspace's", async () => {
    const { opened, open } = shows(["humidity"]);
    expect(await open({ quantity: "rootThirst" })).toBeUndefined();
    expect(await open({ name: "Cactus" })).toBeUndefined();
    expect(await open({}, "other")).toBeUndefined();
    expect(await shows([]).open({ quantity: "temperatureC" })).toBeUndefined();
    expect(opened).toEqual([]);
  });
});

describe("the page of what a room draws", () => {
  const opens = async (room: string | undefined, may: readonly HomeShow[] = [HOME_POWER], hasScreen = true): Promise<unknown[]> => {
    const opened: unknown[] = [];
    const watts: DeviceHome = {
      ...{ rooms: [{ name: "Kitchen", picture: "room", others: [{ reading: HOME_POWER, now: 230, digits: 0 }] }], doors: [], alarms: [] },
      measures: [{ reading: HOME_POWER, title: "Power", unit: "W" }],
    };
    const screens = {
      view: async (workspaceId: string) =>
        workspaceId === "default" ? { home: may.length === 0 ? { ...watts, rooms: [] } : watts, may, remembered: [] } : undefined,
      open: (_deviceId: string, _workspaceId: string, page: unknown) => {
        opened.push(page);
        return hasScreen;
      },
    };
    return [await opensPowerOf(screens, { workspaceId: "default" }, { deviceId: "hall", room }), ...opened];
  };

  it("is that room's, in Tavi's own words", async () => {
    expect(await opens("Kitchen")).toEqual(["the page of Kitchen", { page: "room", room: "Kitchen" }]);
  });

  it("is of the whole home where no room is named", async () => {
    expect(await opens(undefined)).toEqual(["what the home draws now, and what draws it", { page: "power" }]);
    expect(await opens(undefined, [])).toEqual([undefined]);
    expect((await opens(undefined, [HOME_POWER], false))[0]).toBeUndefined();
  });

  it("is none where the device may not show it, has no such room, or no screen", async () => {
    expect(await opens("Kitchen", [])).toEqual([undefined]);
    expect(await opens("Attic")).toEqual([undefined]);
    expect((await opens("Kitchen", [HOME_POWER], false))[0]).toBeUndefined();
  });
});

describe("home.sensors", () => {
  it("opens nothing for somebody who stopped asking while it was measured", async () => {
    const { ask, opened } = home({ stopped: true });
    await expect(ask({ room: "kitchen" })).rejects.toMatchObject({ code: "CANCELLED" });
    expect(opened).toEqual([]);
  });

  it("says how it is, and opens the page of it", async () => {
    const { ask, opened, asked } = home();
    const said = await ask({ room: "kitchen" });
    expect(said).toMatchObject({
      now: { rooms: [{ room: "Kitchen", temperatureC: 23.1, humidityPct: 41 }] },
      onScreenNow: "the page of Kitchen",
    });
    expect(said).not.toHaveProperty("past");
    expect(said).not.toHaveProperty("notKnown");
    expect(opened).toMatchObject([
      { deviceId: "hall", page: { page: "room", room: "Kitchen" }, subject: { room: "Kitchen", when: "now" } },
    ]);
    expect(asked).toEqual([]);
  });

  it("takes a room that a model wrote empty as no room, and says that how a reading was is kept too", async () => {
    const { ask } = home();
    // An empty room is the one on the screen, as one that was left out is.
    expect(await ask({ room: "" })).toEqual(await ask({}));
    // Asked how it is now, it says that the last day can be asked for: only of what is remembered.
    const bedroom = await ask({ room: "bedroom", what: "temperature" });
    expect(bedroom["howItWas"]).toContain('when "today"');
    expect(await ask({ room: "bedroom", what: "temperature", when: "yesterday" })).not.toHaveProperty("howItWas");
    expect(await ask({ room: "kitchen", what: "humidity" })).not.toHaveProperty("howItWas");
    // What of it came empty is all of it, as where it was left out.
    expect(await ask({ room: "kitchen", what: "" })).toEqual(await ask({ room: "kitchen" }));
  });

  it("says what the person sees under the answer where they read it on a page, and not in a device's own chat", async () => {
    const onPage = home({ deviceId: "", hasSensors: true });
    const typed = { frontEnd: "web" as const };
    const now = await onPage.ask({ room: "bedroom", what: "temperature" }, typed);
    expect(now[UNDER_ANSWER_KEY]).toContain("The person sees these under your answer, each as it is now. Answer");
    // A day is promised only where the answer told how it was, out of what is kept.
    expect((await onPage.ask({ room: "bedroom", what: "temperature", when: "today" }, typed))[UNDER_ANSWER_KEY]).toContain(
      "say that the last 24 hours are under your answer",
    );
    // A terminal draws none, and the model is told so in place of a chart to speak of.
    const inTerminal = await onPage.ask({ room: "bedroom", what: "temperature", when: "today" }, { frontEnd: "ipc" as const });
    expect(inTerminal[UNDER_ANSWER_KEY]).toContain("No chart is drawn here");
    // How it is now is read, and not taken from what the chat said before.
    expect(onPage.describes).toContain("call it anew for a question about now, and never answer that from earlier in the chat");
    // What the home began itself was typed nowhere.
    expect(await onPage.ask({ room: "bedroom", what: "temperature" })).not.toHaveProperty(UNDER_ANSWER_KEY);
    const spoken = home({ hasSensors: true });
    expect(await spoken.ask({ room: "bedroom", what: "temperature" }, typed)).not.toHaveProperty(UNDER_ANSWER_KEY);
  });

  it("says how it was yesterday and over a week, out of what is remembered", async () => {
    const { ask, asked, opened } = home();
    const yesterday = await ask({ room: "bedroom", what: "temperature", when: "yesterday" });
    expect(yesterday).toMatchObject({
      past: { of: "yesterday", lowest: { temperatureC: 19.4, at: "00:00" }, highest: { temperatureC: 20.1 } },
    });
    const week = await ask({ room: "bedroom", what: "temperature", when: "week" });
    expect(week).toMatchObject({
      past: { of: "the last 7 days", lowest: { temperatureC: 18 }, highest: { temperatureC: 22 }, daysNotKnown: 1 },
    });
    const bedroom = { deviceId: "hall", room: "Bedroom", reading: "temperature" };
    expect(asked).toEqual([
      { ...bedroom, ago: 1 },
      { ...bedroom, ago: 0 },
    ]);
    expect(opened.at(-1)).toMatchObject({
      page: { page: "span", days: 7 },
      kinds: ["temperature"],
      subject: { reading: "temperature", when: "week" },
    });
  });

  it("says how last night was by the hours it was, and that it goes on", async () => {
    const at = (iso: string): number => Date.parse(iso);
    const night = {
      from: at("2026-12-07T20:00:00Z"),
      until: at("2026-12-08T06:00:00Z"),
      goesOn: false,
      was: { low: -21, lowAt: at("2026-12-08T03:40:00Z"), high: 40, highAt: at("2026-12-07T20:00:00Z"), mean: 5, covered: 36_000 },
    };
    const { ask, asked, opened } = home({ night });
    expect((await ask({ room: "bedroom", when: "night" }))["past"]).toEqual({
      of: "last night",
      from: "22:00",
      until: "08:00",
      lowest: { temperatureC: -2.1, at: "05:40" },
      highest: { temperatureC: 4, at: "22:00" },
      average: { temperatureC: 0.5 },
    });
    expect(asked).toEqual([{ deviceId: "hall", room: "Bedroom", reading: "temperature", night: true }]);
    expect(opened).toMatchObject([{ page: { page: "line", room: "Bedroom" }, subject: { when: "night" } }]);
    const still = await home({ night: { ...night, goesOn: true } }).ask({ room: "bedroom", when: "night" });
    expect(still).toMatchObject({
      past: { goesOnStill: true },
      onScreenNow: "a chart of temperature in Bedroom: the last 24 hours",
    });
    const partly = await home({ night: { ...night, was: { ...night.was, covered: 7_200 } } }).ask({ room: "bedroom", when: "night" });
    expect(partly).toMatchObject({ past: { notKnownForMinutes: 480 } });
    const unheard = await home({ night: { ...night, was: undefined } }).ask({ room: "bedroom", when: "night" });
    expect(unheard["notKnown"]).toMatch(/nothing was read of it/u);
  });

  it("says how the last year was by its months, and why not where it is kept for a month", async () => {
    const year = { room: "bedroom", what: "temperature", when: "year" };
    const months = { months: [{ year: 2026, month: 3, low: 170, high: 230, mean: 200, covered: 86_400 }], outOf: 13 };
    expect(await home({ months }).ask(year)).toMatchObject({
      past: { monthsNotKnown: 12, months: [{ month: "2026-03", lowest: 17, highest: 23, average: 20, daysRead: 1 }] },
      onScreenNow: "a chart of temperature in Bedroom: the last 30 days",
    });
    const short = await home({ months: "month" }).ask(year);
    expect(short).not.toHaveProperty("past");
    expect(short["notKnown"]).toMatch(/only the last 30 days.*--keep year/u);
    expect((await home().ask(year))["notKnown"]).toMatch(/nothing is kept of it yet/u);
  });

  it("has what it says of now measured again, and nothing for what was", async () => {
    const { ask, measured } = home({ warmed: 25 });
    const said = await ask({ room: "kitchen", what: "temperature" });
    expect(measured).toEqual([["default", "hall", { room: "Kitchen", kinds: ["temperature"] }]]);
    expect(said["now"]).toMatchObject({ rooms: [{ room: "Kitchen", temperatureC: 25 }] });
    await ask({ room: "bedroom", what: "temperature", when: "yesterday" });
    expect(measured).toHaveLength(1);
  });

  it("goes on from what is on the screen", async () => {
    const { ask, asked } = home({ up: { room: "Bedroom", reading: "temperature", when: "now" } });
    expect(await ask({ when: "yesterday" })).toMatchObject({ past: { of: "yesterday" } });
    expect(asked).toMatchObject([{ room: "Bedroom", reading: "temperature", ago: 1 }]);
    // Out of a chat with no device there is no screen to go on from, and none to open it on.
    const other = home({ up: { room: "Bedroom", when: "now" }, deviceId: "" });
    const said = await other.ask({});
    expect((said["now"] as { rooms: unknown[] }).rooms).toHaveLength(2);
    expect([said["onScreenNow"], other.opened]).toEqual([undefined, []]);
  });

  it("says why it knows nothing of before", async () => {
    const why = async (input: object, options: Parameters<typeof home>[0] = {}) => (await home(options).ask(input))["notKnown"];
    expect(await why({ what: "temperature", when: "week" })).toMatch(/one room at a time/u);
    expect(await why({ room: "kitchen", what: "humidity", when: "today" })).toMatch(/humidity is not remembered/u);
    expect(await why({ room: "bedroom", when: "week" }, { chart: { day: [null] } as unknown as HomeChart })).toMatch(
      /nothing was read of it/u,
    );
  });

  it("does not say that a page is up where there is no screen for it", async () => {
    expect(await home({ hasScreen: false }).ask({ room: "bedroom" })).not.toHaveProperty("onScreenNow");
  });

  it("is told what the device may not say, and that no sensors can be read", async () => {
    await expect(home({ may: ["temperature"] }).ask({ what: "presence" })).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    await expect(home().ask({}, { workspaceId: "other" })).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await expect(home().ask({ where: "bedroom" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("is offered in no group, in no other workspace, and to no device that shows nothing", async () => {
    const { offered } = home();
    expect(await offered({ deviceId: "hall" })).toBe(true);
    expect(await offered({})).toBe(true);
    expect(await offered({ memoryReach: "chat-only" })).toBe(false);
    expect(await offered({ workspaceId: "other" })).toBe(false);
    const quiet = home({ may: [] });
    expect(await quiet.offered({ deviceId: "hall" })).toBe(false);
    // A worker that a device's chat sent is held to what that device may say.
    expect(await quiet.offered({ forDeviceId: "hall" })).toBe(false);
  });
});
