import { z } from "zod";

import bundled from "./local-models.json" with { type: "json" };

/**
 * The models Tavi offers to download for a computer, by what the computer has. The list ships with a release and is
 * read again from the repository when a person opens the offer, so a row can be corrected without a release; a list
 * that does not fit the schema is not used. Only a row somebody tried, on a computer of its size, is ever offered.
 */

const GB = 1_000_000_000;

/** A model as Ollama's library names it. No registry host or path: a list can only name what Ollama itself publishes. */
export const OllamaModelSchema = z
  .string()
  .max(100)
  .regex(/^[a-z0-9][a-z0-9._-]*(?::[a-zA-Z0-9][a-zA-Z0-9._-]*)?$/u, "a model of Ollama's library, as name:tag");

const words = z
  .string()
  .min(1)
  .max(60)
  .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u, "one line of plain text");

export const LocalModelRowSchema = z.strictObject({
  model: OllamaModelSchema,
  name: words,
  licence: words,
  downloadBytes: z
    .number()
    .int()
    .positive()
    .max(200 * GB),
  /** The context it is given (`num_ctx`), in tokens. */
  context: z.number().int().min(16_384).max(262_144),
  /** The least memory, in GB, of a computer whose graphics chip shares it. */
  sharedGb: z.number().positive().max(2_048),
  /** The least memory, in GB, of a graphics card with its own. */
  cardGb: z.number().positive().max(2_048),
  /**
   * When it was tried on a computer of this size, of each kind: nobody is offered one that was not tried on theirs.
   * The two differ in more than memory: Ollama sends a Mac another file than it sends a computer with a card.
   */
  tried: z.strictObject({ shared: z.iso.date().nullable(), card: z.iso.date().nullable() }),
  /** How long a first question took there, the model's loading included; absent until it is tried. */
  firstSeconds: z.number().int().positive().max(600).optional(),
});
export type LocalModelRow = z.infer<typeof LocalModelRowSchema>;

/** The rows from the least demanding to the most. */
export const LocalModelTableSchema = z.strictObject({ version: z.literal(1), models: z.array(LocalModelRowSchema).max(32) });
export type LocalModelTable = z.infer<typeof LocalModelTableSchema>;

export const LOCAL_MODEL_TABLE: LocalModelTable = LocalModelTableSchema.parse(bundled);

/** What a model is chosen by: nothing that names the computer or its owner. */
export const ComputerSchema = z.strictObject({
  memoryGb: z.number().nonnegative(),
  /** Free where Ollama keeps its models; absent when it cannot be read. */
  freeDiskGb: z.number().nonnegative().optional(),
  /** The chip a model would run on; absent when there is none a model runs well on. */
  graphics: z
    .strictObject({
      /** `shared`: the computer's memory is the chip's too. `card`: it has its own. */
      kind: z.enum(["shared", "card"]),
      name: z.string().max(120).optional(),
      memoryGb: z.number().nonnegative(),
    })
    .optional(),
  raspberryPi: z.literal(true).optional(),
});
export type Computer = z.infer<typeof ComputerSchema>;

/** Why no model is offered for this computer. `untried`: one would fit, and nobody has tried it yet. */
export const NO_LOCAL_MODEL_REASONS = ["raspberry-pi", "no-graphics", "memory", "disk", "untried"] as const;
export type NoLocalModelReason = (typeof NO_LOCAL_MODEL_REASONS)[number];

export type LocalModelChoice =
  | { readonly row: LocalModelRow }
  | { readonly reason: NoLocalModelReason /** `disk`: how much must be free. */; readonly needsGb?: number };

/** Room left on the disk beside the model: a computer with a full disk stops working before Tavi does. */
const SPARE_DISK_GB = 5;
/** A computer sold with 16 GB reports a little less of it, and a card too. */
const REPORTED_SHARE = 0.9;

/** The most capable tried model that `computer` runs, or why there is none. One of those `here` needs no more of the disk. */
export function pickLocalModel(
  computer: Computer,
  table: LocalModelTable = LOCAL_MODEL_TABLE,
  here: ReadonlySet<string> = new Set(),
): LocalModelChoice {
  if (computer.raspberryPi === true) return { reason: "raspberry-pi" };
  const graphics = computer.graphics;
  if (graphics === undefined) return { reason: "no-graphics" };
  const fits = table.models.filter((row) => graphics.memoryGb >= (graphics.kind === "shared" ? row.sharedGb : row.cardGb) * REPORTED_SHARE);
  if (fits.length === 0) return { reason: "memory" };
  const tried = fits.filter((row) => row.tried[graphics.kind] !== null);
  if (tried.length === 0) return { reason: "untried" };
  const needs = (row: LocalModelRow): number => (here.has(row.model) ? 0 : row.downloadBytes / GB + SPARE_DISK_GB);
  const free = computer.freeDiskGb;
  const row = tried.findLast((candidate) => free === undefined || free >= needs(candidate));
  return row === undefined ? { reason: "disk", needsGb: Math.ceil(Math.min(...tried.map(needs))) } : { row };
}

/** The name of Tavi's own copy of `model` with a context of `context`: it shares the model's file, and leaves the model as it is. */
export function sizedModelName(model: string, context: number): string {
  // A copy given room again is still of the first model.
  const [name, tag] = (
    model.startsWith("tavi-")
      ? model
          .slice(5)
          .replace(/(?:-|(?<=:))\d+k$/u, "")
          .replace(/:$/u, "")
      : model
  ).split(":");
  // Two publishers may have a model of one name: each copy keeps its own.
  const base = (name ?? model).replaceAll("/", "-");
  return `tavi-${base}:${tag === undefined || tag === "latest" ? "" : `${tag}-`}${String(Math.floor(context / 1_024))}k`;
}
