import {
  isSetFromAfar,
  SETTING_LEVELS,
  stricterLevel,
  type HardwarePayload,
  type SettingLevel,
  type SettingValue,
  type ShownDeviceSetting,
} from "@tavi/contracts";
import { useState } from "react";

import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { Select } from "../../ui/Select.js";

type Translate = ReturnType<typeof useT>;
/** What is asked of one setting. */
export type Change = Omit<Extract<HardwarePayload, { readonly action: "set" }>, "action" | "id" | "board" | "setting">;

/** What a setting is called: by its maker, but for the one that Tavi knows of itself. */
export const nameOf = (t: Translate, { id, title, board }: ShownDeviceSetting): string => {
  const name = title ?? (id === "volume" ? t("settings.device.volume") : id);
  return board === null ? name : t("settings.device.ofBoard", { name, board });
};
function valueWords(t: Translate, { unit }: Pick<ShownDeviceSetting, "unit">, value: SettingValue): string {
  if (typeof value === "boolean") return t(value ? "settings.device.on" : "settings.device.off");
  return typeof value === "number" && unit !== undefined ? `${String(value)}\u00a0${unit}` : String(value);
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
  const { type, said, wanted, waits, pinned, level, leastLevel, held, min, max, step, unit, values = [] } = setting;
  const now = wanted ?? said?.value ?? setting.default;
  // What is typed is let go of as another value is wanted.
  const [edit, setEdit] = useState<{ readonly over: SettingValue | undefined; readonly text: string }>();
  const typed = edit !== undefined && edit.over === now ? edit.text : typeof now === "number" ? String(now) : "";
  const isSettable = isSetFromAfar(level) && !held;
  const name = nameOf(t, setting);
  const figure = Number(typed.trim().replace(",", "."));
  const isFigure = typed.trim() !== "" && Number.isFinite(figure);
  const inForce = [
    said === undefined ? t("settings.device.unsaid") : t("settings.device.inForce", { value: valueWords(t, setting, said.value) }),
    ...(said === undefined || said.status === "applied" ? [] : [t(`settings.device.status.${said.status}`)]),
    ...(wanted === undefined || wanted === said?.value
      ? []
      : [t(waits ? "settings.device.waits" : "settings.device.wanted", { value: valueWords(t, setting, wanted) })]),
    ...(held ? [t("settings.device.held")] : isSettable ? [] : [t(`settings.device.only.${level === "private" ? "private" : "safety"}`)]),
  ];
  return (
    // Never disabled while it saves: whoever is at it with the keyboard would be put back at the start of the page.
    <fieldset className="choices" aria-busy={busy}>
      <legend>{name}</legend>
      <p className="meta-sm">{inForce.join(" ")}</p>
      {!isSettable ? null : type === "integer" || type === "number" ? (
        <form
          className="form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (isFigure) void change({ value: figure });
          }}
        >
          <Field
            label={t("settings.device.value")}
            hint={t(unit === undefined ? "settings.device.range" : "settings.device.rangeIn", {
              min: min ?? 0,
              max: max ?? 0,
              ...(unit === undefined ? {} : { unit }),
            })}
          >
            <input
              type="number"
              inputMode="decimal"
              min={min}
              max={max}
              step={step ?? (type === "integer" ? 1 : "any")}
              value={typed}
              onChange={({ target }) => setEdit({ over: now, text: target.value })}
            />
          </Field>
          <div className="actions">
            <Button type="submit" aria-label={t("settings.device.setLabel", { setting: name })} disabled={!isFigure}>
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
