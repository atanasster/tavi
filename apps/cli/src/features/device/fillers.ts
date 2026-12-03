import {
  DEVICE_FILLER_NAMES,
  DEVICE_PHRASE_NAMES,
  type DevicePhrases,
  GENERIC_FILLER_NAMES,
  type DeviceFillerName,
  type DeviceFillers,
  type DeviceFillersByLanguage,
  type ToolFillerName,
} from "@tavi/contracts";
import { SUPPORTED_LOCALES, type Locale } from "@tavi/contracts/i18n";
import { coreIn } from "@tavi/contracts/locales/core-server";

/** The fillers' words in `locale` (`voice-fillers.ts`). */
export function deviceFillersIn(locale: Locale): DeviceFillers {
  const t = coreIn(locale);
  return Object.fromEntries(DEVICE_FILLER_NAMES.map((name) => [name, t(`filler.${name}`)])) as DeviceFillers;
}

/** Every language's fillers, as `device settings` sends them: a reply may be said in any of them. */
export function deviceFillers(): DeviceFillersByLanguage {
  return Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, deviceFillersIn(locale)])) as DeviceFillersByLanguage;
}

/**
 * Which filler a running tool gets: the phrase it declares (`ToolDefinition.voiceFiller`), else the next of the
 * generic pool, in turn, the turn kept for as long as the chooser lives.
 */
export function fillerChooser(declared: (toolId: string) => ToolFillerName | undefined): (toolId: string) => DeviceFillerName {
  let next = 0;
  return (toolId) => {
    const own = declared(toolId);
    if (own !== undefined) return own;
    const name = GENERIC_FILLER_NAMES[next % GENERIC_FILLER_NAMES.length] ?? "oneMoment";
    next += 1;
    return name;
  };
}

/** The phrases the device says on its own, in `locale` (`phrase.*`, and `intent.timerDone`). */
export function devicePhrasesIn(locale: Locale): DevicePhrases {
  const t = coreIn(locale);
  return Object.fromEntries(
    DEVICE_PHRASE_NAMES.map((name) => [name, t(name === "timerDone" ? "intent.timerDone" : `phrase.${name}`)]),
  ) as DevicePhrases;
}
