import {
  capabilityAt,
  catalogueOf,
  deviceEntryId,
  deviceOfSensor,
  heldView,
  isDeviceEntry,
  isHousehold,
  isSetFromAfar,
  isThingTrait,
  lookedAt,
  viewOf,
  type Capability,
  type CapabilityRef,
  type CapabilityValue,
  type Catalogue,
  type CatalogueDone,
  type CatalogueEntry,
  type CataloguePayload,
  type CatalogueRead,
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
import { definedOnly } from "@tavi/contracts/util";

import { refuseKeyed, type IpcAnswer, type IpcRefusal } from "../../shared/ipc-decisions.js";
import { roomCalled } from "../things/meant.js";
import type { HomeThings } from "../things/owner.js";
import { closedRooms, withoutRooms } from "../things/shared-rooms.js";

import { once, readNow, type BoardOf, type ReadSources } from "./read.js";

/**
 * The `catalogue` command: all that a home has, of its devices and of its things, as whoever asks may have it; how it is
 * now; and a value set at a control. It keeps nothing and decides nothing of its own: what is read is asked where it is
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
}

/**
 * What a member has of an entry: nothing of a room that is one person's and not theirs, whatever stands or is measured in
 * it; and of a thing what it can be set to, since what the home draws is the admins', as in their list of things.
 */
function forMember(entry: CatalogueEntry, closed: ReadonlySet<string>): readonly CatalogueEntry[] {
  if (entry.room !== undefined && closed.has(entry.room)) return [];
  const capabilities = entry.capabilities.filter(
    ({ name, sort, room }) => (room === undefined || !closed.has(room)) && (entry.is !== "thing" || sort === "set" || !isThingTrait(name)),
  );
  if (capabilities.length === entry.capabilities.length) return [entry];
  return capabilities.length === 0 ? [] : [{ ...entry, capabilities }];
}

interface Seen {
  readonly entries: readonly CatalogueEntry[];
  /** Which device and board each entry of a device is. */
  readonly boards: ReadonlyMap<string, BoardOf>;
  readonly theirs: Home;
}

/** The catalogue as whoever asks has it, each entry with whether it answers now where that is known; and their home. */
async function seen({ home, asker, devices, approved, holderOf, answers, things }: CatalogueCommandDependencies): Promise<Seen> {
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
      state: (await answers(device.id)) ? ("there" as const) : ("away" as const),
    })),
  );
  const boards = new Map(
    served.flatMap(({ id, boards: its, state }) =>
      its.map(({ board }) => [deviceEntryId(id, board), { device: id, board, state }] as const),
    ),
  );
  // What the home placed of a device goes with the device, whichever room it was placed in: of one that is not theirs, nothing.
  const placed = whole.things.filter(({ id }) => {
    const device = deviceOfSensor(id);
    return asker.isAdmin || device === undefined || ownIds.has(device);
  });
  const entries = catalogueOf({ home: { ...whole, things: placed }, devices: served })
    .flatMap((entry) => (asker.isAdmin ? [entry] : forMember(entry, closed)))
    .map((entry) => {
      if (entry.is === "group") return entry;
      if (entry.is === "device") {
        const state = boards.get(entry.id)?.state;
        return state === undefined ? entry : { ...entry, state };
      }
      const state = things.state(entry.id);
      // What no way in brings, a reading that was placed by hand, was never heard of and never will be.
      return state === "unknown" && things.provider(entry.id) === undefined ? entry : { ...entry, state };
    });
  return { entries, boards, theirs: withoutRooms(whole, closed) };
}

/** Why a request told whoever asks nothing: it is an admin's to ask, or there is no such thing for them. */
const untoldBy = ({ error }: IpcRefusal): ControlUntold => (error.code === "NOT_AUTHORIZED" ? "admin" : "gone");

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

/**
 * Why whoever asks may not set a thing's trait, by what its own request asks an admin for (`adminsAlone`): something that
 * somebody is asked about. Of a switch, one way where only that way is.
 */
function heldThing({ name, care = "free", careOff = care }: Capability): ControlView["cannot"] {
  const [on, off] = [care !== "free", careOff !== "free"];
  if (name !== "onOff" || on === off) return on ? { why: "admin" } : undefined;
  return { why: "admin", only: on ? "on" : "off" };
}

/** Why a device's setting cannot be set from a page: it is set at the device itself, or its new firmware is not approved. */
function heldSetting(all: readonly ShownDeviceSetting[], board: string | null, { name }: Capability): ControlView["cannot"] {
  const its = all.find((one) => one.board === board && one.id === name);
  if (its === undefined) return undefined;
  if (!isSetFromAfar(its.level)) return { why: "device" };
  return its.held ? { why: "unapproved" } : undefined;
}

/** Each entry with its controls, and of each that whoever asks may not set, why. */
async function looked(
  { asker }: CatalogueCommandDependencies,
  sources: ReadSources,
  boards: Seen["boards"],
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
        if (at === undefined) return asker.isAdmin ? undefined : heldThing(capability);
        if (settings === undefined) return undefined;
        return typeof settings === "string" ? { why: "admin" } : heldSetting(settings, at.board, capability);
      };
      const views = entry.capabilities.flatMap((capability) => {
        const view = viewOf(entry, capability);
        return view === undefined ? [] : [heldView(view, cannot(capability))];
      });
      return { ...entry, views };
    }),
  );
}

/** The device and the board that an entry's id names, of one that whoever asks does not have: its own request says what is wrong with it. */
function boardNamed(entry: string): BoardOf | undefined {
  const device = deviceOfSensor(entry);
  if (!isDeviceEntry(entry) || device === undefined) return undefined;
  const cut = entry.indexOf("/");
  return { device, board: cut < 0 ? null : entry.slice(cut + 1) };
}

/** The request that sets `ref` today. A group goes as a room goes: by the room and the kind, and by the name that its things share where it has one. */
function settingOf(
  { entries, boards }: Seen,
  { entry: id, name, part }: CapabilityRef,
  value: CapabilityValue,
): { readonly command: "things" | "hardware"; readonly payload: object } | undefined {
  const entry = entries.find((one) => one.id === id);
  if (entry?.is === "group") {
    const [kind] = entry.types;
    return {
      command: "things",
      payload: { action: "set", ...definedOnly({ thing: entry.name }), room: entry.room, kind, trait: name, value },
    };
  }
  if (id.startsWith("group:")) return undefined;
  const at = boards.get(id) ?? (entry === undefined ? boardNamed(id) : undefined);
  if (at !== undefined)
    return {
      command: "hardware",
      payload: { action: "set", id: at.device, ...definedOnly({ board: at.board ?? undefined }), setting: name, value },
    };
  return { command: "things", payload: { action: "set", id, ...definedOnly({ part }), trait: name, value } };
}

export async function catalogueCommand(
  dependencies: CatalogueCommandDependencies,
  payload: CataloguePayload,
): Promise<IpcAnswer<Catalogue | CatalogueRead | CatalogueDone>> {
  const all = await seen(dependencies);
  switch (payload.action) {
    case "look": {
      const { entry, refs } = payload;
      // By any of its names, as a room is said everywhere else; one that is another person's is no room of whoever asks.
      const meant = payload.room === undefined ? undefined : roomCalled(all.theirs, payload.room);
      if (meant !== undefined && "wrong" in meant) return refuseKeyed("INVALID_INPUT", meant.key, meant.params);
      const entries = lookedAt(all.entries, { room: meant?.name, entry, refs });
      return { ok: true, result: { entries: [...(await looked(dependencies, sourcesOf(dependencies), all.boards, entries))] } };
    }
    case "read":
      return { ok: true, result: { now: [...(await readNow(sourcesOf(dependencies), all, payload.refs))] } };
    case "do": {
      const { ref, value } = payload;
      if (ref.sort === "do") return refuseKeyed("NOT_AUTHORIZED", "error.catalogue.inChat", { name: ref.name });
      if (ref.sort === "read") return refuseKeyed("INVALID_INPUT", "error.catalogue.notSet", { name: ref.name });
      // Of what whoever asks has, one capability and no other: an outlet without its part would be all of them.
      const theirs = all.entries.find(({ id }) => id === ref.entry);
      if (theirs !== undefined && capabilityAt([theirs], ref) === undefined)
        return refuseKeyed("NOT_FOUND", "error.catalogue.unknown", { entry: `${ref.entry} ${ref.name}` });
      const asked = settingOf(all, ref, value);
      if (asked === undefined) return refuseKeyed("NOT_FOUND", "error.catalogue.unknown", { entry: ref.entry });
      const answer = await dependencies.ask(asked.command, asked.payload);
      if (!answer.ok) return answer;
      const [now = {}] = await readNow(sourcesOf(dependencies), all, [ref]);
      return { ok: true, result: { now, ...(asked.command === "things" ? { things: answer.result as ThingsSet } : {}) } };
    }
  }
}
