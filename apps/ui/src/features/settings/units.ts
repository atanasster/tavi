import type { HardwarePayload, NearbyUnit, UnitFacts } from "@tavi/contracts";

import type { AskOptions, Outcome } from "../../lib/ipc.js";
import type { Translate } from "./hardware-now.js";

/** An admin's `hardware` request, with their password when it is asked for. */
export type AskHardware = <T>(payload: HardwarePayload, options?: AskOptions) => Promise<Outcome<T>>;

export const titleOf = ({ says }: Pick<NearbyUnit, "says">): string => says.device.title ?? says.device.model;

/** Whether two answers are of the same unit at the same place: what a unit says of itself nothing has proved. */
export const isSameUnit = (one: Pick<NearbyUnit, "at" | "says">, other: Pick<NearbyUnit, "at" | "says">): boolean =>
  one.at === other.at && one.says.unit === other.says.unit;

/** What to know of a unit before letting it in: who signs for it, and what whoever holds it can read. */
export const unitFacts = (t: Translate, { kind, store }: Pick<UnitFacts, "kind" | "store">): string[] => [
  t(kind === "bench" ? "settings.hardware.unit.bench" : "settings.hardware.unit.product"),
  ...(store === "open" ? [t("settings.hardware.unit.openStore")] : []),
];
