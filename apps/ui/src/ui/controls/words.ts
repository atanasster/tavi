import {
  aboutHowLong,
  controlTitle,
  deafIn,
  valueWords,
  type CapabilityValue,
  type CatalogueDone,
  type ControlNow,
  type ControlView,
} from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import type { ReactNode } from "react";

import { translateCore, type useT } from "../../lib/i18n.js";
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

/** What a change came to at a control: the owner's refusal, or what is wrong where a thing that was told did not do it. */
export const outcomeOfDone = (done: Outcome<CatalogueDone>): Outcome<unknown> => {
  if (!done.ok) return done;
  const deaf = done.value.things === undefined ? undefined : deafIn(done.value.things, translateCore);
  return deaf === undefined ? done : { ok: false, message: deaf };
};

export const titleOf = ({ view, label }: Pick<ControlProps, "view" | "label">, locale: Locale): string =>
  label ?? controlTitle(translateCore, locale, view);

/** How its value is said; undefined where nobody has said one. */
export const saidOf = ({ view, now }: Pick<ControlProps, "view" | "now">, locale: Locale): string | undefined =>
  now?.value === undefined ? undefined : valueWords(translateCore, locale, view, now.value);

/** Why it is not set here, in words; undefined of one that is. */
export const whyNotWords = ({ cannot }: Pick<ControlView, "cannot">): string | undefined =>
  cannot === undefined ? undefined : translateCore(`control.cannot.${cannot.why}`);

/** How long ago `ms` was, about: "3 minutes". */
export const agoWords = (locale: Locale, ms: number): string => aboutHowLong(locale, Math.round(ms / 1_000), "s") ?? "";

/**
 * Of a setting that a device holds: what is in force there, where nobody has said it or it is something else than what was
 * chosen, and what was chosen. Each page says the rest: what the device made of it, and why it is not set from there.
 */
export function chosenWords(
  t: ReturnType<typeof useT>,
  locale: Locale,
  view: ControlView,
  {
    value,
    wanted,
    waits,
  }: { readonly value?: CapabilityValue | undefined; readonly wanted?: CapabilityValue | undefined; readonly waits?: boolean | undefined },
): { readonly inForce?: string; readonly chosen?: string } {
  const differs = wanted !== undefined && wanted !== value;
  const inWords = (one: CapabilityValue): string => valueWords(translateCore, locale, view, one);
  return {
    ...(value === undefined
      ? { inForce: t("settings.device.unsaid") }
      : differs
        ? { inForce: t("settings.device.inForce", { value: inWords(value) }) }
        : {}),
    ...(differs ? { chosen: t(waits === true ? "settings.device.waits" : "settings.device.wanted", { value: inWords(wanted) }) } : {}),
  };
}

/** What stands under a control's name: the page's words, or else the control's own. */
export const helpOf = (help: string | undefined, own?: string): { readonly help?: string } => {
  const said = help ?? own;
  return said === undefined || said === "" ? {} : { help: said };
};
