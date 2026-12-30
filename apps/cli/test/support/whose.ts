import type { HardwareDependencies } from "../../src/features/device/hardware.js";

/** A home of one person, whose devices are all the main admin's. */
export const ONE_PERSONS: HardwareDependencies["whose"] = {
  holderOf: () => "operator",
  accountsOn: async () => false,
  answersNow: async () => false,
  afresh: async () => undefined,
};
