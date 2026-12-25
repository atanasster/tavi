import {
  DEVICE_PARTS_MAX,
  deviceKey,
  DeviceRecordSchema,
  DEVICES_MAX,
  isTokenDigest,
  LinkNameSchema,
  TaviError,
  type DeviceChange,
  type DeviceRecord,
  type NewDevicePart,
} from "@tavi/contracts";

import type { DeviceRegistryPort } from "../internal-contracts.js";
import type { Database } from "../sqlite-loader.js";

interface DeviceRow {
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly area: string | null;
  readonly approves: number;
  readonly added_at: string;
}

interface PartRow {
  readonly device_id: string;
  readonly part: string;
  readonly unit_id: string | null;
  readonly added_at: string;
  readonly seen_at: string | null;
}

const TAKEN: readonly (readonly [column: string, what: string])[] = [
  ["tavi_devices.id_key", "id"],
  ["tavi_devices.handle", "handle"],
  ["tavi_devices.name_key", "name"],
];

/** The devices this owner serves, and the boards each is made of. */
export class SqliteDeviceRegistry implements DeviceRegistryPort {
  readonly #db: () => Database;
  readonly #transaction: <T>(work: () => T) => T;

  constructor(db: () => Database, transaction: <T>(work: () => T) => T) {
    this.#db = db;
    this.#transaction = transaction;
  }

  list(): readonly DeviceRecord[] {
    const parts = this.#db().prepare("SELECT * FROM tavi_device_parts ORDER BY added_at, rowid").all() as PartRow[];
    return (this.#db().prepare("SELECT * FROM tavi_devices ORDER BY added_at, rowid").all() as DeviceRow[]).map((row) =>
      DeviceRecordSchema.parse({
        id: row.id,
        handle: row.handle,
        name: row.name,
        area: row.area,
        approves: row.approves === 1,
        addedAt: row.added_at,
        parts: parts
          .filter((part) => part.device_id === row.id)
          .map((part) => ({ part: part.part, unitId: part.unit_id, addedAt: part.added_at, seenAt: part.seen_at })),
      }),
    );
  }

  get(id: string): DeviceRecord | undefined {
    return this.list().find((device) => device.id === id);
  }

  add(device: Parameters<DeviceRegistryPort["add"]>[0], now: string): DeviceRecord {
    const made = DeviceRecordSchema.parse({ ...device, addedAt: now, parts: [] });
    return this.#transaction(() => {
      if (this.list().length >= DEVICES_MAX)
        throw new TaviError("CONFLICT", `one tavi serves at most ${String(DEVICES_MAX)} devices: remove one first`);
      this.#unique(made, () =>
        this.#db()
          .prepare(
            "INSERT INTO tavi_devices (id, id_key, handle, name, name_key, area, approves, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(made.id, deviceKey(made.id), made.handle, made.name, deviceKey(made.name), made.area, made.approves ? 1 : 0, now),
      );
      return made;
    });
  }

  change(id: string, change: DeviceChange): DeviceRecord {
    return this.#transaction(() => {
      const next = DeviceRecordSchema.parse({ ...this.#existing(id), ...change });
      this.#unique(next, () =>
        this.#db()
          .prepare("UPDATE tavi_devices SET handle = ?, name = ?, name_key = ?, area = ?, approves = ? WHERE id = ?")
          .run(next.handle, next.name, deviceKey(next.name), next.area, next.approves ? 1 : 0, id),
      );
      return next;
    });
  }

  remove(id: string): DeviceRecord {
    return this.#transaction(() => {
      const device = this.#existing(id);
      this.#db().prepare("DELETE FROM tavi_devices WHERE id = ?").run(id);
      return device;
    });
  }

  putPart({ deviceId, part, tokenSha256, unitId, now }: NewDevicePart): DeviceRecord {
    if (!LinkNameSchema.safeParse(part).success || !isTokenDigest(tokenSha256))
      throw new TaviError("INVALID_INPUT", "a board has a name and the digest of its token");
    return this.#transaction(() => {
      const { parts } = this.#existing(deviceId);
      if (parts.length >= DEVICE_PARTS_MAX && !parts.some((one) => one.part === part))
        throw new TaviError("CONFLICT", `a device is made of at most ${String(DEVICE_PARTS_MAX)} boards: remove one first`);
      this.#db()
        .prepare(
          `INSERT INTO tavi_device_parts (device_id, part, token_sha256, unit_id, added_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (device_id, part) DO UPDATE SET token_sha256 = excluded.token_sha256, unit_id = excluded.unit_id,
             added_at = excluded.added_at, seen_at = NULL`,
        )
        .run(deviceId, part, tokenSha256, unitId, now);
      return this.#existing(deviceId);
    });
  }

  removePart(deviceId: string, part: string): DeviceRecord {
    return this.#transaction(() => {
      this.#existing(deviceId);
      if (this.#db().prepare("DELETE FROM tavi_device_parts WHERE device_id = ? AND part = ?").run(deviceId, part).changes === 0)
        throw new TaviError("NOT_FOUND", `${deviceId} has no board ${part}`);
      return this.#existing(deviceId);
    });
  }

  partByToken(tokenSha256: string): { readonly deviceId: string; readonly part: string } | undefined {
    const row = this.#db().prepare("SELECT device_id, part FROM tavi_device_parts WHERE token_sha256 = ?").get(tokenSha256) as
      | Pick<PartRow, "device_id" | "part">
      | undefined;
    return row === undefined ? undefined : { deviceId: row.device_id, part: row.part };
  }

  seen(deviceId: string, part: string, now: string): void {
    this.#db().prepare("UPDATE tavi_device_parts SET seen_at = ? WHERE device_id = ? AND part = ?").run(now, deviceId, part);
  }

  #existing(id: string): DeviceRecord {
    const device = this.get(id);
    if (device === undefined) throw new TaviError("NOT_FOUND", `no device is called ${JSON.stringify(id)}: see tavi device list`);
    return device;
  }

  #unique(device: DeviceRecord, write: () => unknown): void {
    try {
      write();
    } catch (error) {
      const taken = TAKEN.find(([column]) => error instanceof Error && error.message.includes(column));
      if (taken === undefined) throw error;
      const what = taken[1] === "id" ? device.id : taken[1] === "handle" ? device.handle : device.name;
      throw new TaviError("CONFLICT", `there is a device with the ${taken[1]} ${JSON.stringify(what)} already`, { cause: error });
    }
  }
}
