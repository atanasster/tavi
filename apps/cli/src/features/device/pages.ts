import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  DEVICE_PAGE_HOLDS_MAX,
  DEVICE_PAGE_ID_MAX,
  DEVICE_PAGES_MAX,
  DEVICE_THING_KINDS,
  deviceOfChat,
  deviceOperationKey,
  fillsPage,
  type DeviceArrange,
  type DeviceFill,
  type DevicePages,
  type DeviceSeen,
  type DeviceThingKind,
  type HardwarePages,
  DevicePageNameSchema,
  type InvocationContext,
  type PersistencePort,
} from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import { serialLock } from "@tavi/node-kit";
import { z } from "zod";

import { cutToLength } from "./display-fit.js";
import { keptFiles } from "./kept-file.js";
import { OWN_DEVICE } from "./holder.js";
import { namedDeviceStateFolder } from "./named.js";
import {
  askedFor,
  fitted,
  moveTo,
  named,
  NO_PAGES,
  pageOf,
  putBack,
  removePage,
  restOn,
  shownWith,
  swapped,
  takeOff,
  thingsOf,
  type ListedPage,
  type PageList,
  type PageSubject,
  type PageThing,
  type Removed,
} from "./page-list.js";
import { isCalled, type PageCommand, thingIn } from "./page-words.js";
import { DEVICE_STATE_DIRECTORY } from "./state.js";
import type { Reading, Reads, ReadSource } from "./reads.js";

/**
 * The pages that a person asked a device for (`device.pages`): kept here, with one thing on each or several, until somebody
 * removes them, and what is on them read only while it is looked at (`reads.ts`). The device's own pages, its clock and its
 * settings, are its boards' and not in the list. One list for a device, however many screens show it: it is told to each.
 *
 * The list is in the person's own data folder, so that it is there after a restart. What was removed is in memory alone, for as
 * long as it can be put back. What is looked at, and when, is in memory alone too: it decides what is read, which page makes
 * room and which one "this page" is, and is in no log, report or export.
 */

/** What was removed can be put back for so long. */
const PUT_BACK_MS = 10 * 60_000;
const PAGES_FILE = "pages.json";
/** What is said next goes on a page of its own for so long, after somebody said "new page". */
const NEW_PAGE_MS = 2 * 60_000;
/** A screen says what it shows as soon as a page is in its place: one that says nothing for so long did not go to it, being busy. */
const CAME_UP_MS = 10_000;
/** A page's name (`device.pages`). */
const NAME_MOST = 24;
/** What somebody calls a page, as a screen can be told it. A model may write anything, and a line break is no letter of a name. */
const nameOf = (said: string): string => cutToLength(said.replaceAll(/[\s\p{Cc}]+/gu, " ").trim(), NAME_MOST).trim();
/** An utterance's id has no colon: this is of what was said to the owner's own device, and of no other. */
const SAID_TO_OWN = /^device:[^:]+$/u;

const IdSchema = z.number().int().min(1).max(DEVICE_PAGE_ID_MAX);
const KeptSchema = z.strictObject({
  workspaceId: z.string().min(1),
  principalId: z.string().min(1),
  last: z.number().int().min(0).max(DEVICE_PAGE_ID_MAX),
  rest: IdSchema.optional(),
  pages: z
    .array(
      z.strictObject({
        id: IdSchema,
        // One that no screen could be told would keep all of the list from them.
        name: DevicePageNameSchema.optional().catch(undefined),
        on: z
          .array(
            z.strictObject({
              id: IdSchema,
              kind: z.enum(DEVICE_THING_KINDS),
              key: z.string().min(1).max(80),
              title: z.string().min(1).max(16),
              deep: z
                .number()
                .int()
                .min(0)
                .max(DEVICE_PAGE_HOLDS_MAX - 1),
            }),
          )
          .min(1)
          .max(DEVICE_PAGE_HOLDS_MAX)
          .refine((on) => fillsPage(on.map(({ deep }) => deep))),
      }),
    )
    .max(DEVICE_PAGES_MAX),
});

/** Who is told: their language, and their degrees. */
export interface PagePerson {
  readonly locale: Locale;
  readonly fahrenheit: boolean;
}

/** How the things of one kind are read, and what of that a screen is told. */
export interface PageKind<Value> {
  source(subject: PageSubject): ReadSource<Value>;
  /** Undefined where there is nothing to show yet. */
  fill(reading: Reading<Value>, person: PagePerson | undefined): Omit<DeviceFill, "id"> | undefined;
  /** What a person calls it besides its title. */
  names?(key: string): readonly string[];
}
/** Of whichever value: only the kind itself looks into it. */
type PageKinds = Partial<Readonly<Record<DeviceThingKind, PageKind<unknown>>>>;

export interface PagesDependencies {
  readonly dataDirectory: string;
  readonly tasks: Pick<PersistencePort["repositories"]["tasks"], "get" | "listAdmissions">;
  readonly kinds: PageKinds;
  readonly reads: Reads;
  readonly now: () => string;
  /** Whether the device shows what is that person's: nothing is shown or read for one who acts there no more, or whom it does not answer as now. */
  readonly ownerAllowed: (workspaceId: string, principalId: string, deviceId: string) => boolean;
  readonly personOf: (workspaceId: string, deviceId: string) => Promise<PagePerson>;
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
}

/** One screen of a device, or all those of one connection that say the same. */
interface PagesGlass {
  /** How many things a page of it has room for, as its boards said last: undefined for one that has no such pages. */
  readonly holds: () => number | undefined;
  readonly pages: (pages: DevicePages) => void;
  readonly fill: (fill: DeviceFill) => void;
  /** Whose connection it is on: what is looked at is said of that one. */
  readonly by?: object | undefined;
}

/** What somebody is told of what they asked for. */
type PageAnswer =
  | {
      readonly page: "shown" | "added" | "added to this page" | "added on a new page, since that one is full";
      readonly removedToMakeRoom?: string;
      /** It is up again whenever nobody is there. */
      readonly staysOnScreen?: true;
    }
  | { readonly page: "no room" | "not shown"; readonly why: string };

/** What came of what was said of a page, and what is on it. */
export interface PageSaid {
  readonly done:
    | "removed"
    | "back"
    | "stays"
    | "clock"
    | "none is up"
    | "no room"
    | "called"
    | "no name"
    | "goes on a new page"
    | "no new page";
  /** Of a page that was given a name, that one. */
  readonly page?: string;
}

/** What a model is told of it. */
type PageToldModel =
  | PageSaid
  | { readonly done: "not done"; readonly why: string }
  /** With what there is, by which it may find what was meant. */
  | { readonly done: "nothing by that name" | "nothing to put back"; readonly pages: readonly string[] };

export interface PagesOwner {
  /** The device watches: it is sent its pages once it says what is looked at. Answers how to stop. */
  watch(deviceId: string, workspaceId: string, glass: PagesGlass): () => void;
  /** What is looked at there, on the screens of the connection `by`: false for a device that is not watching, or has no such pages. */
  seen(deviceId: string, seen: DeviceSeen, by?: object): boolean;
  /** How many things a page there holds is another now, or whether it has any. */
  holdsChanged(deviceId: string): void;
  /** What a person did there with the pages: false where there is no such page any more. */
  arrange(deviceId: string, arrange: DeviceArrange, by?: object): boolean;
  /** Puts what was asked in a device's own chat on its screen, as it was `just` read: undefined for any other chat, and for a device that has no such pages. */
  ask(context: InvocationContext, subject: PageSubject, just: unknown): Promise<PageAnswer | undefined>;
  /** Takes these off the pages of the device whose chat asks, one of them by its key or all of the kind: how many went. Undefined as for `ask`. */
  remove(context: InvocationContext, what: { readonly kind: DeviceThingKind; readonly key?: string }): Promise<number | undefined>;
  /** Whether the device has such pages. */
  has(deviceId: string | undefined): boolean;
  /** Whether it is of something there: "remove milk" is of the shopping, and "put it back" of nothing where nothing was removed, or where something else was spoken of since. */
  means(deviceId: string, workspaceId: string, command: PageCommand): boolean;
  /** Does what somebody said of the pages there. `asks`: the key of what they said, by which a page that comes of it is known. Undefined where it means nothing there. */
  said(deviceId: string, workspaceId: string, command: PageCommand, asks?: string): PageSaid | undefined;
  /** The same for a model that read it in what a person said: what puts a page up is for whoever is at the device alone, as in `ask`. Undefined for a chat that is no device's with pages. */
  saidIn(context: InvocationContext, command: PageCommand): Promise<PageToldModel | undefined>;
  /** Its pages for whoever looks after the device, somewhere else than at it. */
  shown(deviceId: string): Omit<HardwarePages, "device">;
  /** What they change of one: its name, or none, or that it is there. False where there is no such page any more. */
  change(deviceId: string, page: number, to: { readonly name: string | null } | "remove"): boolean;
  /** Something else was said there, which a turn began on. */
  spokeOf(deviceId: string): void;
  /** The device answers as somebody else from now on: what it showed goes at once, and cannot be put back there. */
  heldAnew(deviceId: string): void;
  /** The device was taken out, or another added under its id: what it showed is nobody's. */
  forget(deviceId: string): void;
}

interface Kept extends PageList {
  readonly workspaceId: string;
  readonly principalId: string;
}

interface Watching {
  readonly workspaceId: string;
  readonly glass: PagesGlass;
  /** Undefined until it said so: it is told nothing before. */
  seen: DeviceSeen | undefined;
  /** By the count that `used` goes by. */
  seenAt: number;
  /** What it was sent last: the list, and of each thing. */
  sent: string | undefined;
  /** Undefined until it is looked up: what is told in words waits for it. */
  person: PagePerson | undefined;
  readonly filled: Map<number, { readonly told: string; readonly readAt: number | undefined }>;
  readonly read: ReturnType<Reads["watch"]>;
}

/** What is asked for next goes on a page of its own. */
interface Fresh {
  /** Somebody made an empty page on this connection's screen: until another is looked at there. Else they said so, and it is for a while. */
  readonly on?: object | undefined;
  readonly seenThere: boolean;
  readonly untilMs: number;
}

const titlesOf = (page: ListedPage): string => page.name ?? page.on.map(({ title }) => title).join(", ");

const titleOfRemoved = (one: Removed): string => ("thing" in one ? one.thing.title : titlesOf(one.page));
/** Where all that was removed stands again, since somebody asked for it anew. */
function thereAgain(list: PageList, one: Removed): ListedPage | undefined {
  const things = "thing" in one ? [one.thing] : one.page.on;
  const pages = things.map((thing) => list.pages.find(({ on }) => on.some(({ kind, key }) => kind === thing.kind && key === thing.key)));
  return pages.includes(undefined) ? undefined : pages[0];
}
/** As many of these as may be are back, and the page of the first of them: the last goes first, since each stood where it did once those after it were gone. `left`: there is no room for them. */
function allBack(
  list: PageList,
  removed: readonly Removed[],
  holds: number,
):
  | { readonly list: PageList; readonly page: ListedPage; readonly back: readonly Removed[]; readonly left: readonly Removed[] }
  | undefined {
  let there: { readonly list: PageList; readonly page: ListedPage } | undefined;
  const back: Removed[] = [];
  const left: Removed[] = [];
  for (const one of removed.toReversed()) {
    const now = there?.list ?? list;
    const again = thereAgain(now, one);
    const put = again === undefined ? putBack(now, one, holds) : { list: now, page: again };
    if (put !== undefined) there = put;
    (put === undefined ? left : back).unshift(one);
  }
  return there === undefined ? undefined : { ...there, back, left };
}

/** What one step removed. `spokeSince`: something else was spoken of; `noRoom`: it was asked for back, and all pages were taken. */
interface RemovedStep {
  readonly what: readonly Removed[];
  readonly untilMs: number;
  readonly spokeSince?: true;
  readonly noRoom?: true;
}

export function createDevicePages(deps: PagesDependencies): PagesOwner {
  /** Each device's screens, the last to come at the end. */
  const watching = new Map<string, readonly Watching[]>();
  const fresh = new Map<string, Fresh>();
  /** What one step removed, the first of it first. */
  const removed = new Map<string, RemovedStep>();
  /** The step that had no room when somebody asked for it back, once they removed something else to make some. */
  const waits = new Map<string, RemovedStep>();
  /** What was said last and did something, so that a retry does it no second time. */
  const heard = new Map<string, { readonly key: string; readonly said: PageSaid }>();
  /** What somebody said to keep that is on no page yet: it is once the turn they began has asked for it. */
  const keeps = new Map<string, { readonly key: string; readonly called: string; readonly used?: true }>();
  /** When each page was looked at last, by a count of its own: a clock may be set back. */
  const used = new Map<string, Map<number, number>>();
  /** The page that came up for what was asked last, until a screen says what is looked at after that: two things asked for in one breath go on one page. */
  const cameUp = new Map<string, { readonly page: number; readonly at: number; readonly untilMs: number }>();
  let looks = 0;
  const nowMs = (): number => Date.parse(deps.now());

  /** Those of a device that have such pages. */
  const glassesOf = (deviceId: string): readonly Watching[] =>
    (watching.get(deviceId) ?? []).filter(({ glass }) => glass.holds() !== undefined);
  /** How many things a page of the device has room for: on each of its screens, so that the least of them says. */
  const holdsOf = (deviceId: string): number | undefined => {
    const holds = glassesOf(deviceId).flatMap(({ glass }) => glass.holds() ?? []);
    return holds.length === 0 ? undefined : Math.min(...holds);
  };

  const folderOf = (deviceId: string): string =>
    deviceId === OWN_DEVICE ? join(deps.dataDirectory, DEVICE_STATE_DIRECTORY) : namedDeviceStateFolder(deps.dataDirectory, deviceId);
  const kept = keptFiles<Kept>({
    fileOf: (deviceId) => join(folderOf(deviceId), PAGES_FILE),
    parse: (value) => KeptSchema.parse(value),
    what: "the pages of a device",
    warn: deps.warn,
  });
  const keptOn = kept.of;
  /** The device's list in this workspace: an empty one where it is another's, or of one who no longer acts there. */
  const listOf = (deviceId: string, workspaceId: string): PageList => {
    const theirs = keptOn(deviceId);
    return theirs?.workspaceId === workspaceId && deps.ownerAllowed(workspaceId, theirs.principalId, deviceId) ? theirs : NO_PAGES;
  };
  const keep = (deviceId: string, whose: Pick<Kept, "workspaceId" | "principalId">, { pages, rest, last }: PageList): void => {
    const next: Kept = { workspaceId: whose.workspaceId, principalId: whose.principalId, last, ...definedOnly({ rest }), pages };
    kept.keep(deviceId, next);
  };
  const lastOf = (steps: Map<string, RemovedStep>, deviceId: string): readonly Removed[] => {
    const last = steps.get(deviceId);
    if (last !== undefined && last.untilMs > nowMs()) return last.what;
    steps.delete(deviceId);
    return [];
  };
  /** What can still be put back there. */
  const removedOn = (deviceId: string): readonly Removed[] => lastOf(removed, deviceId);
  /** And what somebody means by it: "it" is something else once something else was spoken of. */
  const canBeBack = (deviceId: string, { it }: { readonly it?: true }): readonly Removed[] => {
    const could = removedOn(deviceId);
    return it === true && removed.get(deviceId)?.spokeSince === true ? [] : could;
  };
  const wasRemoved = (deviceId: string, what: readonly Removed[]): void => {
    if (what.length === 0) return;
    const before = removed.get(deviceId);
    if (before?.noRoom === true) waits.set(deviceId, before);
    removed.set(deviceId, { what, untilMs: nowMs() + PUT_BACK_MS });
  };

  const sourceOf = (thing: PageThing): ReadSource<unknown> | undefined => deps.kinds[thing.kind]?.source(thing);
  const inView = (deviceId: string, watch: Watching): readonly PageThing[] => {
    const things = watch.seen?.things ?? [];
    return thingsOf(listOf(deviceId, watch.workspaceId)).filter(({ id }) => things.includes(id));
  };
  /** The page that is looked at: where that is one on each of several screens, on the one that said so last. */
  const pageUp = (deviceId: string, workspaceId: string): ListedPage | undefined => {
    const seen = glassesOf(deviceId)
      .flatMap((watch) => {
        const [first] = inView(deviceId, watch);
        return first === undefined ? [] : [{ thing: first.id, at: watch.seenAt }];
      })
      .sort((a, b) => b.at - a.at);
    const came = cameUp.get(deviceId);
    const saidSince = glassesOf(deviceId).some(({ seenAt }) => seenAt > (came?.at ?? 0));
    if (came !== undefined && !saidSince && came.untilMs > nowMs()) {
      const page = listOf(deviceId, workspaceId).pages.find(({ id }) => id === came.page);
      if (page !== undefined) return page;
    }
    return seen[0] === undefined ? undefined : pageOf(listOf(deviceId, workspaceId), seen[0].thing);
  };
  /** Nobody looked at it for longer than it is good for: a screen that is told of it before it is read again shows it as old. */
  const isOld = (source: ReadSource<unknown>, { value, readAt }: Reading<unknown>): boolean =>
    readAt !== undefined && nowMs() - readAt > 1.5 * (source.restsMs?.(value) ?? source.everyMs.dimmed);
  const tellFill = (watch: Watching, thing: PageThing): void => {
    const source = sourceOf(thing);
    const reading = source === undefined ? undefined : deps.reads.last(source);
    const shows = reading === undefined ? undefined : deps.kinds[thing.kind]?.fill(reading, watch.person);
    if (source === undefined || reading === undefined || shows === undefined) return;
    const fill: DeviceFill = {
      id: thing.id,
      ...shows,
      ...(isOld(source, reading) ? { state: "paused" as const } : {}),
    };
    const told = JSON.stringify(fill);
    const { readAt } = reading;
    const had = watch.filled.get(thing.id);
    // What was read again and is the same is told too: a screen knows by that alone that it is not old. One that could not be read is not.
    if (had?.told === told && had.readAt === readAt) return;
    watch.filled.set(thing.id, { told, readAt });
    watch.glass.fill(fill);
  };
  /** Sends a screen the list where it is another than it has, or where there is a page to go to; and what is on the pages that it was told nothing of. */
  const tellOne = (deviceId: string, watch: Watching, go?: number): void => {
    const holds = watch.glass.holds();
    if (watch.seen === undefined || holds === undefined) return;
    const { pages, rest } = shownWith(listOf(deviceId, watch.workspaceId), holds);
    const list: DevicePages = {
      pages: pages.map(({ id, name, on }) => ({
        id,
        ...definedOnly({ name }),
        on: on.map((thing) => ({ id: thing.id, kind: thing.kind, title: thing.title, deep: thing.deep })),
      })),
      ...definedOnly({ rest }),
    };
    const told = JSON.stringify(list);
    if (told !== watch.sent || go !== undefined) {
      watch.sent = told;
      watch.glass.pages({ ...list, ...definedOnly({ go }) });
    }
    const things = pages.flatMap(({ on }) => on);
    for (const id of watch.filled.keys()) if (!things.some((thing) => thing.id === id)) watch.filled.delete(id);
    for (const thing of things) if (!watch.filled.has(thing.id)) tellFill(watch, thing);
    watch.read.changed();
  };
  const tellPages = (deviceId: string, go?: number): void => {
    for (const watch of watching.get(deviceId) ?? []) tellOne(deviceId, watch, go);
  };
  /** The list is another now: it is kept, and told with the page to go to. */
  const change = (deviceId: string, whose: Pick<Kept, "workspaceId" | "principalId">, list: PageList, go?: number): void => {
    keep(deviceId, whose, list);
    tellPages(deviceId, go);
  };

  /** Many screens come at the same moment, once the owner has started again. */
  const inTurn = serialLock();
  /** Looks up who is told: they may have chosen another language since. What was told in the one before is told again. */
  const knowPerson = async (deviceId: string, watch: Watching): Promise<void> => {
    try {
      const person = await inTurn(async () => await deps.personOf(watch.workspaceId, deviceId));
      const same = watch.person?.locale === person.locale && watch.person.fahrenheit === person.fahrenheit;
      watch.person = person;
      if (same || watch.seen === undefined || watching.get(deviceId)?.includes(watch) !== true || watch.glass.holds() === undefined) return;
      for (const thing of thingsOf(listOf(deviceId, watch.workspaceId))) tellFill(watch, thing);
    } catch (error) {
      deps.warn("whose a device is could not be looked up", { device: deviceId, reason: errorMessage(error) });
    }
  };

  /** What was done and looked at there is known no more: what was removed is put back by nobody. */
  const forgetSteps = (deviceId: string): void => {
    keeps.delete(deviceId);
    fresh.delete(deviceId);
    removed.delete(deviceId);
    waits.delete(deviceId);
    heard.delete(deviceId);
    used.delete(deviceId);
    cameUp.delete(deviceId);
  };

  /** The device in whose own chat something is asked, where it has pages. */
  const askingOn = async ({ workspaceId, principalId, chatTaskId, runId }: InvocationContext) => {
    const chat = await deps.tasks.get(chatTaskId ?? runId);
    if (chat === undefined) return undefined;
    // The owner's own device talks in Home: in that of whoever it is.
    const theirs = keptOn(OWN_DEVICE);
    // What was kept for one who may not act here any more is nobody's, and is begun anew.
    const whose = theirs !== undefined && theirs === listOf(OWN_DEVICE, workspaceId) ? theirs.principalId : undefined;
    const isOwn = chat.chatKind === "home" && [undefined, principalId].includes(whose);
    const deviceId = deviceOfChat(chat) ?? (isOwn ? OWN_DEVICE : undefined);
    const holds = deviceId === undefined ? undefined : holdsOf(deviceId);
    if (deviceId === undefined || holds === undefined || !isWatchedIn(deviceId, workspaceId)) return undefined;
    // A chat that it spoke in for somebody it answers no more puts nothing on it.
    if (!deps.ownerAllowed(workspaceId, principalId, deviceId)) return undefined;
    return { deviceId, holds };
  };
  const isWatchedIn = (deviceId: string, workspaceId: string): boolean =>
    glassesOf(deviceId).some((watch) => watch.workspaceId === workspaceId);

  /** The key of what whoever is at the device asked for themself: not of a rule or another chat that has it do something, nor what goes on by itself for minutes after. */
  const askedThere = async (deviceId: string, { runId, chatTaskId }: InvocationContext): Promise<string | undefined> => {
    if (chatTaskId !== undefined && chatTaskId !== runId) return undefined;
    const began = (await deps.tasks.listAdmissions(runId)).findLast(({ kind }) => kind === "start" || kind === "reply")?.operationKey;
    const there = deviceId === OWN_DEVICE ? SAID_TO_OWN.test(began ?? "") : began?.startsWith(deviceOperationKey("", deviceId)) === true;
    return there ? began : undefined;
  };
  /** What is kept for it, of one who may still act there. */
  const theirsOn = (deviceId: string): { readonly kept: Kept; readonly list: PageList } | undefined => {
    const theirs = keptOn(deviceId);
    return theirs !== undefined && theirs === listOf(deviceId, theirs.workspaceId) ? { kept: theirs, list: theirs } : undefined;
  };
  /** A device whose pages somebody speaks of: its list, where whose it is may act there. */
  const saidOn = (deviceId: string, workspaceId: string) => {
    const holds = holdsOf(deviceId);
    if (holds === undefined || !isWatchedIn(deviceId, workspaceId)) return undefined;
    const kept = keptOn(deviceId);
    const list = listOf(deviceId, workspaceId);
    return { holds, list, theirs: kept === list ? kept : undefined };
  };
  /** Whether what is asked for next goes on a page of its own. */
  const isFresh = (deviceId: string): boolean => (fresh.get(deviceId)?.untilMs ?? 0) > nowMs();
  /** What somebody calls so, on the page that is up before any other. */
  const calledOn = (list: PageList, called: string, up?: ListedPage): PageThing | undefined =>
    [...(up?.on ?? []), ...thingsOf(list)].find(({ kind, key, title }) =>
      isCalled(called, [title, ...(deps.kinds[kind]?.names?.(key) ?? [])]),
    );
  /** The page that somebody gave that name. Of what they say now "the" and "page" are taken off, so they may be missing from it. */
  const pageCalled = (list: PageList, called: string): ListedPage | undefined =>
    list.pages.find(({ name }) => name !== undefined && isCalled(called, [name, thingIn(name, "en"), thingIn(name, "bg")]));
  const isOnAny = (list: PageList, called: string): boolean =>
    calledOn(list, called) !== undefined || pageCalled(list, called) !== undefined;
  /** Whether what somebody calls so is on the page that is there when nobody is. */
  const isKept = (list: PageList, called: string): boolean => {
    const rest = list.pages.find(({ id }) => id === list.rest);
    return rest !== undefined && isOnAny({ ...list, pages: [rest] }, called);
  };
  /** Glass that has room for less than a page has: what is over has pages of its own from now on, as far as there may be so many. */
  const fit = (deviceId: string, workspaceId: string): void => {
    const theirs = keptOn(deviceId);
    const list = listOf(deviceId, workspaceId);
    const holds = holdsOf(deviceId);
    if (theirs !== list || holds === undefined) return;
    const fits = fitted(list, holds);
    if (fits !== list) keep(deviceId, theirs, fits);
  };
  const done = (deviceId: string, workspaceId: string, command: PageCommand, key?: string): PageSaid | undefined => {
    const asks = saidOn(deviceId, workspaceId);
    if (asks === undefined) return undefined;
    const { theirs, list, holds } = asks;
    const up = pageUp(deviceId, workspaceId);
    if (command.do === "new") {
      // On small glass each thing has a page of its own in any case, and the one that was used longest ago makes room for it.
      if (holds > 1 && list.pages.length >= DEVICE_PAGES_MAX) return { done: "no new page" };
      fresh.set(deviceId, { seenThere: false, untilMs: nowMs() + NEW_PAGE_MS });
      return { done: "goes on a new page" };
    }
    if (command.do === "name") {
      if (up === undefined || theirs === undefined) return { done: "no name" };
      const name = nameOf(command.name);
      if (name === "") return { done: "no name" };
      change(deviceId, theirs, named(list, up.id, name) ?? list);
      return { done: "called", page: name };
    }
    if (command.do === "clock") {
      if (command.called !== undefined && !isKept(list, command.called)) return undefined;
      if (theirs !== undefined) change(deviceId, theirs, { ...list, rest: undefined });
      return { done: "clock" };
    }
    if (command.do === "back") {
      const could = canBeBack(deviceId, command);
      const last = could.at(-1);
      if (theirs === undefined || last === undefined) return undefined;
      // Another page was removed to make room for what had none: that is what is meant, and what was removed for it is the next.
      const waited = lastOf(waits, deviceId).filter((one) => thereAgain(list, one) === undefined);
      const forIt = list.pages.length < DEVICE_PAGES_MAX ? allBack(list, waited, holds) : undefined;
      const put = forIt ?? allBack(list, could, holds);
      // What has no room stays to be put back: somebody may remove another page first.
      if (put === undefined) {
        const step = removed.get(deviceId);
        if (step !== undefined) removed.set(deviceId, { ...step, noRoom: true });
        return { done: "no room", page: titleOfRemoved(last) };
      }
      if (forIt === undefined) {
        removed.delete(deviceId);
        wasRemoved(deviceId, put.left);
      } else if (put.left.length === 0) waits.delete(deviceId);
      else waits.set(deviceId, { what: put.left, untilMs: nowMs() + PUT_BACK_MS });
      change(deviceId, theirs, put.list, put.page.id);
      return { done: "back", page: put.back.map(titleOfRemoved).join(", ") };
    }
    const thing = command.called === undefined ? undefined : calledOn(list, command.called, up);
    const page = thing === undefined ? (command.called === undefined ? up : pageCalled(list, command.called)) : pageOf(list, thing.id);
    if (page === undefined || theirs === undefined) {
      if (command.called === undefined) return { done: "none is up" };
      if (command.do === "keep" && key !== undefined) keeps.set(deviceId, { key, called: command.called });
      return undefined;
    }
    if (command.do === "keep") {
      const next = restOn(list, page.id);
      if (next !== undefined) change(deviceId, theirs, next, page.id);
      return { done: "stays", page: titlesOf(page) };
    }
    const off = thing === undefined ? removePage(list, page.id) : takeOff(list, thing.id);
    if (off?.removed === undefined) return undefined;
    wasRemoved(deviceId, [off.removed]);
    change(deviceId, theirs, off.list);
    return { done: "removed", page: titleOfRemoved(off.removed) };
  };

  return {
    watch(deviceId, workspaceId, glass) {
      const read = deps.reads.watch({
        wants: () => ({
          sources: inView(deviceId, mine).flatMap((thing) => sourceOf(thing) ?? []),
          // Its board with pages may have left while another stays: nothing is looked at.
          light: (glass.holds() === undefined ? undefined : mine.seen?.light) ?? "dark",
          untilMs: Number.POSITIVE_INFINITY,
        }),
        told: () => {
          for (const thing of inView(deviceId, mine)) tellFill(mine, thing);
        },
      });
      const mine: Watching = {
        workspaceId,
        glass,
        seen: undefined,
        seenAt: 0,
        sent: undefined,
        person: undefined,
        filled: new Map(),
        read,
      };
      // A connection watches once: its earlier one is over.
      const others = (watching.get(deviceId) ?? []).filter((one) => {
        if (one.glass.by !== glass.by) return true;
        one.read.gone();
        return false;
      });
      watching.set(deviceId, [...others, mine]);
      void knowPerson(deviceId, mine);
      return () => {
        read.gone();
        // The empty page is gone with its screen.
        if (fresh.get(deviceId)?.seenThere === true && fresh.get(deviceId)?.on === glass.by) fresh.delete(deviceId);
        const left = (watching.get(deviceId) ?? []).filter((one) => one !== mine);
        if (left.length === 0) watching.delete(deviceId);
        else watching.set(deviceId, left);
      };
    },
    seen(deviceId, seen, by) {
      const watch = watching.get(deviceId)?.find(({ glass }) => glass.by === by);
      if (watch === undefined) return false;
      // Kept in any case: it may be here before what the board can do is, and is not said twice.
      // One that dims by itself, or lights for the page that is about to come, is looked at no more than before.
      const onlyLight = watch.seen !== undefined && watch.seen.light !== seen.light && isDeepStrictEqual(watch.seen.things, seen.things);
      watch.seen = seen;
      if (!onlyLight) watch.seenAt = looks += 1;
      const empty = fresh.get(deviceId);
      if (empty?.seenThere === true && empty.on === by) fresh.delete(deviceId);
      if (watch.glass.holds() === undefined) {
        watch.read.changed();
        return false;
      }
      // They may have chosen another language, or another time zone, since it connected.
      void knowPerson(deviceId, watch);
      fit(deviceId, watch.workspaceId);
      for (const thing of inView(deviceId, watch)) {
        const page = pageOf(listOf(deviceId, watch.workspaceId), thing.id);
        const pages = used.get(deviceId) ?? new Map<number, number>();
        used.set(deviceId, pages);
        if (page !== undefined) pages.set(page.id, (looks += 1));
      }
      tellPages(deviceId);
      return true;
    },
    holdsChanged(deviceId) {
      const all = watching.get(deviceId) ?? [];
      for (const watch of all) watch.read.changed();
      const [first] = glassesOf(deviceId);
      if (first === undefined) return;
      fit(deviceId, first.workspaceId);
      tellPages(deviceId);
      for (const watch of all) void knowPerson(deviceId, watch);
    },
    arrange(deviceId, arrange, by) {
      const watch = watching.get(deviceId)?.find(({ glass }) => glass.by === by);
      const theirs = keptOn(deviceId);
      // A board that did it may have left before it was taken.
      const holds = holdsOf(deviceId) ?? DEVICE_PAGE_HOLDS_MAX;
      if (watch === undefined) return false;
      const list = listOf(deviceId, watch.workspaceId);
      const { do: what, page = 0, thing = 0 } = arrange;
      if (what === "new") {
        if (list.pages.length >= DEVICE_PAGES_MAX) return false;
        fresh.set(deviceId, { on: by, seenThere: true, untilMs: Number.POSITIVE_INFINITY });
        return true;
      }
      let next: PageList | undefined;
      if (what === "remove" || what === "take") {
        const done = what === "remove" ? removePage(list, page) : takeOff(list, thing);
        if (theirs === list && done?.removed !== undefined) wasRemoved(deviceId, [done.removed]);
        next = done?.list;
      } else if (what === "back") {
        // A board that names a page means that one, and not what was removed elsewhere since. With none all of what one step removed is back.
        const could = removedOn(deviceId);
        const back = arrange.page === undefined ? could : could.filter((one) => one.page.id === arrange.page);
        const rest = could.filter((one) => !back.includes(one));
        const put = allBack(list, back, holds);
        // Where it is there again already, under another number, the board that put it back is told so.
        next = put?.list === list ? undefined : put?.list;
        if (next !== undefined && theirs === list) {
          removed.delete(deviceId);
          wasRemoved(deviceId, [...rest, ...(put?.left ?? [])]);
        }
      } else next = what === "move" ? moveTo(list, thing, arrange.page, holds) : swapped(list, thing, arrange.with ?? 0);
      // Of one who may not act there now nothing is shown, and nothing is changed.
      if (next === undefined || theirs === undefined || theirs !== list) {
        // It shows something else than there is: it is told the list again.
        watch.sent = undefined;
        tellOne(deviceId, watch);
        return false;
      }
      change(deviceId, theirs, next);
      return true;
    },
    async ask(context, subject, just) {
      const asks = await askingOn(context);
      if (asks === undefined) return undefined;
      const { deviceId, holds } = asks;
      const { workspaceId, principalId } = context;
      const began = await askedThere(deviceId, context);
      // Most that is asked in Home is typed there, by somebody who looks at that.
      if (began === undefined && deviceId === OWN_DEVICE) return undefined;
      if (began === undefined) return { page: "not shown", why: "only what somebody asks at the device itself goes on its screen" };
      await Promise.all(glassesOf(deviceId).map(async (watch) => await knowPerson(deviceId, watch)));
      const list = listOf(deviceId, workspaceId);
      const asked = askedFor(list, subject, {
        holds,
        up: pageUp(deviceId, workspaceId)?.id,
        used: (page) => used.get(deviceId)?.get(page),
        fresh: isFresh(deviceId),
        removed: [...removedOn(deviceId), ...lastOf(waits, deviceId)],
      });
      fresh.delete(deviceId);
      if (asked.how === "no-room") return { page: "no room", why: "every page on this device is full: something has to be removed first" };
      const source = sourceOf({ ...subject, id: 0, deep: 0 });
      if (source !== undefined) deps.reads.knows(source, just);
      // It is what they named; else the first that they asked for, which they may have called something else.
      const wanted = keeps.get(deviceId);
      const named =
        wanted?.key === began && isCalled(wanted.called, [subject.title, ...(deps.kinds[subject.kind]?.names?.(subject.key) ?? [])]);
      const stays = named || (wanted?.key === began && wanted.used !== true);
      if (named) keeps.delete(deviceId);
      else if (stays) keeps.set(deviceId, { ...wanted, used: true });
      const next = (stays ? restOn(asked.list, asked.page.id) : undefined) ?? asked.list;
      cameUp.set(deviceId, { page: asked.page.id, at: (looks += 1), untilMs: nowMs() + CAME_UP_MS });
      // Who hears that it made room and says "put it back" means this one: it has room again once another is removed.
      const gone = asked.instead && removePage(list, asked.instead.id)?.removed;
      if (gone !== undefined) wasRemoved(deviceId, [gone]);
      change(deviceId, { workspaceId, principalId }, next, asked.page.id);
      const how = {
        there: "shown",
        new: "added",
        joined: "added to this page",
        full: "added on a new page, since that one is full",
      } as const;
      return {
        page: how[asked.how],
        ...definedOnly({ removedToMakeRoom: asked.instead && titlesOf(asked.instead) }),
        ...(stays ? { staysOnScreen: true as const } : {}),
      };
    },
    async remove(context, { kind, key }) {
      const asks = await askingOn(context);
      if (asks === undefined) return undefined;
      const { deviceId } = asks;
      let list = listOf(deviceId, context.workspaceId);
      const off: Removed[] = [];
      const gone = thingsOf(list).filter((one) => one.kind === kind && (key === undefined || one.key === key));
      for (const { id } of gone) {
        const done = takeOff(list, id);
        if (done?.removed !== undefined) off.push(done.removed);
        list = done?.list ?? list;
      }
      wasRemoved(deviceId, off);
      if (gone.length > 0) change(deviceId, context, list);
      return gone.length;
    },
    has: (deviceId) => deviceId !== undefined && holdsOf(deviceId) !== undefined,
    means(deviceId, workspaceId, command) {
      const asks = saidOn(deviceId, workspaceId);
      if (asks === undefined) return false;
      if (command.do === "back") return canBeBack(deviceId, command).length > 0;
      if (command.do === "new" || command.do === "name") return true;
      if (command.do === "clock") return command.called === undefined || isKept(asks.list, command.called);
      return command.called === undefined || isOnAny(asks.list, command.called);
    },
    said(deviceId, workspaceId, command, key) {
      const before = heard.get(deviceId);
      if (key !== undefined && before?.key === key) return before.said;
      const said = done(deviceId, workspaceId, command, key);
      if (said !== undefined && key !== undefined) heard.set(deviceId, { key, said });
      return said;
    },
    async saidIn(context, command) {
      const asks = await askingOn(context);
      if (asks === undefined) return undefined;
      const { deviceId } = asks;
      const puts = ["back", "keep", "new"].includes(command.do);
      if (puts && (await askedThere(deviceId, context)) === undefined)
        return { done: "not done", why: "only what somebody asks at the device itself goes on its screen" };
      const pages = (): readonly string[] => listOf(deviceId, context.workspaceId).pages.map(titlesOf);
      return (
        done(deviceId, context.workspaceId, command) ??
        (command.do === "back" ? { done: "nothing to put back", pages: pages() } : { done: "nothing by that name", pages: pages() })
      );
    },
    shown(deviceId) {
      const { pages, rest } = theirsOn(deviceId)?.list ?? NO_PAGES;
      return {
        pages: pages.map(({ id, name, on }) => ({
          id,
          ...definedOnly({ name }),
          on: on.map(({ kind, title }) => ({ kind, title })),
          ...(id === rest ? { rests: true as const } : {}),
        })),
        connected: holdsOf(deviceId) !== undefined,
      };
    },
    change(deviceId, page, to) {
      const theirs = theirsOn(deviceId);
      if (theirs === undefined) return false;
      const { kept: whose, list } = theirs;
      const off = to === "remove" ? removePage(list, page) : undefined;
      const name = to === "remove" || to.name === null ? undefined : nameOf(to.name);
      if (name === "") return false;
      const next = to === "remove" ? off?.list : named(list, page, name);
      if (next === undefined) return false;
      if (off?.removed !== undefined) wasRemoved(deviceId, [off.removed]);
      change(deviceId, whose, next);
      return true;
    },
    spokeOf(deviceId) {
      const last = removed.get(deviceId);
      if (last !== undefined) removed.set(deviceId, { ...last, spokeSince: true });
    },
    heldAnew(deviceId) {
      forgetSteps(deviceId);
      for (const watch of watching.get(deviceId) ?? []) void knowPerson(deviceId, watch);
      tellPages(deviceId);
    },
    forget(deviceId) {
      kept.forget(deviceId);
      forgetSteps(deviceId);
    },
  };
}
