import {
  PERMITS,
  permitsWhole,
  type HardwarePayload,
  type HardwarePermit,
  type HardwarePermitted,
  type HardwareShown,
  type Permit,
  type ServedDeviceInfo,
} from "@tavi/contracts";
import { useState } from "react";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { ask, mapOutcome, type Outcome } from "../../lib/ipc.js";
import { LoadState, PageNote } from "../../ui/Parts.js";
import { useWorkspace } from "../shell/Workspace.js";

const WORDS = {
  see: "settings.hardware.permitSee",
  read: "settings.hardware.permitRead",
  operate: "settings.hardware.permitOperate",
  configure: "settings.hardware.permitConfigure",
  look: "settings.hardware.permitLook",
  presence: "settings.hardware.permitPresence",
} as const satisfies Record<Permit, string>;
/** Whose chats may be told of a device, and what of it: each admin of the household, each other device, and its own. */
export function DevicePermits({
  device: { id, name, manifests },
  save,
}: {
  readonly device: ServedDeviceInfo;
  readonly save: (permit: Extract<HardwarePayload, { readonly action: "permit" }>) => Promise<Outcome<HardwarePermitted>>;
}) {
  const t = useT();
  /** Its own chat says and shows what it answers: only a tool of the device's own is asked about there. */
  const runsItsOwn = manifests.some(({ declares }) => (declares?.tools.length ?? 0) > 0);
  const isSet = manifests.some(({ declares }) => (declares?.settings.length ?? 0) > 0);
  const sees = manifests.some(({ declares }) => declares?.capabilities.includes("sees") === true);
  /** Whether there is anything to let: its own chat looks through its own camera anyway. */
  const applies = (permit: Permit, itself: boolean): boolean =>
    permit === "operate" ? !itself || runsItsOwn : permit === "configure" ? isSet : permit === "look" ? !itself && sees : true;
  const { client } = useWorkspace();
  const { data, error, loading, reload } = useLoaded(() => ask<HardwareShown>(client, "hardware", { action: "show", id }), [id]);
  /** What the last change left, until the device is another. */
  const [now, setNow] = useState<{ readonly id: string; readonly permits: readonly HardwarePermit[] }>();
  const { busy, note, tone, run } = useAction(() => undefined);
  const permits = now?.id === id ? now.permits : (data?.permits ?? []);
  const set = async ({ holder, name: who, can }: HardwarePermit, permit: Permit, on: boolean): Promise<void> => {
    // Nothing is read, nor sensed, of what one is not told is there.
    const next = on ? permitsWhole([...can, permit]) : permit === "see" ? [] : can.filter((one) => one !== permit);
    await run("permit", async () => {
      const saved = await save({ action: "permit", id, who: `${holder.kind}:${holder.id}`, can: [...next] });
      if (saved.ok) setNow({ id, permits: saved.value.permits });
      return mapOutcome(saved, () => translateNow("settings.hardware.permitted", { who }));
    });
  };
  return (
    <section aria-label={t("settings.hardware.permitsOf", { name })}>
      <h4>{t("settings.hardware.permits")}</h4>
      <p className="settings-description">{t("settings.hardware.permitsHint")}</p>
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {permits.map((one) => {
        const { holder, name: who, can } = one;
        const itself = holder.kind === "device" && holder.id === id;
        return (
          <fieldset className="choices" key={`${holder.kind}:${holder.id}`}>
            <legend>
              {itself
                ? t("settings.hardware.permitItself")
                : t(holder.kind === "person" ? "settings.hardware.permitPerson" : "settings.hardware.permitDevice", { who })}
            </legend>
            {PERMITS.filter((permit) => applies(permit, itself) || can.includes(permit)).map((permit) => (
              <label key={permit}>
                <input
                  type="checkbox"
                  checked={can.includes(permit)}
                  // It is always told of itself.
                  disabled={busy !== undefined || (itself && (permit === "see" || permit === "read"))}
                  onChange={({ target }) => void set(one, permit, target.checked)}
                />
                {t(WORDS[permit])}
              </label>
            ))}
          </fieldset>
        );
      })}
    </section>
  );
}
