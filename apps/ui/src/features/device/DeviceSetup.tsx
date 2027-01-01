import { isHousehold, type HardwareChange, type HardwarePayload, type HardwareRenamed, type HardwareSettings } from "@tavi/contracts";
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
import { usePerson, useWorkspace } from "../shell/Workspace.js";
import { useGiving } from "./use-giving.js";
import { DevicePurpose } from "./DevicePurpose.js";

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
  version,
  beneath,
  onOpenSettings,
  onPurposeSaved,
  onChanged,
}: {
  readonly id: string;
  /** Its purpose is read again when this changes. */
  readonly version?: string | undefined;
  /** What stands under its purpose. */
  readonly beneath?: ReactNode;
  readonly onOpenSettings: OpenSettings;
  readonly onPurposeSaved?: (() => void) | undefined;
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
  const me = usePerson();
  const holder = shown.data?.whose.answersAs;
  const { give, asking } = useGiving({ id, name: device?.name ?? "" }, shown.data?.whose, change);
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
          <DeviceWhoseRow whose={shown.data?.whose} give={give} />
        </SettingGroup>
      )}
      {device === undefined ? null : <DeviceWhoseNotices device={device} shown={shown.data} change={change} give={give} />}
      {asking}
      {/* What somebody else's is for is theirs alone to read. */}
      {holder === undefined || !(isHousehold(holder) || holder === me) ? null : (
        <DevicePurpose key={holder} id={id} version={version} onSaved={onPurposeSaved} />
      )}
      {beneath}
      {settings.length === 0 ? null : (
        <SettingGroup title={t("device.own")} {...(own.data?.connected === false ? { about: t("settings.device.away") } : {})}>
          {settings.map((one) => (
            <DeviceSettingRow key={`${one.board ?? ""}/${one.id}`} device={id} setting={one} label={nameOf(t, one)} change={own.change} />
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

/** What somebody who is no admin sets of a device of their own: what it is called, and what it is for. */
export function OwnDeviceSetup({
  id,
  name,
  version,
  beneath,
  onPurposeSaved,
  onChanged,
}: Omit<Parameters<typeof DeviceSetup>[0], "onOpenSettings"> & { readonly name: string }) {
  const t = useT();
  const { client } = useWorkspace();
  const rename = async (next: string): Promise<Outcome<unknown>> => {
    const renamed = await ask<HardwareRenamed>(client, "hardware", { action: "rename", id, name: next });
    if (renamed.ok) onChanged();
    return renamed;
  };
  return (
    <>
      <SettingGroup title={t("device.is")}>
        <DeviceNameRow name={name} rename={rename} />
      </SettingGroup>
      <DevicePurpose id={id} version={version} onSaved={onPurposeSaved} />
      {beneath}
    </>
  );
}
