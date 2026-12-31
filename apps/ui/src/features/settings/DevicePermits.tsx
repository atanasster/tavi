import {
  PERMITS,
  PERMITS_FOR_MEMBERS,
  permitsWhole,
  type HardwarePayload,
  type HardwarePermit,
  type HardwarePermitted,
  type Permit,
  type ServedDeviceInfo,
} from "@tavi/contracts";
import { useState } from "react";

import { useAction } from "../../hooks/use-action.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { mapOutcome, type Outcome } from "../../lib/ipc.js";
import { PageNote } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { TickTable } from "../../ui/TickTable.js";

const WORDS = {
  see: "settings.hardware.permitSee",
  read: "settings.hardware.permitRead",
  faults: "settings.hardware.permitFaults",
  operate: "settings.hardware.permitOperate",
  configure: "settings.hardware.permitConfigure",
  look: "settings.hardware.permitLook",
  presence: "settings.hardware.permitPresence",
} as const satisfies Record<Permit, string>;
const keyOf = ({ holder }: HardwarePermit): string => `${holder.kind}:${holder.id}`;

/** Whose chats may be told of a device, and what of it: each admin of the household, each other device, and its own; of its faults alone, each member. */
export function DevicePermits({
  device: { id, name, manifests, hasFaults },
  permits: read,
  save,
}: {
  readonly device: ServedDeviceInfo;
  readonly permits: readonly HardwarePermit[];
  readonly save: (permit: Extract<HardwarePayload, { readonly action: "permit" }>) => Promise<Outcome<HardwarePermitted>>;
}) {
  const t = useT();
  /** Its own chat says and shows what it answers: only a tool of the device's own is asked about there. */
  const runsItsOwn = manifests.some(({ declares }) => (declares?.tools.length ?? 0) > 0);
  const isSet = manifests.some(({ declares }) => (declares?.settings.length ?? 0) > 0);
  const sees = manifests.some(({ declares }) => declares?.capabilities.includes("sees") === true);
  /** Whether there is anything to let: its own chat looks through its own camera anyway. */
  const applies = (permit: Permit, itself: boolean): boolean =>
    permit === "faults"
      ? !itself && hasFaults === true
      : permit === "operate"
        ? !itself || runsItsOwn
        : permit === "configure"
          ? isSet
          : permit === "look"
            ? !itself && sees
            : true;
  /** What the last change left. */
  const [now, setNow] = useState<readonly HardwarePermit[]>();
  const { busy, note, tone, run } = useAction(() => undefined);
  const permits = now ?? read;
  const isItself = ({ holder }: HardwarePermit): boolean => holder.kind === "device" && holder.id === id;
  const may = (one: HardwarePermit, permit: Permit): boolean =>
    (applies(permit, isItself(one)) && (one.member === undefined || PERMITS_FOR_MEMBERS.includes(permit))) || one.can.includes(permit);
  const set = async (who: string, permit: Permit, on: boolean): Promise<void> => {
    const one = permits.find((each) => keyOf(each) === who);
    if (one === undefined) return;
    // Nothing is read, nor sensed, of what one is not told is there. Of its faults alone one may be told all the same.
    const next = on
      ? permitsWhole([...one.can, permit])
      : one.can.filter((had) => had !== permit && (permit !== "see" || had === "faults"));
    await run("permit", async () => {
      const saved = await save({ action: "permit", id, who, can: [...next] });
      if (saved.ok) setNow(saved.value.permits);
      return mapOutcome(saved, () => translateNow("settings.hardware.permitted", { who: one.name }));
    });
  };
  return (
    <SettingGroup
      title={t("settings.hardware.permits")}
      about={
        hasFaults === true
          ? `${t("settings.hardware.permitsHint")} ${t("settings.hardware.permitsMember")}`
          : t("settings.hardware.permitsHint")
      }
    >
      <PageNote tone={tone} note={note} />
      <TickTable
        label={t("settings.hardware.permitsOf", { name })}
        who={t("settings.hardware.permitWho")}
        columns={PERMITS.filter((permit) => permits.some((one) => may(one, permit))).map((key) => ({ key, label: t(WORDS[key]) }))}
        rows={permits.map((one) => ({
          key: keyOf(one),
          name: isItself(one)
            ? t("settings.hardware.permitItself")
            : t(one.holder.kind === "person" ? "settings.hardware.permitPerson" : "settings.hardware.permitDevice", { who: one.name }),
          ticks: Object.fromEntries(
            PERMITS.filter((permit) => may(one, permit)).map((permit) => [
              permit,
              permit === "faults" && one.can.includes("read")
                ? // Who reads it reads its faults.
                  { on: true, fixed: true }
                : // It is always told of itself.
                  { on: one.can.includes(permit), fixed: isItself(one) && (permit === "see" || permit === "read") },
            ]),
          ),
        }))}
        busy={busy !== undefined}
        onTick={(who, permit, on) => void set(who, permit, on)}
      />
    </SettingGroup>
  );
}
