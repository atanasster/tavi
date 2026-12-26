import { DeviceSettingRecordSchema, keyedError, type DeviceSettingRecord } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import type { DeviceSettingRepositoryPort } from "../internal-contracts.js";
import type { Database } from "../sqlite-loader.js";

interface SettingRow {
  readonly device_id: string;
  readonly part: string;
  readonly setting: string;
  readonly wanted_json: string | null;
  readonly n: number;
  readonly pinned: number;
  readonly level: string | null;
  readonly said_json: string | null;
}

const valueOf = (json: string | null): unknown => (json === null ? undefined : JSON.parse(json));
const jsonOf = (value: unknown): string | null => (value === undefined ? null : JSON.stringify(value));

/** What is wanted of the devices' settings, and what each last said is in force. */
export class SqliteDeviceSettingRepository implements DeviceSettingRepositoryPort {
  readonly #db: () => Database;

  constructor(db: () => Database) {
    this.#db = db;
  }

  list(device: string): readonly DeviceSettingRecord[] {
    const rows = this.#db()
      .prepare("SELECT * FROM tavi_device_settings WHERE device_id = ? ORDER BY part, setting")
      .all(device) as SettingRow[];
    return rows.map((row) =>
      DeviceSettingRecordSchema.parse({
        device: row.device_id,
        board: row.part === "" ? null : row.part,
        id: row.setting,
        n: row.n,
        pinned: row.pinned === 1,
        ...definedOnly({ wanted: valueOf(row.wanted_json), level: row.level ?? undefined, said: valueOf(row.said_json) }),
      }),
    );
  }

  put(setting: DeviceSettingRecord, now: string): DeviceSettingRecord {
    const kept = DeviceSettingRecordSchema.parse(setting);
    const { device, board, id, wanted, n, pinned, level, said } = kept;
    if (this.#db().prepare("SELECT 1 FROM tavi_devices WHERE id = ?").get(device) === undefined)
      throw keyedError("NOT_FOUND", "error.hardware.unknown", { id: device });
    this.#db()
      .prepare(
        `INSERT INTO tavi_device_settings (device_id, part, setting, wanted_json, n, pinned, level, said_json, changed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (device_id, part, setting) DO UPDATE SET wanted_json = excluded.wanted_json, n = excluded.n,
           pinned = excluded.pinned, level = excluded.level, said_json = excluded.said_json, changed_at = excluded.changed_at`,
      )
      .run(device, board ?? "", id, jsonOf(wanted), n, pinned ? 1 : 0, level ?? null, jsonOf(said), now);
    return kept;
  }
}
