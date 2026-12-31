import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { sha256Hex, writeFileAtomic } from "@tavi/node-kit";
import { z } from "zod";

import type { Part } from "./units.js";

/** One part as `tavi start` left it: which text it wrote, and which build of Tavi it was last started with. */
const PartSchema = z.object({ text: z.string(), build: z.string().optional() });

/** What `tavi start` keeps of its own: whether Tavi was to start at login, the page's port, and each part it wrote. */
const RecordSchema = z.object({
  atLogin: z.boolean().optional(),
  port: z.number().int().optional(),
  parts: z
    .object({ serve: PartSchema.optional(), ui: PartSchema.optional(), door: PartSchema.optional(), matter: PartSchema.optional() })
    .default({}),
});
type Kept = z.infer<typeof RecordSchema>;

export interface StartRecord {
  /** What was answered the last time; undefined where nobody was asked yet. */
  readonly atLogin: () => boolean | undefined;
  readonly port: () => number | undefined;
  /** Whether `text` is what `tavi start` wrote for the part: anything else somebody wrote, and is theirs. */
  readonly wrote: (part: Part, text: string) => boolean;
  /** Whether the part was last started with another build than `build`, by `tavi start` itself. */
  readonly olderThan: (part: Part, build: string) => boolean;
  /** Said before the file is written, so that a start that ends half way is known, and is made good by the next one. */
  readonly writing: (part: Part, text: string) => void;
  readonly started: (part: Part, build: string) => void;
  readonly keep: (what: { readonly atLogin?: boolean; readonly port?: number }) => void;
}

export function startRecord(dataDirectory: string): StartRecord {
  const directory = join(dataDirectory, "service");
  const path = join(directory, "start.json");
  // Read each time: `tavi start` waits for a person in between, and a page that turns the door on writes here too.
  const kept = (): Kept => {
    try {
      return RecordSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    } catch {
      // None yet, or one that says nothing: every service that is there is then taken as somebody else's.
      return { parts: {} };
    }
  };
  const save = (what: Partial<Kept>): void => {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileAtomic(path, `${JSON.stringify({ ...kept(), ...what })}\n`, { mode: 0o600 });
  };
  const withPart = (part: Part, value: z.infer<typeof PartSchema>): void => save({ parts: { ...kept().parts, [part]: value } });
  return {
    atLogin: () => kept().atLogin,
    port: () => kept().port,
    wrote: (part, text) => kept().parts[part]?.text === sha256Hex(text),
    olderThan: (part, build) => {
      const known = kept().parts[part];
      return known !== undefined && known.build !== build;
    },
    writing: (part, text) => withPart(part, { text: sha256Hex(text) }),
    started: (part, build) => {
      const known = kept().parts[part];
      if (known !== undefined) withPart(part, { ...known, build });
    },
    keep: (what) => save(what),
  };
}
