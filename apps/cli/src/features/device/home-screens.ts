import {
  BOARD_SENSOR_SOURCE,
  type DeviceRecord,
  deviceOfSensor,
  HOME_ASKED_FOR_MS,
  HOME_HISTORY_HOUR_S,
  HOME_HISTORY_STEP_S,
  HOME_POWER,
  HOME_SHOWS,
  type DeviceHome,
  type HomeChart,
  type HomeChartAsk,
  type HomeHistoryStep,
  type HomeHistoryStretch,
  type HomePage,
  type HomeReadingKind,
  type HomeSensors,
  type HomeShow,
  homeFactOf,
  isOtherKind,
  isReadingKind,
  showsInOrder,
  lastNightOf,
  type SensorQuietHours,
  TaviError,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import type {
  ALL_OF_HOME,
  createPresenceDays,
  HomeLedger,
  HomeRemembered,
  homeChartFrom,
  homeChartOf,
  homeDayFrom,
  homeDayOf,
  HomeYear,
  homeMonthsFrom,
  homeMonthsOf,
  homeOf,
  homePresenceOf,
  homeRememberedOf,
  homeSpanOf,
  PresenceDays,
  PresencePlace,
} from "@tavi/sensors";

import type { HomeHistory } from "../sensor/history.js";
import { REAL_DEVICE_TIME } from "./device-time.js";
import type { HomeNight, HomeSubject, HomeView, UnplacedState } from "./home-ask.js";
import type { LiveSensor } from "./home-live.js";
import type { HomeUsed } from "../things/on-screens.js";
import type { DeviceRegistry } from "./registry.js";

/**
 * What the screens of the devices served by name show of the home's sensors (`device.home`): of each, the kinds that a
 * person turned on for it, as they are now, and of those that are remembered the last day in short and the charts that are
 * asked for. What it shows only when it is asked for is there for five minutes once somebody did, and the page that answers
 * them is opened. Of the home's meters it has also what they say together, and of its lights those of the room that the
 * device stands in, which a finger there switches. A leak is on the glass at once; a kind that is turned off is gone from it
 * as soon as that is saved. The last day of who was in is noted here, in memory, for as long as a device shows it. Nothing of it is written anywhere or logged.
 */

/** Sensors speak several at a time: what they say together is sent as one. */
const TOGETHER_MS = 200;
/** How often it is looked at with nothing said, for a sensor falls silent without a word. */
const EVERY_MS = 60_000;

/** A meter says another figure every few seconds, and some glass blinks with each. */
const WATTS_EVERY_MS = 5_000;
/** What was used is read out of weeks of it. */
const USED_EVERY_MS = 60_000;

/** Last night is within so much, also where the clock was changed. */
const NIGHT_WITHIN_MS = 50 * 3_600_000;

const NOTHING: DeviceHome = { rooms: [], doors: [], alarms: [] };

type PowerOnScreen = Pick<DeviceHome, "power" | "draws">;
/** What a screen has of the home's lights and meters, without what is of a room that is closed to its device. */
interface ThingsOnScreens {
  readonly lights: (deviceId: string) => Pick<DeviceHome, "lights" | "lightsIn">;
  readonly power: (deviceId: string, used: HomeUsed) => PowerOnScreen;
  readonly used: (deviceId: string, workspaceId: string) => Promise<HomeUsed>;
  /** Hears of each thing that says how it is. */
  readonly onChange: (listener: () => void) => void;
}

export interface HomeScreensDependencies {
  readonly devices: Pick<DeviceRegistry, "get" | "list" | "onChange">;
  /** The home's sensors as they are now; loaded when the first device shows any. */
  readonly sensors: () => Promise<{ readonly ledger: Pick<HomeLedger, "now" | "of" | "onChange" | "unheard">; readonly draws: HomeDraws }>;
  readonly history: Pick<HomeHistory, "stretches">;
  /** The time zone that a workspace's days are of. */
  readonly zoneOf: (workspaceId: string) => Promise<string>;
  /** A workspace's quiet hours, which its nights are; undefined where a person turned them off. */
  readonly quietHoursOf: (workspaceId: string) => Promise<SensorQuietHours | undefined>;
  /** The rooms that are somebody else's than whoever the device answers as: what they draw is not told there. */
  readonly closedTo: (deviceId: string) => ReadonlySet<string>;
  readonly things: ThingsOnScreens;
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
  /** Runs `act` once after `ms`, and answers how to call it off; absent, a real timer. */
  readonly after?: (ms: number, act: () => void) => () => void;
  /** Milliseconds since 1970; absent, as this computer has it. */
  readonly now?: () => number;
}

/** What `@tavi/sensors` makes of a home for a screen. */
interface HomeDraws {
  readonly homeOf: typeof homeOf;
  readonly homePresenceOf: typeof homePresenceOf;
  readonly createPresenceDays: typeof createPresenceDays;
  readonly ALL_OF_HOME: typeof ALL_OF_HOME;
  readonly homeRememberedOf: typeof homeRememberedOf;
  readonly homeChartOf: typeof homeChartOf;
  readonly homeChartFrom: typeof homeChartFrom;
  readonly homeDayOf: typeof homeDayOf;
  readonly homeDayFrom: typeof homeDayFrom;
  readonly homeMonthsOf: typeof homeMonthsOf;
  readonly homeMonthsFrom: typeof homeMonthsFrom;
  readonly homeSpanOf: typeof homeSpanOf;
}

/** The glass of a device that watches. */
interface HomeGlass {
  /** Whether one of its boards has that page of a home, as it said last. */
  readonly has: (page: HomePage) => boolean;
  readonly open: (page: HomePage) => void;
}

interface HomeBehind {
  readonly room?: string | undefined;
  readonly kinds: readonly HomeShow[];
}
type HomeMonthsAsk = Pick<HomeChartAsk, "room" | "reading">;

export interface HomeScreens {
  /** The device watches: it is sent what it shows now, and again as that changes. Answers how to stop. */
  watch(deviceId: string, workspaceId: string, send: (home: DeviceHome) => void, glass?: HomeGlass): () => void;
  /** The home's rooms and sensors as a person named them, in the workspace whose home systems are read: no other is shown them. */
  named(workspaceId: string, home: HomeSensors | undefined): void;
  /** The chart that a person opened on the device: with nothing in it where the device does not show that reading, or it is not remembered. */
  chart(deviceId: string, workspaceId: string, ask: HomeChartAsk): Promise<HomeChart>;
  /** Whether anything may be told of the home in this workspace, or in that device's own chat. */
  tells(workspaceId: string, deviceId: string | undefined): boolean;
  /** The home as it is now, for a question: in a device's own chat only what a person lets that device show, always or once it is asked. Undefined where none is known. */
  view(workspaceId: string, deviceId: string | undefined): Promise<HomeView | undefined>;
  /** What is remembered of a reading, for a question: undefined where nothing is, and where whoever asks may not be told. */
  remembered(workspaceId: string, deviceId: string | undefined, ask: HomeChartAsk): Promise<HomeChart | undefined>;
  /** The last year of a reading by its months, as `remembered`: "month" where a person has it kept for thirty days alone. */
  months(workspaceId: string, deviceId: string | undefined, ask: HomeMonthsAsk): Promise<HomeYear | "month" | undefined>;
  /** Last night of a reading, as `remembered`, by the home's quiet hours. */
  night(workspaceId: string, deviceId: string | undefined, ask: HomeMonthsAsk): Promise<HomeNight | undefined>;
  zoneOf(workspaceId: string): Promise<string>;
  /** The sensors behind those kinds in a room, or in all of them, of which whoever asks may be told, each with when it was heard last. */
  behind(workspaceId: string, deviceId: string | undefined, of: HomeBehind): readonly LiveSensor[];
  /** The same of what is looked at on a device, of what its screen shows now. */
  lookedAt(
    deviceId: string,
    workspaceId: string,
    looks: readonly { readonly room: string; readonly reading?: HomeReadingKind | undefined }[],
  ): readonly LiveSensor[];
  heardAt(sensor: Pick<LiveSensor, "sensor" | "is">): number | undefined;
  /** Shows `kinds` on the device for five minutes, where it does so when it is asked, and opens the page: false where no screen of its has any. */
  open(deviceId: string, workspaceId: string, page: HomePage, kinds: readonly HomeShow[], subject: HomeSubject | undefined): boolean;
  /** Whether a person lets the device show `kind`, always or when it is asked. */
  lets(deviceId: string, workspaceId: string, kind: HomeShow): boolean;
  /** Whether it shows `kind` now. */
  shows(deviceId: string, workspaceId: string, kind: HomeShow): boolean;
  /** The device has the pages of what the home draws and of its room's lights from now on, or has them no more (`HomeGlass.has`). */
  pagesChanged(): void;
  /** What was asked for there last, for five minutes: also by a finger on a chart. */
  subject(deviceId: string): HomeSubject | undefined;
}

interface Watching {
  readonly deviceId: string;
  readonly workspaceId: string;
  readonly send: (home: DeviceHome) => void;
  /** What was sent last; nothing yet as it opens, so that a screen that kept an old home is told in any case. */
  sent: string | undefined;
  /** The watch's own answer went out, which comes before what else it brings. */
  open: boolean;
  readonly glass: HomeGlass | undefined;
}

/** What somebody asked a device for: until when it shows each kind because of it, and what the last question was about, and until when. */
interface AskedFor {
  readonly kinds: ReadonlyMap<HomeShow, number>;
  readonly subject: HomeSubject | undefined;
  readonly untilMs: number;
  readonly callOff: () => void;
}

/** The day of a reading, by the sensor that has it: in a room with another sensor it is another day. */
const dayOf = ({ sensor, reading }: HomeRemembered): string => `${reading} ${sensor}`;

const realAfter = (ms: number, act: () => void): (() => void) => {
  const timer = REAL_DEVICE_TIME.setTimeout(act, ms);
  timer.unref?.();
  return () => REAL_DEVICE_TIME.clearTimeout(timer);
};

const seconds = (ms: number): number => Math.round(ms / 1_000);

/** The doors and the alarms of the owner's own devices that have no place in `home`, by what is called what (`nameOf`). */
function unplacedOf(
  { sensors }: HomeSensors,
  ledger: Pick<HomeLedger, "of" | "unheard">,
  nameOf: (sensor: string) => string | undefined,
): readonly UnplacedState[] {
  const known = ledger.of(BOARD_SENSOR_SOURCE).flatMap(({ sensor, fact, lost, heardAt, sinceAt }) => {
    const on = fact.is === "contact" ? fact.open : "on" in fact ? fact.on : undefined;
    if (on === undefined || !(fact.is === "contact" || "on" in fact)) return [];
    const times = { ...(heardAt === undefined ? {} : { heard: seconds(heardAt) }), since: seconds(sinceAt) };
    return [{ sensor, is: fact.is, on, lost, ...times }];
  });
  const never = ledger
    .unheard(BOARD_SENSOR_SOURCE)
    .filter((one) => !known.some(({ sensor, is }) => sensor === one.sensor && is === one.is))
    .map((one) => ({ ...one, on: false, lost: true }));
  return [...known, ...never].flatMap(({ sensor, ...state }) => {
    const device = nameOf(sensor);
    const isPlaced = sensors.some((one) => one.sensor === sensor && homeFactOf(one.is) === state.is);
    return device === undefined || isPlaced ? [] : [{ device, ...state }];
  });
}

export function createHomeScreens({
  devices,
  sensors,
  history,
  zoneOf,
  quietHoursOf,
  closedTo,
  things,
  warn,
  after = realAfter,
  now = Date.now,
}: HomeScreensDependencies): HomeScreens {
  const watching = new Map<string, Watching>();
  let named: { readonly workspaceId: string; readonly home: HomeSensors } | undefined;
  let loaded: Awaited<ReturnType<HomeScreensDependencies["sensors"]>> | undefined;
  const askedFor = new Map<string, AskedFor>();
  /** Those a person lets the device show, always or only when it is asked. */
  const mayShow = (deviceId: string): readonly HomeShow[] => {
    const { shows = [], showsAsked = [] } = devices.get(deviceId) ?? {};
    return showsInOrder([...shows, ...showsAsked]);
  };
  /** And those that it shows now. */
  const showsNow = (deviceId: string): readonly HomeShow[] => {
    const { shows = [] } = devices.get(deviceId) ?? {};
    return mayShow(deviceId).filter((kind) => shows.includes(kind) || askedFor.get(deviceId)?.kinds.has(kind) === true);
  };
  /** Sets what is asked for of a device, and the wait for the first of it to be over. */
  const setAsked = (deviceId: string, { kinds, subject, untilMs }: Omit<AskedFor, "callOff">): void => {
    const firstMs = Math.min(untilMs, ...kinds.values());
    // By the wait and not by the clock, which may be set back meanwhile.
    const callOff = after(Math.max(0, firstMs - now()), () => {
      const left = new Map([...kinds].filter(([, until]) => until > firstMs));
      const last = Math.max(untilMs, ...left.values());
      if (last <= firstMs) askedFor.delete(deviceId);
      else
        setAsked(deviceId, { kinds: left, subject: untilMs > firstMs ? subject : undefined, untilMs: untilMs > firstMs ? untilMs : last });
      tell();
    });
    askedFor.set(deviceId, { kinds, subject, untilMs, callOff });
  };
  /** These kinds stay for five minutes from now, and any other that was asked for before only until its own are over. */
  const keepFor = (deviceId: string, kinds: readonly HomeShow[], subject: HomeSubject | undefined): void => {
    const before = askedFor.get(deviceId);
    before?.callOff();
    const untilMs = now() + HOME_ASKED_FOR_MS;
    setAsked(deviceId, { kinds: new Map([...(before?.kinds ?? []), ...kinds.map((kind) => [kind, untilMs] as const)]), subject, untilMs });
  };
  /** `home` as whoever asks may be told of it: what a room draws says when somebody is in, and is theirs whose room it is. */
  const toldOf = (home: HomeSensors, deviceId: string | undefined): HomeSensors => {
    const closed = deviceId === undefined ? new Set<string>() : closedTo(deviceId);
    if (closed.size === 0) return home;
    return { ...home, sensors: home.sensors.filter(({ is, room }) => is !== HOME_POWER || room === undefined || !closed.has(room)) };
  };
  /** Noted also while the device is away: its screen has the whole day as it comes back. */
  let presence: PresenceDays | undefined;
  /** The devices whose screen has it, or will as they come back: of one that is there, its workspace is known. */
  const withDays = (): readonly DeviceRecord[] =>
    devices
      .list()
      .filter(
        ({ id }) => mayShow(id).includes("presence-day") && (watching.get(id)?.workspaceId ?? named?.workspaceId) === named?.workspaceId,
      );
  const noted = (): readonly PresencePlace[] => {
    if (loaded === undefined || named === undefined) return [];
    const { draws } = loaded;
    const { home } = named;
    return withDays().flatMap(({ id }) => draws.homePresenceOf(home, mayShow(id)));
  };
  let callOffSoon: (() => void) | undefined;
  let callOffNext = (): void => {};

  const showsAny = ({ deviceId, workspaceId }: Pick<Watching, "deviceId" | "workspaceId">): boolean =>
    named?.workspaceId === workspaceId && showsNow(deviceId).length > 0;
  /** Of what the device shows, what is remembered. */
  const rememberedFor = (device: Pick<Watching, "deviceId" | "workspaceId">): readonly HomeRemembered[] =>
    !showsAny(device) || loaded === undefined || named === undefined
      ? []
      : loaded.draws.homeRememberedOf(toldOf(named.home, device.deviceId), showsNow(device.deviceId));

  /** The last day of each reading that a screen shows, and what it is of: other ten minutes, or other readings, and it is made again. */
  let days: ReadonlyMap<string, ReturnType<HomeDraws["homeDayOf"]>> = new Map();
  let daysAre = "";
  const makeDays = async (): Promise<void> => {
    if (loaded === undefined || named === undefined) return;
    const { draws } = loaded;
    const { workspaceId } = named;
    const wanted = new Map([...watching.values()].flatMap(rememberedFor).map((one) => [dayOf(one), one]));
    const at = now();
    const are = JSON.stringify([workspaceId, Math.floor(at / (HOME_HISTORY_STEP_S * 1_000)), [...wanted.keys()].sort()]);
    if (are === daysAre) return;
    daysAre = are;
    const made = new Map<string, ReturnType<HomeDraws["homeDayOf"]>>();
    let failed = false;
    for (const [key, one] of wanted) {
      const { sensor, reading } = one;
      const stretches = await history.stretches(workspaceId, { sensor, is: reading }, draws.homeDayFrom(at));
      failed ||= stretches === undefined;
      const day = stretches === undefined ? days.get(key) : draws.homeDayOf(stretches, one, at);
      if (day !== undefined) made.set(key, day);
    }
    // Something else is wanted by now, and is being made.
    if (daysAre !== are) return;
    days = made;
    tell();
    // The next look, a minute from now, reads them again.
    if (failed && daysAre === are) daysAre = "";
  };

  /** What the home used, for each device that shows what it draws, and when it was read. */
  let used: ReadonlyMap<string, HomeUsed> = new Map();
  let usedAt = -Infinity;
  let isReading = false;
  /** What was made of it and of the watts for each, which change with every word of a meter. */
  const powers = new Map<string, { readonly at: number; readonly its: PowerOnScreen }>();
  let callOffPower: (() => void) | undefined;
  let callOffUsed: (() => void) | undefined;
  /** Another home, or another choice of what is shown: what was made before is not waited for. */
  const powerAnew = (): void => {
    usedAt = -Infinity;
    powers.clear();
  };
  const isWithin = (at: number, ms: number): boolean => now() >= at && now() - at < ms;
  /** What it draws is sent only to a device that has the page of it, and so are the lights. */
  const showsThing = ({ deviceId, glass }: Watching, kind: typeof HOME_POWER | "lights"): boolean =>
    showsNow(deviceId).includes(kind) && glass?.has({ page: kind === "lights" ? kind : "power" }) === true;
  const makeUsed = async (): Promise<void> => {
    const showing = [...watching.values()].filter((watch) => watch.open && showsAny(watch) && showsThing(watch, HOME_POWER));
    if (showing.length === 0) {
      used = new Map();
      callOffPower?.();
      callOffUsed?.();
      callOffPower = callOffUsed = undefined;
    }
    if (showing.length === 0 || isReading) return;
    if (isWithin(usedAt, USED_EVERY_MS) && showing.every(({ deviceId }) => used.has(deviceId))) return;
    isReading = true;
    usedAt = now();
    // A home whose meters say the same watts all day has used more of them all the same.
    callOffUsed?.();
    callOffUsed = after(USED_EVERY_MS, () => {
      callOffUsed = undefined;
      tell();
    });
    const made = new Map<string, HomeUsed>(showing.map(({ deviceId }) => [deviceId, {}]));
    // Those that the same rooms are closed to are told the same.
    const read = new Map<string, HomeUsed>();
    try {
      for (const { deviceId, workspaceId } of showing) {
        const of = JSON.stringify([workspaceId, [...closedTo(deviceId)].sort()]);
        const its = read.get(of) ?? (await things.used(deviceId, workspaceId));
        read.set(of, its);
        made.set(deviceId, its);
      }
    } finally {
      // What could not be read is not known, and is read again in its turn.
      used = made;
      isReading = false;
      powers.clear();
      tell();
    }
  };
  const powerOn = (deviceId: string): PowerOnScreen => {
    const before = powers.get(deviceId);
    if (before !== undefined && isWithin(before.at, WATTS_EVERY_MS)) {
      callOffPower ??= after(WATTS_EVERY_MS, () => {
        callOffPower = undefined;
        tell();
      });
      return before.its;
    }
    const its = things.power(deviceId, used.get(deviceId) ?? {});
    powers.set(deviceId, { at: now(), its });
    return its;
  };

  const homeFor = (watch: Watching, { draws, ledger }: NonNullable<typeof loaded>, home: HomeSensors): DeviceHome => {
    const shows = showsNow(watch.deviceId);
    const now: DeviceHome = {
      ...draws.homeOf(home, ledger, shows, presence),
      ...(showsThing(watch, HOME_POWER) ? powerOn(watch.deviceId) : {}),
      ...(showsThing(watch, "lights") ? things.lights(watch.deviceId) : {}),
    };
    const remembered = rememberedFor(watch);
    if (remembered.length === 0) return now;
    return {
      ...now,
      kept: [...new Set(remembered.map(({ reading }) => reading))],
      days: remembered.flatMap((one) => {
        const day = days.get(dayOf(one));
        return day === undefined ? [] : [{ room: one.room, reading: one.reading, ...day }];
      }),
    };
  };
  const tell = (): void => {
    makeDays().catch((error: unknown) => warn("the last day of the home's readings could not be made", { reason: errorMessage(error) }));
    makeUsed().catch((error: unknown) => warn("what the home used could not be read for a screen", { reason: errorMessage(error) }));
    callOffSoon?.();
    callOffSoon = undefined;
    callOffNext();
    const notes = noted();
    presence?.follow(notes);
    if (loaded !== undefined) presence?.look(loaded.ledger);
    let any = notes.length > 0;
    for (const watch of watching.values()) {
      if (!watch.open) continue;
      const shows = showsAny(watch);
      any ||= shows;
      // Not known until the sensors are read: `begin` comes back here once they are.
      if (shows && loaded === undefined) continue;
      const home =
        shows && loaded !== undefined && named !== undefined ? homeFor(watch, loaded, toldOf(named.home, watch.deviceId)) : NOTHING;
      const told = JSON.stringify(home);
      if (told === watch.sent) continue;
      watch.sent = told;
      watch.send(home);
    }
    callOffNext = any ? after(EVERY_MS, tell) : () => {};
  };
  const soon = (): void => {
    callOffSoon ??= after(TOGETHER_MS, tell);
  };
  let loading: Promise<void> | undefined;
  const load = async (): Promise<void> => {
    loading ??= loadOnce().finally(() => {
      loading = undefined;
    });
    await loading;
  };
  const loadOnce = async (): Promise<void> => {
    try {
      loaded = await sensors();
      presence = loaded.draws.createPresenceDays({ wallMs: now });
      loaded.ledger.onChange(soon);
      things.onChange(soon);
      tell();
    } catch (error) {
      warn("the home's sensors could not be read for a screen", { reason: errorMessage(error) });
    }
  };
  /** Tells every device what it shows now, and reads the sensors first where one of them shows any. */
  const begin = (): void => {
    if (loaded === undefined && ([...watching.values()].some(showsAny) || (named !== undefined && withDays().length > 0))) void load();
    tell();
  };
  devices.onChange(({ kind, device }) => {
    powerAnew();
    // What another device under its id is asked is another's.
    if (kind !== "changed") {
      askedFor.get(device.id)?.callOff();
      askedFor.delete(device.id);
    }
    begin();
  });

  /** What `makes` has of the stretches of a reading from `from` on, where it is one of `those`. */
  const madeOf = async <Made>(
    workspaceId: string,
    { room, reading }: HomeMonthsAsk,
    those: () => readonly HomeRemembered[],
    step: HomeHistoryStep,
    from: (draws: HomeDraws, at: number) => number,
    makes: (draws: HomeDraws, stretches: readonly HomeHistoryStretch[], of: HomeRemembered, at: number, zone: string) => Made,
  ): Promise<Made | undefined> => {
    const find = (): HomeRemembered | undefined => those().find((one) => one.room === room && one.reading === reading);
    const asked = find();
    if (asked === undefined || loaded === undefined) return undefined;
    const { draws } = loaded;
    const at = now();
    const [zone, stretches] = await Promise.all([
      zoneOf(workspaceId),
      history.stretches(workspaceId, { sensor: asked.sensor, is: reading }, from(draws, at), step),
    ]);
    // It may have been turned off, or deleted, while it was read.
    if (find()?.sensor !== asked.sensor) return undefined;
    // An empty chart would say that nothing is known.
    if (stretches === undefined)
      throw new TaviError("UNAVAILABLE", "what is remembered of the home could not be read; it can be asked for again");
    return makes(draws, stretches, asked, at, zone);
  };
  const chartOf = async (workspaceId: string, ask: HomeChartAsk, those: () => readonly HomeRemembered[]): Promise<HomeChart | undefined> =>
    await madeOf(
      workspaceId,
      ask,
      those,
      HOME_HISTORY_STEP_S,
      (draws, at) => draws.homeChartFrom(at),
      (draws, stretches, { reading, measure }, at, zone) => draws.homeChartOf(stretches, { reading, measure, ago: ask.ago, now: at, zone }),
    );
  /** What whoever asks may be told of the sensors, of which a light is none: in a device's own chat what is said is heard, and seen, by everybody there. */
  const mayTell = (deviceId: string | undefined): readonly HomeShow[] =>
    (deviceId === undefined ? [...HOME_SHOWS, ...ofDevices()] : mayShow(deviceId)).filter((kind) => kind !== "lights");
  /** The kinds in the home that only a device's own description has. What the rooms draw is an admin's to be told, by `home.power`. */
  const ofDevices = (): readonly HomeShow[] =>
    showsInOrder((named?.home.sensors ?? []).map(({ is }) => is).filter(isOtherKind)).filter((is) => is !== HOME_POWER);

  /** Those that whoever asks may be told of in this workspace. */
  const mayRemember = (workspaceId: string, deviceId: string | undefined): readonly HomeRemembered[] =>
    loaded === undefined || named?.workspaceId !== workspaceId
      ? []
      : loaded.draws.homeRememberedOf(toldOf(named.home, deviceId), mayTell(deviceId), loaded.draws.ALL_OF_HOME);

  /** The rooms that a device's screen is sent. */
  const roomsOn = (deviceId: string): readonly string[] =>
    loaded === undefined || named === undefined
      ? []
      : loaded.draws.homeOf(toldOf(named.home, deviceId), loaded.ledger, showsNow(deviceId)).rooms.map(({ name }) => name);

  const heardAt = ({ sensor, is }: Pick<LiveSensor, "sensor" | "is">): number | undefined => loaded?.ledger.now(sensor, is)?.heardAt;
  const behind = (
    workspaceId: string,
    deviceId: string | undefined,
    may: readonly HomeShow[],
    { room, kinds }: HomeBehind,
  ): readonly LiveSensor[] =>
    named?.workspaceId !== workspaceId
      ? []
      : toldOf(named.home, deviceId).sensors.flatMap(({ sensor, is, room: its }) =>
          its === undefined || (room !== undefined && its !== room) || !isReadingKind(is) || !kinds.includes(is) || !may.includes(is)
            ? []
            : [{ sensor, is, heardAt: heardAt({ sensor, is }) }],
        );

  return {
    watch(deviceId, workspaceId, send, glass) {
      const mine: Watching = { deviceId, workspaceId, send, sent: undefined, open: false, glass };
      watching.set(deviceId, mine);
      const first = setImmediate(() => {
        mine.open = true;
        begin();
      });
      return () => {
        clearImmediate(first);
        if (watching.get(deviceId) !== mine) return;
        watching.delete(deviceId);
        if (watching.size === 0) tell();
      };
    },
    named(workspaceId, home) {
      named = home === undefined ? undefined : { workspaceId, home };
      powerAnew();
      begin();
    },
    async chart(deviceId, workspaceId, ask) {
      const chart = await chartOf(workspaceId, ask, () => rememberedFor({ deviceId, workspaceId }));
      if (chart === undefined) return {};
      const up = askedFor.get(deviceId);
      const { room, reading, ago } = ask;
      const same = up?.subject?.room === room && up.subject.reading === reading;
      // A chart of more days is asked for with the last of them: which it is was said as it was opened.
      const when = ago === 1 ? "yesterday" : same && ago === 0 ? up.subject.when : "today";
      keepFor(deviceId, [reading], { room, reading, when });
      return chart;
    },
    tells: (workspaceId, deviceId) => named?.workspaceId === workspaceId && mayTell(deviceId).length > 0,
    async view(workspaceId, deviceId) {
      if (loaded === undefined && named?.workspaceId === workspaceId) await load();
      if (loaded === undefined || named?.workspaceId !== workspaceId) return undefined;
      const may = mayTell(deviceId);
      const home = toldOf(named.home, deviceId);
      const { ledger } = loaded;
      return {
        unplaced: unplacedOf(home, ledger, (sensor) => devices.get(deviceOfSensor(sensor) ?? "")?.name),
        unseen: home.sensors.flatMap(({ sensor, is, room }) => {
          const seen = is === "presence" ? ledger.now(sensor, is) : undefined;
          if (is !== "presence" || room === undefined || seen?.lost === false) return [];
          return [{ room, ...(seen?.heardAt === undefined ? {} : { heard: seconds(seen.heardAt) }) }];
        }),
        // On a screen there is room for less of it.
        home: loaded.draws.homeOf(home, ledger, may, undefined, loaded.draws.ALL_OF_HOME),
        may,
        remembered: loaded.draws.homeRememberedOf(home, may, loaded.draws.ALL_OF_HOME),
        also: home.rooms.flatMap(({ name, also = [] }) => also.map((one) => ({ name: one, room: name }))),
        devices: home.sensors.flatMap(({ sensor, is, room }) => {
          const name = devices.get(deviceOfSensor(sensor) ?? "")?.name;
          return name === undefined || room === undefined || !isReadingKind(is) || !may.includes(is) ? [] : [{ name, room }];
        }),
      };
    },
    remembered: async (workspaceId, deviceId, ask) => await chartOf(workspaceId, ask, () => mayRemember(workspaceId, deviceId)),
    async months(workspaceId, deviceId, ask) {
      const isYear = ({ keep = named?.home.history?.keep }: HomeRemembered): boolean => keep === "year";
      const asked = mayRemember(workspaceId, deviceId).find(({ room, reading }) => room === ask.room && reading === ask.reading);
      if (asked === undefined || !isYear(asked)) return asked === undefined ? undefined : "month";
      // Also while it is read: what is deleted by then is not told.
      const those = (): readonly HomeRemembered[] => mayRemember(workspaceId, deviceId).filter(isYear);
      return await madeOf(
        workspaceId,
        ask,
        those,
        HOME_HISTORY_HOUR_S,
        (draws, at) => draws.homeMonthsFrom(at),
        (draws, stretches, { reading, measure }, at, zone) => draws.homeMonthsOf(stretches, { reading, measure, now: at, zone }),
      );
    },
    async night(workspaceId, deviceId, ask) {
      const hours = await quietHoursOf(workspaceId);
      return await madeOf(
        workspaceId,
        ask,
        () => mayRemember(workspaceId, deviceId),
        HOME_HISTORY_STEP_S,
        (_draws, at) => at - NIGHT_WITHIN_MS,
        (draws, stretches, { reading, measure }, at, zone) => {
          const { from, until } = lastNightOf(hours, at, zone);
          return {
            from,
            until: Math.min(until, at),
            goesOn: at < until,
            was: draws.homeSpanOf(stretches, { reading, measure, from, until }),
          };
        },
      );
    },
    zoneOf,
    behind: (workspaceId, deviceId, of) => behind(workspaceId, deviceId, mayTell(deviceId), of),
    lookedAt: (deviceId, workspaceId, looks) =>
      looks.flatMap(({ room, reading }) => {
        const shows = showsNow(deviceId);
        return behind(workspaceId, deviceId, shows, { room, kinds: reading === undefined ? shows : [reading] });
      }),
    heardAt,
    open(deviceId, workspaceId, page, kinds, subject) {
      const watch = watching.get(deviceId);
      if (watch?.open !== true || watch.workspaceId !== workspaceId || watch.glass?.has(page) !== true) return false;
      keepFor(deviceId, kinds, subject);
      // A home may have more rooms than its screen was sent.
      if (subject !== undefined && !roomsOn(deviceId).includes(subject.room)) return false;
      // What is on the page is there before it is opened.
      tell();
      watch.glass.open(page);
      return true;
    },
    lets: (deviceId, workspaceId, kind) => named?.workspaceId === workspaceId && mayShow(deviceId).includes(kind),
    shows: (deviceId, workspaceId, kind) => named?.workspaceId === workspaceId && showsNow(deviceId).includes(kind),
    pagesChanged() {
      powerAnew();
      tell();
    },
    subject(deviceId) {
      const asked = askedFor.get(deviceId);
      return asked === undefined || asked.untilMs <= now() ? undefined : asked.subject;
    },
  };
}
