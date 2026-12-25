import type { PeopleSignInsResult, SignIn } from "@tavi/contracts";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { ask, mapOutcome } from "../../lib/ipc.js";
import { Empty } from "../../ui/Empty.js";
import { LoadState, PageHead, PageNote } from "../../ui/Parts.js";
import type { AccountActions } from "../shell/account.js";
import { useWorkspace } from "../shell/Workspace.js";
import { DeviceRows } from "./DeviceRows.js";
import { deviceName } from "./device-name.js";

/** Settings → My devices: where this person is signed in, each ended from here at once. */
export function MyDevices({ account }: { readonly account: AccountActions }) {
  const t = useT();
  const { client } = useWorkspace();
  const { data, error, loading, reload } = useLoaded(() => ask<PeopleSignInsResult>(client, "people", { action: "sign-ins" }));
  const { busy, note, tone, run } = useAction(reload);
  const end = async (device: SignIn): Promise<void> =>
    await run(`end:${device.id}`, async () =>
      device.id === data?.current
        ? await account.signOut()
        : mapOutcome(await ask(client, "people", { action: "end-sign-in", signInId: device.id }), () =>
            translateNow("settings.devices.ended", { device: deviceName(translateNow, device.label) }),
          ),
    );
  return (
    <section className="settings">
      <PageHead className="settings-head" title={t("settings.devices.title")} description={t("settings.devices.description")} />
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {data?.signIns.length === 0 ? <Empty>{t("settings.devices.empty")}</Empty> : null}
      <DeviceRows signIns={data?.signIns ?? []} current={data?.current} busy={busy !== undefined} onEnd={(device) => void end(device)} />
    </section>
  );
}
