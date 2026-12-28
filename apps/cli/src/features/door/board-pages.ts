import { isDeepStrictEqual } from "node:util";

import {
  DEVICE_LIGHTS,
  DEVICE_PAGE_HOLDS_MAX,
  linkPagesPieces,
  type ClientEvent,
  type DeviceArrange,
  type DeviceFill,
  type DevicePages,
  type DeviceSeen,
  type LinkClientMessage,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import type { Screen } from "./screens.js";
import type { DeviceSession } from "./session.js";

/**
 * The pages a person asked a device for, on its boards (`pages`, `fill`, `seen`, `arrange`). The owner has the list; the door passes it
 * on, says what is looked at on any of the boards, and has what a person did there arrive in its order, also when the owner was
 * away for a moment. What is looked at is held for as long as it is so, and is in no log.
 */

type Seen = Extract<LinkClientMessage, { readonly type: "seen" }>;
type Arrange = Extract<LinkClientMessage, { readonly type: "arrange" }>;

/** So much that was done while the owner was away is kept for it. */
const OWED_MOST = 16;
/** The owner was there and did not answer so often, for an `arrange`: it is let go, and the board told how its pages are. */
const REFUSED_MOST = 3;
const RETRY_MS = 2_000;
/** A page is gone to for whoever has just asked for it, and not for somebody who may have left: later than this it is only there. */
const GO_MS = 3_000;
/** What the owner said so long ago is not new any more, whoever is told of it again: of a price, of one whose market is closed, and of the weather. */
const OLD_MS = { price: 90_000, closed: 15 * 60_000, weather: 25 * 60_000 } as const;
const NOTHING_SEEN: DeviceSeen = { things: [], light: "dark" };

export interface BoardPagesOptions {
  /** The device's boards that were let in. */
  readonly screens: () => readonly Screen[];
  readonly ask: DeviceSession["ask"];
  readonly log: (line: string) => void;
  readonly nowMs: () => number;
  readonly retryMs?: number;
}

export interface BoardPages {
  readonly pages: (event: Extract<ClientEvent, { readonly kind: "device.pages" }>) => void;
  readonly fill: (event: Extract<ClientEvent, { readonly kind: "device.fill" }>) => void;
  /** False when that board has no such pages. */
  readonly seen: (screen: Screen, seen: Seen) => boolean;
  readonly arrange: (screen: Screen, arrange: Arrange) => boolean;
  /** What was done at a board was not taken, since it came too fast: it is told how its pages are. */
  readonly missed: (screen: Screen) => void;
  /** The owner is there, and watches: it is told what is looked at, and what was done meanwhile. */
  readonly again: () => void;
  /** The owner is away. */
  readonly lost: () => void;
  /** A board is gone: nothing is looked at there. */
  readonly left: () => void;
}

export function boardPages({ screens, ask, log, nowMs, retryMs = RETRY_MS }: BoardPagesOptions): BoardPages {
  const looking = new WeakMap<Screen, DeviceSeen>();
  let list: DevicePages | undefined;
  const fills = new Map<number, { readonly fill: DeviceFill; readonly cameMs: number }>();
  /** The page to go to that no board was told of yet, and when it was asked for. */
  let go: { readonly page: number; readonly atMs: number } | undefined;
  /** The owner is there, and watches: before that it would answer that there is no such page. */
  let here = false;

  const withPages = (): readonly Screen[] => screens().filter((screen) => screen.shows("pages") && looking.has(screen));
  const sendList = (screen: Screen, to?: number): void => {
    if (list !== undefined) for (const piece of linkPagesPieces({ ...list, ...definedOnly({ go: to }) })) screen.send(piece);
  };
  const sendFill = (screen: Screen, fill: DeviceFill): void => void screen.send({ type: "fill", ...fill });
  /** A board lets go of what is on no page it has: the list goes first, always. */
  const sendAll = (screen: Screen, to?: number): void => {
    sendList(screen, to);
    for (const { fill, cameMs } of fills.values()) {
      const goodMs = fill.weather !== undefined ? OLD_MS.weather : fill.state === "closed" ? OLD_MS.closed : OLD_MS.price;
      sendFill(screen, nowMs() - cameMs > goodMs ? { ...fill, state: "paused" } : fill);
    }
  };
  let trying: NodeJS.Timeout | undefined;
  /** The owner answered nothing, and the connection stands: it is asked again in a while, by what is there to be asked then. */
  const tryAgain = (): void => {
    if (trying !== undefined || !here) return;
    trying = setTimeout(() => {
      trying = undefined;
      if (!here) return;
      void tell();
      void settle();
    }, retryMs);
    trying.unref();
  };

  /** What was done at the boards, in its order, until the owner has taken it. */
  const owed: DeviceArrange[] = [];
  let settling = false;
  /** So often the first of them had no answer while the owner was there. */
  let refused = 0;
  const settle = async (): Promise<void> => {
    if (settling) return;
    settling = true;
    for (let next = owed[0]; here && next !== undefined; next = owed[0]) {
      const connection = connections;
      const taken = await ask({ action: "arrange", ...next });
      const lost = connection !== connections || !here;
      if (taken === undefined && lost) {
        // It may have been done before the answer was lost. Twice is as once, but for a swap: that would be turned back.
        if (next.do === "swap" && owed[0] === next) owed.shift();
        continue;
      }
      if (taken === undefined && (refused += 1) < REFUSED_MOST) {
        tryAgain();
        break;
      }
      refused = 0;
      // Unless it was let go of meanwhile, for one that came later.
      if (owed[0] === next) owed.shift();
      if (taken?.taken !== true) log("a page was gone before it was moved or removed here");
    }
    settling = false;
    // What the owner had said before it took all that is an older list: the last of them is sent.
    if (owed.length > 0) return;
    const to =
      go !== undefined && nowMs() - go.atMs <= GO_MS && list?.pages.some(({ id }) => id === go?.page) === true ? go.page : undefined;
    go = undefined;
    for (const screen of withPages()) sendAll(screen, to);
  };

  /** What is looked at on any of the boards, that of the brightest first, whose light counts for all. */
  const looked = (): DeviceSeen => {
    const all = withPages()
      .flatMap((screen) => looking.get(screen) ?? [])
      .filter(({ light }) => light !== "dark")
      .sort((a, b) => DEVICE_LIGHTS.indexOf(a.light) - DEVICE_LIGHTS.indexOf(b.light));
    const [brightest] = all;
    if (brightest === undefined) return NOTHING_SEEN;
    const things = [...new Set(all.flatMap((seen) => seen.things))].slice(0, DEVICE_PAGE_HOLDS_MAX);
    // Of the lit ones alone, whose light it is: nobody looks at a room on one that has dimmed beside it.
    const home = all.filter(({ light }) => light === brightest.light).flatMap((seen) => seen.home ?? []);
    const rooms = home.filter((one, i) => home.findIndex((other) => isDeepStrictEqual(one, other)) === i).slice(0, DEVICE_PAGE_HOLDS_MAX);
    return { things, light: brightest.light, ...(rooms.length === 0 ? {} : { home: rooms }) };
  };
  let told: DeviceSeen | undefined;
  let telling = false;
  const tell = async (): Promise<void> => {
    if (telling || !here) return;
    telling = true;
    // Only the last is worth saying of several that came meanwhile.
    for (let now = looked(); here && !isDeepStrictEqual(now, told); now = looked()) {
      const connection = connections;
      told = now;
      if ((await ask({ action: "seen", ...now })) !== undefined) continue;
      told = undefined;
      if (connection !== connections) continue;
      tryAgain();
      break;
    }
    telling = false;
  };
  /** Another number for each time the owner began to watch. */
  let connections = 0;

  return {
    pages: ({ pages, go: to, rest }) => {
      list = { pages, ...definedOnly({ rest }) };
      const things = new Set(pages.flatMap(({ on }) => on.map(({ id }) => id)));
      for (const id of fills.keys()) if (!things.has(id)) fills.delete(id);
      if (owed.length > 0) {
        if (to !== undefined) go = { page: to, atMs: nowMs() };
        return;
      }
      for (const screen of withPages()) sendList(screen, to);
    },
    fill: ({ fill }) => {
      fills.set(fill.id, { fill, cameMs: nowMs() });
      if (owed.length === 0) for (const screen of withPages()) sendFill(screen, fill);
    },
    seen: (screen, { type: _type, ...seen }) => {
      if (!screen.shows("pages")) return false;
      const first = !looking.has(screen);
      looking.set(screen, seen);
      // As it was welcomed it may have shown another list: it has this one once what was done there was taken.
      if (first && owed.length === 0) sendAll(screen);
      void tell();
      return true;
    },
    arrange: (screen, { type: _type, ...what }) => {
      if (!screen.shows("pages")) return false;
      if (owed.length === OWED_MOST) {
        log("too much was done with the pages while nobody took it: the oldest is let go");
        owed.shift();
      }
      owed.push(what);
      void settle();
      return true;
    },
    missed: (screen) => {
      if (looking.has(screen) && owed.length === 0) sendAll(screen);
    },
    again: () => {
      here = true;
      connections += 1;
      told = undefined;
      refused = 0;
      // Nobody has any such page: nothing of it is said.
      if (screens().some((screen) => screen.shows("pages"))) void tell();
      if (owed.length > 0) void settle();
    },
    lost: () => {
      here = false;
      // Who asked for it is not in front of it any more once the owner is back.
      go = undefined;
    },
    left: () => {
      if (told !== undefined) void tell();
    },
  };
}
