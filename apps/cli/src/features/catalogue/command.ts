import {
  catalogueOf,
  deviceEntryId,
  deviceOfSensor,
  isHousehold,
  isThingTrait,
  lookedAt,
  type Catalogue,
  type CatalogueEntry,
  type CataloguePayload,
  type DeviceDescription,
  type DeviceRecord,
  type Home,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { refuseKeyed, type IpcAnswer } from "../../shared/ipc-decisions.js";
import { roomCalled } from "../things/meant.js";
import type { HomeThings } from "../things/owner.js";
import { closedRooms, withoutRooms } from "../things/shared-rooms.js";

/** The `catalogue` command: all that a home has, of its devices and of its things, as whoever asks may have it. */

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
  readonly things: Pick<HomeThings, "state" | "provider">;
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

/** The catalogue as whoever asks has it, each entry with whether it answers now where that is known; and their home. */
async function seen({
  home,
  asker,
  devices,
  approved,
  holderOf,
  answers,
  things,
}: CatalogueCommandDependencies): Promise<{ readonly entries: readonly CatalogueEntry[]; readonly theirs: Home }> {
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
  const states = new Map(served.flatMap(({ id, boards, state }) => boards.map(({ board }) => [deviceEntryId(id, board), state] as const)));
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
        const state = states.get(entry.id);
        return state === undefined ? entry : { ...entry, state };
      }
      const state = things.state(entry.id);
      // What no way in brings, a reading that was placed by hand, was never heard of and never will be.
      return state === "unknown" && things.provider(entry.id) === undefined ? entry : { ...entry, state };
    });
  return { entries, theirs: withoutRooms(whole, closed) };
}

export async function catalogueCommand(
  dependencies: CatalogueCommandDependencies,
  payload: CataloguePayload,
): Promise<IpcAnswer<Catalogue>> {
  switch (payload.action) {
    case "look": {
      const { entry, refs } = payload;
      const { entries, theirs } = await seen(dependencies);
      // By any of its names, as a room is said everywhere else; one that is another person's is no room of whoever asks.
      const meant = payload.room === undefined ? undefined : roomCalled(theirs, payload.room);
      if (meant !== undefined && "wrong" in meant) return refuseKeyed("INVALID_INPUT", meant.key, meant.params);
      return { ok: true, result: { entries: [...lookedAt(entries, { room: meant?.name, entry, refs })] } };
    }
  }
}
