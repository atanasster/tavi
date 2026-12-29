import type { PeopleSignInsResult, SignIn } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { ask, mapOutcome } from "../../lib/ipc.js";
import { LoadState } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, ValueRow } from "../../ui/SettingRow.js";
import type { AccountActions } from "../shell/account.js";
import { useTimeZone, useWorkspace } from "../shell/Workspace.js";
import { signInWords } from "./sign-in-words.js";
import { deviceName } from "./device-name.js";
import type { SettingActionProps } from "./types.js";

/** Where this person is signed in, each ended from here at once. */
export function SignedInOn({
  account,
  busy,
  run,
  readAgain = 0,
}: SettingActionProps & {
  readonly account: AccountActions;
  /** Another number each time something else ended sign-ins: they are read again. */
  readonly readAgain?: number;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const timeZone = useTimeZone();
  const { data, error, loading, reload } = useLoaded(() => ask<PeopleSignInsResult>(client, "people", { action: "sign-ins" }), [readAgain]);
  const end = async (device: SignIn): Promise<void> => {
    await run(`end:${device.id}`, async () =>
      device.id === data?.current
        ? await account.signOut()
        : mapOutcome(await ask(client, "people", { action: "end-sign-in", signInId: device.id }), () =>
            translateNow("settings.devices.ended", { device: deviceName(translateNow, device.label) }),
          ),
    );
    reload();
  };
  return (
    <SettingGroup title={t("settings.devices.group")} about={t("settings.devices.about")}>
      <LoadState error={error} reload={reload} loading={loading && data === undefined} />
      {data?.signIns.length === 0 ? <ValueRow label={t("settings.devices.empty")} value={null} /> : null}
      {data?.signIns.map((device) => {
        const label = deviceName(t, device.label);
        return (
          <ActionRow
            key={device.id}
            label={label}
            help={signInWords(t, device, data.current, timeZone)}
            busy={busy !== undefined}
            deeds={[
              {
                label: t("settings.devices.end"),
                name: t("settings.devices.endLabel", { device: label }),
                onPress: () => void end(device),
              },
            ]}
          />
        );
      })}
    </SettingGroup>
  );
}
