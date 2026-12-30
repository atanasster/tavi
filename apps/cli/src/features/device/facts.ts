import {
  manifestBodies,
  isDeviceStateKind,
  type DeviceCan,
  type DeviceFacts,
  type DeviceManifest,
  type DeviceRecord,
  type DeviceWatch,
  type ServedDeviceInfo,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { cleanUntrustedText, manifestFlags } from "@tavi/runtime";

import { approvedOf } from "./declared.js";
import type { DeviceRegistry } from "./registry.js";

/** A manifest with where in it a text reads like an order or hides something: that text is told to nobody. */
interface Read {
  readonly board: string | null;
  readonly manifest: DeviceManifest;
  readonly flags: ReadonlySet<string>;
}
type Body = DeviceManifest | NonNullable<DeviceManifest["parts"]>[number];
/** Each body of a manifest with its place there. */
const placesOf = ({ board, manifest, flags }: Read) =>
  manifestBodies(manifest).map((body: Body, index) => ({ board, body, flags, at: index === 0 ? "" : `/parts/${String(index - 1)}` }));

const listed = <T>(items: readonly T[]): T[] | undefined => (items.length === 0 ? undefined : [...items]);
const once = <T>(items: readonly T[]): T[] | undefined => listed([...new Set(items)]);

/** What the manifests in force say that a device can do. */
function canOf(all: readonly Read[]): DeviceCan {
  const places = all.flatMap(placesOf);
  const of = <Kind extends keyof NonNullable<DeviceManifest["capabilities"]>>(kind: Kind) =>
    places.flatMap(({ body: { capabilities } }) => {
      const one = capabilities?.[kind];
      return one === undefined ? [] : [one as NonNullable<NonNullable<DeviceManifest["capabilities"]>[Kind]>];
    });
  const events = places.flatMap(({ board, body: { events = [] } }) => events.map(({ id, kind }) => ({ board, id, kind })));
  const cameras = of("sees").reduce((sum, some) => sum + some.length, 0);
  const sleeps = of("reach").find(({ mode }) => mode === "sleeps");
  return definedOnly({
    hears: listed(of("hears").map(({ mics, trigger }) => ({ mics, trigger }))),
    speaks: of("speaks").length > 0 ? (true as const) : undefined,
    shows: listed(of("shows").map(({ width, height, shape, pointer }) => ({ width, height, shape, touch: pointer !== "none" }))),
    sees: cameras === 0 ? undefined : cameras,
    moves: once(of("moves").map(({ kind }) => kind)),
    buttons: once(of("inputs").flatMap((inputs) => inputs.flatMap(({ id, kind }) => (kind === "button" ? [id] : [])))),
    lights: of("lights").length > 0 ? (true as const) : undefined,
    measures: listed(
      places.flatMap(({ board, body: { readings = [] }, flags, at }) =>
        readings.flatMap(({ id, quantity, title, unit, min, max, everyS }, index) => {
          const place = `${at}/readings/${String(index)}`;
          if (flags.has(`${place}/quantity`) || flags.has(`${place}/unit`)) return [];
          return [
            {
              board,
              id,
              quantity,
              unit,
              ...definedOnly({
                title: title === undefined || flags.has(`${place}/title`) ? undefined : cleanUntrustedText(title),
                min,
                max,
                everyS: everyS?.max,
              }),
            },
          ];
        }),
      ),
    ),
    notices: once(events.flatMap(({ kind }) => (isDeviceStateKind(kind) ? [] : [kind]))),
    watches: listed(events.filter(({ kind }) => isDeviceStateKind(kind))),
    tools: listed(
      places.flatMap(({ body: { tools = [] }, flags, at }) =>
        tools.map(({ name, title }, index) => ({
          name,
          ...definedOnly({
            title: title === undefined || flags.has(`${at}/tools/${String(index)}/title`) ? undefined : cleanUntrustedText(title),
          }),
        })),
      ),
    ),
    power: once(of("power").map(({ source }) => source)),
    sleeps: sleeps === undefined ? undefined : definedOnly({ everyS: sleeps.wakes?.everyS }),
    comes: of("reach").some(({ mode }) => mode === "comes") ? (true as const) : undefined,
  });
}

/** What the thing is, as its maker says, without what reads like an order. */
function madeOf({ manifest: { device }, flags }: Read): NonNullable<DeviceFacts["boards"][number]["made"]> {
  const said = (field: "model" | "title" | "maker"): string | undefined =>
    device[field] === undefined || flags.has(`/device/${field}`) ? undefined : cleanUntrustedText(device[field]);
  const { board, firmware, support } = device;
  return definedOnly({ model: said("model"), title: said("title"), maker: said("maker"), board, firmware, support });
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
      reports: served.reports.map(({ names: _names, ...report }) => report),
      watches: (await watches?.()) ?? [],
      ...definedOnly({ awaySince: served.comes?.awaySince }),
    },
    waits: served.manifests.flatMap(({ board, state, declares }) =>
      state === "approved" ? [] : [{ board, state, ...definedOnly({ firmware: declares?.device.firmware }) }],
    ),
  };
}
