import type { HardwarePayload, HardwareSettings, ServedDeviceInfo, ShownDeviceSetting } from "@tavi/contracts";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { LIVE_POLL_MS, usePoll } from "../../hooks/use-poll.js";
import { useT } from "../../lib/i18n.js";
import { ask, mapOutcome } from "../../lib/ipc.js";
import { LoadState, PageNote } from "../../ui/Parts.js";
import { useWorkspace } from "../shell/Workspace.js";
import { DeviceSetting, nameOf, type Change } from "./DeviceSetting.js";

/** What a device is set to: what it says is in force, and what a person wants of it. */
export function DeviceSettings({ device: { id, name } }: { readonly device: Pick<ServedDeviceInfo, "id" | "name"> }) {
  const t = useT();
  const { client } = useWorkspace();
  const { data, error, loading, reload, replace } = useLoaded(
    () => ask<HardwareSettings>(client, "hardware", { action: "settings", id } satisfies HardwarePayload),
    [id],
    { serial: true },
  );
  // What waits is taken, and what is set off happens, while somebody looks.
  usePoll(reload, LIVE_POLL_MS);
  const { busy, note, tone, run } = useAction(() => undefined);
  if (data !== undefined && data.settings.length === 0) return null;
  const change = async (one: ShownDeviceSetting, asked: Change): Promise<void> =>
    await run("setting", async () => {
      const answer = await ask<HardwareSettings>(client, "hardware", {
        action: "set",
        id,
        setting: one.id,
        ...(one.board === null ? {} : { board: one.board }),
        ...asked,
      } satisfies HardwarePayload);
      if (answer.ok) replace(answer.value);
      return mapOutcome(answer, () => t("settings.device.saved", { setting: nameOf(t, one) }));
    });
  return (
    <section aria-label={t("settings.device.of", { name })}>
      <h4>{t("settings.device.title")}</h4>
      <p className="settings-description">{t("settings.device.hint")}</p>
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {data === undefined || data.connected ? null : <p className="meta-sm">{t("settings.device.away")}</p>}
      {data?.settings.map((one) => (
        <DeviceSetting
          key={`${one.board ?? ""}/${one.id}`}
          setting={one}
          busy={busy !== undefined}
          change={async (asked) => await change(one, asked)}
        />
      ))}
    </section>
  );
}
