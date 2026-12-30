import {
  figureTyped,
  figureWords,
  isSetFromAfar,
  lengthsToChoose,
  unitWords,
  type SettingValue,
  type ShownDeviceSetting,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { useState } from "react";

import { ASKED, useSetting } from "../../hooks/use-setting.js";
import { currentLocale, useT } from "../../lib/i18n.js";
import { ChoiceRow, SliderRow, SwitchRow, TextRow, ValueRow } from "../../ui/SettingRow.js";
import type { ChangeSetting } from "./use-device-settings.js";

type Translate = ReturnType<typeof useT>;
const ANOTHER = "\u0000another";

/** What a setting is called: by its maker, but for the one that Tavi knows of itself. */
export const nameOf = (t: Translate, { id, title, board }: ShownDeviceSetting): string => {
  const name = title ?? (id === "volume" ? t("settings.device.volume") : id);
  return board === null ? name : t("settings.device.ofBoard", { name, board });
};

const valueWords = (t: Translate, { unit }: Pick<ShownDeviceSetting, "unit">, value: SettingValue): string =>
  typeof value === "boolean"
    ? t(value ? "settings.device.on" : "settings.device.off")
    : typeof value === "number"
      ? figureWords(currentLocale(), value, unit)
      : value;

/** What it is to be, as far as anybody knows: what was wanted last, or else what the device says or its maker chose. */
const valueOf = ({ wanted, said, default: made }: ShownDeviceSetting): SettingValue | undefined => wanted ?? said?.value ?? made;

/** It may be changed from here now. */
export const isSettable = ({ level, held }: ShownDeviceSetting): boolean => isSetFromAfar(level) && !held;

/** What its control does not say: how it is at the device, where that is something else, and why it cannot be changed. */
function settingWords(t: Translate, setting: ShownDeviceSetting): string | undefined {
  const { said, wanted, waits, held, level } = setting;
  const differs = wanted !== undefined && wanted !== said?.value;
  const words = [
    ...(said === undefined
      ? [t("settings.device.unsaid")]
      : differs
        ? [t("settings.device.inForce", { value: valueWords(t, setting, said.value) })]
        : []),
    ...(said === undefined || said.status === "applied" ? [] : [t(`settings.device.status.${said.status}`)]),
    ...(differs ? [t(waits ? "settings.device.waits" : "settings.device.wanted", { value: valueWords(t, setting, wanted) })] : []),
    ...(held
      ? [t("settings.device.held")]
      : isSettable(setting)
        ? []
        : [t(`settings.device.only.${level === "private" ? "private" : "safety"}`)]),
  ];
  return words.length === 0 ? undefined : words.join(" ");
}

/** What of a device is set every day: how loud it is, and how bright. */
export const isEveryday = ({ id }: Pick<ShownDeviceSetting, "id">): boolean => id === "volume" || id === "brightness";

/** Whether it is an amount between nothing and all, which a slider sets. */
const isAmount = (setting: ShownDeviceSetting): boolean =>
  (setting.type === "integer" || setting.type === "number") &&
  (setting.unit === "%" || isEveryday(setting)) &&
  setting.min !== undefined &&
  setting.max !== undefined;

/** One setting's row, with the control that its kind has. */
export function DeviceSettingRow({
  setting,
  label,
  change,
}: {
  readonly setting: ShownDeviceSetting;
  readonly label: string;
  readonly change: ChangeSetting;
}) {
  const t = useT();
  const { type } = setting;
  const now = valueOf(setting);
  const words = settingWords(t, setting);
  const help = words === undefined ? {} : { help: words };
  const row = { setting, label, change, ...help };
  if (!isSettable(setting)) return <ValueRow label={label} {...help} value={now === undefined ? "" : valueWords(t, setting, now)} />;
  if (type === "boolean") return <OnOffRow {...row} />;
  if (type === "string") return <WordRow {...row} />;
  // One that nobody has said yet is typed: a slider would stand at an amount as if that were it.
  if (isAmount(setting) && now !== undefined) return <AmountRow {...row} />;
  return <FigureRow {...row} />;
}

interface Its {
  readonly setting: ShownDeviceSetting;
  readonly label: string;
  readonly help?: string;
  readonly change: ChangeSetting;
}

function OnOffRow({ setting, change, ...words }: Its) {
  return <SwitchRow {...words} setting={useSetting(valueOf(setting) === true, async (value) => await change(setting, { value }))} />;
}

function WordRow({ setting, change, ...words }: Its) {
  const now = valueOf(setting);
  const { values = [] } = setting;
  return (
    <ChoiceRow {...words} setting={useSetting(now === undefined ? "" : String(now), async (value) => await change(setting, { value }))}>
      {values.map((value) => (
        <option key={value} value={value}>
          {value}
        </option>
      ))}
    </ChoiceRow>
  );
}

function AmountRow({ setting, change, ...words }: Its) {
  const t = useT();
  const { min = 0, max = 100, step } = setting;
  const now = valueOf(setting);
  return (
    <SliderRow
      {...words}
      setting={useSetting(typeof now === "number" ? now : min, async (value) => await change(setting, { value }))}
      min={min}
      max={max}
      {...definedOnly({ step })}
      say={(value) => valueWords(t, setting, value)}
    />
  );
}

/** A figure: typed, or a length of time that is chosen among the usual ones. */
function FigureRow({ setting, change, help, label }: Its) {
  const t = useT();
  const { min, max, unit } = setting;
  const now = valueOf(setting);
  const figure = typeof now === "number" ? now : undefined;
  const lengths = lengthsToChoose(setting, figure);
  /** A length of time that is none of those to choose from is typed. */
  const [another, setAnother] = useState(false);
  const chosen = useSetting(figure === undefined ? "" : String(figure), async (value) => {
    setAnother(value === ANOTHER);
    return value === ANOTHER ? ASKED : await change(setting, { value: Number(value) });
  });
  const typed = useSetting(figure === undefined ? "" : String(figure), async (value) => {
    const saved = await change(setting, { value: figureTyped(value) ?? 0 });
    if (saved.ok) setAnother(false);
    return saved;
  });
  const range = t(unitWords(unit) === undefined ? "settings.device.range" : "settings.device.rangeIn", {
    min: min ?? 0,
    max: max ?? 0,
    ...definedOnly({ unit: unitWords(unit) }),
  });
  const field = (
    <TextRow
      label={lengths === undefined ? label : t("settings.device.anotherValue")}
      help={lengths === undefined && help !== undefined ? `${help} ${range}` : range}
      setting={typed}
      // A phone's number keys have no minus.
      {...(min !== undefined && min >= 0 ? { inputMode: "decimal" } : {})}
      valid={(value) => figureTyped(value) !== undefined}
    />
  );
  if (lengths === undefined) return field;
  return (
    <>
      <ChoiceRow label={label} {...definedOnly({ help })} setting={another ? { ...chosen, value: ANOTHER } : chosen}>
        {lengths.map((value) => (
          <option key={value} value={String(value)}>
            {valueWords(t, setting, value)}
          </option>
        ))}
        <option value={ANOTHER}>{t("settings.device.another")}</option>
      </ChoiceRow>
      {another ? field : null}
    </>
  );
}
