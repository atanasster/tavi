import { DeviceLastValueSchema, type DeviceLastValue } from "@tavi/contracts";

import type { DeviceLastRepositoryPort } from "../internal-contracts.js";
import type { Database } from "../sqlite-loader.js";

interface LastRow {
  readonly part: string;
  readonly kind: string;
  readonly name: string;
  readonly quantity: string | null;
  readonly unit: string | null;
  readonly value: number;
  readonly at: string;
}

/** What the devices that come and go last measured, each value with when it was so. */
export class SqliteDeviceLastRepository implements DeviceLastRepositoryPort {
  readonly #db: () => Database;
  readonly #transaction: <T>(work: () => T) => T;

  constructor(db: () => Database, transaction: <T>(work: () => T) => T) {
    this.#db = db;
    this.#transaction = transaction;
  }

  list(device: string): readonly DeviceLastValue[] {
    const rows = this.#db()
      .prepare("SELECT part, kind, name, quantity, unit, value, at FROM tavi_device_last WHERE device_id = ? ORDER BY part, kind, name")
      .all(device) as LastRow[];
    return rows.map(({ part, ...row }) => DeviceLastValueSchema.parse({ ...row, board: part === "" ? null : part }));
  }

  put(device: string, values: readonly DeviceLastValue[]): void {
    const kept = values.map((value) => DeviceLastValueSchema.parse(value));
    this.#transaction(() => {
      this.#db().prepare("DELETE FROM tavi_device_last WHERE device_id = ?").run(device);
      // Asked of the device as it is by now: it may have been taken out, or a board replaced, since these were read.
      if (this.#db().prepare("SELECT 1 FROM tavi_devices WHERE id = ? AND keeps_said = 1").get(device) === undefined) return;
      const parts = this.#db().prepare("SELECT part, added_at FROM tavi_device_parts WHERE device_id = ?").all(device) as {
        readonly part: string;
        readonly added_at: string;
      }[];
      const add = this.#db().prepare(
        "INSERT OR REPLACE INTO tavi_device_last (device_id, part, kind, name, quantity, unit, value, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const { board, kind, name, quantity, unit, value, at } of kept)
        if (board === null ? parts.length === 0 : parts.some(({ part, added_at }) => part === board && added_at <= at))
          add.run(device, board ?? "", kind, name, quantity, unit, value, at);
    });
  }
}
