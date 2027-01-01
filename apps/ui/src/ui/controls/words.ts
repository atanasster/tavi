import { aboutHowLong, controlTitle, valueWords, type CapabilityValue, type ControlNow, type ControlView } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import type { ReactNode } from "react";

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
  /** Of a switch: what stands before it while a change is on its way to a thing that takes a moment to answer. */
  readonly sending?: string | undefined;
}

export const titleOf = ({ view, label }: Pick<ControlProps, "view" | "label">, locale: Locale): string =>
  label ?? controlTitle(translateCore, locale, view);

/** How its value is said; undefined where nobody has said one. */
export const saidOf = ({ view, now }: Pick<ControlProps, "view" | "now">, locale: Locale): string | undefined =>
  now?.value === undefined ? undefined : valueWords(translateCore, locale, view, now.value);

/**
 * Whether whoever looks may not set it to `next`. A yes or no may be refused one way alone: then the view names the way that
 * is refused.
 */
export function isRefused({ cannot }: Pick<ControlView, "cannot">, next: boolean): boolean {
  if (cannot === undefined) return false;
  return cannot.only === undefined || cannot.only === (next ? "on" : "off");
}

/** Why it is not set here, in words; undefined of one that is. */
export const whyNotWords = ({ cannot }: Pick<ControlView, "cannot">): string | undefined =>
  cannot === undefined ? undefined : translateCore(`control.cannot.${cannot.why}`);

/** How long ago `ms` was, about: "3 minutes". */
export const agoWords = (locale: Locale, ms: number): string => aboutHowLong(locale, Math.round(ms / 1_000), "s") ?? "";

/** What stands under a control's name: the page's words, or else the control's own. */
export const helpOf = (help: string | undefined, own?: string): { readonly help?: string } => {
  const said = help ?? own;
  return said === undefined || said === "" ? {} : { help: said };
};
