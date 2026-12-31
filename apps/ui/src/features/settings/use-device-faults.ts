import type { HardwareFaultList, HardwareFaults, HardwarePayload } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { LIVE_POLL_MS, usePoll } from "../../hooks/use-poll.js";
import { ask, type Outcome } from "../../lib/ipc.js";
import { useWorkspace } from "../shell/Workspace.js";

type FaultsAsked = Extract<HardwarePayload, { readonly action: "faults" }>;
/** What is asked of the faults of a device: how much a new one of a list matters, or for how long one that is gone is kept. */
export type ChangeFaults = (asked: Pick<FaultsAsked, "keeps" | "level">, list?: HardwareFaultList) => Promise<Outcome<HardwareFaults>>;

/** The faults a device says it has, list by list. */
export function useDeviceFaults(id: string): {
  readonly data: HardwareFaults | undefined;
  readonly error: string | undefined;
  readonly loading: boolean;
  readonly reload: () => void;
  readonly change: ChangeFaults;
} {
  const { client } = useWorkspace();
  const { data, error, loading, reload, replace } = useLoaded(
    () => ask<HardwareFaults>(client, "hardware", { action: "faults", id } satisfies HardwarePayload),
    [id],
    { serial: true },
  );
  // The device may look again while the page is open.
  usePoll(reload, LIVE_POLL_MS);
  const change: ChangeFaults = async (asked, list) => {
    const answer = await ask<HardwareFaults>(client, "hardware", {
      action: "faults",
      id,
      ...(list === undefined ? {} : { list: list.id, ...(list.board === null ? {} : { board: list.board }) }),
      ...asked,
    } satisfies HardwarePayload);
    if (answer.ok) replace(answer.value);
    return answer;
  };
  return { data, error, loading: loading && data === undefined, reload, change };
}
