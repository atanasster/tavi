import { MANIFEST_TEXT, type DeviceDescription, type HardwareManifest } from "@tavi/contracts";
import { untrustedLine } from "@tavi/runtime";

/** A manifest's own words on one line, cleaned. The schema held each to its length in characters; a line is cut in UTF-16 units, at most two a character. */
export const manifestWords = (text: string): string => untrustedLine(text, 2 * MANIFEST_TEXT.about);

/** What the thing is and who makes it, as its maker says: `Comfort coach (comfort-coach), by Example, firmware 1.2.0`. */
export const madeAs = ({ model, title, maker, firmware }: DeviceDescription["device"]): string =>
  [
    title === undefined ? model : `${manifestWords(title)} (${model})`,
    ...(maker === undefined ? [] : [`by ${manifestWords(maker)}`]),
    ...(firmware === undefined ? [] : [`firmware ${firmware}`]),
  ].join(", ");

/** Where each of a maker's words is, beside the thing in the manifest that they are of. */
const WORDS_AT = {
  title: ["title"],
  about: ["is/Faults.About"],
  does: ["says"],
  measures: ["is/Measure.Quantity", "is/Measure.Unit"],
} as const;
/** Whether what its maker wrote of the thing at `at` reads like an order, or hides something, by the `flags` of the manifest. */
export const isMarked = (flags: ReadonlySet<string>, at: string, words: keyof typeof WORDS_AT): boolean =>
  WORDS_AT[words].some((place) => flags.has(`${at}/${place}`));

/** Its buttons, by their ids. */
export const buttonsOf = ({ capabilities: { inputs = [] } }: Pick<DeviceDescription, "capabilities">): readonly string[] =>
  inputs.map(({ id }) => id);
/** Those that may say yes to a card. */
export const confirmButtons = ({ capabilities: { inputs = [] } }: Pick<DeviceDescription, "capabilities">): readonly string[] =>
  inputs.flatMap(({ id, approves }) => (approves === true ? [id] : []));

/** What it can do, by name: `hears`, `shows`. */
export const capabilityNames = ({ capabilities }: Pick<DeviceDescription, "capabilities">): readonly string[] => Object.keys(capabilities);

/** What it offers, by name: `speaks, shows; 1 reading (air.temp); 1 tool (pose); b1 may say yes to a card, on a cable of Tavi's computer`. */
export function offersText({
  capabilities,
  readings,
  events,
  tools,
  settings,
  faults,
  buttons,
  confirms,
}: Omit<NonNullable<HardwareManifest["declares"]>, "device">): string {
  const listed = (names: readonly string[], one: string): string[] =>
    names.length === 0 ? [] : [`${String(names.length)} ${one}${names.length === 1 ? "" : "s"} (${names.join(", ")})`];
  const kinds = capabilities.length === 0 ? [] : [capabilities.join(", ")];
  const yes = confirms.length === 0 ? [] : [`${confirms.join(", ")} may say yes to a card, on a cable of Tavi's computer`];
  return (
    [
      ...kinds,
      ...listed(readings, "reading"),
      ...listed(events, "event"),
      ...listed(tools, "tool"),
      ...listed(settings, "setting"),
      ...listed(faults, "fault list"),
      ...listed(buttons, "button"),
      ...yes,
    ].join("; ") || "nothing"
  );
}
