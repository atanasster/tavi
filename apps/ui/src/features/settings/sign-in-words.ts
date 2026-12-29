import type { SignIn, SignInVia } from "@tavi/contracts";

import type { useT } from "../../lib/i18n.js";
import { when } from "../../lib/time.js";
import type { UiKey } from "../../locales/en.js";

const VIA_WORDS: Readonly<Record<SignInVia, UiKey>> = {
  loopback: "settings.devices.via.loopback",
  lan: "settings.devices.via.lan",
  tailscale: "settings.devices.via.tailscale",
  public: "settings.devices.via.public",
};

/** Where a device is and when it was last used, or that it is the one this page is on. */
export const signInWords = (
  t: ReturnType<typeof useT>,
  device: SignIn,
  current: string | undefined,
  timeZone: string | undefined,
): string =>
  device.id === current
    ? t("settings.devices.current", { via: t(VIA_WORDS[device.via]) })
    : t("settings.devices.seen", { via: t(VIA_WORDS[device.via]), when: when(device.lastSeenAt, timeZone) });
