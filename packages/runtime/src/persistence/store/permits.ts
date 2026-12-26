import {
  DevicePermitSchema,
  permitsWhole,
  samePermitHolder,
  TaviError,
  type DevicePermit,
  type Permit,
  type PermitHolder,
} from "@tavi/contracts";

import type { PermitRepositoryPort } from "../internal-contracts.js";
import type { Database } from "../sqlite-loader.js";

interface PermitRow {
  readonly holder_kind: PermitHolder["kind"];
  readonly holder_id: string;
  readonly device_id: string;
  readonly can: Permit;
}

/** Writes what a holder may do with a device, in a transaction of the caller's. */
export function putPermit(db: Database, { holder, device, can }: DevicePermit, now: string): void {
  const kept = [holder.kind, holder.id, device];
  db.prepare("DELETE FROM tavi_permits WHERE holder_kind = ? AND holder_id = ? AND device_id = ?").run(...kept);
  const insert = db.prepare("INSERT INTO tavi_permits (holder_kind, holder_id, device_id, can, given_at) VALUES (?, ?, ?, ?, ?)");
  for (const one of permitsWhole(can)) insert.run(...kept, one, now);
}

/** Whose chats may reach which device. */
export class SqlitePermitRepository implements PermitRepositoryPort {
  readonly #db: () => Database;
  readonly #transaction: <T>(work: () => T) => T;

  constructor(db: () => Database, transaction: <T>(work: () => T) => T) {
    this.#db = db;
    this.#transaction = transaction;
  }

  list(holder?: PermitHolder): readonly DevicePermit[] {
    const rows = this.#db().prepare("SELECT * FROM tavi_permits ORDER BY device_id, holder_kind, holder_id").all() as PermitRow[];
    const permits: { holder: PermitHolder; device: string; can: Permit[] }[] = [];
    for (const { holder_kind: kind, holder_id: id, device_id: device, can } of rows) {
      const of = { kind, id };
      if (holder !== undefined && !samePermitHolder(holder, of)) continue;
      const last = permits.at(-1);
      if (last?.device === device && samePermitHolder(last.holder, of)) last.can.push(can);
      else permits.push({ holder: of, device, can: [can] });
    }
    return permits.map((permit) => DevicePermitSchema.parse({ ...permit, can: permitsWhole(permit.can) }));
  }

  set(permit: DevicePermit, now: string): DevicePermit {
    const { holder, device, can } = DevicePermitSchema.parse(permit);
    return this.#transaction(() => {
      const known = this.#db().prepare("SELECT 1 FROM tavi_devices WHERE id = ?");
      for (const id of [device, ...(holder.kind === "device" ? [holder.id] : [])])
        if (known.get(id) === undefined) throw new TaviError("NOT_FOUND", `there is no device ${id}`);
      putPermit(this.#db(), { holder, device, can }, now);
      return { holder, device, can: [...permitsWhole(can)] };
    });
  }
}
