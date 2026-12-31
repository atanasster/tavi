import { FAULT_KEEPS, FAULT_LEVELS, type HardwareFaultList, type ServedDeviceInfo } from "@tavi/contracts";

import { useSetting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { when } from "../../lib/time.js";
import { Details } from "../../ui/Details.js";
import { LoadState } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ChoiceRow, ValueRow } from "../../ui/SettingRow.js";
import { useTimeZone } from "../shell/Workspace.js";
import { DeviceKeeps } from "./DeviceKeeps.js";
import { useDeviceFaults, type ChangeFaults } from "./use-device-faults.js";

type FaultsRead = HardwareFaultList["read"][number];
type Fault = FaultsRead["faults"][number];

/** The faults a device says it has, list by list, with when each was seen, how much a new one matters, and what is kept. */
export function DeviceFaults({
  device,
  save,
}: {
  readonly device: ServedDeviceInfo;
  readonly save: (next: { readonly keepsSaid: boolean }) => Promise<Outcome<unknown>>;
}) {
  const t = useT();
  const { data, error, loading, reload, change } = useDeviceFaults(device.id);
  const keepsFaults = data?.device.keepsFaults;
  const several = new Set(data?.lists.map(({ board }) => board)).size > 1;
  return (
    <>
      <LoadState error={error} reload={reload} loading={loading} />
      <SettingGroup title={t("settings.hardware.faults")} about={t("settings.hardware.faultsAbout")}>
        {data?.lists.map((list) => (
          <FaultListRows key={`${list.board ?? ""}/${list.id}`} list={list} isNamed={several} change={change} />
        ))}
        {/* One that comes and goes has this under what is set of its being away. */}
        {device.comes === undefined ? <DeviceKeeps device={device} save={async (keepsSaid) => await save({ keepsSaid })} /> : null}
        {device.keepsSaid && keepsFaults !== undefined ? <FaultKeepRow keeps={keepsFaults} change={change} /> : null}
      </SettingGroup>
    </>
  );
}

function FaultListRows({
  list,
  isNamed,
  change,
}: {
  readonly list: HardwareFaultList;
  /** Which of its boards it is of is said too. */
  readonly isNamed: boolean;
  readonly change: ChangeFaults;
}) {
  const t = useT();
  const { board, level, read } = list;
  const made = list.made ?? level;
  const title = isNamed && board !== null ? t("settings.device.ofBoard", { name: list.title, board }) : list.title;
  const matters = useSetting<string>(level, async (next) => {
    const said = FAULT_LEVELS.find((one) => one === next);
    return await change({ level: said === undefined || said === made ? null : said }, list);
  });
  return (
    <>
      {read.length === 0 ? (
        <ValueRow label={title} value={<span className="muted">{t("settings.hardware.faultsNotRead")}</span>} />
      ) : (
        read.map((one) => <FaultsReadRow key={one.from ?? ""} read={one} title={one.from === null ? title : `${title} · ${one.from}`} />)
      )}
      <ChoiceRow label={t("settings.hardware.faultTell", { title })} help={t("settings.hardware.faultTellHelp")} setting={matters}>
        {FAULT_LEVELS.toReversed().map((one) => (
          <option key={one} value={one}>
            {one === made
              ? t("settings.hardware.faultTellMade", { words: t(`settings.hardware.faultTell.${one}`) })
              : t(`settings.hardware.faultTell.${one}`)}
          </option>
        ))}
      </ChoiceRow>
    </>
  );
}

/** What a list held as one part of the device last read it, with the times of each code folded away. */
function FaultsReadRow({ read: { at, more, faults }, title }: { readonly read: FaultsRead; readonly title: string }) {
  const t = useT();
  const timeZone = useTimeZone();
  const timesOf = ({ firstSeen, goneSince, timesBack }: Fault): string =>
    [
      t("settings.hardware.faultSince", { when: when(firstSeen, timeZone) }),
      ...(timesBack === 0 ? [] : [t("settings.hardware.faultBack", { count: timesBack })]),
      ...(goneSince === null ? [] : [t("settings.hardware.faultGone", { when: when(goneSince, timeZone) })]),
    ].join(" · ");
  const now = faults.filter(({ goneSince }) => goneSince === null).map(({ code }) => code);
  return (
    <ValueRow
      label={title}
      value={now.length > 0 ? now.join(", ") : t(more === true ? "settings.hardware.faultsNotNamed" : "settings.hardware.faultsNone")}
      help={[
        t("settings.hardware.faultsRead", { when: when(at, timeZone) }),
        ...(more === true ? [t("settings.hardware.faultsMore")] : []),
      ].join(" ")}
      details={
        faults.length === 0 ? undefined : (
          <Details of={title}>
            <ul className="hardware-changes">
              {faults.map((one) => (
                <li key={one.code}>
                  <code>{one.code}</code>: {timesOf(one)}
                </li>
              ))}
            </ul>
          </Details>
        )
      }
    />
  );
}

function FaultKeepRow({ keeps, change }: { readonly keeps: ServedDeviceInfo["keepsFaults"]; readonly change: ChangeFaults }) {
  const t = useT();
  const kept = useSetting<string>(keeps, async (next) => await change({ keeps: next === "year" ? "year" : "month" }));
  return (
    <ChoiceRow label={t("settings.hardware.faultKeep")} setting={kept}>
      {FAULT_KEEPS.map((one) => (
        <option key={one} value={one}>
          {t(`settings.hardware.faultKeep.${one}`)}
        </option>
      ))}
    </ChoiceRow>
  );
}
