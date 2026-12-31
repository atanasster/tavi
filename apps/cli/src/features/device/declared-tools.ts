import {
  callText,
  LinkNameSchema,
  type DeviceDescription,
  type DeviceRecord,
  type ManifestProperty,
  type ManifestTool,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { manifestFlags, quantityGivesOrder } from "@tavi/runtime";
import { z } from "zod";

import type { CatalogEntry, CatalogsOf } from "./catalogs.js";
import { isMarked } from "./manifest-text.js";
import { movementOf, moverOf, type DeviceMoves, type Movement } from "./movers.js";

/**
 * The tools that a device's boards declare, as a chat may call them: which there are, what each takes, and whether a
 * call is one. Only what a person approved of a board counts, in the few kinds of value a manifest can say. What a list
 * of the device's own holds is read as it is now, and an entry lets its tool do no more than the tool was approved to.
 */

export interface DeclaredBy {
  readonly device: Pick<DeviceRecord, "parts">;
  readonly approved: ReadonlyMap<string | null, DeviceDescription>;
  /** The tools that each board's next manifest, which waits, makes another thing of, or leaves out. */
  readonly changedTools?: ReadonlyMap<string | null, ReadonlySet<string>>;
  /** What its lists hold now. */
  readonly catalogs?: CatalogsOf;
}

export interface DeviceTool {
  /** The board that runs it: null, a device that is one thing. */
  readonly board: string | null;
  readonly tool: ManifestTool;
  /** What its maker says it does, unless that reads like an order. */
  readonly does?: string;
  /** How it moves the device, if it does. */
  readonly movement?: Movement;
  /** How soon it says that it stops, once a call of it is taken back. */
  readonly stopMs?: number;
  /** Its body says that it notices people by itself, which nobody has checked. */
  readonly detectsPeople?: true;
  /** What the lists it draws on hold now, by their ids. */
  readonly entries: ReadonlyMap<string, readonly CatalogEntry[]>;
}

/** A maker's token as the words in it: `ignore_the_rules` is no name to tell a model. */
export const wordsOfName = (name: string): string => name.replace(/[_.-]+/gu, " ");
export const isOrder = (name: string): boolean => quantityGivesOrder(wordsOfName(name));
/** The list that what it takes is of, if of one. */
const listOf = (property: ManifestProperty): readonly string[] => ("from" in property ? [property.from] : []);
/** Whether it is called, or takes, something whose name reads like an order. */
const givesOrder = ({ name, inputSchema }: ManifestTool): boolean =>
  [
    name,
    ...Object.entries(inputSchema.properties).flatMap(([key, property]) => [
      key,
      ...listOf(property),
      ...("enum" in property ? property.enum : []),
    ]),
  ].some(isOrder);

/** Whether it moves an arm or a head, and ends when it is taken back: what drives about is moved by nobody from a chat. */
const canBeStopped = ({ exec }: ManifestTool, moves: DeviceMoves | undefined): boolean =>
  (moves?.kind === "arm" || moves?.kind === "head") && exec.cancel === true;

/**
 * What a chat may be told of: not what only a person may call, nor what drives the device about; nor one that its new
 * firmware does another way, until a person approved that. Of two boards that name a tool alike the first has it, and `taken` are the names that mean something else of this device. `moving`: also
 * what moves an arm or a head, which a person is asked about each time, so nothing else is told of it, and nothing that
 * a rover does on the spot, which only a rule that a person made sets off.
 */
export function toolsOf(
  { device, approved, changedTools, catalogs }: DeclaredBy,
  taken: readonly string[] = [],
  { moving = false }: { readonly moving?: boolean } = {},
): readonly DeviceTool[] {
  const names = new Set(taken);
  const boards = device.parts.length === 0 ? [null] : device.parts.map(({ part }) => part);
  return boards.flatMap((board) => {
    const manifest = approved.get(board);
    if (manifest === undefined) return [];
    const flags = new Set(manifestFlags(manifest));
    const held = catalogs?.get(board) ?? [];
    const entries = new Map(
      manifest.catalogs.map(({ id, max }) => [
        id,
        (held.find((one) => one.id === id)?.entries ?? []).filter((entry) => !isOrder(entry.id)).slice(0, max),
      ]),
    );
    return manifest.tools.flatMap((tool): DeviceTool[] => {
      const { name, description, exec } = tool;
      const moves = moverOf(manifest, tool);
      if (exec.class === "move" && !(moving && canBeStopped(tool, moves))) return [];
      // Its wheels turn for that too.
      if (exec.class === "gesture" && moving && moves?.kind === "base") return [];
      if (exec.audience === "person") return [];
      if (names.has(name) || changedTools?.get(board)?.has(name) === true || givesOrder(tool)) return [];
      names.add(name);
      return [
        {
          ...{ board, tool, entries },
          ...definedOnly({
            movement: movementOf(board, tool, moves),
            stopMs: moves?.stopMs,
            detectsPeople: moves?.detectsPeople === true ? (true as const) : undefined,
            does: isMarked(flags, tool.at, "does") ? undefined : description,
          }),
        },
      ];
    });
  });
}

/** A tool as a person approves it, without where its manifest and the wire have it. */
export const approvedAs = ({ at: _at, path: _path, takes: _takes, answers, ...tool }: ManifestTool) => ({
  ...tool,
  answers: [...answers].map(([name, { type, unit }]) => ({ name, type, ...definedOnly({ unit }) })),
});

/** Whether it may be given words that whoever calls it chose, which the device then has. */
export const takesWords = ({ inputSchema }: ManifestTool): boolean =>
  Object.values(inputSchema.properties).some((property) => property.type === "string" && "maxLength" in property);

const between = (schema: z.ZodNumber, minimum: number | undefined, maximum: number | undefined): z.ZodNumber => {
  const from = minimum === undefined ? schema : schema.min(minimum);
  return maximum === undefined ? from : from.max(maximum);
};
const idsOf = (entries: readonly CatalogEntry[] | undefined): readonly string[] => (entries ?? []).map(({ id }) => id);

function valueOf(property: ManifestProperty, entries: DeviceTool["entries"]): z.ZodType {
  const listed = (from: string) => {
    const ids = idsOf(entries.get(from));
    // Which there are is the device's word, that nobody approved: it is told where it is marked as such.
    return LinkNameSchema.refine((id) => ids.includes(id), {
      error: ids.length === 0 ? `the device has not said what is in ${from}` : `not one of its ${from}`,
    });
  };
  if (property.type === "boolean") return z.boolean();
  if (property.type !== "string")
    return between(property.type === "integer" ? z.number().int() : z.number(), property.minimum, property.maximum);
  if ("from" in property) return listed(property.from);
  if ("enum" in property) return z.enum(property.enum);
  const text = callText(property.maxLength);
  return property.pattern === undefined ? text : text.regex(new RegExp(property.pattern, "u"));
}

export type ToolInput = Record<string, number | boolean | string>;

/** What a call of it takes, as a schema. What may be left out is the device's to decide. */
export function inputOf({ tool: { inputSchema }, entries }: DeviceTool): z.ZodType<ToolInput> {
  const { properties, required = [] } = inputSchema;
  return z.strictObject(
    Object.fromEntries(
      Object.entries(properties).map(([name, property]) => {
        const value = valueOf(property, entries);
        return [name, required.includes(name) ? value : value.optional()];
      }),
    ),
  ) as z.ZodType<ToolInput>;
}

/** What one thing it takes is, in a few words a model reads. */
function takesOf(property: ManifestProperty, entries: DeviceTool["entries"], words: boolean): string {
  const range = ({ minimum, maximum }: { readonly minimum?: number | undefined; readonly maximum?: number | undefined }): string =>
    minimum !== undefined && maximum !== undefined
      ? ` from ${String(minimum)} to ${String(maximum)}`
      : minimum !== undefined
        ? ` from ${String(minimum)}`
        : maximum !== undefined
          ? ` up to ${String(maximum)}`
          : "";
  const listed = (from: string): string => {
    const all = entries.get(from) ?? [];
    if (all.length === 0) return `an id of its ${from}, which it has not said`;
    if (!words) return `an id of its ${from}, which devices.describe lists`;
    return `one of ${all.map(({ id, title }) => (title === undefined || quantityGivesOrder(title) ? id : `${id} (${JSON.stringify(title)})`)).join(", ")}`;
  };
  switch (property.type) {
    case "integer":
    case "number": {
      const { unit } = property;
      return `${property.type === "integer" ? "a whole number" : "a number"}${range(property)}${unit === undefined || quantityGivesOrder(unit) ? "" : ` ${unit}`}`;
    }
    case "boolean":
      return "true or false";
    case "string":
      if ("from" in property) return listed(property.from);
      if ("enum" in property) return `one of ${property.enum.join(", ")}`;
      return `at most ${String(property.maxLength)} characters${property.pattern === undefined ? "" : ` that fit ${property.pattern}`}`;
  }
}

/** A tool as a model is told of it; without `words`, by the names and numbers a person approved, and nothing its maker wrote or its lists hold. */
export function toolForModel(
  { tool, does, entries }: DeviceTool,
  words: boolean,
): { readonly does?: string; readonly takes: Readonly<Record<string, string>> } {
  const { properties, required = [] } = tool.inputSchema;
  return {
    ...definedOnly({ does: words ? does : undefined }),
    takes: Object.fromEntries(
      Object.entries(properties).map(([name, property]) => [
        name,
        `${takesOf(property, entries, words)}${required.includes(name) ? "" : " (may be left out)"}`,
      ]),
    ),
  };
}
