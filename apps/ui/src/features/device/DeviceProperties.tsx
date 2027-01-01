import type { DeviceFacts } from "@tavi/contracts";

import { useLocale, useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Notice } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ValueRow } from "../../ui/SettingRow.js";
import { DeviceNow } from "../settings/DeviceNow.js";
import { awaySinceWords } from "../settings/hardware-now.js";
import { useTimeZone } from "../shell/Workspace.js";
import { canRows, hardwareGroups, type FactRow } from "./fact-rows.js";

/**
 * A device's properties: how it is now, what it can do and what it is made of. What its
 * maker says is shown as the maker's, and what it says nothing of is left out.
 */
export function DeviceProperties({
  facts,
  isAway = false,
}: {
  readonly facts: DeviceFacts;
  /** Tavi was not reached just now: nobody knows how its doors and alarms are, or whether it is connected. */
  readonly isAway?: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const can = canRows(t, locale, facts);
  return (
    <>
      <FactsNow facts={facts} isAway={isAway} />
      {can.length === 0 ? null : (
        <SettingGroup title={t("device.canDo")} about={t("device.canDo.about")}>
          <Rows rows={can} />
        </SettingGroup>
      )}
      <FactsHardware facts={facts} />
    </>
  );
}

/** What it says of itself that nobody has approved yet. */
export function DeviceWaits({
  facts: { boards, waits = [] },
  onLook,
}: {
  readonly facts: DeviceFacts;
  /** Opens what waits for an admin to look at; absent for anybody else. */
  readonly onLook?: (() => void) | undefined;
}) {
  const t = useT();
  if (waits.length === 0) return null;
  return (
    <Notice as="div" className="hardware-asks">
      {waits.map(({ board, firmware }) => {
        const what = firmware === undefined ? t("device.waits.description") : t("device.waits.firmware", { version: firmware });
        return (
          <p key={board ?? ""}>
            {t(onLook === undefined ? "device.waits.admin" : "device.waits.you", {
              what: board === null || boards.length < 2 ? what : t("settings.device.ofBoard", { name: what, board }),
            })}
          </p>
        );
      })}
      {onLook === undefined ? null : (
        <div className="actions">
          <Button onClick={onLook}>{t("device.waits.look")}</Button>
        </div>
      )}
    </Notice>
  );
}

const Rows = ({ rows }: { readonly rows: readonly FactRow[] }) =>
  rows.map(({ key, label, value, help }) => <ValueRow key={key} label={label} value={value} {...(help === undefined ? {} : { help })} />);

/** Whether it is there, what it measured and noticed last, its doors and alarms, and what it runs on. */
function FactsNow({ facts: { id, connected, closed, now, can }, isAway }: { readonly facts: DeviceFacts; readonly isAway: boolean }) {
  const t = useT();
  const power = can.power?.map((source) => t(`device.power.${source}`)).join(", ");
  const timeZone = useTimeZone();
  const connection = isAway
    ? undefined
    : (awaySinceWords(t, timeZone, now) ?? t(connected ? "sessions.device.connected" : "sessions.device.notConnected"));
  if (now !== undefined)
    return (
      <DeviceNow
        device={id}
        reports={now.reports}
        watches={now.watches}
        isAway={isAway}
        power={power}
        connection={connection}
        isSignalElsewhere
      />
    );
  return closed === undefined ? null : (
    <SettingGroup title={t("settings.hardware.now")}>
      {connection === undefined ? null : <ValueRow label={t("device.now.connection")} value={connection} />}
      <ValueRow label={t("device.now.readings")} value={t("device.now.closed")} />
      {power === undefined ? null : <ValueRow label={t("device.power")} value={power} />}
    </SettingGroup>
  );
}

function FactsHardware({ facts }: { readonly facts: DeviceFacts }) {
  const t = useT();
  const timeZone = useTimeZone();
  const groups = hardwareGroups(t, timeZone, facts).filter(({ rows }) => rows.length > 0);
  // Said of one that nobody has looked at yet too: until then what it says it is, is not known.
  const isUnknown = facts.boards.every(({ made }) => made === undefined);
  return (
    <>
      {isUnknown && (facts.waits ?? []).length === 0 ? <Notice>{t("settings.hardware.saidNothing")}</Notice> : null}
      {groups.map(({ board, rows }) => (
        <SettingGroup
          key={board ?? ""}
          title={
            board === null || groups.length === 1
              ? t("device.hardware")
              : t("settings.device.ofBoard", { name: t("device.hardware"), board })
          }
        >
          <Rows rows={rows} />
        </SettingGroup>
      ))}
    </>
  );
}
