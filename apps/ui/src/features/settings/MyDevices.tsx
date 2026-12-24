import type { PeopleSignInsResult, SignIn, SignInVia } from "@tavi/contracts";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { ask, mapOutcome } from "../../lib/ipc.js";
import { when } from "../../lib/time.js";
import type { UiKey } from "../../locales/en.js";
import { Empty } from "../../ui/Empty.js";
import { LoadState, PageHead, PageNote } from "../../ui/Parts.js";
import { RowAction } from "../../ui/RowAction.js";
import type { AccountActions } from "../shell/account.js";
import { useTimeZone, useWorkspace } from "../shell/Workspace.js";

const VIA_WORDS: Readonly<Record<SignInVia, UiKey>> = {
  loopback: "settings.devices.via.loopback",
  lan: "settings.devices.via.lan",
  tailscale: "settings.devices.via.tailscale",
  public: "settings.devices.via.public",
};

/** Settings → My devices: where this person is signed in, each ended from here at once. */
export function MyDevices({ account }: { readonly account: AccountActions }) {
  const t = useT();
  const { client } = useWorkspace();
  const timeZone = useTimeZone();
  const { data, error, loading, reload } = useLoaded(() => ask<PeopleSignInsResult>(client, "people", { action: "sign-ins" }));
  const { busy, note, tone, run } = useAction(reload);
  const end = async (device: SignIn): Promise<void> =>
    await run(`end:${device.id}`, async () =>
      device.id === data?.current
        ? await account.signOut()
        : mapOutcome(await ask(client, "people", { action: "end-sign-in", signInId: device.id }), () =>
            translateNow("settings.devices.ended", { device: device.label }),
          ),
    );
  return (
    <section className="settings">
      <PageHead className="settings-head" title={t("settings.devices.title")} description={t("settings.devices.description")} />
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {data?.signIns.length === 0 ? <Empty>{t("settings.devices.empty")}</Empty> : null}
      <ul className="rows">
        {(data?.signIns ?? []).map((device) => (
          <li key={device.id} className="row">
            <span className="credential-name">
              <strong>{device.label}</strong>
              <span className="meta-sm">
                {device.id === data?.current
                  ? t("settings.devices.current", { via: t(VIA_WORDS[device.via]) })
                  : t("settings.devices.seen", { via: t(VIA_WORDS[device.via]), when: when(device.lastSeenAt, timeZone) })}
              </span>
            </span>
            <span className="actions">
              <RowAction
                tone="danger"
                aria-label={t("settings.devices.endLabel", { device: device.label })}
                disabled={busy !== undefined}
                onClick={() => void end(device)}
              >
                {t("settings.devices.end")}
              </RowAction>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
