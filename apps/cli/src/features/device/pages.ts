import { readFileSync } from "node:fs";
import { join } from "node:path";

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
  type InvocationContext,
  type PersistencePort,
} from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import { makePrivateDirectory, writeJsonAtomic } from "@tavi/node-kit";
import { z } from "zod";

import { namedDeviceStateFolder } from "./named.js";
import {
  askedFor,
  fitted,
  moveTo,
  NO_PAGES,
  pageOf,
  putBack,
  removePage,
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
import type { Reading, Reads, ReadSource } from "./reads.js";

/**
 * The pages that a person asked a device served by name for (`device.pages`): kept here, one for each thing, until somebody
 * removes them, and what is on them read only while it is looked at (`reads.ts`). The device's own pages, its clock and its
 * settings, are its boards' and not in the list.
 *
 * The list is in the person's own data folder, so that it is there after a restart. What was removed is in memory alone, for as
 * long as it can be put back. What is looked at, and when, is in memory alone too: it decides what is read, which page makes
 * room and which one "this page" is, and is in no log, report or export.
 */

/** What was removed can be put back for so long. */
const PUT_BACK_MS = 10 * 60_000;
const PAGES_FILE = "pages.json";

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
        name: z.string().min(1).max(24).optional(),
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

/** How the things of one kind are read, and what of that a screen is told. */
export interface PageKind<Value> {
  source(subject: PageSubject): ReadSource<Value>;
  /** Undefined where there is nothing to show yet. */
  fill(reading: Reading<Value>): Omit<DeviceFill, "id"> | undefined;
}
/** Of whichever value: only the kind itself looks into it. */
type PageKinds = Partial<Readonly<Record<DeviceThingKind, PageKind<unknown>>>>;

export interface PagesDependencies {
  readonly dataDirectory: string;
  readonly tasks: Pick<PersistencePort["repositories"]["tasks"], "get" | "listAdmissions">;
  readonly kinds: PageKinds;
  readonly reads: Reads;
  readonly now: () => string;
  /** Whether the person still acts in the workspace: nothing is shown or read for one who does not. */
  readonly ownerAllowed: (workspaceId: string, principalId: string) => boolean;
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
}

/** The glass of a device that watches. */
interface PagesGlass {
  /** How many things a page of it has room for, as its boards said last: undefined for one that has no such pages. */
  readonly holds: () => number | undefined;
  readonly pages: (pages: DevicePages) => void;
  readonly fill: (fill: DeviceFill) => void;
}

/** What somebody is told of what they asked for. */
type PageAnswer =
  | {
      readonly page: "shown" | "added" | "added to this page" | "added on a new page, since that one is full";
      readonly removedToMakeRoom?: string;
    }
  | { readonly page: "no room" | "not shown"; readonly why: string };

export interface PagesOwner {
  /** The device watches: it is sent its pages once it says what is looked at. Answers how to stop. */
  watch(deviceId: string, workspaceId: string, glass: PagesGlass): () => void;
  /** What is looked at there: false for a device that is not watching, or has no such pages. */
  seen(deviceId: string, seen: DeviceSeen): boolean;
  /** How many things a page there holds is another now, or whether it has any. */
  holdsChanged(deviceId: string): void;
  /** What a person did there with the pages: false where there is no such page any more. */
  arrange(deviceId: string, arrange: DeviceArrange): boolean;
  /** Puts what was asked in a device's own chat on its screen, as it was `just` read: undefined for any other chat, and for a device that has no such pages. */
  ask(context: InvocationContext, subject: PageSubject, just: unknown): Promise<PageAnswer | undefined>;
  /** Takes these off the pages of the device whose chat asks, one of them by its key or all of the kind: how many went. Undefined as for `ask`. */
  remove(context: InvocationContext, what: { readonly kind: DeviceThingKind; readonly key?: string }): Promise<number | undefined>;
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
  /** What it was sent last: the list, and of each thing. */
  sent: string | undefined;
  readonly filled: Map<number, { readonly told: string; readonly readAt: number | undefined }>;
  readonly read: ReturnType<Reads["watch"]>;
}

const titlesOf = (page: ListedPage): string => page.name ?? page.on.map(({ title }) => title).join(", ");

export function createDevicePages(deps: PagesDependencies): PagesOwner {
  const kept = new Map<string, Kept | undefined>();
  const watching = new Map<string, Watching>();
  /** What one step removed, the first of it first. */
  const removed = new Map<string, { readonly what: readonly Removed[]; readonly untilMs: number }>();
  /** When each page was looked at last, by a count of its own: a clock may be set back. */
  const used = new Map<string, Map<number, number>>();
  let looks = 0;
  const nowMs = (): number => Date.parse(deps.now());

  const fileOf = (deviceId: string): string => join(namedDeviceStateFolder(deps.dataDirectory, deviceId), PAGES_FILE);
  const keptOn = (deviceId: string): Kept | undefined => {
    if (kept.has(deviceId)) return kept.get(deviceId);
    let read: Kept | undefined;
    try {
      read = KeptSchema.parse(JSON.parse(readFileSync(fileOf(deviceId), "utf8")));
    } catch {
      // None yet, or one cut short: the person asks again.
    }
    kept.set(deviceId, read);
    return read;
  };
  /** The device's list in this workspace: an empty one where it is another's, or of one who no longer acts there. */
  const listOf = (deviceId: string, workspaceId: string): PageList => {
    const theirs = keptOn(deviceId);
    return theirs?.workspaceId === workspaceId && deps.ownerAllowed(workspaceId, theirs.principalId) ? theirs : NO_PAGES;
  };
  const keep = (deviceId: string, whose: Pick<Kept, "workspaceId" | "principalId">, { pages, rest, last }: PageList): void => {
    const next: Kept = { workspaceId: whose.workspaceId, principalId: whose.principalId, last, ...definedOnly({ rest }), pages };
    kept.set(deviceId, next);
    try {
      makePrivateDirectory(namedDeviceStateFolder(deps.dataDirectory, deviceId));
      writeJsonAtomic(fileOf(deviceId), next, { mode: 0o600 });
    } catch (error) {
      deps.warn("the pages of a device could not be kept", { device: deviceId, reason: errorMessage(error) });
    }
  };
  /** What can still be put back there. */
  const removedOn = (deviceId: string): readonly Removed[] => {
    const last = removed.get(deviceId);
    if (last !== undefined && last.untilMs > nowMs()) return last.what;
    removed.delete(deviceId);
    return [];
  };
  const wasRemoved = (deviceId: string, what: readonly Removed[]): void => {
    if (what.length > 0) removed.set(deviceId, { what, untilMs: nowMs() + PUT_BACK_MS });
  };

  const sourceOf = (thing: PageThing): ReadSource<unknown> | undefined => deps.kinds[thing.kind]?.source(thing);
  const inView = (deviceId: string, watch: Watching): readonly PageThing[] => {
    const things = watch.seen?.things ?? [];
    return thingsOf(listOf(deviceId, watch.workspaceId)).filter(({ id }) => things.includes(id));
  };
  /** Nobody looked at it for longer than it is good for: a screen that is told of it before it is read again shows it as old. */
  const isOld = (source: ReadSource<unknown>, { value, readAt }: Reading<unknown>): boolean =>
    readAt !== undefined && nowMs() - readAt > 1.5 * (source.restsMs?.(value) ?? source.everyMs.dimmed);
  const tellFill = (watch: Watching, thing: PageThing): void => {
    const source = sourceOf(thing);
    const reading = source === undefined ? undefined : deps.reads.last(source);
    const shows = reading === undefined ? undefined : deps.kinds[thing.kind]?.fill(reading);
    if (source === undefined || reading === undefined || shows === undefined) return;
    const fill: DeviceFill = { id: thing.id, ...shows, ...(isOld(source, reading) ? { state: "paused" as const } : {}) };
    const told = JSON.stringify(fill);
    const { readAt } = reading;
    const had = watch.filled.get(thing.id);
    // What was read again and is the same is told too: a screen knows by that alone that it is not old. One that could not be read is not.
    if (had?.told === told && had.readAt === readAt) return;
    watch.filled.set(thing.id, { told, readAt });
    watch.glass.fill(fill);
  };
  /** Sends the list where it is another than it has, or where there is a page to go to; and what is on the pages that it was told nothing of. */
  const tellPages = (deviceId: string, go?: number): void => {
    const watch = watching.get(deviceId);
    const holds = watch?.glass.holds();
    if (watch?.seen === undefined || holds === undefined) return;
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
  /** The list is another now: it is kept, and told with the page to go to. */
  const change = (deviceId: string, whose: Pick<Kept, "workspaceId" | "principalId">, list: PageList, go?: number): void => {
    keep(deviceId, whose, list);
    tellPages(deviceId, go);
  };

  /** The device in whose own chat something is asked, where it has pages. */
  const askingOn = async ({ workspaceId, chatTaskId, runId }: InvocationContext) => {
    const chat = await deps.tasks.get(chatTaskId ?? runId);
    const deviceId = chat === undefined ? undefined : deviceOfChat(chat);
    const watch = deviceId === undefined ? undefined : watching.get(deviceId);
    const holds = watch?.glass.holds();
    if (deviceId === undefined || watch === undefined || holds === undefined || watch.workspaceId !== workspaceId) return undefined;
    return { deviceId, watch, holds };
  };

  /** Whether whoever is at the device asked for this themself: not a rule or another chat that has it do something, nor what goes on by itself for minutes after. */
  const askedThere = async (deviceId: string, { runId, chatTaskId }: InvocationContext): Promise<boolean> => {
    if (chatTaskId !== undefined && chatTaskId !== runId) return false;
    const began = (await deps.tasks.listAdmissions(runId)).findLast(({ kind }) => kind === "start" || kind === "reply");
    return began?.operationKey.startsWith(deviceOperationKey("", deviceId)) === true;
  };
  /** Glass that has room for less than a page has: what is over has pages of its own from now on, as far as there may be so many. */
  const fit = (deviceId: string, workspaceId: string, holds: number): void => {
    const theirs = keptOn(deviceId);
    const list = listOf(deviceId, workspaceId);
    if (theirs !== list) return;
    const fits = fitted(list, holds);
    if (fits !== list) keep(deviceId, theirs, fits);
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
      const mine: Watching = { workspaceId, glass, seen: undefined, sent: undefined, filled: new Map(), read };
      watching.get(deviceId)?.read.gone();
      watching.set(deviceId, mine);
      return () => {
        read.gone();
        if (watching.get(deviceId) === mine) watching.delete(deviceId);
      };
    },
    seen(deviceId, seen) {
      const watch = watching.get(deviceId);
      const holds = watch?.glass.holds();
      if (watch === undefined) return false;
      // Kept in any case: it may be here before what the board can do is, and is not said twice.
      watch.seen = seen;
      if (holds === undefined) {
        watch.read.changed();
        return false;
      }
      fit(deviceId, watch.workspaceId, holds);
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
      const watch = watching.get(deviceId);
      const holds = watch?.glass.holds();
      if (watch === undefined) return;
      if (holds === undefined) {
        watch.read.changed();
        return;
      }
      fit(deviceId, watch.workspaceId, holds);
      tellPages(deviceId);
    },
    arrange(deviceId, arrange) {
      const watch = watching.get(deviceId);
      const theirs = keptOn(deviceId);
      // A board that did it may have left before it was taken.
      const holds = watch?.glass.holds() ?? DEVICE_PAGE_HOLDS_MAX;
      if (watch === undefined) return false;
      const list = listOf(deviceId, watch.workspaceId);
      const { do: what, page = 0, thing = 0 } = arrange;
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
        // The last first: each stood where it did once those after it were gone.
        for (const one of back.toReversed()) next = putBack(next ?? list, one, holds)?.list ?? next;
        if (next !== undefined && theirs === list) {
          removed.delete(deviceId);
          wasRemoved(deviceId, rest);
        }
      } else next = what === "move" ? moveTo(list, thing, arrange.page, holds) : swapped(list, thing, arrange.with ?? 0);
      // Of one who may not act there now nothing is shown, and nothing is changed.
      if (next === undefined || theirs === undefined || theirs !== list) {
        // It shows something else than there is: it is told the list again.
        watch.sent = undefined;
        tellPages(deviceId);
        return false;
      }
      change(deviceId, theirs, next);
      return true;
    },
    async ask(context, subject, just) {
      const asks = await askingOn(context);
      if (asks === undefined) return undefined;
      const { deviceId, watch, holds } = asks;
      const { workspaceId, principalId } = context;
      if (!(await askedThere(deviceId, context)))
        return { page: "not shown", why: "only what somebody asks at the device itself goes on its screen" };
      const list = listOf(deviceId, workspaceId);
      const [first] = inView(deviceId, watch);
      const asked = askedFor(list, subject, {
        holds,
        up: first === undefined ? undefined : pageOf(list, first.id)?.id,
        used: (page) => used.get(deviceId)?.get(page),
        removed: removedOn(deviceId),
      });
      if (asked.how === "no-room") return { page: "no room", why: "every page on this device is full: something has to be removed first" };
      const source = sourceOf({ ...subject, id: 0, deep: 0 });
      if (source !== undefined) deps.reads.knows(source, just);
      change(deviceId, { workspaceId, principalId }, asked.list, asked.page.id);
      const how = {
        there: "shown",
        new: "added",
        joined: "added to this page",
        full: "added on a new page, since that one is full",
      } as const;
      return { page: how[asked.how], ...definedOnly({ removedToMakeRoom: asked.instead && titlesOf(asked.instead) }) };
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
    forget(deviceId) {
      kept.delete(deviceId);
      removed.delete(deviceId);
      used.delete(deviceId);
    },
  };
}
