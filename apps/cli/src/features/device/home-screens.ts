import {
  type DeviceRecord,
  HOME_HISTORY_STEP_S,
  type DeviceHome,
  type HomeChart,
  type HomeChartAsk,
  type HomeSensors,
  TaviError,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import type {
  createPresenceDays,
  HomeLedger,
  HomeRemembered,
  homeChartFrom,
  homeChartOf,
  homeDayFrom,
  homeDayOf,
  homeOf,
  homePresenceOf,
  homeRememberedOf,
  PresenceDays,
  PresencePlace,
} from "@tavi/sensors";

import type { HomeHistory } from "../sensor/history.js";
import { REAL_DEVICE_TIME } from "./device-time.js";
import type { DeviceRegistry } from "./registry.js";

/**
 * What the screens of the devices served by name show of the home's sensors (`device.home`): of each, the kinds that a
 * person turned on for it, as they are now, and of those that are remembered the last day in short and the charts that are
 * asked for. A leak is on the glass at once; a kind that is turned off is gone from it as soon as that is saved. The last day
 * of who was in is noted here, in memory, for as long as a device shows it. Nothing of it is written anywhere or logged.
 */

/** Sensors speak several at a time: what they say together is sent as one. */
const TOGETHER_MS = 200;
/** How often it is looked at with nothing said, for a sensor falls silent without a word. */
const EVERY_MS = 60_000;

const NOTHING: DeviceHome = { rooms: [], doors: [], alarms: [] };

export interface HomeScreensDependencies {
  readonly devices: Pick<DeviceRegistry, "get" | "list" | "onChange">;
  /** The home's sensors as they are now; loaded when the first device shows any. */
  readonly sensors: () => Promise<{ readonly ledger: Pick<HomeLedger, "now" | "onChange">; readonly draws: HomeDraws }>;
  readonly history: Pick<HomeHistory, "stretches">;
  /** The time zone that a workspace's days are of. */
  readonly zoneOf: (workspaceId: string) => Promise<string>;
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
  readonly homeRememberedOf: typeof homeRememberedOf;
  readonly homeChartOf: typeof homeChartOf;
  readonly homeChartFrom: typeof homeChartFrom;
  readonly homeDayOf: typeof homeDayOf;
  readonly homeDayFrom: typeof homeDayFrom;
}

export interface HomeScreens {
  /** The device watches: it is sent what it shows now, and again as that changes. Answers how to stop. */
  watch(deviceId: string, workspaceId: string, send: (home: DeviceHome) => void): () => void;
  /** The home's rooms and sensors as a person named them, in the workspace whose home systems are read: no other is shown them. */
  named(workspaceId: string, home: HomeSensors | undefined): void;
  /** The chart that a person opened on the device: with nothing in it where the device does not show that reading, or it is not remembered. */
  chart(deviceId: string, workspaceId: string, ask: HomeChartAsk): Promise<HomeChart>;
}

interface Watching {
  readonly deviceId: string;
  readonly workspaceId: string;
  readonly send: (home: DeviceHome) => void;
  /** What was sent last; nothing yet as it opens, so that a screen that kept an old home is told in any case. */
  sent: string | undefined;
  /** The watch's own answer went out, which comes before what else it brings. */
  open: boolean;
}

/** The day of a reading, by the sensor that has it: in a room with another sensor it is another day. */
const dayOf = ({ sensor, reading }: HomeRemembered): string => `${reading} ${sensor}`;

const realAfter = (ms: number, act: () => void): (() => void) => {
  const timer = REAL_DEVICE_TIME.setTimeout(act, ms);
  timer.unref?.();
  return () => REAL_DEVICE_TIME.clearTimeout(timer);
};

export function createHomeScreens({
  devices,
  sensors,
  history,
  zoneOf,
  warn,
  after = realAfter,
  now = Date.now,
}: HomeScreensDependencies): HomeScreens {
  const watching = new Map<string, Watching>();
  let named: { readonly workspaceId: string; readonly home: HomeSensors } | undefined;
  let loaded: Awaited<ReturnType<HomeScreensDependencies["sensors"]>> | undefined;
  /** Noted also while the device is away: its screen has the whole day as it comes back. */
  let presence: PresenceDays | undefined;
  /** The devices whose screen has it, or will as they come back: of one that is there, its workspace is known. */
  const withDays = (): readonly DeviceRecord[] =>
    devices
      .list()
      .filter(
        ({ id, shows }) => shows.includes("presence-day") && (watching.get(id)?.workspaceId ?? named?.workspaceId) === named?.workspaceId,
      );
  const noted = (): readonly PresencePlace[] => {
    if (loaded === undefined || named === undefined) return [];
    const { draws } = loaded;
    const { home } = named;
    return withDays().flatMap(({ shows }) => draws.homePresenceOf(home, shows));
  };
  let callOffSoon: (() => void) | undefined;
  let callOffNext = (): void => {};

  const showsAny = ({ deviceId, workspaceId }: Pick<Watching, "deviceId" | "workspaceId">): boolean =>
    named?.workspaceId === workspaceId && (devices.get(deviceId)?.shows.length ?? 0) > 0;
  /** Of what the device shows, what is remembered. */
  const rememberedFor = (device: Pick<Watching, "deviceId" | "workspaceId">): readonly HomeRemembered[] =>
    !showsAny(device) || loaded === undefined || named === undefined
      ? []
      : loaded.draws.homeRememberedOf(named.home, devices.get(device.deviceId)?.shows ?? []);

  /** The last day of each reading that a screen shows, and what it is of: other ten minutes, or other readings, and it is made again. */
  let days: ReadonlyMap<string, readonly (number | null)[]> = new Map();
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
    const made = new Map<string, readonly (number | null)[]>();
    let failed = false;
    for (const [key, { sensor, reading }] of wanted) {
      const stretches = await history.stretches(workspaceId, { sensor, is: reading }, draws.homeDayFrom(at));
      failed ||= stretches === undefined;
      const day = stretches === undefined ? days.get(key) : draws.homeDayOf(stretches, reading, at);
      if (day !== undefined) made.set(key, day);
    }
    // Something else is wanted by now, and is being made.
    if (daysAre !== are) return;
    days = made;
    tell();
    // The next look, a minute from now, reads them again.
    if (failed && daysAre === are) daysAre = "";
  };

  const homeFor = (watch: Watching, { draws, ledger }: NonNullable<typeof loaded>, home: HomeSensors): DeviceHome => {
    const now = draws.homeOf(home, ledger, devices.get(watch.deviceId)?.shows ?? [], presence);
    const remembered = rememberedFor(watch);
    if (remembered.length === 0) return now;
    return {
      ...now,
      kept: [...new Set(remembered.map(({ reading }) => reading))],
      days: remembered.flatMap((one) => {
        const day = days.get(dayOf(one));
        return day === undefined ? [] : [{ room: one.room, reading: one.reading, day: [...day] }];
      }),
    };
  };
  const tell = (): void => {
    makeDays().catch((error: unknown) => warn("the last day of the home's readings could not be made", { reason: errorMessage(error) }));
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
      const home = shows && loaded !== undefined && named !== undefined ? homeFor(watch, loaded, named.home) : NOTHING;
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
  let loading = false;
  const load = async (): Promise<void> => {
    if (loading) return;
    loading = true;
    try {
      loaded = await sensors();
      presence = loaded.draws.createPresenceDays({ wallMs: now });
      loaded.ledger.onChange(soon);
      tell();
    } catch (error) {
      warn("the home's sensors could not be read for a screen", { reason: errorMessage(error) });
    } finally {
      loading = false;
    }
  };
  /** Tells every device what it shows now, and reads the sensors first where one of them shows any. */
  const begin = (): void => {
    if (loaded === undefined && ([...watching.values()].some(showsAny) || (named !== undefined && withDays().length > 0))) void load();
    tell();
  };
  devices.onChange(begin);

  return {
    watch(deviceId, workspaceId, send) {
      const mine: Watching = { deviceId, workspaceId, send, sent: undefined, open: false };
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
      begin();
    },
    async chart(deviceId, workspaceId, { room, reading, ago }) {
      const find = (): HomeRemembered | undefined =>
        rememberedFor({ deviceId, workspaceId }).find((one) => one.room === room && one.reading === reading);
      const asked = find();
      if (asked === undefined || loaded === undefined) return {};
      const { draws } = loaded;
      const at = now();
      const [zone, stretches] = await Promise.all([
        zoneOf(workspaceId),
        history.stretches(workspaceId, { sensor: asked.sensor, is: reading }, draws.homeChartFrom(at)),
      ]);
      // It may have been turned off, or deleted, while it was read.
      if (find()?.sensor !== asked.sensor) return {};
      // An empty chart would say that nothing is known.
      if (stretches === undefined)
        throw new TaviError("UNAVAILABLE", "what is remembered of the home could not be read; it can be asked for again");
      return draws.homeChartOf(stretches, { reading, ago, now: at, zone });
    },
  };
}
