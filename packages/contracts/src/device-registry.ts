import { z } from "zod";

import { FAULT_KEEPS } from "./device-faults.js";
import { DEVICE_BUTTONS_MAX, DEVICE_PARTS_MAX, DeviceButtonSchema, type DeviceButton, type DeviceManifestState } from "./device-ipc.js";
import { SUPPORTED_LOCALES } from "./i18n.js";
import { IdSchema } from "./ids.js";
import { LinkNameSchema, ManifestDigestSchema } from "./link-manifest.js";
import { NamedDeviceIdSchema, NamedDeviceNameSchema } from "./named-device.js";
import { DeviceShowsSchema, HomeNameSchema } from "./home-sensors.js";
import type { HardwareManifestReview } from "./hardware-ipc.js";
import type { AsyncRepository } from "./persistence-types.js";
import { shownText } from "./shown-text.js";
import type { NewWaitingUnit, WaitingUnit } from "./units.js";
import { DeviceVoiceSchema } from "./device-voice.js";
import { VoiceCoreSchema } from "./voice-core.js";

/**
 * The devices an owner serves, as it keeps them: one record for each, whatever it is made of. A device that brings its
 * own sidecar is its record alone. One that came in by the door is made of parts, a board each, and the door speaks for
 * all of them on the device's one endpoint.
 */

/** The most devices one owner serves: each holds a socket and up to three connections. */
export const DEVICES_MAX = 64;

export const DEVICE_HANDLE_MAX = 24;
/** What a device is reached by, made from its id when it is added; `tavi device rename` leaves it. A hyphen becomes an underscore in a tool's id, so it holds none of its own. */
export const DeviceHandleSchema = z
  .string()
  .max(DEVICE_HANDLE_MAX, `a handle is at most ${String(DEVICE_HANDLE_MAX)} characters`)
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, "a handle is lower-case letters and digits, with hyphens between");

/** What an id or a name is compared by: ids name folders, and some file systems ignore case; names tell chats apart, which case alone does not. */
export const deviceKey = (text: string): string => text.normalize("NFC").toLowerCase();

/** The room it stands in, by its name in the home's one list of them (`Home`). */
export const DeviceAreaSchema = HomeNameSchema;

/** The longest sentence a person says of a device. */
export const DEVICE_ABOUT_MAX = 240;
/** After how many days without a word of a device that comes and goes its person is told, unless they say otherwise. */
export const DEVICE_MISSED_DAYS = 14;
export const DEVICE_MISSED_DAYS_MAX = 365;
export const DeviceMissedDaysSchema = z.number().int().min(1).max(DEVICE_MISSED_DAYS_MAX);

/** What a device is, in a person's words: kept beside its maker's sentence. */
export const DeviceAboutSchema = shownText(DEVICE_ABOUT_MAX);

/** The rate a board on a cable speaks at, unless the household says another. */
export const DEFAULT_CABLE_BAUD = 115_200;
/** What a board is plugged into that carries its lines: `<device>/<board>/<the name it carries them under>`. */
const CARRIED_PORT = /^([A-Za-z0-9][A-Za-z0-9_.-]{0,31})\/([A-Za-z0-9_.-]{1,32})\/([A-Za-z0-9_.-]{1,32})$/;
const PORT = "a port is a path under /dev, or <device>/<board>/<name> behind a board that carries others";
/** The board that carries the lines of this port, and the name it does so under; nothing for a port of the owner's own computer. */
export function gatewayOf(port: string): { readonly deviceId: string; readonly part: string; readonly client: string } | undefined {
  const [, deviceId, part, client] = CARRIED_PORT.exec(port) ?? [];
  return deviceId === undefined || part === undefined || client === undefined ? undefined : { deviceId, part, client };
}
/** A serial port of the computer the owner runs on, and the rate of its line; or one of a board that carries others. */
export const BoardCableSchema = z.strictObject({
  port: z
    .string()
    .max(256)
    .refine((port) => /^\/dev\/[^\p{Cc}]+$/u.test(port) || gatewayOf(port) !== undefined, PORT)
    .refine((port) => !port.split("/").includes(".."), PORT),
  baud: z.number().int().min(1_200).max(4_000_000),
});
export type BoardCable = Readonly<z.infer<typeof BoardCableSchema>>;

/** Twice what one board may declare in all: names it no longer has are kept until it is set up again. */
const PART_CONTROLLERS_MAX = 32;
/** A board of a device. */
export const DevicePartSchema = z.strictObject({
  /** What the board calls itself on the link; it stays through a rename. */
  part: LinkNameSchema,
  /** The unit's own id, once it has joined with one. */
  unitId: z.string().min(1).max(64).nullable(),
  addedAt: z.string(),
  /** When it was last connected. */
  seenAt: z.string().nullable(),
  /** When its unit said that it was being reset, or came to join again as a new one; null once it is connected. */
  goneAt: z.string().nullable(),
  /** The port it is plugged into, which is all it is known by; null for one that dials in. */
  cable: BoardCableSchema.nullable(),
  /** Its motion controllers whose last check passed: only these are the owner's to move. */
  controllers: z.array(LinkNameSchema).max(PART_CONTROLLERS_MAX).optional(),
});
export type DevicePart = z.infer<typeof DevicePartSchema>;

const seenManifest = z.strictObject({ digest: ManifestDigestSchema, at: z.string() });
/** A manifest a device sent, of a board of its or, with no `part`, of the whole: the approved one is in force while another waits. */
export const DeviceManifestRecordSchema = z
  .strictObject({
    part: LinkNameSchema.nullable(),
    approved: seenManifest.nullable(),
    /** The last one it sent, when a person has not approved it. */
    waiting: seenManifest.nullable(),
  })
  .readonly();
export type DeviceManifestRecord = z.infer<typeof DeviceManifestRecordSchema>;

export const DeviceRecordSchema = z.strictObject({
  /** Its folder's name, and what its chat and all that is kept of it hang from. It never changes. */
  id: NamedDeviceIdSchema,
  handle: DeviceHandleSchema,
  name: NamedDeviceNameSchema,
  area: DeviceAreaSchema.nullable(),
  /** The household's own sentence on it; null while its maker's stands. */
  about: DeviceAboutSchema.nullable(),
  /** Its screen may approve what stays on this machine (`tavi device approvals`). */
  approves: z.boolean(),
  /** The language it speaks by itself and is answered in; null for the household's. */
  language: z.enum(SUPPORTED_LOCALES).nullable(),
  /** The voice it is given, by its name where voices are set up; null for its language's own. */
  voice: DeviceVoiceSchema.nullable(),
  /** The only tools its chat may use, whatever `tools.voiceCore` says; null for as that says. */
  voiceCore: VoiceCoreSchema.nullable(),
  /** What its screen shows of the home's sensors. Nothing until a person says so: anybody in the room can read it. */
  shows: DeviceShowsSchema,
  /** What it shows of them for five minutes once somebody asks it for that, and not otherwise. No kind is in both. */
  showsAsked: DeviceShowsSchema,
  /**
   * Whose it is, as a person said: the household's (`HOUSEHOLD_PRINCIPAL_ID`) or one person's; null while nobody said.
   * Whom it answers as follows from this and from who has an account (`holderOfDevice`).
   */
  belongsTo: IdSchema.nullable(),
  /**
   * What it last said is kept through a restart: each value, of one that comes and goes (`DeviceLastValueSchema`), and the
   * faults of any that says which it has (`DeviceFaultSchema`).
   */
  keepsSaid: z.boolean(),
  /** For how long a fault of it is kept once it is gone. */
  keepsFaults: z.enum(FAULT_KEEPS),
  /** Its person is told once it was away for longer than so many days, if it is one that comes and goes; null for never. */
  missedAfterDays: DeviceMissedDaysSchema.nullable(),
  addedAt: z.string(),
  parts: z.array(DevicePartSchema).max(DEVICE_PARTS_MAX),
  /** Of its boards, and of itself when it brings its own sidecar. */
  manifests: z.array(DeviceManifestRecordSchema).max(DEVICE_PARTS_MAX + 1),
  buttons: z.array(DeviceButtonSchema).max(DEVICE_BUTTONS_MAX),
});
export type DeviceRecord = Readonly<z.infer<typeof DeviceRecordSchema>>;

/** What a person changes of a device. */
export type DeviceChange = Partial<
  Pick<
    DeviceRecord,
    | "handle"
    | "name"
    | "area"
    | "about"
    | "approves"
    | "language"
    | "voice"
    | "voiceCore"
    | "shows"
    | "showsAsked"
    | "belongsTo"
    | "keepsSaid"
    | "keepsFaults"
    | "missedAfterDays"
  >
>;

/** A board let in, and what it proves itself with from now on: the token is the board's alone, and its digest is kept. */
export interface NewDevicePart {
  readonly deviceId: string;
  readonly part: string;
  readonly tokenSha256: string;
  readonly unitId: string | null;
  /** The board whose place it takes, with what was approved of that one, which is released. */
  readonly replaces?: string | undefined;
  /** For a board on a cable, whose token is then nobody's. */
  readonly cable?: BoardCable | undefined;
  readonly now: string;
}

/** A manifest a device has. `text` is left out where the device only named it. */
export interface TakenManifest {
  readonly deviceId: string;
  readonly part: string | null;
  readonly digest: string;
  readonly text?: string | undefined;
  readonly now: string;
}

/** What a unit that waits is to be: a board of this device, or the first of a new one. */
export interface AcceptedUnit {
  readonly unitId: string;
  /** When the unit the person looked at came. */
  readonly cameAt: string;
  readonly device: { readonly id: string } | { readonly add: NewDevice };
  /** What the household calls the board, which need not be what it calls itself. */
  readonly part: string;
  /** The board whose place it takes, with what was approved of that one. */
  readonly replaces?: string | undefined;
  /** The manifest the person looked at and approved with it. */
  readonly approves?: string | undefined;
  readonly now: string;
}

/** The manifests of one board, or of the device itself, as they were sent. */
export interface DeviceManifestTexts {
  readonly part: string | null;
  readonly approved: string | null;
  readonly waiting: string | null;
}

export type NewDevice = Pick<DeviceRecord, "id" | "handle" | "name" | "area" | "about" | "approves"> & {
  /** The person who lets it in, whose chats may read it from then on (`PERMITS_AT_FIRST`). */
  readonly by?: string | undefined;
};

/** What a unit that is being reset was: one that waited, or a board of this device. */
export type LeftUnit = { readonly unitId: string } | { readonly device: DeviceRecord };

interface DeviceRegistryPortDefinition {
  /** In the order they were added. */
  list(): readonly DeviceRecord[];
  get(id: string): DeviceRecord | undefined;
  /** Refuses an id, a handle or a name that another device has, whatever its case, and one device too many. */
  add(device: NewDevice, now: string): DeviceRecord;
  change(id: string, change: DeviceChange): DeviceRecord;
  /** Takes it out with its boards, whose tokens are good for nothing at once: its units are released. */
  remove(id: string, now: string): DeviceRecord;
  /** Lets a board in; one of that name that is there already is replaced, and its token or its port no longer good. Refuses a port that another board has. */
  putPart(part: NewDevicePart): DeviceRecord;
  /** As `remove` does, of one board. */
  removePart(deviceId: string, part: string, now: string): DeviceRecord;
  /** Notes whether the last check of a board's motion controller passed. */
  setController(deviceId: string, part: string, id: string, passed: boolean): DeviceRecord;
  /** Gives a button its question, in place of the one it had. */
  setButton(deviceId: string, button: DeviceButton): DeviceRecord;
  /** Makes it a button that asks nothing. */
  clearButton(deviceId: string, button: string): DeviceRecord;
  /** Whose token has this digest. */
  partByToken(tokenSha256: string): { readonly deviceId: string; readonly part: string } | undefined;
  seen(deviceId: string, part: string, now: string): void;
  /** Notes that the board with this token trusts the root of this digest too. */
  putTrust(tokenSha256: string, root: string): void;
  /** The boards that said so of it. */
  trusting(root: string): readonly { readonly deviceId: string; readonly part: string }[];
  /** The boards whose unit said, with its own token, that it was reset. One that is gone and not among them may be the real one, and away. */
  left(): readonly { readonly deviceId: string; readonly part: string }[];
  /** Keeps it as the one that waits, or lets nothing wait when it is the approved one. Undefined when nobody has its text. */
  takeManifest(manifest: TakenManifest): DeviceRecord | undefined;
  /** Puts the one that waits in force. Refuses a digest that is not its own: the device sent another since. */
  approveManifest(manifest: Omit<TakenManifest, "text">): DeviceRecord;
  manifests(deviceId: string): readonly DeviceManifestTexts[];
  /** The units that wait for a person, in the order they came. */
  units(): readonly WaitingUnit[];
  /** Lets one wait, in place of itself when it came before, or of the one that waited on its port; a board it was is marked gone. Refuses one too many. */
  putUnit(unit: NewWaitingUnit): WaitingUnit;
  /** Which of them has the token of this digest: it is connected now. */
  unitByToken(tokenSha256: string, now: string): WaitingUnit | undefined;
  /** Which of them is on this port: it is connected now. */
  unitOnCable(port: string, now: string): WaitingUnit | undefined;
  /** Notes the manifest it says it has. False while nobody has its text; undefined once it waits no more. */
  takeUnitManifest(manifest: {
    readonly unitId: string;
    readonly digest: string;
    readonly text?: string | undefined;
    readonly now: string;
  }): boolean | undefined;
  unitManifest(unitId: string): string | undefined;
  /** Makes it a board of a device, with its token and its manifest. All of it is done, or none. */
  acceptUnit(accepted: AcceptedUnit): DeviceRecord;
  /** Its token is good for nothing at once, and it is released. False when there was none. */
  removeUnit(unitId: string, now: string): boolean;
  /** Whether the token of this digest is of a unit that was released: one that is no part of the household, and may still hold what it was given. */
  released(tokenSha256: string): boolean;
  /** The unit with this token is being reset: its board is marked gone, or it waits no more. Undefined for a token of no unit. */
  leave(tokenSha256: string, now: string): LeftUnit | undefined;
}

/** How a manifest stands: approved, or waiting for a person with nothing in force, or with another. */
export const manifestState = ({ approved, waiting }: DeviceManifestRecord): DeviceManifestState =>
  waiting === null ? "approved" : approved === null ? "pending" : "changed";

export type DeviceRegistryPort = AsyncRepository<DeviceRegistryPortDefinition>;

export const isTokenDigest = (value: string): boolean => ManifestDigestSchema.safeParse(value).success;

/**
 * What a device is called after its maker's words, until a person says: its title, or else its model. A name is told to
 * models, so neither where it is marked.
 */
export function makersDeviceName(review: Pick<HardwareManifestReview, "declares" | "texts"> | undefined, client: string): string {
  const marked = (at: string): boolean => review?.texts.some((text) => text.marked && text.at === at) === true;
  const device = review?.declares?.device;
  if (device === undefined) return client;
  if (device.title !== undefined && !marked("device.title")) return device.title;
  return marked("device.model") ? "Device" : device.model;
}

/** A name is 40 characters at most, a number after it with them. */
const NAME_FROM_MAKER = 36;
/** `text` as a device's name that none of `taken` is: `Coach`, then `Coach 2`. */
export function freeDeviceName(text: string, taken: readonly string[]): string {
  const keys = taken.map(deviceKey);
  const base = [...text].slice(0, NAME_FROM_MAKER).join("").trim();
  for (let n = 1; ; n += 1) {
    const name = n === 1 ? base : `${base} ${String(n)}`;
    if (!keys.includes(deviceKey(name))) return name;
  }
}

/** A handle made from `text`, a device's id or its model's title, that none of `taken` is: `greenhouse`, then `greenhouse-2`. */
export function freeDeviceHandle(text: string, taken: readonly string[]): string {
  const words = text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+|-+$/g, "");
  const base = words === "" ? "device" : words.slice(0, DEVICE_HANDLE_MAX).replace(/-+$/, "");
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n += 1) {
    const suffix = `-${String(n)}`;
    const one = `${base.slice(0, DEVICE_HANDLE_MAX - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!taken.includes(one)) return one;
  }
}
