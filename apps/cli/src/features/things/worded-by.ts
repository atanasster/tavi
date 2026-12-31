import { BUILTIN_HEARTBEAT_PROVIDER_ID, type HeartbeatConfig, type ModelTarget, type ThingsList } from "@tavi/contracts";

import { POWER_SIGNALS_SOURCE } from "./power-signals.js";

/** What of a heartbeat says who puts into words what it notices. */
export type Wording = Pick<HeartbeatConfig, "disabledSources" | "enabled" | "model" | "providerEgress" | "providerId">;

/**
 * Who puts into words what is noticed of the home, where that is not a model that runs in it. Each admin's heartbeat is told of it,
 * so the first of `heartbeats` that gives it away is named; with none that is on, the model that one would have.
 */
export async function wordedAway(
  heartbeats: readonly (Wording | undefined)[],
  { fast, isLocal }: { readonly fast: ModelTarget | undefined; readonly isLocal: (connectionId: string) => Promise<boolean> },
): Promise<ThingsList["wordedBy"]> {
  const on = heartbeats.filter((one) => one?.enabled === true && !one.disabledSources.includes(POWER_SIGNALS_SOURCE));
  for (const one of on.length === 0 ? [undefined] : on) {
    if (one !== undefined && one.providerId !== BUILTIN_HEARTBEAT_PROVIDER_ID) {
      if (one.providerEgress.signals) return { is: "plugin", name: one.providerId };
      continue;
    }
    const by = one?.model ?? fast;
    if (by !== undefined && !(await isLocal(by.connectionId))) return { is: "model", name: by.model };
  }
  return undefined;
}
