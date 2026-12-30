import {
  kindsMeasured,
  unitWords,
  type DeviceReading,
  type DeviceWhose,
  type HardwareHome,
  type HomeReadingKind,
  type ServedDeviceInfo,
} from "@tavi/contracts";

import { useState } from "react";

import { useSetting } from "../../hooks/use-setting.js";
import { useLocale, useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { TextRow } from "../../ui/SettingRow.js";
import { useReadingName } from "./DeviceCorrect.js";
import { NAME_MAX } from "./DeviceFields.js";
import { DeviceSettingRow, isEveryday, nameOf } from "./DeviceSettingRow.js";
import { DeviceWhoseRow } from "./DeviceWhose.js";
import { RoomRow } from "./RoomRow.js";
import type { HomeChange } from "./use-device-home.js";
import type { useDeviceSettings } from "./use-device-settings.js";

/** What people change of a device from day to day: its name, whose it is, its room, how loud and how bright it is. */
export function DeviceEveryday({
  device,
  home,
  settings,
  whose,
  rename,
  give,
  stand,
  changeHome,
}: {
  readonly device: ServedDeviceInfo;
  readonly home: HardwareHome | undefined;
  readonly settings: ReturnType<typeof useDeviceSettings>;
  /** Undefined until it is read. */
  readonly whose: DeviceWhose | undefined;
  readonly rename: (name: string) => Promise<Outcome<unknown>>;
  readonly give: (to: string) => Promise<Outcome<unknown>>;
  /** Says where the device stands. */
  readonly stand: (area: string | null) => Promise<Outcome<unknown>>;
  readonly changeHome: (asked: HomeChange) => Promise<Outcome<HardwareHome>>;
}) {
  const t = useT();
  return (
    <SettingGroup title={t("settings.hardware.everyday")}>
      <DeviceNameRow name={device.name} rename={rename} />
      <DeviceWhoseRow whose={whose} give={give} />
      {home === undefined ? null : <DeviceRooms device={device} home={home} stand={stand} changeHome={changeHome} />}
      {settings.data?.settings.filter(isEveryday).map((one) => (
        <DeviceSettingRow key={`${one.board ?? ""}/${one.id}`} setting={one} label={nameOf(t, one)} change={settings.change} />
      ))}
    </SettingGroup>
  );
}

/** What people call a device, and Tavi with them. */
export function DeviceNameRow({ name, rename }: { readonly name: string; readonly rename: (name: string) => Promise<Outcome<unknown>> }) {
  const t = useT();
  return (
    <TextRow
      label={t("settings.hardware.name")}
      help={t("settings.hardware.nameHelp")}
      setting={useSetting(name, rename)}
      name="name"
      autoComplete="off"
      maxLength={NAME_MAX}
    />
  );
}

/**
 * The room of a device, which is that of what it measures too. Where some of its readings are elsewhere, or it has two of a
 * kind, each reading has a room of its own beside it.
 */
export function DeviceRooms({
  device: { area, name },
  home: { readings, rooms, history },
  stand,
  changeHome,
}: {
  readonly device: ServedDeviceInfo;
  readonly home: HardwareHome;
  readonly stand: (area: string | null) => Promise<Outcome<unknown>>;
  readonly changeHome: (asked: HomeChange) => Promise<Outcome<HardwareHome>>;
}) {
  const t = useT();
  const locale = useLocale();
  const called = useReadingName();
  const placeable = readings.filter(({ is }) => is !== undefined);
  const placed = [...new Set(placeable.flatMap(({ room }) => room ?? []))];
  const isOne =
    placeable.length > 0 &&
    placeable.length === kindsMeasured(locale, placeable).length &&
    (placed.length === 0 || (placed.length === 1 && placeable.every(({ room }) => room !== undefined)));
  const remembers = (is: HomeReadingKind | undefined): boolean => is !== undefined && history?.kinds.includes(is) === true;
  const now = isOne ? placed[0] : (area ?? undefined);
  /** Those that the last room chosen did not take. */
  const [left, setLeft] = useState<readonly DeviceReading[]>([]);
  // Where it stands may be a place that is no room, as "By the window": that is not the room's to change.
  const isPlace = isOne && area !== null && area !== now && !rooms.includes(area);
  const place = useSetting(area ?? "", async (next) => await stand(next === "" ? null : next));
  const help = isOne
    ? now === undefined
      ? area === null
        ? t("settings.device.roomNone")
        : t("settings.device.roomNoneStands", { place: area })
      : area !== null && area !== now
        ? t("settings.device.roomStands", { place: area })
        : t("settings.device.roomHint")
    : t("settings.device.roomOnly");
  const save = async (room: string | null): Promise<Outcome<unknown>> => {
    const put = isOne ? await changeHome({ action: "room", room }) : undefined;
    if (put?.ok === false) return put;
    // The room may have another of the same kind: what was left out for that has a room of its own to choose below.
    setLeft(room === null || put === undefined ? [] : leftOut(room, put.value.readings));
    return room === area || isPlace ? { ok: true, value: undefined } : await stand(room);
  };
  return (
    <>
      <RoomRow
        label={t("settings.device.room")}
        help={help}
        now={now}
        suggested={area ?? name}
        rooms={rooms}
        deletes={isOne && placeable.some(({ is }) => remembers(is))}
        save={save}
      />
      <div role="status">
        {left.length === 0 ? null : (
          <p className="setting-help">{t("settings.device.leftOut", { readings: left.map((one) => called(one, readings)).join(", ") })}</p>
        )}
      </div>
      {isPlace ? (
        <TextRow
          label={t("settings.hardware.place")}
          setting={place}
          name="place"
          autoComplete="off"
          maxLength={NAME_MAX}
          valid={() => true}
        />
      ) : null}
      {isOne
        ? null
        : placeable.map((one) => {
            const { board, id: reading, is, room } = one;
            return (
              <RoomRow
                key={`${board ?? ""}/${reading}`}
                label={t("settings.device.roomOf", { reading: called(one, readings) })}
                help={t("settings.device.roomHint")}
                now={room}
                suggested={area ?? name}
                rooms={rooms}
                deletes={remembers(is)}
                save={async (next) => await changeHome({ action: "room", reading, room: next, ...(board === null ? {} : { board }) })}
              />
            );
          })}
      {placeable.length === readings.length ? null : (
        <p className="setting-help">
          {t("settings.device.otherUnit", {
            readings: readings
              .filter(({ is }) => is === undefined)
              .map((one) => withUnit(called(one, readings), one.unit))
              .join(", "),
          })}
        </p>
      )}
    </>
  );
}

/** With the unit it is in, where that has a name. */
const withUnit = (name: string, unit: string): string => {
  const said = unitWords(unit);
  return said === undefined ? name : `${name} (${said})`;
};

/** What could have a room and is not in that one, however it is written. */
const leftOut = (room: string, readings: readonly DeviceReading[]): readonly DeviceReading[] =>
  readings.filter((one) => one.is !== undefined && one.room?.toLowerCase() !== room.trim().toLowerCase());
