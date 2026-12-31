import {
  isDeviceStateKind,
  type DeviceCan,
  type DeviceFacts,
  type DeviceDescription,
  type DeviceRecord,
  type DeviceWatch,
  type ServedDeviceInfo,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { cleanUntrustedText, manifestFlags, quantityGivesOrder } from "@tavi/runtime";

import { approvedOf } from "./declared.js";
import { buttonsOf, isMarked } from "./manifest-text.js";
import type { DeviceRegistry } from "./registry.js";

/** A manifest with where in it a text reads like an order or hides something: that text is told to nobody. */
interface Read {
  readonly board: string | null;
  readonly manifest: DeviceDescription;
  readonly flags: ReadonlySet<string>;
}
const listed = <T>(items: readonly T[]): T[] | undefined => (items.length === 0 ? undefined : [...items]);
const once = <T>(items: readonly T[]): T[] | undefined => listed([...new Set(items)]);

/** What the manifests in force say that a device can do. */
function canOf(all: readonly Read[]): DeviceCan {
  const events = all.flatMap(({ board, manifest }) => manifest.events.map(({ id, kind }) => ({ board, id, kind })));
  const each = all.map(({ manifest }) => manifest.capabilities);
  const reaches = each.flatMap(({ reach }) => reach ?? []);
  const sleeps = reaches.find(({ mode }) => mode === "sleeps");
  const cameras = each.reduce((sum, { sees = [] }) => sum + sees.length, 0);
  return definedOnly({
    hears: listed(each.flatMap(({ hears }) => (hears === undefined ? [] : [{ mics: hears.mics, trigger: hears.trigger }]))),
    speaks: each.some(({ speaks }) => speaks !== undefined) ? (true as const) : undefined,
    shows: listed(
      each.flatMap(({ shows }) =>
        shows === undefined ? [] : [{ width: shows.width, height: shows.height, shape: shows.shape, touch: shows.pointer !== "none" }],
      ),
    ),
    sees: cameras === 0 ? undefined : cameras,
    moves: once(each.flatMap(({ moves = [] }) => moves.map(({ kind }) => kind))),
    buttons: once(all.flatMap(({ manifest }) => buttonsOf(manifest))),
    lights: each.some(({ lights }) => lights !== undefined) ? (true as const) : undefined,
    measures: listed(
      all.flatMap(({ board, manifest: { readings }, flags }) =>
        readings.flatMap(({ at, id, quantity, title, unit, min, max, everyS }) =>
          isMarked(flags, at, "measures")
            ? []
            : [
                {
                  board,
                  id,
                  quantity,
                  unit,
                  ...definedOnly({ title: titleOf(flags, at, title), min, max, everyS: everyS?.max }),
                },
              ],
        ),
      ),
    ),
    notices: once(events.flatMap(({ kind }) => (isDeviceStateKind(kind) ? [] : [kind]))),
    watches: listed(events.filter(({ kind }) => isDeviceStateKind(kind))),
    tools: listed(
      all.flatMap(({ manifest: { tools }, flags }) =>
        tools.map(({ at, name, title }) => ({ name, ...definedOnly({ title: titleOf(flags, at, title) }) })),
      ),
    ),
    power: once(each.flatMap(({ power }) => power?.source ?? [])),
    sleeps: sleeps === undefined ? undefined : definedOnly({ everyS: sleeps.wakes?.everyS }),
    comes: reaches.some(({ mode }) => mode === "comes") ? (true as const) : undefined,
  });
}
/** What its maker calls the thing at `at`, unless that reads like an order. */
const titleOf = (flags: ReadonlySet<string>, at: string, title: string | undefined): string | undefined =>
  title === undefined || isMarked(flags, at, "title") || quantityGivesOrder(title) ? undefined : cleanUntrustedText(title);

/** What the thing is, as its maker says, without what reads like an order. */
function madeOf({ manifest: { device }, flags }: Read): NonNullable<DeviceFacts["boards"][number]["made"]> {
  const said = (field: "model" | "title" | "maker"): string | undefined =>
    device[field] === undefined || flags.has(`/device/${field}`) ? undefined : cleanUntrustedText(device[field]);
  const { board, firmware } = device;
  return definedOnly({ model: said("model"), title: said("title"), maker: said("maker"), board, firmware });
}

export interface FactsSources {
  readonly registry: Pick<DeviceRegistry, "manifests">;
  /** The device as `show` has it. */
  readonly shown: (device: DeviceRecord) => Promise<ServedDeviceInfo>;
  /** Its doors, alarms and presence sensors; undefined with no owner. */
  readonly watches: (() => Promise<readonly DeviceWatch[]>) | undefined;
}

/**
 * The facts of `device`. `isClosed`: it is the household's and whoever asks is no admin. They are told what it is, what it
 * can do and whether it is there, and nothing that moves: that would say who is at home and when.
 */
export async function factsOf({ registry, shown, watches }: FactsSources, device: DeviceRecord, isClosed: boolean): Promise<DeviceFacts> {
  const [approved, served] = await Promise.all([approvedOf(registry, device), shown(device)]);
  const read = (device.parts.length === 0 ? [null] : device.parts.map(({ part }) => part)).map((board) => {
    const manifest = approved.get(board);
    return { board, manifest: manifest === undefined ? undefined : { board, manifest, flags: new Set(manifestFlags(manifest)) } };
  });
  const facts = {
    id: device.id,
    name: device.name,
    ...(device.area === null ? {} : { room: device.area }),
    connected: served.connected,
    boards: read.map(({ board, manifest }) => ({
      board,
      ...definedOnly({
        made: manifest === undefined ? undefined : madeOf(manifest),
        since: device.parts.find(({ part }) => part === board)?.addedAt ?? (board === null ? device.addedAt : undefined),
      }),
    })),
    can: canOf(read.flatMap(({ manifest }) => manifest ?? [])),
  };
  if (isClosed) return { ...facts, closed: true };
  return {
    ...facts,
    now: {
      reports: served.reports,
      watches: (await watches?.()) ?? [],
      ...definedOnly({ awaySince: served.comes?.awaySince }),
    },
    waits: served.manifests.flatMap(({ board, state, declares }) =>
      state === "approved" ? [] : [{ board, state, ...definedOnly({ firmware: declares?.device.firmware }) }],
    ),
  };
}
