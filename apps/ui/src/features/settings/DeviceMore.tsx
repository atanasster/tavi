import type { HardwareRules, HardwareShown, ServedDeviceInfo } from "@tavi/contracts";
import { LOCALE_NAMES } from "@tavi/contracts/i18n";

import { useLoaded } from "../../hooks/use-loaded.js";
import { useT } from "../../lib/i18n.js";
import { ask } from "../../lib/ipc.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import type { DevicePart } from "../shell/route.js";
import { useWorkspace } from "../shell/Workspace.js";
import { SettingsLink, type OpenSettings } from "./SettingsLink.js";

/** The ways to a device's pages under its own, each with what is set there now. */
export function DeviceMore({
  device: { id, language },
  permits,
  parts,
  shows = 0,
  onOpen,
}: {
  readonly device: Pick<ServedDeviceInfo, "id" | "language">;
  /** Who may use it; undefined until that is read. */
  readonly permits: HardwareShown["permits"] | undefined;
  readonly parts: readonly DevicePart[];
  /** How many things its screen shows. */
  readonly shows?: number;
  readonly onOpen: OpenSettings;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const rules = useLoaded(() => ask<HardwareRules>(client, "hardware", { action: "rules", id }), [id]).data?.rules.length;
  const others = permits?.filter(({ holder, can }) => can.length > 0 && !(holder.kind === "device" && holder.id === id));
  const people = others?.filter(({ holder }) => holder.kind === "person").length ?? 0;
  const devices = (others?.length ?? 0) - people;
  const users = [
    ...(people === 0 ? [] : [t("settings.hardware.peopleCount", { count: people })]),
    ...(devices === 0 ? [] : [t("settings.hardware.devicesCount", { count: devices })]),
  ].join(" · ");
  const values: Readonly<Partial<Record<DevicePart, string | undefined>>> = {
    screen: shows === 0 ? t("settings.hardware.showsNothing") : t("settings.hardware.showsCount", { count: shows }),
    voice: language === null ? t("settings.hardware.asHome") : LOCALE_NAMES[language],
    who: others === undefined ? undefined : users === "" ? t("settings.hardware.peopleNone") : users,
    rules:
      rules === undefined
        ? undefined
        : rules === 0
          ? t("settings.hardware.rulesNone")
          : t("settings.hardware.rulesCount", { count: rules }),
  };
  return (
    <SettingGroup title={t("settings.hardware.more")}>
      {parts.map((part) => {
        const value = values[part];
        return (
          <SettingsLink
            key={part}
            to={["hardware", `${id}/${part}`]}
            label={t(`settings.hardware.part.${part}`)}
            help={t(`settings.hardware.partAbout.${part}`)}
            {...(value === undefined ? {} : { value })}
            onOpen={onOpen}
          />
        );
      })}
    </SettingGroup>
  );
}
