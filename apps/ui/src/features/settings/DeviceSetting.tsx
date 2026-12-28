import {
  figureTyped,
  figureWords,
  isSetFromAfar,
  lengthsToChoose,
  SETTING_LEVELS,
  stricterLevel,
  type HardwarePayload,
  type SettingLevel,
  type SettingValue,
  type ShownDeviceSetting,
  unitWords,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { useState } from "react";

import { currentLocale, useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { Select } from "../../ui/Select.js";

type Translate = ReturnType<typeof useT>;
const ANOTHER = "\u0000another";
/** What is asked of one setting. */
export type Change = Omit<Extract<HardwarePayload, { readonly action: "set" }>, "action" | "id" | "board" | "setting">;

/** What a setting is called: by its maker, but for the one that Tavi knows of itself. */
export const nameOf = (t: Translate, { id, title, board }: ShownDeviceSetting): string => {
  const name = title ?? (id === "volume" ? t("settings.device.volume") : id);
  return board === null ? name : t("settings.device.ofBoard", { name, board });
};
function valueWords(t: Translate, { unit }: Pick<ShownDeviceSetting, "unit">, value: SettingValue): string {
  if (typeof value === "boolean") return t(value ? "settings.device.on" : "settings.device.off");
  return typeof value === "number" ? figureWords(currentLocale(), value, unit) : value;
}

/** One setting: what is in force of it, what is wanted, and who may change it. */
export function DeviceSetting({
  setting,
  busy,
  change,
}: {
  readonly setting: ShownDeviceSetting;
  readonly busy: boolean;
  readonly change: (asked: Change) => Promise<void>;
}) {
  const t = useT();
  const { type, said, wanted, waits, pinned, level, leastLevel, held, min, max, unit, values = [] } = setting;
  const now = wanted ?? said?.value ?? setting.default;
  // What is typed is let go of as another value is wanted.
  const [edit, setEdit] = useState<{ readonly over: SettingValue | undefined; readonly text: string }>();
  const typed = edit !== undefined && edit.over === now ? edit.text : typeof now === "number" ? String(now) : "";
  const isSettable = isSetFromAfar(level) && !held;
  const name = nameOf(t, setting);
  const figure = figureTyped(typed);
  const lengths = lengthsToChoose(setting, typeof now === "number" ? now : undefined);
  /** A length of time that is none of those to choose from is typed. */
  const [another, setAnother] = useState(false);
  const inForce = [
    said === undefined ? t("settings.device.unsaid") : t("settings.device.inForce", { value: valueWords(t, setting, said.value) }),
    ...(said === undefined || said.status === "applied" ? [] : [t(`settings.device.status.${said.status}`)]),
    ...(wanted === undefined || wanted === said?.value
      ? []
      : [t(waits ? "settings.device.waits" : "settings.device.wanted", { value: valueWords(t, setting, wanted) })]),
    ...(held ? [t("settings.device.held")] : isSettable ? [] : [t(`settings.device.only.${level === "private" ? "private" : "safety"}`)]),
  ];
  const isNumber = type === "integer" || type === "number";
  return (
    // Never disabled while it saves: whoever is at it with the keyboard would be put back at the start of the page.
    <fieldset className="choices" aria-busy={busy}>
      <legend>{name}</legend>
      <p className="meta-sm">{inForce.join(" ")}</p>
      {!isSettable || lengths === undefined ? null : (
        <Field label={t("settings.device.value")}>
          {(control) => (
            <Select
              {...control}
              value={another ? ANOTHER : now === undefined ? "" : String(now)}
              onChange={({ target: { value } }) => {
                setAnother(value === ANOTHER);
                if (value !== ANOTHER) void change({ value: Number(value) });
              }}
            >
              {lengths.map((value) => (
                <option key={value} value={String(value)}>
                  {valueWords(t, setting, value)}
                </option>
              ))}
              <option value={ANOTHER}>{t("settings.device.another")}</option>
            </Select>
          )}
        </Field>
      )}
      {!isSettable || (lengths !== undefined && !another) ? null : isNumber ? (
        <form
          className="form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (figure !== undefined) void change({ value: figure });
          }}
        >
          <Field
            label={t(another ? "settings.device.anotherValue" : "settings.device.value")}
            hint={t(unitWords(unit) === undefined ? "settings.device.range" : "settings.device.rangeIn", {
              min: min ?? 0,
              max: max ?? 0,
              ...definedOnly({ unit: unitWords(unit) }),
            })}
          >
            <input
              inputMode={min !== undefined && min >= 0 ? "decimal" : undefined}
              value={typed}
              onChange={({ target }) => setEdit({ over: now, text: target.value })}
            />
          </Field>
          <div className="actions">
            <Button type="submit" aria-label={t("settings.device.setLabel", { setting: name })} disabled={figure === undefined}>
              {t("settings.device.set")}
            </Button>
          </div>
        </form>
      ) : (
        <Field label={t("settings.device.value")}>
          {(control) => (
            <Select
              {...control}
              value={now === undefined ? "" : String(now)}
              onChange={({ target }) => void change({ value: type === "boolean" ? target.value === "true" : target.value })}
            >
              {(type === "boolean" ? [true, false] : values).map((value) => (
                <option key={String(value)} value={String(value)}>
                  {valueWords(t, setting, value)}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      {isSettable ? (
        <label>
          <input type="checkbox" checked={pinned} onChange={({ target }) => void change({ pinned: target.checked })} />
          {t("settings.device.pin")}
        </label>
      ) : null}
      <Field label={t("settings.device.level")}>
        {(control) => (
          <Select {...control} value={level} onChange={({ target }) => void change({ level: target.value as SettingLevel })}>
            {SETTING_LEVELS.filter((one) => stricterLevel(one, leastLevel) === one).map((one) => (
              <option key={one} value={one}>
                {t(`settings.device.level.${one}`)}
              </option>
            ))}
          </Select>
        )}
      </Field>
    </fieldset>
  );
}
