import type { FirstCallAnswer } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import type { CoreT } from "@tavi/contracts/locales/core";
import { z } from "zod";

/**
 * The one short line that a plain sentence about the home's things is answered with, from what `home.set` or `home.things`
 * returned. Undefined where there is more to say than that, which is the model's to say.
 */

/** So many are named; of more, how many they are. */
const NAMED_MAX = 3;
const ON_NAMED_MAX = 8;

const NamesSchema = z.array(z.string()).optional();
/** `toldEnds`: strict, so that an end nobody has words for here is left to the model. */
const DoneSchema = z.strictObject({
  done: NamesSchema,
  setTo: z.string().optional(),
  didNotAnswer: NamesSchema,
  leftOnAsTheyMustStayOn: NamesSchema,
});
const several = <Value extends z.ZodType>(value: Value) => z.union([value, z.array(value)]).optional();
/** `toldThings`. */
const ToldSchema = z.object({
  rooms: z.array(
    z.object({
      things: z.array(
        z.object({
          name: z.string(),
          kind: z.string(),
          on: several(z.boolean()),
          watts: several(z.number()),
          note: z.string().optional(),
        }),
      ),
    }),
  ),
  more: z.string().optional(),
});

type DoneKey = "home.said.done" | "home.said.did.on" | "home.said.did.off" | "home.said.did.to";

function doneWords(t: CoreT, output: unknown): string | undefined {
  const read = DoneSchema.safeParse(output);
  if (!read.success) return undefined;
  const { done = [], setTo, didNotAnswer = [], leftOnAsTheyMustStayOn = [] } = read.data;
  const some = (names: readonly string[], few: DoneKey | "home.said.noAnswer", to = ""): string[] => {
    if (names.length === 0) return [];
    return [names.length > NAMED_MAX ? t(`${few}Many`, { count: String(names.length), to }) : t(few, { names: names.join(", "), to })];
  };
  const lines = [
    // What was done to them: under an approval it is all that the answer says.
    ...some(
      done,
      setTo === undefined ? "home.said.done" : setTo === "on" || setTo === "off" ? `home.said.did.${setTo}` : "home.said.did.to",
      setTo,
    ),
    ...some(didNotAnswer, "home.said.noAnswer"),
    ...(leftOnAsTheyMustStayOn.length === 0 ? [] : [t("home.said.stays", { names: leftOnAsTheyMustStayOn.join(", ") })]),
  ];
  return lines.length === 0 ? undefined : lines.join(" ");
}

function toldWords(t: CoreT, locale: Locale, as: "on" | "power", output: unknown): string | undefined {
  const read = ToldSchema.safeParse(output);
  if (!read.success || read.data.more !== undefined) return undefined;
  const all = read.data.rooms.flatMap(({ things }) => things);
  // How one was that does not answer now is not how it is.
  const [here, away] = [all.filter(({ note }) => note === undefined), all.filter(({ note }) => note !== undefined)];
  const noAnswer =
    away.length === 0
      ? []
      : away.length > NAMED_MAX
        ? [t("home.said.noAnswerMany", { count: String(away.length) })]
        : [t("home.said.noAnswer", { names: away.map(({ name }) => name).join(", ") })];
  const lines: string[] = [];
  if (as === "on") {
    const known = here.filter(({ on }) => on !== undefined);
    const names = known.filter(({ on }) => [on].flat().includes(true)).map(({ name }) => name);
    const [only, ...others] = known;
    if (known.length < here.filter(({ kind }) => kind !== "meter").length || (only === undefined && away.length === 0)) return undefined;
    if (only !== undefined && others.length === 0 && away.length === 0)
      lines.push(t(names.length === 0 ? "home.said.isOff" : "home.said.isOn", { names: only.name }));
    else if (names.length > ON_NAMED_MAX)
      lines.push(t("home.said.onMore", { names: names.slice(0, ON_NAMED_MAX).join(", "), count: String(names.length - ON_NAMED_MAX) }));
    else if (names.length > 0) lines.push(t("home.said.on", { names: names.join(", ") }));
    else if (only !== undefined) lines.push(t("home.said.noneOn"));
  } else {
    const drawing = here.filter(({ watts }) => watts !== undefined);
    const [only, ...others] = drawing;
    // A meter may count what the plugs behind it count too.
    if (only === undefined || (others.length > 0 && drawing.some(({ kind }) => kind === "meter"))) return undefined;
    const watts = drawing.flatMap(({ watts: its = [] }) => its).reduce((sum, one) => sum + one, 0);
    const said = new Intl.NumberFormat(locale, { maximumFractionDigits: watts < 10 ? 1 : 0 }).format(watts);
    lines.push(all.length === 1 ? t("home.said.powerOf", { names: only.name, watts: said }) : t("home.said.power", { watts: said }));
    // Those that were never heard of draw nobody knows how much.
    if (away.length > 0) lines.push(...noAnswer);
    return lines.join(" ");
  }
  return [...lines, ...noAnswer].join(" ");
}

export const settledWords = (t: CoreT, locale: Locale, as: FirstCallAnswer, output: unknown): string | undefined =>
  as === "done" ? doneWords(t, output) : toldWords(t, locale, as, output);
