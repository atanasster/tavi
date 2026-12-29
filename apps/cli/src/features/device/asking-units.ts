import { UNIT_SHOWN, type AskingUnit, type HardwareAsking } from "@tavi/contracts";

import type { AskOwner } from "./join-unit.js";
import { madeAs } from "./manifest-text.js";

/** A unit whose person picked this Tavi on its screen, for `tavi device waiting`. What it says of itself nothing has proved. */
export const askingLines = ({ at, says, since }: AskingUnit): string[] => [
  `${says.unit.slice(0, UNIT_SHOWN)}: asks to be added, and says it is ${madeAs(says.device)}`,
  `  since ${since}, at ${at}`,
  "  if it shows a number, find that in Settings → Home devices, or choose Show a code on the device",
  `  if it shows a code: tavi device join ${at}`,
  `  if it is not yours: tavi device decline ${says.unit.slice(0, UNIT_SHOWN)}`,
];

/**
 * Turns away the unit that asks whose id begins with `start`: `unit` is its id, or undefined when none does; `several`
 * when that names more than one, and nothing was done. Two that say they are the same one are both turned away: whoever
 * owns neither cannot tell them apart.
 */
export async function turnAwayAsking(
  owner: AskOwner,
  start: string,
): Promise<{ readonly unit: string | undefined; readonly several: boolean } | { readonly exit: number }> {
  const asking = await owner<HardwareAsking>({ action: "asking" });
  if ("exit" in asking) return asking;
  const named = asking.result.units.filter(({ says }) => says.unit.startsWith(start));
  const unit = named[0]?.says.unit;
  if (named.some(({ says }) => says.unit !== unit)) return { unit: undefined, several: true };
  for (const { at, says } of named) {
    const turned = await owner<HardwareAsking>({ action: "turn-away", at, unit: says.unit });
    if ("exit" in turned) return turned;
  }
  return { unit, several: false };
}
