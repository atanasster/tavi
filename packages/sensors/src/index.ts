import { createSensorIngress, type SensorIngress } from "./ingress.js";
import { createWorldState, type WorldState } from "./world-state.js";

export * from "./ingress.js";
export * from "./world-state.js";

/** One owner's sensors: the ingress every observation enters by, and the world state it builds. */
export interface SensorHub {
  readonly ingress: SensorIngress;
  readonly world: WorldState;
}

export function createSensorHub(options: { readonly monotonicMs: () => number }): SensorHub {
  return { ingress: createSensorIngress(options), world: createWorldState(options) };
}
