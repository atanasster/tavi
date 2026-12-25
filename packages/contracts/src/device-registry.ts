import { z } from "zod";

import { DEVICE_BUTTONS_MAX, DEVICE_PARTS_MAX, DeviceButtonSchema, type DeviceButton, type DeviceManifestState } from "./device-ipc.js";
import { LinkNameSchema, ManifestDigestSchema } from "./link-manifest.js";
import { NamedDeviceIdSchema, NamedDeviceNameSchema } from "./named-device.js";
import type { AsyncRepository } from "./persistence-types.js";

/**
 * The devices an owner serves, as it keeps them: one record for each, whatever it is made of. A device that brings its
 * own sidecar is its record alone. One that came in by the door is made of parts, a board each, and the door speaks for
 * all of them on the device's one endpoint.
 */

/** The most devices one owner serves: each holds a socket and up to three connections. */
export const DEVICES_MAX = 16;

export const DEVICE_HANDLE_MAX = 24;
/** What a device is reached by, made from its id when it is added; `tavi device rename` leaves it. A hyphen becomes an underscore in a tool's id, so it holds none of its own. */
export const DeviceHandleSchema = z
  .string()
  .max(DEVICE_HANDLE_MAX, `a handle is at most ${String(DEVICE_HANDLE_MAX)} characters`)
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, "a handle is lower-case letters and digits, with hyphens between");

/** What an id or a name is compared by: ids name folders, and some file systems ignore case; names tell chats apart, which case alone does not. */
export const deviceKey = (text: string): string => text.normalize("NFC").toLowerCase();

/** Where it stands, as people call the place. */
export const DeviceAreaSchema = NamedDeviceNameSchema;

/** The rate a board on a cable speaks at, unless the household says another. */
export const DEFAULT_CABLE_BAUD = 115_200;
/** A serial port of the computer the owner runs on, and the rate of its line. */
export const BoardCableSchema = z.strictObject({
  port: z
    .string()
    .max(256)
    .regex(/^\/dev\/[^\p{Cc}]+$/u, "a port is a path under /dev")
    .refine((path) => !path.split("/").includes(".."), "a port is a path under /dev"),
  baud: z.number().int().min(1_200).max(4_000_000),
});
export type BoardCable = Readonly<z.infer<typeof BoardCableSchema>>;

/** A board of a device. */
export const DevicePartSchema = z.strictObject({
  /** What the board calls itself on the link; it stays through a rename. */
  part: LinkNameSchema,
  /** The unit's own id, once it has joined with one. */
  unitId: z.string().min(1).max(64).nullable(),
  addedAt: z.string(),
  /** When it was last connected. */
  seenAt: z.string().nullable(),
  /** The port it is plugged into, which is all it is known by; null for one that dials in. */
  cable: BoardCableSchema.nullable(),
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
  /** Its screen may approve what stays on this machine (`tavi device approvals`). */
  approves: z.boolean(),
  addedAt: z.string(),
  parts: z.array(DevicePartSchema).max(DEVICE_PARTS_MAX),
  /** Of its boards, and of itself when it brings its own sidecar. */
  manifests: z.array(DeviceManifestRecordSchema).max(DEVICE_PARTS_MAX + 1),
  buttons: z.array(DeviceButtonSchema).max(DEVICE_BUTTONS_MAX),
});
export type DeviceRecord = Readonly<z.infer<typeof DeviceRecordSchema>>;

/** What a person changes of a device. */
export type DeviceChange = Partial<Pick<DeviceRecord, "handle" | "name" | "area" | "approves">>;

/** A board let in, and what it proves itself with from now on: the token is the board's alone, and its digest is kept. */
export interface NewDevicePart {
  readonly deviceId: string;
  readonly part: string;
  readonly tokenSha256: string;
  readonly unitId: string | null;
  /** The board whose place it takes, with what was approved of that one. */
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

/** The manifests of one board, or of the device itself, as they were sent. */
export interface DeviceManifestTexts {
  readonly part: string | null;
  readonly approved: string | null;
  readonly waiting: string | null;
}

interface DeviceRegistryPortDefinition {
  /** In the order they were added. */
  list(): readonly DeviceRecord[];
  get(id: string): DeviceRecord | undefined;
  /** Refuses an id, a handle or a name that another device has, whatever its case, and one device too many. */
  add(device: Pick<DeviceRecord, "id" | "handle" | "name" | "area" | "approves">, now: string): DeviceRecord;
  change(id: string, change: DeviceChange): DeviceRecord;
  /** Takes it out with its boards, whose tokens are good for nothing at once. */
  remove(id: string): DeviceRecord;
  /** Lets a board in; one of that name that is there already is replaced, and its token or its port no longer good. Refuses a port that another board has. */
  putPart(part: NewDevicePart): DeviceRecord;
  removePart(deviceId: string, part: string): DeviceRecord;
  /** Gives a button its question, in place of the one it had. */
  setButton(deviceId: string, button: DeviceButton): DeviceRecord;
  /** Makes it a button that asks nothing. */
  clearButton(deviceId: string, button: string): DeviceRecord;
  /** Whose token has this digest. */
  partByToken(tokenSha256: string): { readonly deviceId: string; readonly part: string } | undefined;
  seen(deviceId: string, part: string, now: string): void;
  /** Keeps it as the one that waits, or lets nothing wait when it is the approved one. Undefined when nobody has its text. */
  takeManifest(manifest: TakenManifest): DeviceRecord | undefined;
  /** Puts the one that waits in force. Refuses a digest that is not its own: the device sent another since. */
  approveManifest(manifest: Omit<TakenManifest, "text">): DeviceRecord;
  manifests(deviceId: string): readonly DeviceManifestTexts[];
}

/** How a manifest stands: approved, or waiting for a person with nothing in force, or with another. */
export const manifestState = ({ approved, waiting }: DeviceManifestRecord): DeviceManifestState =>
  waiting === null ? "approved" : approved === null ? "pending" : "changed";

export type DeviceRegistryPort = AsyncRepository<DeviceRegistryPortDefinition>;

export const isTokenDigest = (value: string): boolean => ManifestDigestSchema.safeParse(value).success;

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
