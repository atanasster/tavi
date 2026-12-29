import type { HardwarePayload, HardwareSettings, ShownDeviceSetting } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { LIVE_POLL_MS, usePoll } from "../../hooks/use-poll.js";
import { ask, type Outcome } from "../../lib/ipc.js";
import { useWorkspace } from "../shell/Workspace.js";

/** What is asked of one setting: another value, whether that holds when it is changed at the device, or who may change it. */
type SettingChange = Omit<Extract<HardwarePayload, { readonly action: "set" }>, "action" | "id" | "board" | "setting">;
export type ChangeSetting = (setting: ShownDeviceSetting, asked: SettingChange) => Promise<Outcome<HardwareSettings>>;

/** What a device is set to: what it says is in force, and what a person wants of it. */
export function useDeviceSettings(id: string): {
  readonly data: HardwareSettings | undefined;
  readonly error: string | undefined;
  readonly loading: boolean;
  readonly reload: () => void;
  readonly change: ChangeSetting;
} {
  const { client } = useWorkspace();
  const { data, error, loading, reload, replace } = useLoaded(
    () => ask<HardwareSettings>(client, "hardware", { action: "settings", id } satisfies HardwarePayload),
    [id],
    { serial: true },
  );
  // What waits is taken, and somebody turns a knob, while the page is open.
  usePoll(reload, LIVE_POLL_MS);
  const change: ChangeSetting = async (setting, asked) => {
    const answer = await ask<HardwareSettings>(client, "hardware", {
      action: "set",
      id,
      setting: setting.id,
      ...(setting.board === null ? {} : { board: setting.board }),
      ...asked,
    } satisfies HardwarePayload);
    if (answer.ok) replace(answer.value);
    return answer;
  };
  return { data, error, loading: loading && data === undefined, reload, change };
}
