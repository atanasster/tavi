import { isLocale, LOCALE_NAMES, SUPPORTED_LOCALES } from "@tavi/contracts/i18n";
import type { HardwarePayload, HardwareShown, ServedDeviceInfo } from "@tavi/contracts";

import { useSetting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ChoiceRow, TextRow } from "../../ui/SettingRow.js";

/** As the rest of the home has it. */
const HOME = "";
export type SpeechChange = Omit<Extract<HardwarePayload, { readonly action: "speech" }>, "action" | "id">;

/** The language a device speaks, and the voice it speaks with. */
export function DeviceVoice({
  device,
  voices,
  save,
}: {
  readonly device: ServedDeviceInfo;
  /** Those set up for the door; undefined while they are read. */
  readonly voices: HardwareShown["voices"] | undefined;
  readonly save: (next: SpeechChange) => Promise<Outcome<unknown>>;
}) {
  const t = useT();
  const language = useSetting(device.language ?? HOME, async (next) => await save({ language: isLocale(next) ? next : null }));
  const voice = useSetting(device.voice ?? HOME, async (next) => await save({ voice: next === HOME ? null : next }));
  const known = voices ?? [];
  // One that is not set up here any more is still the device's.
  const gone = voice.value !== HOME && !known.some(({ name }) => name === voice.value) ? [voice.value] : [];
  return (
    <SettingGroup title={t("settings.hardware.speaks")}>
      <ChoiceRow label={t("settings.hardware.language")} help={t("settings.hardware.languageHint")} setting={language}>
        <option value={HOME}>{t("settings.hardware.asHome")}</option>
        {SUPPORTED_LOCALES.map((locale) => (
          <option key={locale} value={locale}>
            {LOCALE_NAMES[locale]}
          </option>
        ))}
      </ChoiceRow>
      {/* The voices of a sidecar of its own are in it: nobody here knows them. */}
      {device.parts.length === 0 ? (
        <TextRow
          label={t("settings.hardware.voice")}
          help={t("settings.hardware.ownVoiceHint")}
          setting={voice}
          name="voice"
          autoComplete="off"
          valid={() => true}
        />
      ) : known.length + gone.length === 0 ? null : (
        <ChoiceRow label={t("settings.hardware.voice")} help={t("settings.hardware.voiceHint")} setting={voice}>
          <option value={HOME}>{t("settings.hardware.voiceOfLanguage")}</option>
          {known.map(({ name, lang }) => (
            <option key={name} value={name}>
              {`${name} (${LOCALE_NAMES[lang]})`}
            </option>
          ))}
          {gone.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </ChoiceRow>
      )}
    </SettingGroup>
  );
}
