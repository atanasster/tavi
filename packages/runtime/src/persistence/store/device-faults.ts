import {
  DeviceFaultLevelSchema,
  DeviceFaultListSchema,
  DeviceFaultSchema,
  TaviError,
  type DeviceFaultLevel,
  type DeviceFaultsKept,
  type FaultLevel,
} from "@tavi/contracts";

import type { DeviceFaultsRepositoryPort } from "../internal-contracts.js";
import type { Database } from "../sqlite-loader.js";

interface ListRow {
  readonly part: string;
  readonly list: string;
  readonly source: string;
  readonly read_at: string;
  readonly board_since: string | null;
  readonly first_at: string;
  readonly more: number;
}
interface FaultRow {
  readonly part: string;
  readonly list: string;
  readonly source: string;
  readonly code: string;
  readonly first_seen: string;
  readonly last_seen: string;
  readonly gone_since: string | null;
  readonly times_back: number;
  readonly came_json: string;
  readonly news: number;
  readonly back: number;
}

const orNull = (text: string): string | null => (text === "" ? null : text);

/** The faults that devices said they have, with the lists they came in and what a person said of those. */
export class SqliteDeviceFaultsRepository implements DeviceFaultsRepositoryPort {
  readonly #db: () => Database;
  readonly #transaction: <T>(work: () => T) => T;

  constructor(db: () => Database, transaction: <T>(work: () => T) => T) {
    this.#db = db;
    this.#transaction = transaction;
  }

  read(device: string): DeviceFaultsKept {
    const lists = this.#db()
      .prepare("SELECT * FROM tavi_device_fault_lists WHERE device_id = ? ORDER BY part, list, source")
      .all(device) as ListRow[];
    const faults = this.#db()
      .prepare("SELECT * FROM tavi_device_faults WHERE device_id = ? ORDER BY part, list, source, code")
      .all(device) as FaultRow[];
    return {
      lists: lists.map(({ part, list, source, read_at: readAt, board_since: boardSince, first_at: firstAt, more }) =>
        DeviceFaultListSchema.parse({ board: orNull(part), list, from: orNull(source), readAt, boardSince, firstAt, more: more === 1 }),
      ),
      faults: faults.map((row) =>
        DeviceFaultSchema.parse({
          ...{ board: orNull(row.part), list: row.list, from: orNull(row.source), code: row.code },
          ...{ firstSeen: row.first_seen, lastSeen: row.last_seen, goneSince: row.gone_since, timesBack: row.times_back },
          ...{ came: JSON.parse(row.came_json) as unknown, news: row.news, back: row.back },
        }),
      ),
    };
  }

  put(device: string, kept: DeviceFaultsKept): void {
    const lists = kept.lists.map((list) => DeviceFaultListSchema.parse(list));
    const faults = kept.faults.map((fault) => DeviceFaultSchema.parse(fault));
    this.#transaction(() => {
      this.#db().prepare("DELETE FROM tavi_device_fault_lists WHERE device_id = ?").run(device);
      // Asked of the device as it is by now: it may have been taken out, or a board replaced, since these were read.
      if (this.#db().prepare("SELECT 1 FROM tavi_devices WHERE id = ? AND keeps_said = 1").get(device) === undefined) return;
      const parts = this.#parts(device);
      const addList = this.#db().prepare(
        "INSERT INTO tavi_device_fault_lists (device_id, part, list, source, read_at, board_since, first_at, more) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      );
      const addFault = this.#db().prepare(
        `INSERT INTO tavi_device_faults (device_id, part, list, source, code, first_seen, last_seen, gone_since, times_back,
           came_json, news, back) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const { board, list, from, readAt, boardSince, firstAt, more } of lists) {
        if (board === null ? parts.length > 0 : !parts.some(({ part, added_at }) => part === board && added_at === boardSince)) continue;
        const at = [device, board ?? "", list, from ?? ""];
        addList.run(...at, readAt, boardSince, firstAt, more ? 1 : 0);
        for (const { code, firstSeen, lastSeen, goneSince, timesBack, came, news, back, ...of } of faults)
          if (of.board === board && of.list === list && of.from === from)
            addFault.run(...[...at, code, firstSeen, lastSeen, goneSince, timesBack], ...[JSON.stringify(came), news, back]);
      }
    });
  }

  levels(device: string): readonly DeviceFaultLevel[] {
    const rows = this.#db()
      .prepare("SELECT part, list, level FROM tavi_device_fault_levels WHERE device_id = ? ORDER BY part, list")
      .all(device) as { readonly part: string; readonly list: string; readonly level: string }[];
    return rows.map(({ part, list, level }) => DeviceFaultLevelSchema.parse({ board: orNull(part), list, level }));
  }

  setLevel(device: string, { board, list }: Pick<DeviceFaultLevel, "board" | "list">, level: FaultLevel | null): void {
    this.#transaction(() => {
      const parts = this.#parts(device);
      const isThere = this.#db().prepare("SELECT 1 FROM tavi_devices WHERE id = ?").get(device) !== undefined;
      if (!isThere || (board === null ? parts.length > 0 : !parts.some(({ part }) => part === board)))
        throw new TaviError("NOT_FOUND", `there is no board ${board ?? "of its own"} of a device ${device}`);
      const at = [device, board ?? "", list];
      if (level === null)
        this.#db()
          .prepare("DELETE FROM tavi_device_fault_levels WHERE device_id = ? AND part = ? AND list = ?")
          .run(...at);
      else {
        DeviceFaultLevelSchema.parse({ board, list, level });
        this.#db()
          .prepare("INSERT OR REPLACE INTO tavi_device_fault_levels (device_id, part, list, level) VALUES (?, ?, ?, ?)")
          .run(...at, level);
      }
    });
  }

  #parts(device: string) {
    return this.#db().prepare("SELECT part, added_at FROM tavi_device_parts WHERE device_id = ?").all(device) as {
      readonly part: string;
      readonly added_at: string;
    }[];
  }
}
