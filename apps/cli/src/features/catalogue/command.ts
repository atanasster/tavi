import {
  capabilityAt,
  caredCannot,
  catalogueOf,
  deviceEntryId,
  deviceOfSensor,
  doneWords,
  heldView,
  isHousehold,
  isMembers,
  lookedAt,
  requestOf,
  saidNow,
  settingCannot,
  viewOf,
  wordedEntry,
  type Capability,
  type CapabilityRef,
  type Catalogue,
  type CatalogueDays,
  type CatalogueDone,
  type CatalogueEntry,
  type CataloguePayload,
  type CatalogueRead,
  type ControlNow,
  type ControlUntold,
  type ControlView,
  type DeviceDescription,
  type DeviceFacts,
  type DeviceRecord,
  type Home,
  type LookedEntry,
  type ShownDeviceSetting,
  type ThingsSet,
} from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import type { CanvasCoreT } from "@tavi/contracts/locales/core-canvas";
import { definedOnly } from "@tavi/contracts/util";

import { refuse, refuseKeyed, type IpcAnswer, type IpcRefusal } from "../../shared/ipc-decisions.js";
import { isNothing, roomCalled } from "../things/meant.js";
import type { HomeThings } from "../things/owner.js";
import { closedRooms, withoutRooms } from "../things/shared-rooms.js";

import { daysOf, type DaySources } from "./day.js";
import { once, readNow, type BoardOf, type ReadSources } from "./read.js";

/**
 * The `catalogue` command: all that a home has, of its devices and of its things, as whoever asks may have it; how it is
 * now; how what is remembered of it was in the last day; and a value set at a control. It keeps nothing and decides nothing of its own: what is read is asked where it is
 * kept, and what is set is asked of the request that sets it today, with that request's own checks and its own answer.
 */

export interface CatalogueCommandDependencies {
  readonly home: () => Promise<Home | undefined>;
  /** Whoever asks: an admin, or a member, who has what is theirs and everybody's. */
  readonly asker: { readonly isAdmin: boolean; readonly id: string; readonly isHere: (principalId: string) => boolean };
  readonly devices: () => readonly DeviceRecord[];
  /** What a person approved of each board of a device, or of the whole. */
  readonly approved: (device: DeviceRecord) => Promise<ReadonlyMap<string | null, DeviceDescription>>;
  /** Whose a device is: a person's, or the household's. */
  readonly holderOf: (device: DeviceRecord) => string;
  /** Whether a device can be told something now. */
  readonly answers: (id: string) => Promise<boolean>;
  readonly things: Pick<HomeThings, "state" | "provider" | "said">;
  /** Another request of whoever asks, checked and answered as if they had sent it themselves. */
  readonly ask: (command: "things" | "hardware", payload: object) => Promise<IpcAnswer<unknown>>;
  readonly clocks: Pick<ReadSources, "nowMs" | "monotonicMs">;
  readonly sensed: ReadSources["sensed"];
  readonly kept: DaySources["kept"];
  /** The words of whoever asks, in their language, and the time zone that the home writes its times in. */
  readonly words: () => Promise<CatalogueWords>;
}

interface CatalogueWords {
  readonly core: CanvasCoreT;
  readonly locale: Locale;
  readonly zone: string;
}

/**
 * What a member has of an entry: nothing of a room that is one person's and not theirs, whatever stands or is measured in
 * it; and of a thing what it can be set to, since what the home draws is the admins', as in their list of things.
 */
function forMember(entry: CatalogueEntry, closed: ReadonlySet<string>): readonly CatalogueEntry[] {
  if (entry.room !== undefined && closed.has(entry.room)) return [];
  const capabilities = entry.capabilities.filter(
    (capability) => (capability.room === undefined || !closed.has(capability.room)) && isMembers(entry, capability),
  );
  if (capabilities.length === entry.capabilities.length) return [entry];
  return capabilities.length === 0 ? [] : [{ ...entry, capabilities }];
}

interface Had {
  readonly entries: readonly CatalogueEntry[];
  /** Which device and board each entry of a device is. */
  readonly boards: ReadonlyMap<string, BoardOf>;
  readonly theirs: Home;
}

/** Who asks and what the home has: all that says which entries and capabilities are theirs. */
export type CatalogueAsker = Pick<CatalogueCommandDependencies, "home" | "asker" | "devices" | "approved" | "holderOf">;

/** The catalogue as whoever asks has it, with no word of which of it answers now; and their home. */
async function had({ home, asker, devices, approved, holderOf }: CatalogueAsker): Promise<Had> {
  const whole = (await home()) ?? { rooms: [], things: [] };
  const closed = asker.isAdmin ? new Set<string>() : closedRooms(whole, asker.id, asker.isHere);
  // Somebody else's is not there for a member, as in their sidebar.
  const own = devices().filter((device) => asker.isAdmin || holderOf(device) === asker.id || isHousehold(holderOf(device)));
  const ownIds = new Set(own.map(({ id }) => id));
  const served = await Promise.all(
    own.map(async (device) => ({
      id: device.id,
      name: device.name,
      ...definedOnly({ room: device.area ?? undefined }),
      boards: [...(await approved(device))].map(([board, description]) => ({ board, description })),
    })),
  );
  const boards = new Map(
    served.flatMap(({ id, boards: its }) => its.map(({ board }) => [deviceEntryId(id, board), { device: id, board }] as const)),
  );
  // What the home placed of a device goes with the device, whichever room it was placed in: of one that is not theirs, nothing.
  const placed = whole.things.filter(({ id }) => {
    const device = deviceOfSensor(id);
    return asker.isAdmin || device === undefined || ownIds.has(device);
  });
  const entries = catalogueOf({ home: { ...whole, things: placed }, devices: served }).flatMap((entry) =>
    asker.isAdmin ? [entry] : forMember(entry, closed),
  );
  return { entries, boards, theirs: withoutRooms(whole, closed) };
}

/**
 * The entries of whoever asks, with no word of which answer now: what a tool's result may show of the home beside an
 * answer. A page is never sent the id of what is not theirs to see; what is theirs to see and an admin's to read, a
 * `read` answers as untold, and the page says so.
 */
export const entriesFor = async (asker: CatalogueAsker): Promise<readonly CatalogueEntry[]> => (await had(asker)).entries;

/** The same, each entry with whether it answers now where that is known. */
async function seen({
  answers,
  things,
  ...asker
}: CatalogueAsker & {
  readonly answers: CatalogueCommandDependencies["answers"];
  readonly things: Pick<HomeThings, "state" | "provider">;
}): Promise<Had> {
  const { entries, boards, theirs } = await had(asker);
  const devices = [...new Set([...boards.values()].map(({ device }) => device))];
  const stateOf = new Map(
    await Promise.all(devices.map(async (id) => [id, (await answers(id)) ? ("there" as const) : ("away" as const)] as const)),
  );
  const stated = entries.map((entry) => {
    if (entry.is === "group") return entry;
    if (entry.is === "device") {
      const board = boards.get(entry.id);
      const state = board === undefined ? undefined : stateOf.get(board.device);
      return state === undefined ? entry : { ...entry, state };
    }
    const state = things.state(entry.id);
    // What no way in brings, a reading that was placed by hand, was never heard of and never will be.
    return state === "unknown" && things.provider(entry.id) === undefined ? entry : { ...entry, state };
  });
  return { entries: stated, boards, theirs };
}

/**
 * Why a request told whoever asks nothing: it is an admin's to ask, or there is no such thing for them. What failed
 * for another reason, such as an owner that is busy, has no reason to give: it is not known now, and the thing is
 * not said to have left the home.
 *
 * @public Read by test/features/catalogue/untold-by.test.ts.
 */
export const untoldBy = ({ error }: IpcRefusal): ControlUntold | undefined =>
  error.code === "NOT_AUTHORIZED" ? "admin" : error.code === "NOT_FOUND" ? "gone" : undefined;

/**
 * Why a setting is not set from a page, of a device whose settings were not told. Only what is an admin's to ask says
 * so: of a device that is gone there is no control to hold.
 *
 * @public Read by test/features/catalogue/untold-by.test.ts.
 */
export const untoldCannot = (untold: ControlUntold): ControlView["cannot"] => (untold === "admin" ? { why: "admin" } : undefined);

function sourcesOf({ asker, things, ask, clocks, sensed }: CatalogueCommandDependencies): ReadSources {
  return {
    ...clocks,
    isAdmin: asker.isAdmin,
    said: things.said,
    sensed,
    facts: async (id) => {
      const answer = await ask("hardware", { action: "facts", id });
      return answer.ok ? (answer.result as DeviceFacts) : untoldBy(answer);
    },
    settings: async (id) => {
      const answer = await ask("hardware", { action: "settings", id });
      return answer.ok ? (answer.result as { readonly settings: readonly ShownDeviceSetting[] }).settings : untoldBy(answer);
    },
  };
}

/** Why a device's setting cannot be set from a page; nothing of one that its settings do not have. */
function heldSetting(all: readonly ShownDeviceSetting[], board: string | null, { name }: Capability): ControlView["cannot"] {
  const its = all.find((one) => one.board === board && one.id === name);
  return its === undefined ? undefined : settingCannot(its);
}

/** Each entry with its controls, and of each that whoever asks may not set, why. */
async function looked(
  { asker }: CatalogueCommandDependencies,
  sources: ReadSources,
  boards: Had["boards"],
  entries: readonly CatalogueEntry[],
): Promise<readonly LookedEntry[]> {
  // A device of several boards is several entries, and is asked once.
  const settingsOf = once(sources.settings);
  return await Promise.all(
    entries.map(async (entry): Promise<LookedEntry> => {
      const at = entry.is === "device" ? boards.get(entry.id) : undefined;
      const sets = entry.capabilities.some(({ sort }) => sort === "set");
      const settings = at === undefined || !sets ? undefined : await settingsOf(at.device);
      const cannot = (capability: Capability): ControlView["cannot"] => {
        // What a device does is a model's to call, with its class checked there.
        if (capability.sort === "do") return { why: "chat" };
        if (capability.sort !== "set") return undefined;
        // What a thing's own request asks an admin for (`adminsAlone`).
        if (at === undefined) return asker.isAdmin ? undefined : caredCannot(capability);
        if (settings === undefined) return undefined;
        if (typeof settings === "string") return untoldCannot(settings);
        return heldSetting(settings, at.board, capability);
      };
      const views = entry.capabilities.flatMap((capability) => {
        const view = viewOf(entry, capability);
        return view === undefined ? [] : [heldView(view, cannot(capability))];
      });
      return { ...entry, views };
    }),
  );
}

/** How each of `refs` is now, as it is read and as the owner says it: every surface is given the same words. */
async function saidOf(
  dependencies: CatalogueCommandDependencies,
  all: Had,
  refs: readonly CapabilityRef[],
  { core, locale }: CatalogueWords,
): Promise<readonly ControlNow[]> {
  const now = await readNow(sourcesOf(dependencies), all, refs);
  return refs.map((ref, at) => {
    const entry = all.entries.find(({ id }) => id === ref.entry);
    const capability = entry === undefined ? undefined : capabilityAt([entry], ref);
    const view = entry === undefined || capability === undefined ? undefined : viewOf(entry, capability);
    return saidNow(core, locale, view, now[at] ?? {});
  });
}

export async function catalogueCommand(
  dependencies: CatalogueCommandDependencies,
  payload: CataloguePayload,
): Promise<IpcAnswer<Catalogue | CatalogueRead | CatalogueDays | CatalogueDone>> {
  const all = await seen(dependencies);
  switch (payload.action) {
    case "look": {
      const { entry, refs } = payload;
      // By any of its names, as a room is said everywhere else; one that is another person's is no room of whoever asks.
      const meant = payload.room === undefined ? undefined : roomCalled(all.theirs, payload.room);
      if (meant !== undefined && "wrong" in meant) return refuseKeyed("INVALID_INPUT", meant.key, meant.params);
      const entries = lookedAt(all.entries, { room: meant?.name, entry, refs });
      const { core, locale, zone } = await dependencies.words();
      const seenAs = await looked(dependencies, sourcesOf(dependencies), all.boards, entries);
      // What stands in an entry's head is counted of all that it has, whatever part of it was looked at.
      const whole = new Map(all.entries.map((one) => [one.id, one]));
      return {
        ok: true,
        result: { entries: seenAs.map((one) => wordedEntry(core, locale, one, whole.get(one.id))), written: { locale, zone } },
      };
    }
    case "read":
      return { ok: true, result: { now: [...(await saidOf(dependencies, all, payload.refs, await dependencies.words()))] } };
    case "day": {
      const { refs } = payload;
      const now = await readNow(sourcesOf(dependencies), all, refs);
      const days = await daysOf(
        { nowMs: dependencies.clocks.nowMs, kept: dependencies.kept },
        { entries: all.entries, things: all.theirs.things },
        refs,
        now,
      );
      return days === undefined ? refuse("UNAVAILABLE", "what the home remembers could not be read") : { ok: true, result: days };
    }
    case "do": {
      const { ref, value } = payload;
      if (ref.sort === "do") return refuseKeyed("NOT_AUTHORIZED", "error.catalogue.inChat", { name: ref.name });
      if (ref.sort === "read") return refuseKeyed("INVALID_INPUT", "error.catalogue.notSet", { name: ref.name });
      // Of what whoever asks has, one capability and no other: an outlet without its part would be all of them.
      const theirs = all.entries.find(({ id }) => id === ref.entry);
      if (theirs !== undefined && capabilityAt([theirs], ref) === undefined)
        return refuseKeyed("NOT_FOUND", "error.catalogue.unknown", { entry: `${ref.entry} ${ref.name}` });
      const asked = requestOf(all.entries, ref, value);
      if (asked === undefined) return refuseKeyed("NOT_FOUND", "error.catalogue.unknown", { entry: ref.entry });
      const answer = await dependencies.ask(asked.command, asked.payload);
      if (!answer.ok) return answer;
      const words = await dependencies.words();
      const [now = {}] = await saidOf(dependencies, all, [ref], words);
      const things = asked.command === "things" ? (answer.result as ThingsSet) : undefined;
      // A thing's brightness of none is its switch turned off (`valueOf`), and is said as the switch says it: its brightness
      // stays as it was, so "Set to 0%" would be of nothing that happened.
      const isOff = things !== undefined && ref.name === "level" && isNothing(value);
      const capability = theirs === undefined ? undefined : capabilityAt([theirs], isOff ? { ...ref, name: "onOff" } : ref);
      const view = theirs === undefined || capability === undefined ? undefined : viewOf(theirs, capability);
      const done = { now, ...definedOnly({ things }) };
      return { ok: true, result: { ...done, ...doneWords(words, view, isOff ? false : value, done, dependencies.clocks.nowMs()) } };
    }
  }
}
