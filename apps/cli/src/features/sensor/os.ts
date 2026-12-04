import type { SensorOsProbe } from "@tavi/contracts";
import type { OsProbeHost, OsProbes } from "@tavi/sensors";

import { sensorHubOf } from "../device/sensors.js";
import { systemOsProbeHost } from "../device/os-host.js";

/**
 * This owner's OS probes (`sensor.os`), one set per runtime: made the first time one is turned on, so an owner with
 * none never loads `@tavi/sensors`. What they read goes through the owner's ingress into its world state, as this
 * computer's (`local-os`), and `onNoted` is told, so the heartbeat can look again at who is free.
 */
const probesOf = new WeakMap<object, OsProbes>();

export async function startOsProbes(
  runtime: object,
  enabled: readonly SensorOsProbe[],
  options: { readonly now: () => Date; readonly onNoted: () => void; readonly host?: OsProbeHost },
): Promise<void> {
  let probes = probesOf.get(runtime);
  if (probes === undefined) {
    if (enabled.length === 0) return;
    const hub = await sensorHubOf(runtime);
    const { createOsProbes } = await import("@tavi/sensors");
    let read = 0;
    probes = createOsProbes({
      host: options.host ?? systemOsProbeHost(),
      emit: (kind, data) => {
        read += 1;
        const accepted = hub.ingress.accept(
          { eventId: `os-${String(read)}`, source: "os", kind, trust: "local-os", data },
          options.now().toISOString(),
        );
        if (!accepted.ok) return;
        hub.world.observe(accepted.observation);
        options.onNoted();
      },
    });
    probesOf.set(runtime, probes);
  }
  probes.start(enabled);
}

/** This owner's OS probes, when one was ever turned on. */
export const osProbesOf = (runtime: object): OsProbes | undefined => probesOf.get(runtime);
