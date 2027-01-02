import {
  figureTyped,
  figureWords,
  isRefused,
  isWhiteTone,
  lengthsToChoose,
  sliderStep,
  unitWords,
  valueWords,
  whiteTone,
  type ControlView,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { useState } from "react";

import { ASKED, useSetting } from "../../hooks/use-setting.js";
import { translateCore, useLocale } from "../../lib/i18n.js";
import { ChoiceRow, SliderRow, SwitchRow, TextRow } from "../SettingRow.js";
import { helpOf, noteOf, pressLine, titleOf, whyNotWords, type ControlProps } from "./words.js";

/** The controls that set: a switch, one of several, an amount between two ends, and a figure that is chosen or typed. */

/** The steps of a white light's track, from its warmest to its coolest. */
const TONE_STEPS = [1, 2, 3, 4, 5].map((step) => `hsl(var(--tone-${String(step)}))`);

const ANOTHER = "\u0000another";

/**
 * A press is answered with how the thing is now, which is what it could do and not always what it was told (a white of
 * 5,597 K becomes the lamp's 5,590 K): that stands once the press has answered, and not what was pressed.
 */
const TOLD = { toldBySave: true } as const;

/** A yes or no. Where whoever looks may set it one way alone, it stands still while the next press would be the other. */
export function ToggleControl(props: ControlProps) {
  const locale = useLocale();
  const { view, now, set, help, isOut = false, name } = props;
  const setting = useSetting(now?.value === true, set, TOLD);
  const refused = isRefused(view, !setting.value);
  return (
    <SwitchRow
      label={titleOf(props, locale)}
      {...helpOf(help, refused ? whyNotWords(view) : undefined, pressLine(props, setting))}
      {...definedOnly({ name })}
      // Nobody has said how it is: a switch that stands at off does not say so by itself. Once it is pressed, it says what
      // was chosen.
      {...(typeof now?.value === "boolean" || setting.value
        ? {}
        : { state: <span className="muted">{translateCore("control.unknown")}</span> })}
      setting={setting}
      isOut={isOut || refused}
    />
  );
}

/** One of several named values. */
export function ChoiceControl(props: ControlProps) {
  const locale = useLocale();
  const { view, now, set, help, isOut = false } = props;
  const setting = useSetting(typeof now?.value === "string" ? now.value : "", set, TOLD);
  return (
    <ChoiceRow label={titleOf(props, locale)} {...helpOf(help, undefined, pressLine(props, setting))} setting={setting} disabled={isOut}>
      {(view.values ?? []).map((value) => (
        <option key={value} value={value}>
          {value}
        </option>
      ))}
    </ChoiceRow>
  );
}

/**
 * An amount between two ends: a slider, also while nobody has said the amount, when it has no thumb. One whose ends nobody
 * knows is typed.
 */
export function LevelControl(props: ControlProps) {
  const { view, now } = props;
  const { min, max } = view;
  return min !== undefined && max !== undefined ? (
    <Slider {...props} value={typeof now?.value === "number" ? now.value : undefined} min={min} max={max} />
  ) : (
    <FigureControl {...props} />
  );
}

function Slider({
  value,
  min,
  max,
  ...props
}: ControlProps & { readonly value: number | undefined; readonly min: number; readonly max: number }) {
  const locale = useLocale();
  const { view, now, set, help, isOut = false } = props;
  const setting = useSetting(value ?? min, set, TOLD);
  const isTone = isWhiteTone(view);
  const isIdle = now?.idle === true;
  return (
    <SliderRow
      label={titleOf(props, locale)}
      // One that is not in use says so: its amount is the last that it had.
      {...helpOf(help, isIdle ? noteOf(props, locale) : undefined, pressLine(props, setting))}
      setting={setting}
      min={min}
      max={max}
      step={sliderStep(view)}
      say={(amount) => valueWords(translateCore, locale, view, amount)}
      // A white's word over its figure: nobody knows which end of a scale of kelvin is the warm one, and both in a line
      // are wider than the column that every value stands in.
      {...(isTone
        ? {
            steps: TONE_STEPS,
            show: (amount: number) => (
              <>
                <span>{translateCore(`control.tone.${whiteTone(amount)}`)}</span>
                <span className="setting-amount-figure">{figureWords(locale, amount, view.unit)}</span>
              </>
            ),
          }
        : {})}
      unsaid={value === undefined ? translateCore("control.unknown") : undefined}
      idle={isIdle}
      disabled={isOut}
    />
  );
}

/** Between which ends a figure is typed, with its unit where it has one. */
const rangeWords = ({ min, max, unit }: Pick<ControlView, "min" | "max" | "unit">): string | undefined => {
  if (min === undefined || max === undefined) return undefined;
  const written = unitWords(unit);
  return translateCore(written === undefined ? "control.range" : "control.rangeIn", { min, max, ...definedOnly({ unit: written }) });
};

/** A figure: typed, or a length of time that is chosen among the usual ones, with another that is typed. */
export function FigureControl(props: ControlProps) {
  const locale = useLocale();
  const { view, now, set, help, isOut = false } = props;
  const label = titleOf(props, locale);
  const figure = typeof now?.value === "number" ? now.value : undefined;
  const lengths = lengthsToChoose(view, figure);
  /** A length of time that is none of those to choose from is typed. */
  const [another, setAnother] = useState(false);
  const chosen = useSetting(figure === undefined ? "" : String(figure), async (value) => {
    setAnother(value === ANOTHER);
    return value === ANOTHER ? ASKED : await set(Number(value));
  });
  const typed = useSetting(
    figure === undefined ? "" : String(figure),
    async (value) => {
      const saved = await set(figureTyped(value) ?? 0);
      if (saved.ok) setAnother(false);
      return saved;
    },
    TOLD,
  );
  const range = rangeWords(view);
  const field = (
    <TextRow
      label={lengths === undefined ? label : translateCore("control.anotherValue")}
      {...helpOf(
        lengths === undefined && help !== undefined ? [help, range].filter(Boolean).join(" ") : range,
        undefined,
        lengths === undefined ? pressLine(props, typed) : undefined,
      )}
      setting={typed}
      // Its ends say the unit with them: with none, the figure would stand bare.
      {...definedOnly({ unit: range === undefined ? unitWords(view.unit) : undefined })}
      // A phone's number keys have no minus.
      {...(view.min !== undefined && view.min >= 0 ? { inputMode: "decimal" } : {})}
      valid={(value) => figureTyped(value) !== undefined}
      disabled={isOut}
    />
  );
  if (lengths === undefined) return field;
  return (
    <>
      <ChoiceRow
        label={label}
        {...helpOf(help, undefined, pressLine(props, chosen))}
        setting={another ? { ...chosen, value: ANOTHER } : chosen}
        disabled={isOut}
      >
        {lengths.map((value) => (
          <option key={value} value={String(value)}>
            {valueWords(translateCore, locale, view, value)}
          </option>
        ))}
        <option value={ANOTHER}>{translateCore("control.another")}</option>
      </ChoiceRow>
      {another ? field : null}
    </>
  );
}
