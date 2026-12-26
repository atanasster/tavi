import { MANIFEST_COUNTS, type DevicePayload } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

/**
 * What the lists of the devices served by name hold now (an arm's poses, a robot's rooms), as each last said. A list is
 * not part of what a person approves: the tool that takes one of its ids is, and an entry lets the device do no more.
 * Kept while the owner runs: a device says them all again as it connects.
 */

type Piece = Omit<Extract<DevicePayload, { readonly action: "catalog" }>, "action" | "part">;

export interface CatalogEntry {
  readonly id: string;
  readonly title?: string;
  readonly version?: number;
}
/** All that a list holds, once its last piece came. */
export interface WholeCatalog {
  readonly id: string;
  readonly version: number;
  readonly entries: readonly CatalogEntry[];
}

/** Keeps `value` as the newest of a board's lists; past what a board may have, the one it spoke of longest ago goes. */
export function keepNewest<T>(lists: Map<string, T>, id: string, value: T): void {
  lists.delete(id);
  lists.set(id, value);
  const [oldest] = lists.keys();
  if (lists.size > MANIFEST_COUNTS.catalogs && oldest !== undefined) lists.delete(oldest);
}

/** Puts the pieces of a board's lists together: `more` is to come, or it is `wrong` where one does not follow the last. */
export function catalogPieces(): (piece: Piece) => WholeCatalog | "more" | "wrong" {
  const coming = new Map<string, { readonly version: number; readonly entries: readonly CatalogEntry[]; readonly next: number }>();
  return ({ id, version, n, last, entries }) => {
    const before = n === 0 ? { version, entries: [], next: 0 } : coming.get(id);
    coming.delete(id);
    if (before === undefined || before.version !== version || before.next !== n) return "wrong";
    const all = [
      ...before.entries,
      ...entries.map(({ id: entry, title, version: its }) => ({ id: entry, ...definedOnly({ title, version: its }) })),
    ];
    if (all.length > MANIFEST_COUNTS.entries || new Set(all.map((entry) => entry.id)).size !== all.length) return "wrong";
    if (last) return { id, version, entries: all };
    keepNewest(coming, id, { version, entries: all, next: n + 1 });
    return "more";
  };
}

interface DeviceCatalog extends WholeCatalog {
  /** When it last began to hold something else, in ISO; absent while it holds what it did when it was first heard. */
  readonly changedAt?: string;
  /** The ids of those that are new, or another thing, since then. */
  readonly added: readonly string[];
}

/** What a device's boards say, by the board: null for one that is a single thing. */
export type CatalogsOf = ReadonlyMap<string | null, readonly DeviceCatalog[]>;

export interface DeviceCatalogs {
  /** A piece of what one holds; false where it does not follow the last. */
  taken(device: string, board: string | null, piece: Piece, now: string): boolean;
  of(device: string): CatalogsOf;
  /** That board is another now, or gone; or, with none named, the device is: nothing it said holds. */
  forget(device: string, board?: string): void;
}

interface Board {
  readonly take: ReturnType<typeof catalogPieces>;
  readonly held: Map<string, DeviceCatalog>;
}

const madeOf = ({ id, title, version }: CatalogEntry): string => JSON.stringify([id, title, version]);

export function createDeviceCatalogs(): DeviceCatalogs {
  const devices = new Map<string, Map<string | null, Board>>();
  return {
    taken: (device, board, piece, now) => {
      const boards = devices.get(device) ?? new Map<string | null, Board>();
      devices.set(device, boards);
      const { take, held } = boards.get(board) ?? { take: catalogPieces(), held: new Map<string, DeviceCatalog>() };
      boards.set(board, { take, held });
      const whole = take(piece);
      if (typeof whole === "string") return whole === "more";
      const before = held.get(whole.id);
      const were = new Set(before?.entries.map(madeOf));
      const added = whole.entries.filter((entry) => !were.has(madeOf(entry))).map(({ id }) => id);
      keepNewest(
        held,
        whole.id,
        before === undefined
          ? { ...whole, added: [] }
          : // Said again as it connects, and the same: when it last changed is when it did.
            added.length === 0 && whole.entries.length === before.entries.length
            ? { ...before, ...whole }
            : { ...whole, added, changedAt: now },
      );
      return true;
    },
    of: (device) =>
      new Map(
        [...(devices.get(device) ?? [])].map(([board, { held }]) => [
          board,
          [...held.values()].sort((one, other) => (one.id < other.id ? -1 : 1)),
        ]),
      ),
    forget: (device, board) => void (board === undefined ? devices.delete(device) : devices.get(device)?.delete(board)),
  };
}
