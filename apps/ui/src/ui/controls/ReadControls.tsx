import { translateCore, useLocale } from "../../lib/i18n.js";
import { ValueRow } from "../SettingRow.js";
import { agoWords, helpOf, saidOf, titleOf, whyNotWords, type ControlProps } from "./words.js";

/** The controls that only show: a figure, a state, something a device does, and whatever whoever looks is not told or may not set. */

type Shown = Pick<ControlProps, "view" | "now" | "label" | "help">;

/** A figure with its unit, and how old it is once it is too old to go by. */
export function ReadingControl(props: Shown) {
  const locale = useLocale();
  const { now, help } = props;
  const said = saidOf(props, locale);
  const isOld = now?.stale === true;
  const old = isOld && now.ageMs !== undefined ? translateCore("control.old", { age: agoWords(locale, now.ageMs) }) : undefined;
  return (
    <ValueRow
      label={titleOf(props, locale)}
      value={said === undefined ? translateCore("control.unknown") : isOld ? <span className="muted">{said}</span> : said}
      {...helpOf(help, old)}
    />
  );
}

/** A word for how it is, and for how long it has been so. */
export function StateControl(props: Shown) {
  const locale = useLocale();
  const { now, help } = props;
  const since = now?.sinceMs === undefined ? undefined : translateCore("control.since", { age: agoWords(locale, now.sinceMs) });
  return (
    <ValueRow label={titleOf(props, locale)} value={saidOf(props, locale) ?? translateCore("control.unknown")} {...helpOf(help, since)} />
  );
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
  const untold = props.now?.untold;
  return (
    <ValueRow
      label={titleOf(props, locale)}
      {...helpOf(props.help, untold === undefined ? undefined : translateCore(`control.untold.${untold}`))}
    />
  );
}
