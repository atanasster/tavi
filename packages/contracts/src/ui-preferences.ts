import { z } from "zod";

import { HomeNameSchema } from "./home-sensors.js";
import { IdSchema, TimestampSchema } from "./ids.js";
import type { AsyncRepository } from "./persistence-types.js";

/**
 * What the sidebar remembers for one person: what they pinned, archived and read (`mark`), and how they have it laid
 * out (`layout`). It is the owner's to keep, not the browser's: `tavi ui` serves on a fresh loopback port each start,
 * and a browser's storage is per origin, port included.
 */

/**
 * What a mark is on: a place, not the task that holds it now, so it outlives a device's change of chat, a channel's
 * `/new` and yesterday's run. A `conversation` goes by an id of its own, which names no number or address.
 */
export const SIDEBAR_PLACE_KINDS = ["chat", "device", "conversation", "routine", "schedule"] as const;
export type SidebarPlaceKind = (typeof SIDEBAR_PLACE_KINDS)[number];
export const SidebarPlaceSchema = z.strictObject({ kind: z.enum(SIDEBAR_PLACE_KINDS), id: IdSchema });
export type SidebarPlace = Readonly<z.infer<typeof SidebarPlaceSchema>>;

/** The most places one request marks. */
export const SIDEBAR_MARK_LIMIT = 200;

/** What becomes of the places marked: only what is named changes. */
export const SidebarChangeSchema = z
  .strictObject({
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
    /** `false` marks them as unread, until they are read again. */
    read: z.boolean().optional(),
    /** With `read: true`, up to when: what the reader had before them. Now, when it is left out. */
    upTo: TimestampSchema.transform((value) => new Date(value).toISOString()).optional(),
  })
  .refine(({ pinned, archived, read }) => [pinned, archived, read].some((one) => one !== undefined), "says nothing to change")
  .refine(({ read, upTo }) => upTo === undefined || read === true, "upTo goes with read: true");
export type SidebarChange = Readonly<z.infer<typeof SidebarChangeSchema>>;

/** The sections of the sidebar below the pins, in the order they come in unless somebody moves them. */
export const SIDEBAR_SECTIONS = ["mine", "people", "shared", "devices", "automatic"] as const;
export type SidebarSection = (typeof SIDEBAR_SECTIONS)[number];
/** How many rows each section shows before *See all*. */
export const SIDEBAR_FIRST = { mine: 6, people: 5, shared: 5, devices: 8, automatic: 4 } as const satisfies Record<SidebarSection, number>;
const sections = z.array(z.enum(SIDEBAR_SECTIONS)).max(SIDEBAR_SECTIONS.length);

/** How one person has the sidebar laid out. Each part left out is as it comes. */
export const SidebarLayoutSchema = z.strictObject({
  order: sections.optional(),
  /** Folded sections; when nobody said, the automatic one is. */
  folded: sections.optional(),
  hidden: sections.optional(),
  /** Whether devices are listed under their rooms; they are when nobody said. */
  byRoom: z.boolean().optional(),
  foldedRooms: z.array(HomeNameSchema).max(64).optional(),
  /** They were told, once, that chats are sorted by who is in them. */
  told: z.literal(true).optional(),
});
export type SidebarLayout = Readonly<z.infer<typeof SidebarLayoutSchema>>;

/** The order of the sections: as the reader moved them, and any they did not after those, as they come. */
export function sectionOrder({ order = [] }: SidebarLayout): readonly SidebarSection[] {
  return [...new Set([...order, ...SIDEBAR_SECTIONS])];
}
/** The folded sections: the automatic one, until the reader folds or unfolds any. */
export const foldedSections = ({ folded }: SidebarLayout): readonly SidebarSection[] => folded ?? ["automatic"];

const workspaceId = IdSchema;
export const UiPreferencesPayloadSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("get"), workspaceId }),
  z.strictObject({
    action: z.literal("mark"),
    workspaceId,
    places: z.array(SidebarPlaceSchema).min(1).max(SIDEBAR_MARK_LIMIT),
    change: SidebarChangeSchema,
  }),
  z.strictObject({ action: z.literal("layout"), workspaceId, layout: SidebarLayoutSchema }),
]);
export type UiPreferencesPayload = z.infer<typeof UiPreferencesPayloadSchema>;
/** `get` and `layout` answer the layout. */
export interface SidebarLayoutAnswer {
  readonly layout: SidebarLayout;
}
/** `mark` answers how many of the places are there for whoever asked, and were marked. */
export interface SidebarMarkAnswer {
  readonly marked: number;
}

/** Whose marks: one person's, in one workspace. */
export interface SidebarOwner {
  readonly workspaceId: string;
  readonly principalId: string;
}

interface SidebarRepositoryPortDefinition {
  layout(whose: SidebarOwner): SidebarLayout;
  /** Saves the layout whole. */
  setLayout(whose: SidebarOwner, layout: SidebarLayout, now: string): void;
  /** Marks each place, whoever may see it: that is the caller's to ask first (`chatIn`). */
  mark(whose: SidebarOwner, places: readonly SidebarPlace[], change: SidebarChange, now: string): void;
  /** The chat a place shows now; undefined where there is none, as before a device was first spoken to. */
  chatIn(workspaceId: string, place: SidebarPlace): string | undefined;
  /**
   * Takes over the marks a release before this one kept in a file, each a chat's, onto the places those chats are in.
   * What is marked already stays as it is, so taking them over twice changes nothing.
   */
  takeOver(whose: SidebarOwner, marks: FormerSidebarMarks, now: string): void;
}
export type SidebarRepositoryPort = AsyncRepository<SidebarRepositoryPortDefinition>;

/** The marks as a release before this one kept them, by task. */
export const FormerSidebarMarksSchema = z.object({
  pins: z.array(z.string()),
  archived: z.array(z.string()),
  seen: z.record(z.string(), z.string()),
});
export type FormerSidebarMarks = z.infer<typeof FormerSidebarMarksSchema>;
