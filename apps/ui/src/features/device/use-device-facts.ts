import type { DeviceFacts, HardwarePayload } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { LIVE_POLL_MS, usePoll } from "../../hooks/use-poll.js";
import { useSilence } from "../../hooks/use-silence.js";
import { ask } from "../../lib/ipc.js";
import { useWorkspace } from "../shell/Workspace.js";

/** What device `id` is, can do and is like now, asked for again while somebody looks. */
export function useDeviceFacts(id: string): {
  readonly facts: DeviceFacts | undefined;
  readonly error: string | undefined;
  readonly loading: boolean;
  /** Tavi was not reached just now: nobody knows how its doors and alarms are, or whether it is connected. */
  readonly isAway: boolean;
  readonly reload: () => void;
} {
  const { client } = useWorkspace();
  const { isSilent, answered, look } = useSilence();
  const { data, error, loading, reload } = useLoaded(
    async () => {
      const outcome = await ask<DeviceFacts>(client, "hardware", { action: "facts", id } satisfies HardwarePayload);
      if (outcome.ok) answered();
      return outcome;
    },
    [id],
    { serial: true },
  );
  usePoll(
    () => {
      look();
      reload();
    },
    LIVE_POLL_MS,
    { visibility: true },
  );
  return { facts: data, error, loading: loading && data === undefined, isAway: isSilent || error !== undefined, reload };
}
