import type { HardwareChange, HardwarePayload, HardwareSettings } from "@tavi/contracts";
import type { ReactNode } from "react";

import { useT } from "../../lib/i18n.js";
import { ask, type Outcome } from "../../lib/ipc.js";
import { LoadState } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { DeviceNameRow, DeviceRooms } from "../settings/DeviceEveryday.js";
import { DeviceMore } from "../settings/DeviceMore.js";
import { DeviceSettingRow, isEveryday, isSettable, nameOf } from "../settings/DeviceSettingRow.js";
import { DeviceWhoseNotices, DeviceWhoseRow } from "../settings/DeviceWhose.js";
import type { OpenSettings } from "../settings/SettingsLink.js";
import { useDeviceHome } from "../settings/use-device-home.js";
import { useDeviceSettings } from "../settings/use-device-settings.js";
import { useDeviceShown } from "../settings/use-device-shown.js";
import { useWorkspace } from "../shell/Workspace.js";

/** The most settings of its own that are beside a device's chat: the rest are on its page. */
const OWN_MAX = 6;
/** Those of a device's own settings that are set here, how loud and how bright it is first. */
const ownSettings = ({ settings }: HardwareSettings) =>
  settings
    .filter(isSettable)
    .toSorted((one, other) => Number(isEveryday(other)) - Number(isEveryday(one)))
    .slice(0, OWN_MAX);

/** What an admin sets of a device beside its chat: what it is called, where it stands, whose it is, its own settings, and the ways to the rest. */
export function DeviceSetup({
  id,
  purpose,
  onOpenSettings,
  onChanged,
}: {
  readonly id: string;
  /** What it is for, after its name. */
  readonly purpose?: ReactNode;
  readonly onOpenSettings: OpenSettings;
  /** It is called, stands or belongs otherwise now, which the list beside it says too. */
  readonly onChanged: () => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const shown = useDeviceShown(id);
  const inHome = useDeviceHome(id);
  const own = useDeviceSettings(id);
  const device = shown.data?.device;
  const change = async (payload: HardwarePayload): Promise<Outcome<unknown>> => {
    const changed = await ask<HardwareChange>(client, "hardware", payload);
    if (changed.ok) {
      shown.reload();
      onChanged();
    }
    return changed;
  };
  const settings = own.data === undefined ? [] : ownSettings(own.data);
  return (
    <>
      <LoadState
        error={shown.error ?? inHome.error ?? own.error}
        reload={() => {
          for (const one of [shown, inHome, own]) one.reload();
        }}
        loading={shown.loading && device === undefined}
      />
      {device === undefined ? null : (
        <SettingGroup title={t("device.is")}>
          <DeviceNameRow name={device.name} rename={async (name) => await change({ action: "rename", id, name })} />
          {inHome.home === undefined ? null : (
            <DeviceRooms
              device={device}
              home={inHome.home}
              stand={async (area) => await change({ action: "area", id, area })}
              changeHome={inHome.change}
            />
          )}
          <DeviceWhoseRow whose={shown.data?.whose} give={async (to) => await change({ action: "belongs", id, to })} />
        </SettingGroup>
      )}
      {device === undefined ? null : <DeviceWhoseNotices device={device} shown={shown.data} change={change} />}
      {purpose}
      {settings.length === 0 ? null : (
        <SettingGroup title={t("device.own")} {...(own.data?.connected === false ? { about: t("settings.device.away") } : {})}>
          {settings.map((one) => (
            <DeviceSettingRow key={`${one.board ?? ""}/${one.id}`} setting={one} label={nameOf(t, one)} change={own.change} />
          ))}
        </SettingGroup>
      )}
      {device === undefined ? null : (
        <DeviceMore
          device={device}
          permits={shown.data?.permits}
          parts={["voice", "who", "rules", ...((own.data?.settings.length ?? 0) === 0 ? [] : ["settings" as const])]}
          onOpen={onOpenSettings}
        />
      )}
    </>
  );
}
