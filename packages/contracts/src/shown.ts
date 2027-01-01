import { z } from "zod";

import { capabilityAt, CapabilityRefSchema, hasCourse, refKey, type CatalogueEntry } from "./catalogue.js";

/**
 * What of a home an answer was about: the capabilities that a tool read or changed, for a page to show beside the answer as
 * they are now. Code says them, a tool's handler and never a model, so that nothing can be shown that the answer was not about.
 */
export const ShownSchema = z.strictObject({
  ref: CapabilityRefSchema,
  /** The answer told what it was at another time: its day is to be drawn too. */
  day: z.literal(true).optional(),
});
export type Shown = Readonly<z.infer<typeof ShownSchema>>;

/**
 * The key a home tool's handler sets in its result to say which capabilities it read or changed, in the order it told of
 * them. The dispatcher removes it, with `TOOL_UNTRUSTED_KEY` and `TOOL_LABEL_KEY`, before anything keeps the result: it
 * goes beside the output to the tool's message and its ending event, and no model reads it. It is taken out of every
 * tool's result and heeded in a built-in's only: a plugin's tool and another server's say nothing of the home.
 */
export const TOOL_SHOWS_KEY = "taviShows";
/** So many one result says at most: the first of them, as the tool told them. A page shows fewer. */
export const TOOL_SHOWS_MAX = 64;
export const ToolShowsSchema = z.array(ShownSchema).max(TOOL_SHOWS_MAX);

/** Each capability once, where it was first told of: told of twice, it is drawn once, with its day where either asked for that. */
export function shownOnce(shown: readonly Shown[]): readonly Shown[] {
  const once = new Map<string, Shown>();
  for (const one of shown) {
    const key = refKey(one.ref);
    const before = once.get(key);
    once.set(key, before === undefined || one.day === true ? one : before);
  }
  return [...once.values()];
}

/** What a handler adds to its result: each capability once, the first so many; nothing where it was about none. */
export function showing(shown: readonly Shown[]): { readonly [TOOL_SHOWS_KEY]?: readonly Shown[] } {
  const once = shownOnce(shown);
  return once.length === 0 ? {} : { [TOOL_SHOWS_KEY]: once.slice(0, TOOL_SHOWS_MAX) };
}

/** Those of `shown` that `entries` have: what of a chat's controls whoever has these entries is sent. */
export const shownIn = (entries: readonly CatalogueEntry[], shown: readonly Shown[]): readonly Shown[] =>
  shown.filter(({ ref }) => capabilityAt(entries, ref) !== undefined);

/**
 * Those of `shown` with the mark that their day is drawn too, where a course of it is kept: of an answer that told how it was
 * at another time.
 */
export const withDays = (entries: readonly CatalogueEntry[], shown: readonly Shown[]): readonly Shown[] =>
  shown.map((one) => {
    const entry = entries.find(({ id }) => id === one.ref.entry);
    const capability = entry === undefined ? undefined : capabilityAt([entry], one.ref);
    return entry !== undefined && capability !== undefined && hasCourse(entry, capability) ? { ...one, day: true as const } : one;
  });
