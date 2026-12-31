import { isDeepStrictEqual } from "node:util";

import {
  DEVICE_CONFIRMS_MAX,
  isDeviceStateKind,
  isHousehold,
  isRoomQuantity,
  isRoomUnit,
  manifestBodies,
  readDeviceManifest,
  SENSOR_EVENT_KINDS,
  stateSensorsOf,
  type DeviceManifest,
  type DeviceManifestTexts,
  type DeviceNamed,
  type DevicePayload,
  type DeviceWatchedCamera,
  type DeviceRecord,
  type DisplayCatalogEntry,
  type ManifestFaultList,
  type ManifestTool,
  type SensorKind,
  type TurnDevice,
  gatewayOf,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { manifestFlags } from "@tavi/runtime";

import type { CardGrid } from "./cards.js";
import { movesBy, settingsIn, settingsOf, type DeclaredSetting } from "./declared-settings.js";
import { callMsOf } from "./declared-tools.js";
import { byRoom } from "./display-fit.js";
import type { DeviceAnswer } from "./owner.js";
import type { DeviceRegistry } from "./registry.js";
import { confirmButtons } from "./manifest-text.js";

/**
 * What a device served by name may report: its mute switch, and what a person approved it to. Its board's approved
 * manifest declares it, and one that waits declares nothing yet.
 */

/** What of a manifest lets a kind be reported. */
type Declares = (manifest: DeviceManifest, data: Readonly<Record<string, unknown>>) => boolean;
const declaresEvent =
  (kind: SensorKind): Declares =>
  (manifest) =>
    manifestBodies(manifest).some(({ events = [] }) => events.some((event) => event.kind === kind));

interface Reported {
  readonly declares: Declares;
  readonly what: (data: Readonly<Record<string, unknown>>) => string;
}
/** A kind that its manifest names among its events. */
const asEvent = (kind: SensorKind): Reported => ({ declares: declaresEvent(kind), what: () => kind });

/** The kinds a named device may report at all: none is an answer to a question, and only a rule that a person made starts anything by one. */
const REPORTED: Partial<Record<SensorKind, Reported>> = {
  "button.pressed": {
    declares: (manifest, data) =>
      declaresEvent("button.pressed")(manifest, data) ||
      manifestBodies(manifest).some(({ capabilities }) =>
        (capabilities?.inputs ?? []).some(({ id, kind }) => kind !== "switch" && id === data["button"]),
      ),
    what: ({ button }) => (button === undefined ? "buttons" : `button ${String(button)}`),
  },
  "presence.entered": asEvent("presence.entered"),
  "presence.left": asEvent("presence.left"),
  "range.distance": asEvent("range.distance"),
  "range.cliff": asEvent("range.cliff"),
  "motion.tilt": asEvent("motion.tilt"),
  "motion.pickup": asEvent("motion.pickup"),
  "motion.tap": asEvent("motion.tap"),
  "motion.fall": asEvent("motion.fall"),
  "env.reading": {
    declares: (manifest, { quantity }) =>
      manifestBodies(manifest).some(({ readings = [] }) =>
        readings.some((reading) => reading.quantity === quantity && isRoomQuantity(reading.quantity)),
      ),
    what: ({ quantity = "reading" }) => String(quantity),
  },
  "device.reading": {
    // One of a room's quantities is told in the unit those are kept in: a value in another is taken by no name.
    declares: (manifest, { reading }) =>
      manifestBodies(manifest).some(({ readings = [] }) =>
        readings.some(({ id, quantity, unit }) => id === reading && (!isRoomQuantity(quantity) || isRoomUnit(quantity, unit))),
      ),
    what: ({ reading = "reading" }) => String(reading),
  },
  "device.state": {
    declares: (manifest, { state }) => stateSensorsOf(manifest).some(({ id }) => id === state),
    what: ({ state = "sensor" }) => String(state),
  },
  "power.battery": {
    declares: (manifest) => manifestBodies(manifest).some(({ capabilities }) => capabilities?.power?.source === "battery"),
    what: () => "battery",
  },
};

/** Whether an approved `manifest` says that this happens at its board: whether a report of it is believed. */
export const reportedBy = (manifest: DeviceManifest, kind: SensorKind, data: Readonly<Record<string, unknown>>): boolean =>
  REPORTED[kind]?.declares(manifest, data) === true;

interface ReadManifests {
  readonly approved: ReadonlyMap<string | null, DeviceManifest>;
  /** Of each board whose next manifest waits, the readings that are another thing in it, or none: what it sends by those ids is that now. */
  readonly changed: ReadonlyMap<string | null, ReadonlySet<string>>;
  /** The same of its sensors that say a state: what they watch. */
  readonly changedStates: ReadonlyMap<string | null, ReadonlySet<string>>;
  /** The same of its tools: what it does when it is called by those names. */
  readonly changedTools: ReadonlyMap<string | null, ReadonlySet<string>>;
  /** The same of its settings. */
  readonly changedSettings: ReadonlyMap<string | null, ReadonlySet<string>>;
}

function readManifests(texts: readonly DeviceManifestTexts[]): ReadManifests {
  const read = (text: string | null): DeviceManifest | undefined => {
    const manifest = text === null ? undefined : readDeviceManifest(new TextEncoder().encode(text));
    return manifest?.ok === true ? manifest.manifest : undefined;
  };
  const readingsOf = (manifest: DeviceManifest) => manifestBodies(manifest).flatMap(({ readings = [] }) => readings);
  const toolsIn = (manifest: DeviceManifest) => manifestBodies(manifest).flatMap(({ tools = [] }) => tools);
  // Another title, or other words on what it does, make it no other tool; to be let run longer does.
  const runs = (manifest: DeviceManifest, { title: _title, description: _description, ...tool }: ManifestTool) => ({
    ...tool,
    maxMs: callMsOf(tool as ManifestTool, manifest),
  });
  const approved = new Map<string | null, DeviceManifest>();
  const changed = new Map<string | null, ReadonlySet<string>>();
  const changedStates = new Map<string | null, ReadonlySet<string>>();
  const changedTools = new Map<string | null, ReadonlySet<string>>();
  const changedSettings = new Map<string | null, ReadonlySet<string>>();
  const settingsBy = (manifest: DeviceManifest, moves: boolean) =>
    new Map(
      settingsIn(manifest, moves).map(({ setting: { title: _title, ...setting }, leastLevel }) => [setting.id, { setting, leastLevel }]),
    );
  const boards = texts.map(({ part, ...one }) => ({ part, now: read(one.approved), next: read(one.waiting) }));
  // What a setting's name asks for goes by whether any board of the device moves.
  const moves = boards.some(({ now }) => now !== undefined && movesBy(now));
  for (const { part, now, next } of boards) {
    if (now === undefined) continue;
    approved.set(part, now);
    if (next === undefined) continue;
    const after = new Map(readingsOf(next).map((reading) => [reading.id, reading]));
    const others = readingsOf(now).filter(({ id, quantity, unit }) => {
      const then = after.get(id);
      return then?.quantity !== quantity || then.unit !== unit;
    });
    if (others.length > 0) changed.set(part, new Set(others.map(({ id }) => id)));
    const watchedAfter = new Map(stateSensorsOf(next).map(({ id, kind }) => [id, kind]));
    const elsewise = stateSensorsOf(now).filter(({ id, kind }) => watchedAfter.get(id) !== kind);
    if (elsewise.length > 0) changedStates.set(part, new Set(elsewise.map(({ id }) => id)));
    const toolsAfter = new Map(toolsIn(next).map((tool) => [tool.name, runs(next, tool)]));
    const otherwise = toolsIn(now).filter((tool) => !isDeepStrictEqual(toolsAfter.get(tool.name), runs(now, tool)));
    if (otherwise.length > 0) changedTools.set(part, new Set(otherwise.map(({ name }) => name)));
    const settingsAfter = settingsBy(next, moves || movesBy(next));
    const set = [...settingsBy(now, moves)].filter(([id, one]) => !isDeepStrictEqual(settingsAfter.get(id), one));
    if (set.length > 0) changedSettings.set(part, new Set(set.map(([id]) => id)));
  }
  return { approved, changed, changedStates, changedTools, changedSettings };
}

/** The boards `device` is made of, null for one that is a single thing. */
const boardsIn = ({ parts }: DeviceRecord): readonly (string | null)[] => (parts.length === 0 ? [null] : parts.map(({ part }) => part));

/** What is in force of each board, read once for each state of its device's record. */
const inForce = new WeakMap<DeviceRecord, Promise<ReadManifests>>();
async function manifestsOf(registry: Pick<DeviceRegistry, "manifests">, device: DeviceRecord): Promise<ReadManifests> {
  let known = inForce.get(device);
  if (known === undefined) {
    // One that was a single thing and is made of boards now is no longer what was approved of it before.
    const boards = boardsIn(device);
    known = registry.manifests(device.id).then((texts) => readManifests(texts.filter(({ part }) => boards.includes(part))));
    inForce.set(device, known);
    known.catch(() => inForce.delete(device));
  }
  return await known;
}

/** What a person approved of each board, or of the whole. */
export const approvedOf = async (registry: Pick<DeviceRegistry, "manifests">, device: DeviceRecord): Promise<ReadManifests["approved"]> =>
  (await manifestsOf(registry, device)).approved;

/** The readings of each board that its next manifest, which waits, makes another thing of. */
export const changedReadingsOf = async (
  registry: Pick<DeviceRegistry, "manifests">,
  device: DeviceRecord,
): Promise<ReadManifests["changed"]> => (await manifestsOf(registry, device)).changed;

/** The same of its sensors that say a state. */
export const changedStatesOf = async (
  registry: Pick<DeviceRegistry, "manifests">,
  device: DeviceRecord,
): Promise<ReadManifests["changedStates"]> => (await manifestsOf(registry, device)).changedStates;

/** The same of its tools. */
export const changedToolsOf = async (
  registry: Pick<DeviceRegistry, "manifests">,
  device: DeviceRecord,
): Promise<ReadManifests["changedTools"]> => (await manifestsOf(registry, device)).changedTools;

/** The settings of `device`, by what is in force of each board. */
export async function settingsInForce(
  registry: Pick<DeviceRegistry, "manifests">,
  device: DeviceRecord,
): Promise<readonly DeclaredSetting[]> {
  return settingsOf({ device, ...(await manifestsOf(registry, device)) });
}

/** How `manifest` says its device answers, or how one with those parts does. */
function channelOf(manifest: DeviceManifest): TurnDevice["channel"] {
  if (manifest.style !== undefined) return manifest.style.channel;
  const has = (kind: "speaks" | "shows"): boolean =>
    manifestBodies(manifest).some(({ capabilities }) => capabilities?.[kind] !== undefined);
  return has("speaks") ? "speech" : has("shows") ? "screen" : "none";
}
/** Of a device made of several boards, the first of these that one of them answers by. */
const CHANNELS_FIRST = ["speech", "screen", "text", "none"] as const satisfies readonly TurnDevice["channel"][];

const showsOf = (manifests: Iterable<DeviceManifest>) =>
  [...manifests].flatMap((manifest) => manifestBodies(manifest).flatMap(({ capabilities }) => capabilities?.shows ?? []));

/** The screen a device is read on: the roomiest of those that show a reply's words, or else of any. */
function screenOf(manifests: readonly DeviceManifest[]): TurnDevice["screen"] {
  const [first] = showsOf(manifests)
    .map(({ catalog, overflow, text: { lines, columns } }) => ({
      lines,
      columns,
      ...definedOnly({ overflow }),
      captions: catalog.includes("caption"),
    }))
    .sort((one, other) => Number(other.captions) - Number(one.captions) || byRoom(one, other));
  return first;
}

/** The boards `device` is made of, null for one that is a single thing, and what is in force of them. A device made of boards is what they are; one with a sidecar of its own is what that one says. */
function manifestsInForce(device: DeviceRecord, approved: ReadonlyMap<string | null, DeviceManifest>) {
  const boards = boardsIn(device);
  return { boards, manifests: boards.flatMap((board) => approved.get(board) ?? []) };
}

/**
 * What the maker of the first of `manifests` that says so says it is. One that reads like an order, or hides something, is
 * left out, whoever approved it: small models follow it, however it is quoted and whatever is said of it.
 */
function makersWords(manifests: readonly DeviceManifest[]): string {
  const says = manifests.find(({ about }) => about !== undefined);
  return says?.about === undefined || manifestFlags(says).includes("/about") ? "" : says.about.trim();
}

/** What a turn in `device`'s own chat is told of it, by what is in force; undefined while nobody has approved anything. */
function describedTo(device: DeviceRecord, approved: ReadonlyMap<string | null, DeviceManifest>): TurnDevice | undefined {
  const { boards, manifests } = manifestsInForce(device, approved);
  if (manifests.length === 0) return undefined;
  // What a board that waits does is not known: until it is, the device answers aloud, as one nobody approved.
  const whole = manifests.length === boards.length;
  const channels = new Set(whole ? manifests.map(channelOf) : manifests.flatMap(({ style }) => style?.channel ?? []));
  const has = (kind: "hears" | "speaks" | "shows" | "sees"): boolean =>
    manifests.some((manifest) => manifestBodies(manifest).some(({ capabilities }) => capabilities?.[kind] !== undefined));
  const screen = screenOf(manifests);
  const makers = makersWords(manifests);
  return {
    id: device.id,
    name: device.name,
    ...(device.area === null ? {} : { area: device.area }),
    channel: CHANNELS_FIRST.find((channel) => channels.has(channel)) ?? (whole ? "none" : "speech"),
    hears: has("hears"),
    speaks: has("speaks"),
    shows: has("shows"),
    sees: has("sees"),
    ...(screen === undefined ? {} : { screen }),
    whole,
    ...(device.about !== null
      ? { about: { by: "household", text: device.about } as const }
      : makers === ""
        ? {}
        : { about: { by: "maker", text: makers } as const }),
  };
}

const OFFERS = ["hears", "speaks", "shows", "sees"] as const;
/** Which of these a device does, by what is in force of it. */
export function offersOf(device: DeviceRecord, approved: ReadonlyMap<string | null, DeviceManifest>): readonly (typeof OFFERS)[number][] {
  const bodies = manifestsInForce(device, approved).manifests.flatMap(manifestBodies);
  return OFFERS.filter((one) => bodies.some(({ capabilities }) => capabilities?.[one] !== undefined));
}

/** What a chat can have a device do, by what is in force of it: say something where it has a speaker, show it where a screen of its shows a message, and look where it has a camera. */
const DEVICE_ACTS = ["say", "show", "look"] as const;
export type DeviceAct = (typeof DEVICE_ACTS)[number];
export function actsOf(device: DeviceRecord, approved: ReadonlyMap<string | null, DeviceManifest>): readonly DeviceAct[] {
  const { manifests } = manifestsInForce(device, approved);
  const does = {
    say: offersOf(device, approved).includes("speaks"),
    show: showsOf(manifests).some(({ catalog }) => catalog.includes("card.message")),
    look: offersOf(device, approved).includes("sees"),
  } satisfies Record<DeviceAct, boolean>;
  return DEVICE_ACTS.filter((one) => does[one]);
}

const MOVES = {
  head: "its head",
  arm: "an arm",
  base: "it drives about, and no chat may drive it: a person does that at the device",
} as const;

/** One of the lists a device keeps its faults in, the `index`th of its manifest: words of its maker's that read like an order are left out. */
export const faultListForModel = ({ id, title, about }: ManifestFaultList, index: number, flags: ReadonlySet<string>) => {
  const isSafe = (field: string): boolean => !flags.has(`/faults/${String(index)}/${field}`);
  return { list: id, ...definedOnly({ title: isSafe("title") ? title : undefined, about: isSafe("about") ? about : undefined }) };
};

/**
 * What a chat that reaches `device` is told it is: what a person approved of each of its boards, but for the tools it
 * has, which are told apart (`toolForModel`). Its maker's words are left out where they read like an order.
 */
export function describedForModel(
  device: DeviceRecord,
  approved: ReadonlyMap<string | null, DeviceManifest>,
): Readonly<Record<string, unknown>> {
  const { boards, manifests } = manifestsInForce(device, approved);
  const makers = makersWords(manifests);
  return {
    device: device.handle,
    name: device.name,
    ...definedOnly({ area: device.area ?? undefined }),
    ...(device.about !== null ? { about: device.about } : makers === "" ? {} : { makerSays: makers }),
    boards: boards.map((board) => {
      const manifest = approved.get(board);
      const named = board === null || boards.length < 2 ? {} : { board };
      if (manifest === undefined) return { ...named, note: "Nobody has approved what it says it is yet." };
      const flags = new Set(manifestFlags(manifest));
      return {
        ...named,
        ...definedOnly({
          model: flags.has("/device/model") ? undefined : manifest.device.model,
          title: flags.has("/device/title") ? undefined : manifest.device.title,
        }),
        ...Object.fromEntries(
          manifestBodies(manifest).flatMap(({ capabilities, readings, events = [] }, index): (readonly [string, unknown])[] => {
            const { hears, speaks, shows, sees, moves, inputs, power, reach } = capabilities ?? {};
            const watches = events.filter(({ kind }) => isDeviceStateKind(kind));
            const notices = events.filter((event) => !watches.includes(event));
            const does = {
              ...definedOnly({
                hears: hears === undefined ? undefined : hears.trigger,
                speaks: speaks === undefined ? undefined : true,
                screen: shows === undefined ? undefined : `${String(shows.text.lines)} lines of ${String(shows.text.columns)}`,
                cameras: sees?.length,
                moves: moves === undefined ? undefined : MOVES[moves.kind],
                buttons: inputs?.map(({ id }) => id),
                power: power?.source,
                sleeps: reach?.mode === "sleeps" ? true : undefined,
                comesAndGoes: reach?.mode === "comes" ? true : undefined,
                measures: readings?.map(({ id, quantity, unit, min, max }) => ({
                  id,
                  quantity,
                  // A room's quantity says its unit itself.
                  ...definedOnly({ unit: isRoomQuantity(quantity) && isRoomUnit(quantity, unit) ? undefined : unit, min, max }),
                })),
                notices: notices.length === 0 ? undefined : notices.map(({ kind }) => kind),
                // How each is now is read by its id (`devices.read`): a device may have two of one kind.
                watches: watches.length === 0 ? undefined : watches.map(({ id, kind }) => ({ id, kind })),
              }),
            };
            if (Object.keys(does).length === 0) return [];
            const part = manifest.parts?.[index - 1]?.id;
            return part === undefined ? Object.entries(does) : [[`part ${part}`, does]];
          }),
        ),
        ...definedOnly({ faults: manifest.faults?.map((list, index) => faultListForModel(list, index, flags)) }),
      };
    }),
  };
}

/** As `describedTo`, by the manifests `registry` keeps. */
export const turnDeviceIn = async (registry: Pick<DeviceRegistry, "manifests">, device: DeviceRecord): Promise<TurnDevice | undefined> =>
  describedTo(device, await approvedOf(registry, device));

/** The same, of the device that has `id` now. */
export async function turnDeviceOf(registry: Pick<DeviceRegistry, "get" | "manifests">, id: string): Promise<TurnDevice | undefined> {
  const device = registry.get(id);
  return device === undefined ? undefined : await turnDeviceIn(registry, device);
}

/**
 * What a turn that `principalId` takes in the chat of `id` is told of it. The household's is told that the device is
 * everybody's whether or not anybody approved what it says it is: until then it answers aloud, and what it is made of is
 * not known.
 */
export async function heldDeviceOf(
  registry: Pick<DeviceRegistry, "get" | "manifests">,
  id: string,
  principalId: string | undefined,
): Promise<TurnDevice | undefined> {
  const told = await turnDeviceOf(registry, id);
  const device = registry.get(id);
  if (device === undefined || !isHousehold(principalId)) return told;
  const { name, area, about } = device;
  const unknown: TurnDevice = {
    ...{ id, name, channel: "speech", hears: false, speaks: false, shows: false, sees: false, whole: false },
    ...(area === null ? {} : { area }),
    ...(about === null ? {} : { about: { by: "household", text: about } as const }),
  };
  return { ...(told ?? unknown), shared: true };
}

/** Whether a device answers whoever is there: not one that says it neither speaks nor shows what it answers. */
export const answersThere = (device: Pick<TurnDevice, "channel"> | undefined): boolean => device?.channel !== "none";

/** What a device says of who is there, which `read` alone does not tell. */
export const PRESENCE_KINDS: readonly string[] = ["presence.entered", "presence.left"];

/** Whether a thing made so has anything to be asked about, or to be had do. A box of buttons has not. */
const hasSomethingToAsk = (manifest: DeviceManifest): boolean =>
  (manifest.settings ?? []).length > 0 ||
  (manifest.faults ?? []).length > 0 ||
  manifestBodies(manifest).some(
    ({ readings = [], events = [], tools = [], capabilities = {} }) =>
      readings.length > 0 ||
      tools.length > 0 ||
      events.some(({ kind }) => PRESENCE_KINDS.includes(kind) || isDeviceStateKind(kind)) ||
      capabilities.speaks !== undefined ||
      capabilities.shows !== undefined ||
      capabilities.sees !== undefined ||
      capabilities.moves !== undefined,
  );

/**
 * Whether a device has a chat of its own: one that answers where it stands, and one that answers nobody there but
 * measures or does something. That one is asked, and answers, in writing.
 */
export async function hasChat(registry: Pick<DeviceRegistry, "manifests">, device: DeviceRecord): Promise<boolean> {
  const approved = await approvedOf(registry, device);
  return answersThere(describedTo(device, approved)) || manifestsInForce(device, approved).manifests.some(hasSomethingToAsk);
}

/** Whether a person approved what a device that has a chat is: then its chat is there before anything was said in it. */
export async function hasChatFromTheStart(registry: Pick<DeviceRegistry, "manifests">, device: DeviceRecord): Promise<boolean> {
  return describedTo(device, await approvedOf(registry, device)) !== undefined && (await hasChat(registry, device));
}

/** How much each screen of the device `id` holds that a card may come up on, by what is in force. */
export async function cardGridsOf(registry: Pick<DeviceRegistry, "get" | "manifests">, id: string): Promise<readonly CardGrid[]> {
  const device = registry.get(id);
  if (device === undefined) return [];
  return showsOf(manifestsInForce(device, await approvedOf(registry, device)).manifests)
    .filter(({ catalog }) => catalog.includes("card.approval"))
    .map(({ text: { lines, columns, scripts } }) => ({ lines, columns, scripts }));
}

/**
 * What the screens of `device`'s board `part`, null for a device that is one thing, may show: all that the manifest in
 * force of that board says they do, but for approvals, which such a screen is never asked. Undefined where it declares none.
 */
export async function screenInForce(
  registry: Pick<DeviceRegistry, "manifests">,
  device: DeviceRecord,
  part: string | null,
): Promise<ReadonlySet<DisplayCatalogEntry> | undefined> {
  if (device.parts.length === 0 ? part !== null : !device.parts.some((one) => one.part === part)) return undefined;
  const manifest = (await approvedOf(registry, device)).get(part);
  const shows = manifest === undefined ? [] : showsOf([manifest]);
  if (shows.length === 0) return undefined;
  return new Set(shows.flatMap(({ catalog }) => catalog).filter((entry) => entry !== "card.approval"));
}

/** Whether a board of `device` that a person approved has a speaker. */
export async function speaksInForce(registry: Pick<DeviceRegistry, "manifests">, device: DeviceRecord | undefined): Promise<boolean> {
  if (device === undefined) return false;
  return offersOf(device, await approvedOf(registry, device)).includes("speaks");
}

/** The first of `cameras` that `device` may look through for its chat: one that the manifest in force of its own board declares. */
export async function cameraInForce(
  registry: Pick<DeviceRegistry, "manifests">,
  device: DeviceRecord,
  cameras: readonly DeviceWatchedCamera[],
): Promise<DeviceWatchedCamera | undefined> {
  const manifests = await approvedOf(registry, device);
  return cameras.find(({ id, source }) => {
    const manifest = manifests.get(device.parts.length === 0 ? null : (source ?? ""));
    return (
      manifest !== undefined && manifestBodies(manifest).some(({ capabilities }) => capabilities?.sees?.some((sees) => sees.id === id))
    );
  });
}

/**
 * The buttons of `device` whose press may say yes to a card: declared to be for that in the manifest in force of a board
 * on a cable to this computer. Whoever is on the network could press one of any other board, or of one that such a board carries.
 */
export async function confirmsInForce(
  registry: Pick<DeviceRegistry, "manifests">,
  device: DeviceRecord,
): Promise<NonNullable<DeviceNamed["confirms"]>> {
  const wired = device.parts.filter(({ cable }) => cable !== null && gatewayOf(cable.port) === undefined);
  if (wired.length === 0) return [];
  const manifests = await approvedOf(registry, device);
  return wired
    .flatMap(({ part }) => {
      const manifest = manifests.get(part);
      return manifest === undefined
        ? []
        : manifestBodies(manifest).flatMap(({ capabilities }) => confirmButtons(capabilities).map((button) => ({ part, button })));
    })
    .slice(0, DEVICE_CONFIRMS_MAX);
}

/** Why `device` may not report this, if it may not. */
export async function reportRefusal(
  registry: Pick<DeviceRegistry, "manifests" | "named">,
  device: DeviceRecord,
  { event, kind, source, data = {} }: Extract<DevicePayload, { readonly action: "sensor" }>,
): Promise<DeviceAnswer | undefined> {
  const reported = event === undefined ? (kind ?? "") : SENSOR_EVENT_KINDS[event];
  if (reported === "mute.on" || reported === "mute.off") return undefined;
  const refused = (code: string, message: string): DeviceAnswer => ({ ok: false, error: { code, message } });
  const known = Object.hasOwn(REPORTED, reported) ? REPORTED[reported as SensorKind] : undefined;
  if (known === undefined) return refused("UNSUPPORTED", `a named device cannot report ${reported}`);
  // A device made of boards is spoken for by them: which one says it is who is believed about it.
  const board = device.parts.length === 0 ? null : (source ?? "");
  if (board !== null && !device.parts.some(({ part }) => part === board))
    return refused("NOT_AUTHORIZED", `${device.id} has no board ${board}`);
  const which = board === null ? device.id : `${device.id} ${board}`;
  const { approved, changed, changedStates } = await manifestsOf(registry, device);
  const manifest = approved.get(board);
  if (manifest === undefined)
    return refused(
      "NOT_AUTHORIZED",
      `nothing ${which} reports is taken until what it says it is is approved: tavi device show ${device.id}`,
    );
  // Its firmware is another, and what that says it is has not come yet: a leak sensor of before may be a door by now.
  if (reported === "device.state" && registry.named(device.id).some(({ part = null }) => part === board))
    return refused("NOT_AUTHORIZED", `${which} has not said yet what it is now: its ${known.what(data)} is taken once it has`);
  // Its value is of what the new firmware says it is, which would be told in the old one's unit, or a leak as a door.
  if (
    (reported === "device.reading" && changed.get(board)?.has(String(data["reading"])) === true) ||
    (reported === "device.state" && changedStates.get(board)?.has(String(data["state"])) === true)
  )
    return refused(
      "NOT_AUTHORIZED",
      `${which} says its ${known.what(data)} is something else now: it is taken once that is approved: tavi device show ${device.id}`,
    );
  if (known.declares(manifest, data)) return undefined;
  return refused("NOT_AUTHORIZED", `${which} may not report its ${known.what(data)}: the manifest approved for it declares none`);
}
