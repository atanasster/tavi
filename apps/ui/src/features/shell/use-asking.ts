import type { HardwareAsking } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { LIVE_POLL_MS, usePoll } from "../../hooks/use-poll.js";
import { ask, type SettingsClient } from "../../lib/ipc.js";

/** How often a page that shows something else looks whether a device asks to be added: it asks for minutes. */
const ASKING_POLL_MS = 20_000;

/**
 * How many devices ask to be added, for the dot by Settings: read while the page is seen and `enabled`, more often with
 * the list of them `open`. One that cannot be read is none: the dot is a help, and Hardware says what is wrong.
 */
export function useAsking(client: SettingsClient, enabled: boolean, open: boolean): number {
  const { data, reload } = useLoaded(() => ask<HardwareAsking>(client, "hardware", { action: "asking" }), [client], {
    enabled,
    serial: true,
  });
  usePoll(
    () => {
      if (!document.hidden) reload();
    },
    open ? LIVE_POLL_MS : ASKING_POLL_MS,
    { enabled, visibility: true },
  );
  return enabled ? (data?.units.length ?? 0) : 0;
}
