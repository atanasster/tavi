import {
  controlNote,
  controlTitle,
  deafIn,
  valueWords,
  type CapabilityValue,
  type CatalogueDone,
  type ControlNow,
  type ControlView,
} from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { createElement, type ReactNode } from "react";

import { translateCore } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import type { MenuItem } from "../Menu.js";

/** What every control of a home is given: what it is, how it is now, and what sets it. Its kind decides how it is drawn. */
export interface ControlProps {
  readonly view: ControlView;
  /** How it is now; undefined while nobody has read it. */
  readonly now: ControlNow | undefined;
  /** Sends a new value. The owner decides whether it is taken, whatever the control shows. */
  readonly set: (value: CapabilityValue) => Promise<Outcome<unknown>>;
  /** What it is called on this page, where that is not its own title. */
  readonly label?: string | undefined;
  /** What stands under its name, where the page says more than the control would: then the page says all of it. */
  readonly help?: string | undefined;
  /** Its thing cannot be reached now: it is shown, and not set. */
  readonly isOut?: boolean | undefined;
  /** Of a switch: what its press is called, what else there is to know before it, and what else there is to do. */
  readonly name?: string | undefined;
  readonly state?: ReactNode;
  readonly more?: readonly MenuItem[] | undefined;
  /** What stands in the line under it while a change is on its way to a thing that takes a moment to answer. */
  readonly sending?: string | undefined;
  /** What a press here did, in a line of its own under what else is said of it. */
  readonly did?: string | undefined;
}

/** What a change came to at a control: the owner's refusal, or what is wrong where a thing that was told did not do it. */
export const outcomeOfDone = (done: Outcome<CatalogueDone>): Outcome<unknown> => {
  if (!done.ok) return done;
  // The owner says it in the language of whoever asked; a home that is read by a request of this page's own has none.
  const deaf = done.value.wrong ?? (done.value.things === undefined ? undefined : deafIn(done.value.things, translateCore));
  return deaf === undefined ? done : { ok: false, message: deaf };
};

/**
 * The owner says what a control of the home is called and how it is, in the language of whoever looks, and the page shows
 * those words. A page that made a view for itself, of a setting that it read by a request of its own, has none of them:
 * then the same rules say them here.
 */
export const titleOf = ({ view, label }: Pick<ControlProps, "view" | "label">, locale: Locale): string =>
  label ?? view.label ?? controlTitle(translateCore, locale, view);

/** How its value is said; undefined where nobody has said one. */
export const saidOf = ({ view, now }: Pick<ControlProps, "view" | "now">, locale: Locale): string | undefined =>
  now?.value === undefined ? undefined : (now.said ?? valueWords(translateCore, locale, view, now.value));

/** Why it is not set here, in words; undefined of one that is. */
export const whyNotWords = ({ cannot }: Pick<ControlView, "cannot">): string | undefined =>
  cannot === undefined ? undefined : (cannot.says ?? translateCore(`control.cannot.${cannot.why}`));

/** The one line under a control for how it is now; undefined where its value says all of it. */
export const noteOf = ({ view, now }: Pick<ControlProps, "view" | "now">, locale: Locale): string | undefined =>
  now === undefined ? undefined : (now.note ?? controlNote(translateCore, locale, view, now));

/**
 * The line under a control for what became of a press: that it is on its way, while it is, and then what it did. Why it was
 * not done is the row's own, in red.
 */
export const pressLine = ({ sending, did }: Pick<ControlProps, "sending" | "did">, { saving }: { readonly saving: boolean }) =>
  saving && sending !== undefined ? sending : did;

/** What stands under a control's name: the page's words, or else the control's own, and what a press here did on a line of its own. */
export const helpOf = (help: string | undefined, own?: string, did?: string): { readonly help?: ReactNode } => {
  const [said, after] = [help ?? own, did].filter((line): line is string => line !== undefined && line !== "");
  if (said === undefined) return {};
  if (after === undefined) return { help: said };
  return { help: [said, after].map((line) => createElement("span", { key: line, className: "setting-line" }, line)) };
};
