import { figureTyped, isRefused, lengthsToChoose, sliderStep, unitWords, valueWords, type ControlView } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { useState } from "react";

import { ASKED, useSetting } from "../../hooks/use-setting.js";
import { translateCore, useLocale } from "../../lib/i18n.js";
import { ChoiceRow, SliderRow, SwitchRow, TextRow } from "../SettingRow.js";
import { helpOf, titleOf, whyNotWords, type ControlProps } from "./words.js";

/** The controls that set: a switch, one of several, an amount between two ends, and a figure that is chosen or typed. */

const ANOTHER = "\u0000another";

/** A yes or no. Where whoever looks may set it one way alone, it stands still while the next press would be the other. */
export function ToggleControl(props: ControlProps) {
  const locale = useLocale();
  const { view, now, set, help, isOut = false, name, more, sending, did } = props;
  const setting = useSetting(now?.value === true, set);
  const state = setting.saving && sending !== undefined ? sending : props.state;
  const refused = isRefused(view, !setting.value);
  return (
    <SwitchRow
      label={titleOf(props, locale)}
      {...helpOf(help, refused ? whyNotWords(view) : undefined, did)}
      {...definedOnly({ name, state, more })}
      setting={setting}
      isOut={isOut || refused}
    />
  );
}

/** One of several named values. */
export function ChoiceControl(props: ControlProps) {
  const locale = useLocale();
  const { view, now, set, help, isOut = false, did } = props;
  const setting = useSetting(typeof now?.value === "string" ? now.value : "", set);
  return (
    <ChoiceRow label={titleOf(props, locale)} {...helpOf(help, undefined, did)} setting={setting} disabled={isOut}>
      {(view.values ?? []).map((value) => (
        <option key={value} value={value}>
          {value}
        </option>
      ))}
    </ChoiceRow>
  );
}

/**
 * An amount between two ends: a slider. One that nobody has said yet is typed, since a slider would stand at an amount as if
 * that were it.
 */
export function LevelControl(props: ControlProps) {
  const { view, now } = props;
  const { min, max } = view;
  return typeof now?.value === "number" && min !== undefined && max !== undefined ? (
    <Slider {...props} value={now.value} min={min} max={max} />
  ) : (
    <FigureControl {...props} />
  );
}

function Slider({ value, min, max, ...props }: ControlProps & { readonly value: number; readonly min: number; readonly max: number }) {
  const locale = useLocale();
  const { view, set, help, isOut = false, did } = props;
  return (
    <SliderRow
      label={titleOf(props, locale)}
      {...helpOf(help, undefined, did)}
      setting={useSetting(value, set)}
      min={min}
      max={max}
      step={sliderStep(view)}
      say={(amount) => valueWords(translateCore, locale, view, amount)}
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
  const { view, now, set, help, isOut = false, did } = props;
  const label = titleOf(props, locale);
  const figure = typeof now?.value === "number" ? now.value : undefined;
  const lengths = lengthsToChoose(view, figure);
  /** A length of time that is none of those to choose from is typed. */
  const [another, setAnother] = useState(false);
  const chosen = useSetting(figure === undefined ? "" : String(figure), async (value) => {
    setAnother(value === ANOTHER);
    return value === ANOTHER ? ASKED : await set(Number(value));
  });
  const typed = useSetting(figure === undefined ? "" : String(figure), async (value) => {
    const saved = await set(figureTyped(value) ?? 0);
    if (saved.ok) setAnother(false);
    return saved;
  });
  const range = rangeWords(view);
  const field = (
    <TextRow
      label={lengths === undefined ? label : translateCore("control.anotherValue")}
      {...helpOf(
        lengths === undefined && help !== undefined ? [help, range].filter(Boolean).join(" ") : range,
        undefined,
        lengths === undefined ? did : undefined,
      )}
      setting={typed}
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
        {...helpOf(help, undefined, did)}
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
