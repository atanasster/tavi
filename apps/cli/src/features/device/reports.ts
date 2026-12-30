import { comesAndGoes, manifestBodies, type DeviceManifest, type DeviceManifestClaim, type HardwareReport } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { manifestFlags, untrustedLine } from "@tavi/runtime";

import type { BoardHealth } from "../door/owner.js";
import { lastOfBoards, type AskedDevice } from "./last-heard.js";

/** The words of a list, or of one of its entries, are at most this long. */
const TITLE_MAX = 80;

/** What the lists of `board` hold, of those that the description in force of it has. */
function listsOf({ approved, catalogs }: AskedDevice, board: string | null, flags: ReadonlySet<string>): HardwareReport["lists"] {
  const declared = approved.get(board)?.catalogs ?? [];
  const lists = (catalogs?.get(board) ?? []).flatMap(({ id, entries, added, changedAt }) => {
    const at = declared.findIndex((catalog) => catalog.id === id);
    const one = declared[at];
    if (one === undefined) return [];
    const called = (entry: string, title: string | undefined): string => untrustedLine(title ?? entry, TITLE_MAX);
    const held = entries.slice(0, one.max);
    return [
      {
        name: called(id, flags.has(`/catalogs/${String(at)}/title`) ? undefined : one.title),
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
  manifest: DeviceManifest | undefined,
  flags: ReadonlySet<string>,
): ReadonlyMap<string, { readonly title: string | undefined; readonly isOrder: boolean }> {
  if (manifest === undefined) return new Map();
  return new Map(
    manifestBodies(manifest).flatMap(({ readings = [] }, body) =>
      readings.map(({ id, title }, index) => {
        const at = `${body === 0 ? "" : `/parts/${String(body - 1)}`}/readings/${String(index)}`;
        return [
          id,
          {
            title: title === undefined || flags.has(`${at}/title`) ? undefined : untrustedLine(title, TITLE_MAX),
            isOrder: flags.has(`${at}/quantity`) || flags.has(`${at}/unit`),
          },
        ] as const;
      }),
    ),
  );
}

/**
 * What a device last measured and how its boards are, for the person who has it. Who is there is not told: that is no
 * reading. Nor is a text of its maker's that reads like an order.
 */
export function deviceReports(
  asked: AskedDevice,
  health: readonly BoardHealth[],
  named: readonly DeviceManifestClaim[],
  now: string,
): readonly HardwareReport[] {
  const { parts } = asked.device;
  const lasts = lastOfBoards(asked);
  const before = (ms: number): string => new Date(Date.parse(now) - ms).toISOString();
  const at = <T extends { readonly ageMs: number }>({ ageMs, ...said }: T) => ({ ...said, at: before(ageMs) });
  return (parts.length === 0 ? [null] : parts.map(({ part }) => part)).flatMap((board): HardwareReport[] => {
    const last = lasts.find((one) => one.board === board);
    const well = health.find(({ part }) => part === board)?.health;
    const names = named.find(({ part }) => (part ?? null) === board)?.digest;
    const manifest = asked.approved.get(board);
    const flags = new Set(manifest === undefined ? [] : manifestFlags(manifest));
    const declared = declaredOf(manifest, flags);
    const lists = listsOf(asked, board, flags);
    if (last === undefined && well === undefined && names === undefined && lists === undefined) return [];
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
          names,
        }),
      },
    ];
  });
}
