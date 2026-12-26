import type { DeviceManifestClaim, HardwareReport } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { untrustedLine } from "@tavi/runtime";

import type { BoardHealth } from "../door/owner.js";
import { lastOfBoards, type AskedDevice } from "./last-heard.js";

/** The words of a list, or of one of its entries, are at most this long. */
const TITLE_MAX = 80;

/** What the lists of `board` hold, of those that the description in force of it has. */
function listsOf({ approved, catalogs }: AskedDevice, board: string | null): HardwareReport["lists"] {
  const declared = approved.get(board)?.catalogs ?? [];
  const lists = (catalogs?.get(board) ?? []).flatMap(({ id, entries, added, changedAt }) => {
    const one = declared.find((catalog) => catalog.id === id);
    if (one === undefined) return [];
    const called = (entry: string, title: string | undefined): string => untrustedLine(title ?? entry, TITLE_MAX);
    const held = entries.slice(0, one.max);
    return [
      {
        name: called(id, one.title),
        entries: held.map((entry) => called(entry.id, entry.title)),
        added: held.filter((entry) => added.includes(entry.id)).map((entry) => called(entry.id, entry.title)),
        ...definedOnly({ changedAt }),
      },
    ];
  });
  return lists.length === 0 ? undefined : lists;
}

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
    const lists = listsOf(asked, board);
    if (last === undefined && well === undefined && names === undefined && lists === undefined) return [];
    return [
      {
        board,
        readings: (last?.readings ?? []).map(at),
        ...definedOnly({
          noticed: last?.noticed?.map(at),
          pressed: last?.pressed === undefined ? undefined : at(last.pressed),
          battery: last?.battery === undefined || well?.batteryPct !== undefined ? undefined : at(last.battery),
          lists,
          health: well,
          names,
        }),
      },
    ];
  });
}
