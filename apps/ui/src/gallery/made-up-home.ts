import {
  doneWords,
  refKey,
  saidNow,
  viewAt,
  type CapabilityRef,
  type CapabilityValue,
  type Catalogue,
  type CataloguePayload,
  type ControlDay,
  type ControlNow,
  type LookedEntry,
  type Shown,
} from "@tavi/contracts";
import { canvasCoreEnglish } from "@tavi/contracts/locales/core-canvas";

import type { Outcome } from "../lib/ipc.js";
import file from "./home.json" with { type: "json" };

/**
 * A home that nobody lives in, for the gallery of what a chat shows of one: every kind of control in every way that it can
 * stand, and a reading's last day in the shapes that a chart has to bear. It answers as an owner's catalogue does, so that
 * the cards over it are drawn by the very code that draws them in a chat. Studio's own gallery draws the same file.
 */

/** One card of the gallery: what an answer would have shown, and what goes wrong while it is read. */
export interface MadeUpSection {
  readonly id: string;
  readonly title: string;
  readonly note: string;
  readonly shows: readonly Shown[];
  /** The answer told of more than a card holds. */
  readonly more?: true;
  /** Something was asked after the answer: its card is how things are now. */
  readonly later?: true;
  /** The home does not answer at all, or not what it remembers of a day. */
  readonly fails?: "read" | "day";
}

/** What a press at a thing comes to, of those where it is not simply done. */
type Does = "slow" | "refused" | "deaf" | "waits";

export interface MadeUpHome {
  readonly sections: readonly MadeUpSection[];
  readonly entries: readonly LookedEntry[];
  readonly now: readonly { readonly ref: CapabilityRef; readonly now: ControlNow }[];
  readonly days: {
    readonly from: number;
    readonly stepMs: number;
    readonly of: readonly { readonly ref: CapabilityRef; readonly steps: NonNullable<ControlDay["steps"]> }[];
  };
  readonly does: Readonly<Record<string, Does>>;
  /** The language that its words are in, and the time zone that its times are written in. */
  readonly written: NonNullable<Catalogue["written"]>;
  // The file also says what each press comes to (`presses`) and what the rules that draw a control answer (`rules`), for
  // Studio's gallery, which has none of those rules: this one goes by the rules themselves, below, and reads neither.
}

// JSON's strings are no unions to the compiler; `test/gallery/gallery.test.tsx` holds the file to the contract's schemas.
export const MADE_UP_HOME = file as unknown as MadeUpHome;

const REFUSED = "It would not be set.";
const UNREAD = "The home does not answer.";
const DAY_UNREAD = "What the home remembers could not be read.";

/** The catalogue of `home` as one section's card asks it. What is set stays set, for this card alone. */
export function madeUpRequest(home: MadeUpHome, section: Pick<MadeUpSection, "fails">) {
  const now = new Map(home.now.map((one) => [refKey(one.ref), one.now]));
  const days = new Map(home.days.of.map((one) => [refKey(one.ref), one.steps]));
  /** How one is after a press, in the words that an owner says it in: the file's are of how it was. */
  const worded = (ref: CapabilityRef, told: ControlNow): ControlNow =>
    saidNow(canvasCoreEnglish, home.written.locale, viewAt(home.entries, ref)?.view, told);
  const set = (ref: CapabilityRef, value: CapabilityValue): Promise<Outcome<unknown>> | Outcome<unknown> => {
    const key = refKey(ref);
    const before = now.get(key) ?? {};
    const does = home.does[ref.entry];
    if (does === "slow") return new Promise(() => undefined);
    if (does === "refused") return { ok: false, message: REFUSED };
    const name = home.entries.find((entry) => entry.id === ref.entry)?.name ?? ref.entry;
    const how = does === "deaf" ? ("unanswered" as const) : ("done" as const);
    if (does === "waits") now.set(key, worded(ref, { ...before, wanted: value, waits: true }));
    else if (does !== "deaf") {
      const { idle: _idle, ...was } = before;
      now.set(key, worded(ref, { ...was, value }));
      // A lamp is in a colour or in a white, one at a time: setting the one takes the other out of use.
      const other = { ...ref, name: ref.name === "color" ? "colorTemp" : "color" };
      const its = now.get(refKey(other));
      if (ref.name === "color" && its !== undefined) now.set(refKey(other), worded(other, { ...its, idle: true }));
      if (ref.name === "colorTemp" && its !== undefined)
        now.set(refKey(other), worded(other, { ...its, value: { hue: 0, saturation: 0 } }));
    }
    const isThing = home.entries.some((entry) => entry.id === ref.entry && entry.is === "thing");
    const things = { ends: [{ id: ref.entry, name, how }], leftOut: [], unknown: [] };
    const done = { now: now.get(key) ?? {}, ...(isThing ? { things } : {}) };
    // What is wrong where it was not done, and else what was done and when: by the owner's own rule.
    const words = { core: canvasCoreEnglish, ...home.written };
    return { ok: true, value: { ...done, ...doneWords(words, viewAt(home.entries, ref)?.view, value, done, Date.now()) } };
  };
  return async <T>(payload: CataloguePayload): Promise<Outcome<T>> => {
    const said = (value: unknown): Outcome<T> => ({ ok: true, value: value as T });
    if (payload.action === "do") return (await set(payload.ref, payload.value)) as Outcome<T>;
    if (section.fails === "read") return { ok: false, message: UNREAD };
    const refs = payload.refs ?? [];
    if (payload.action === "look") {
      const asked = new Set(refs.map(refKey));
      const looked = home.entries.map((entry) => ({ ...entry, views: entry.views.filter((view) => asked.has(refKey(view.ref))) }));
      return said({ entries: looked.filter((entry) => entry.views.length > 0), written: home.written });
    }
    if (payload.action === "read") return said({ now: refs.map((ref) => now.get(refKey(ref)) ?? worded(ref, { untold: "gone" })) });
    if (section.fails === "day") return { ok: false, message: DAY_UNREAD };
    const { from, stepMs } = home.days;
    return said({
      from,
      stepMs,
      days: refs.map((ref) => {
        const steps = days.get(refKey(ref));
        return steps === undefined ? {} : { steps };
      }),
    });
  };
}
