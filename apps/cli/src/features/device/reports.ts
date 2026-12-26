import type { DeviceManifestClaim, HardwareReport } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import type { BoardHealth } from "../door/owner.js";
import { lastOfBoards, type AskedDevice } from "./last-heard.js";

/** What a device last measured and how its boards are, for the person who has it. Who is there is not told: that is no reading. */
export function deviceReports(
  asked: AskedDevice,
  health: readonly BoardHealth[],
  named: readonly DeviceManifestClaim[],
  now: string,
): readonly HardwareReport[] {
  const { parts } = asked.device;
  const lasts = lastOfBoards(asked);
  const at = <T extends { readonly ageMs: number }>({ ageMs, ...said }: T) => ({
    ...said,
    at: new Date(Date.parse(now) - ageMs).toISOString(),
  });
  return (parts.length === 0 ? [null] : parts.map(({ part }) => part)).flatMap((board): HardwareReport[] => {
    const last = lasts.find((one) => one.board === board);
    const well = health.find(({ part }) => part === board)?.health;
    const names = named.find(({ part }) => (part ?? null) === board)?.digest;
    if (last === undefined && well === undefined && names === undefined) return [];
    return [
      {
        board,
        readings: (last?.readings ?? []).map(at),
        ...definedOnly({
          noticed: last?.noticed?.map(at),
          pressed: last?.pressed === undefined ? undefined : at(last.pressed),
          battery: last?.battery === undefined || well?.batteryPct !== undefined ? undefined : at(last.battery),
          health: well,
          names,
        }),
      },
    ];
  });
}
