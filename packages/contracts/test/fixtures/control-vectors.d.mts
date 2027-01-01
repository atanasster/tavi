import type { CapabilitySort, CapabilityType, ControlKind, ControlRule, DeviceDescription } from "../../src/index.js";

/** Each sample manifest's capabilities with the kind of control that each is. */
export function controlVectors(
  contracts: {
    readonly CONTROL_RULES: unknown;
    readonly controlOf: unknown;
    readonly deviceEntries: unknown;
  },
  described: (manifest: object) => DeviceDescription,
): {
  readonly rules: readonly ControlRule[];
  readonly manifests: readonly {
    readonly name: string;
    readonly controls: readonly {
      readonly sort: CapabilitySort;
      readonly name: string;
      readonly part?: string;
      readonly type?: CapabilityType;
      readonly unit?: string;
      readonly min?: number;
      readonly max?: number;
      readonly step?: number;
      readonly values?: readonly string[];
      /** How many values it takes when it is told. */
      readonly takes?: number;
      readonly kind: ControlKind | null;
    }[];
  }[];
};
