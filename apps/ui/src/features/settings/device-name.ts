import type { Translate } from "@tavi/contracts/i18n";
import type { UiKey } from "../../locales/en.js";

/** A signed-in device in the reader's language; it is recorded as "Safari on iPhone", or as "Browser" when it names neither. */
export function deviceName(t: Translate<UiKey>, label: string): string {
  const [, browser = label, system] = /^(.+) on (.+)$/u.exec(label) ?? [];
  const named = browser === "Browser" ? t("settings.devices.browser") : browser;
  return system === undefined ? named : t("settings.devices.name", { browser: named, system });
}
