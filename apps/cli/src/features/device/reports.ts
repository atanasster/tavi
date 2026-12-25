import type { DeviceManifestClaim, DeviceRecord, HardwareReport } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import type { SensorHub } from "@tavi/sensors";

import type { BoardHealth } from "../door/owner.js";

/** What device `record` measures and how its boards are, for the person who has it. Who is there is not told: that is no reading. */
export function deviceReports(
  { handle, parts }: Pick<DeviceRecord, "handle" | "parts">,
  hub: SensorHub | undefined,
  health: readonly BoardHealth[],
  named: readonly DeviceManifestClaim[],
  now: string,
): readonly HardwareReport[] {
  const readings = hub?.world.readings() ?? [];
  const boards = parts.length === 0 ? [null] : parts.map(({ part }) => part);
  return boards.flatMap((board): HardwareReport[] => {
    const source = sourceOf(handle, board ?? undefined);
    const taken = readings
      .filter((reading) =>
        board === null ? reading.source === source || reading.source.startsWith(`${source}/`) : reading.source === source,
      )
      .map(({ quantity, value, ageMs }) => ({ quantity, value, at: new Date(Date.parse(now) - ageMs).toISOString() }));
    const well = health.find(({ part }) => part === board)?.health;
    const names = named.find(({ part }) => (part ?? null) === board)?.digest;
    return taken.length === 0 && well === undefined && names === undefined
      ? []
      : [{ board, readings: taken, ...definedOnly({ health: well, names }) }];
  });
}

/** Who a reading of device `handle` is from, when `part` of it took it. */
export const sourceOf = (handle: string, part: string | undefined): string => `device:${handle}${part === undefined ? "" : `/${part}`}`;
