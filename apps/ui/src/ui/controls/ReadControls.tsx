import type { ReactNode } from "react";
import type { Locale } from "@tavi/contracts/i18n";
import { translateCore, useLocale } from "../../lib/i18n.js";
import { ValueRow } from "../SettingRow.js";
import { helpOf, noteOf, saidOf, titleOf, whyNotWords, type ControlProps } from "./words.js";

/** The controls that only show: a figure, a state, something a device does, and whatever whoever looks is not told or may not set. */

type Shown = Pick<ControlProps, "view" | "now" | "label" | "help">;

/** How it is, in words: dimmed once that is too old to go by, whether it is a figure or a door that was open. */
function heard(props: Shown, locale: Locale): ReactNode {
  const said = saidOf(props, locale);
  if (said === undefined) return translateCore("control.unknown");
  return props.now?.stale === true ? <span className="muted">{said}</span> : said;
}

/** A figure with its unit, and how old it is once it is too old to go by. */
export function ReadingControl(props: Shown) {
  const locale = useLocale();
  return <ValueRow label={titleOf(props, locale)} value={heard(props, locale)} {...helpOf(props.help, noteOf(props, locale))} />;
}

/** A word for how it is, and for how long it has been so. */
export function StateControl(props: Shown) {
  const locale = useLocale();
  return <ValueRow label={titleOf(props, locale)} value={heard(props, locale)} {...helpOf(props.help, noteOf(props, locale))} />;
}

/** Something a device does: it is named, and asked for in a chat. */
export function CommandControl(props: Shown) {
  const locale = useLocale();
  return <ValueRow label={titleOf(props, locale)} {...helpOf(props.help, translateCore("control.cannot.chat"))} />;
}

/** One that whoever looks may not set: how it is, and why it is not theirs to change. */
export function HeldControl(props: Shown) {
  const locale = useLocale();
  return <ValueRow label={titleOf(props, locale)} value={saidOf(props, locale) ?? ""} {...helpOf(props.help, whyNotWords(props.view))} />;
}

/** One that whoever looks is not told of: why not. */
export function UntoldControl(props: Shown) {
  const locale = useLocale();
  return <ValueRow label={titleOf(props, locale)} {...helpOf(props.help, noteOf(props, locale))} />;
}
