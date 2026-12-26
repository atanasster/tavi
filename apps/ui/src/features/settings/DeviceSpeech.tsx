import { isLocale, LOCALE_NAMES, SUPPORTED_LOCALES } from "@tavi/contracts/i18n";
import type { HardwarePayload, HardwareShown, ServedDeviceInfo } from "@tavi/contracts";
import { useState } from "react";

import { useFormSubmit } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { useT } from "../../lib/i18n.js";
import { ask } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { Failure } from "../../ui/Parts.js";
import { Select } from "../../ui/Select.js";
import { useWorkspace } from "../shell/Workspace.js";

/** As the rest of the home has it. */
const HOME = "";
const PARTS = ["language", "voice", "tools"] as const;
type Speech = Readonly<Record<(typeof PARTS)[number], string>>;
type SpeechChange = Omit<Extract<HardwarePayload, { readonly action: "speech" }>, "action" | "id">;

const speechOf = ({ language, voice, voiceCore }: ServedDeviceInfo): Speech => ({
  language: language ?? HOME,
  voice: voice ?? HOME,
  tools: voiceCore?.join(", ") ?? HOME,
});
const toolsOf = (tools: string): readonly string[] => tools.split(/[\s,]+/).filter((one) => one !== "");

/** The language a device speaks, the voice it speaks with, and the only tools its chat may use. */
export function DeviceSpeech({
  device,
  save,
}: {
  readonly device: ServedDeviceInfo;
  readonly save: (next: SpeechChange) => Promise<string | undefined>;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const { data, error } = useLoaded(() => ask<HardwareShown>(client, "hardware", { action: "show", id: device.id }), [device.id]);
  const own = speechOf(device);
  /** What was chosen and is not saved: the rest follows the device. */
  const [chosen, setChosen] = useState<Partial<Speech>>({});
  const value = { ...own, ...chosen };
  const pick = (part: (typeof PARTS)[number], next: string): void =>
    setChosen(({ [part]: _before, ...rest }) => (next === own[part] ? rest : { ...rest, [part]: next }));
  const { saving, failure, submit } = useFormSubmit(
    Object.keys(chosen).length > 0,
    async () => {
      const tools = toolsOf(value.tools);
      return await save({
        ...(chosen.language === undefined ? {} : { language: isLocale(value.language) ? value.language : null }),
        ...(chosen.voice === undefined ? {} : { voice: value.voice === HOME ? null : value.voice }),
        ...(chosen.tools === undefined ? {} : { tools: tools.length === 0 ? null : [...tools] }),
      });
    },
    () => setChosen({}),
  );
  const voices = data?.voices ?? [];
  // One that is not set up here any more is still the device's.
  const gone = own.voice !== HOME && !voices.some(({ name }) => name === own.voice) ? [own.voice] : [];
  // The voices of a sidecar of its own are in it: nobody here knows them.
  const speaksForItself = device.parts.length === 0;
  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Field label={t("settings.hardware.language")} hint={t("settings.hardware.languageHint")}>
        {({ id, "aria-describedby": describedBy }) => (
          <Select
            id={id}
            {...(describedBy === undefined ? {} : { "aria-describedby": describedBy })}
            value={value.language}
            onChange={({ target }) => pick("language", target.value)}
          >
            <option value={HOME}>{t("settings.hardware.asHome")}</option>
            {SUPPORTED_LOCALES.map((locale) => (
              <option key={locale} value={locale}>
                {LOCALE_NAMES[locale]}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {speaksForItself ? (
        <Field label={t("settings.hardware.voice")} hint={t("settings.hardware.ownVoiceHint")}>
          <input
            name="voice"
            value={value.voice}
            placeholder={t("settings.hardware.voiceOfLanguage")}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => pick("voice", event.target.value.trim())}
          />
        </Field>
      ) : voices.length + gone.length === 0 ? null : (
        <Field label={t("settings.hardware.voice")} hint={t("settings.hardware.voiceHint")}>
          {({ id, "aria-describedby": describedBy }) => (
            <Select
              id={id}
              {...(describedBy === undefined ? {} : { "aria-describedby": describedBy })}
              value={value.voice}
              onChange={({ target }) => pick("voice", target.value)}
            >
              <option value={HOME}>{t("settings.hardware.voiceOfLanguage")}</option>
              {voices.map(({ name, lang }) => (
                <option key={name} value={name}>
                  {`${name} (${LOCALE_NAMES[lang]})`}
                </option>
              ))}
              {gone.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      <Field label={t("settings.hardware.onlyTools")} hint={t("settings.hardware.onlyToolsHint")}>
        <input
          name="tools"
          value={value.tools}
          placeholder="reminders.list, memory.search"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => pick("tools", event.target.value)}
        />
      </Field>
      <Failure message={failure ?? (speaksForItself ? undefined : error)} />
      <div className="actions">
        <Button type="submit" disabled={saving}>
          {t("settings.hardware.saveSpeech")}
        </Button>
      </div>
    </form>
  );
}
