import { comesAndGoes, type DeviceDescription, type HardwareReport } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { manifestFlags, untrustedLine } from "@tavi/runtime";

import type { BoardHealth } from "../door/owner.js";
import { lastOfBoards, type AskedDevice } from "./last-heard.js";
import { isMarked } from "./manifest-text.js";

/** The words of a list, or of one of its entries, are at most this long. */
const TITLE_MAX = 80;

/** What the lists of `board` hold, of those that the description in force of it has. */
function listsOf({ approved, catalogs }: AskedDevice, board: string | null, flags: ReadonlySet<string>): HardwareReport["lists"] {
  const declared = approved.get(board)?.catalogs ?? [];
  const lists = (catalogs?.get(board) ?? []).flatMap(({ id, entries, added, changedAt }) => {
    const one = declared.find((catalog) => catalog.id === id);
    if (one === undefined) return [];
    const called = (entry: string, title: string | undefined): string => untrustedLine(title ?? entry, TITLE_MAX);
    const held = entries.slice(0, one.max);
    return [
      {
        name: called(id, isMarked(flags, one.at, "title") ? undefined : one.title),
        entries: held.map((entry) => called(entry.id, entry.title)),
        added: held.filter((entry) => added.includes(entry.id)).map((entry) => called(entry.id, entry.title)),
        ...definedOnly({ changedAt }),
      },
    ];
  });
  return lists.length === 0 ? undefined : lists;
}

/** The readings that `manifest` declares, by id: what its maker calls each, and whether what it measures reads like an order. */
function declaredOf(
  manifest: DeviceDescription | undefined,
  flags: ReadonlySet<string>,
): ReadonlyMap<string, { readonly title: string | undefined; readonly isOrder: boolean }> {
  return new Map(
    (manifest?.readings ?? []).map(({ at, id, title }) => [
      id,
      {
        title: title === undefined || isMarked(flags, at, "title") ? undefined : untrustedLine(title, TITLE_MAX),
        isOrder: isMarked(flags, at, "measures"),
      },
    ]),
  );
}

/**
 * What a device last measured and how its boards are, for the person who has it. Who is there is not told: that is no
 * reading. Nor is a text of its maker's that reads like an order.
 */
export function deviceReports(asked: AskedDevice, health: readonly BoardHealth[], now: string): readonly HardwareReport[] {
  const { parts } = asked.device;
  const lasts = lastOfBoards(asked);
  const before = (ms: number): string => new Date(Date.parse(now) - ms).toISOString();
  const at = <T extends { readonly ageMs: number }>({ ageMs, ...said }: T) => ({ ...said, at: before(ageMs) });
  return (parts.length === 0 ? [null] : parts.map(({ part }) => part)).flatMap((board): HardwareReport[] => {
    const last = lasts.find((one) => one.board === board);
    const well = health.find(({ part }) => part === board)?.health;
    const manifest = asked.approved.get(board);
    const flags = new Set(manifest === undefined ? [] : manifestFlags(manifest));
    const declared = declaredOf(manifest, flags);
    const lists = listsOf(asked, board, flags);
    if (last === undefined && well === undefined && lists === undefined) return [];
    return [
      {
        board,
        ...(comesAndGoes(manifest) ? { comes: true as const } : {}),
        readings: (last?.readings ?? []).flatMap(({ saidMs, ...one }) => {
          const its = one.id === undefined ? undefined : declared.get(one.id);
          if (its?.isOrder === true) return [];
          return [{ ...at(one), ...definedOnly({ title: its?.title, saidAt: saidMs === undefined ? undefined : before(saidMs) }) }];
        }),
        ...definedOnly({
          noticed: last?.noticed?.map(at),
          pressed: last?.pressed === undefined ? undefined : at(last.pressed),
          battery: last?.battery === undefined || well?.batteryPct !== undefined ? undefined : at(last.battery),
          lists,
          health: well,
        }),
      },
    ];
  });
}
