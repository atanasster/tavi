import type { SignIn, SignInVia } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import { when } from "../../lib/time.js";
import type { UiKey } from "../../locales/en.js";
import { deviceName } from "./device-name.js";
import { RowAction } from "../../ui/RowAction.js";
import { useTimeZone } from "../shell/Workspace.js";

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

/** The devices one person is signed in on, each with a way to sign it out. */
export function DeviceRows({
  signIns,
  current,
  busy,
  onEnd,
}: {
  readonly signIns: readonly SignIn[];
  /** The device this page is on, when it is among them. */
  readonly current: string | undefined;
  readonly busy: boolean;
  readonly onEnd: (device: SignIn) => void;
}) {
  const t = useT();
  const timeZone = useTimeZone();
  return (
    <ul className="rows">
      {signIns.map((device) => (
        <li key={device.id} className="row">
          <span className="credential-name">
            <strong>{deviceName(t, device.label)}</strong>
            <span className="meta-sm">{signInWords(t, device, current, timeZone)}</span>
          </span>
          <span className="actions">
            <RowAction
              tone="danger"
              aria-label={t("settings.devices.endLabel", { device: deviceName(t, device.label) })}
              disabled={busy}
              onClick={() => onEnd(device)}
            >
              {t("settings.devices.end")}
            </RowAction>
          </span>
        </li>
      ))}
    </ul>
  );
}
