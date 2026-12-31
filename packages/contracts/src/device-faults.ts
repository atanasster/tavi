import { z } from "zod";

import { DeclaredNameSchema, u32 } from "./device-calls.js";
import { LinkNameSchema } from "./link-manifest.js";
import type { AsyncRepository } from "./persistence-types.js";

/**
 * The faults a device says it has: codes in the lists its manifest declares, each list sent whole each time the device read
 * it. What a code means is nowhere here: a device and its maker know it, or the standard its manifest names.
 */

/** How much a new code of a list matters: the maker's word for it, until a person has another. `info` is told to whoever asks, and to nobody else. */
export const FAULT_LEVELS = ["info", "warn", "critical"] as const;
export type FaultLevel = (typeof FAULT_LEVELS)[number];

export const FAULT_LIMITS = {
  /** The codes of one list, and in one piece of it: 32 of the longest would not fit a message. */
  codes: 32,
  piece: 16,
  /** The parts of a device with a list of their own under one name, such as a car's computers. */
  from: 16,
  /** The codes kept of one device that are gone. The longest gone make room. */
  gone: 256,
} as const;

/** A code, or the part of a device that has it: no word of a sentence fits. */
export const FaultNameSchema = z.string().regex(/^[A-Za-z0-9_.-]{1,16}$/);

/**
 * What one list holds, a piece at a time. It counts once its last piece is here, and an empty one says that the device
 * looked and found none. One that could not be read is not sent.
 */
export const faultPiece = {
  /** One of the lists its manifest declares. */
  list: DeclaredNameSchema,
  /** Which part of the device says so. Each has lists of its own. */
  from: FaultNameSchema.optional(),
  /** How long ago it was read, as this piece is sent. */
  ageS: u32,
  /** Which piece, from 0. The last says so. */
  n: z
    .number()
    .int()
    .min(0)
    .max(FAULT_LIMITS.codes - 1),
  last: z.boolean(),
  codes: z.array(FaultNameSchema).max(FAULT_LIMITS.piece),
  /** There were others that are not in it: nothing is then taken as gone. */
  more: z.boolean().optional(),
} as const;
const FaultPieceSchema = z.strictObject(faultPiece);
export type FaultPiece = Readonly<z.infer<typeof FaultPieceSchema>>;

/** For how long a fault is kept once it is gone: thirty days, or a year. */
export const FAULT_KEEPS = ["month", "year"] as const;
export type FaultKeep = (typeof FAULT_KEEPS)[number];

/** Whether codes that came together are new. */
const FAULT_NEWS = ["new", "first", "unknown"] as const;

const from = FaultNameSchema.nullable();
const time = z.iso.datetime();
/** A list as it was last read, of one part of the device. It is what tells "none" from "not read yet". */
export const DeviceFaultListSchema = z.strictObject({
  /** Which of its boards; null for a device that is one thing. */
  board: LinkNameSchema.nullable(),
  list: DeclaredNameSchema,
  from,
  readAt: time,
  /** When the board that sent it was let in, which tells it from one that had its place before; null for a device that is one thing. */
  boardSince: time.nullable(),
  /** When the first list of this part came, by the owner's clock. */
  firstAt: time,
  more: z.boolean(),
});
export type DeviceFaultList = Readonly<z.infer<typeof DeviceFaultListSchema>>;

/** A code of a list, there or gone. */
export const DeviceFaultSchema = z.strictObject({
  board: LinkNameSchema.nullable(),
  list: DeclaredNameSchema,
  from,
  code: FaultNameSchema,
  /** When the list was read that had it first, and last. */
  firstSeen: time,
  lastSeen: time,
  /** When a list was read that has it no more; null while it is there. */
  goneSince: time.nullable(),
  /** How many times it came back after it was gone. */
  timesBack: z.number().int().min(0),
  /**
   * What it came with, as one is told of several at once: which row of news it is of, when that began, and how many different
   * codes were new in it by now. A code that several parts have counts once.
   */
  came: z.strictObject({
    id: z.string().min(1).max(16),
    since: time,
    count: z.number().int().min(1),
    /** `first`: there as their lists were first read, so new to Tavi and not to the device. `unknown`: nothing was kept to tell by. */
    kind: z.enum(FAULT_NEWS),
  }),
  /** How many times its coming back was news. */
  news: z.number().int().min(0),
  /** How many times it came back within what it came with: past a few that is news no more. */
  back: z.number().int().min(0),
});
export type DeviceFault = Readonly<z.infer<typeof DeviceFaultSchema>>;

/** What a person says of a list in place of its maker. */
export const DeviceFaultLevelSchema = z.strictObject({
  board: LinkNameSchema.nullable(),
  list: DeclaredNameSchema,
  level: z.enum(FAULT_LEVELS),
});
export type DeviceFaultLevel = Readonly<z.infer<typeof DeviceFaultLevelSchema>>;

/** All that is kept of the faults of one device. */
export interface DeviceFaultsKept {
  readonly lists: readonly DeviceFaultList[];
  readonly faults: readonly DeviceFault[];
}

interface DeviceFaultsRepositoryPortDefinition {
  /** By its boards, its lists, their parts and the codes. They go with the device, and with the board. */
  read(device: string): DeviceFaultsKept;
  /**
   * Keeps these in place of all that was kept of the device. Passed over: all of them once its person had nothing kept or
   * the device is gone, and a list of a board that is there no more, with its codes.
   */
  put(device: string, kept: DeviceFaultsKept): void;
  /** What a person said of its lists. It stays where nothing is kept, and for a board that takes another's place. */
  levels(device: string): readonly DeviceFaultLevel[];
  /** Says it of one; null for as its maker has it. Refuses a board that is not there. */
  setLevel(device: string, of: Pick<DeviceFaultLevel, "board" | "list">, level: FaultLevel | null): void;
}
export type DeviceFaultsRepositoryPort = AsyncRepository<DeviceFaultsRepositoryPortDefinition>;
