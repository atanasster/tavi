import {
  BoardCableSchema,
  DEVICE_BUTTONS_MAX,
  DEVICE_PARTS_MAX,
  deviceKey,
  DEVICE_MISSED_DAYS,
  DeviceRecordSchema,
  DEVICES_MAX,
  isTokenDigest,
  keyedError,
  LinkNameSchema,
  PERMITS_AT_FIRST,
  TaviError,
  UnitFactsSchema,
  UNITS_WAITING_MAX,
  WaitingUnitSchema,
  type AcceptedUnit,
  type BoardCable,
  type DeviceButton,
  type DeviceChange,
  type DeviceManifestTexts,
  type DeviceRecord,
  type LeftUnit,
  type NewDevice,
  type NewDevicePart,
  type NewWaitingUnit,
  type TakenManifest,
  type WaitingUnit,
} from "@tavi/contracts";

import type { DeviceRegistryPort } from "../internal-contracts.js";
import type { Database } from "../sqlite-loader.js";
import { putPermit } from "./permits.js";

interface DeviceRow {
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly area: string | null;
  readonly about: string | null;
  readonly approves: number;
  readonly language: string | null;
  readonly voice: string | null;
  /** A JSON list of tool ids. */
  readonly voice_core: string | null;
  /** A JSON list of what it shows of the home. */
  readonly shows: string;
  /** And of what it shows only when it is asked for. */
  readonly shows_asked: string;
  /** A person's principal or the household's; nothing while nobody said. */
  readonly belongs_to: string | null;
  readonly keeps_said: number;
  readonly keeps_faults: string;
  /** Nothing for never. */
  readonly missed_after_days: number | null;
  readonly added_at: string;
}

interface PartRow {
  readonly device_id: string;
  readonly part: string;
  readonly unit_id: string | null;
  readonly added_at: string;
  readonly seen_at: string | null;
  readonly gone_at: string | null;
  /** A JSON list of names. */
  readonly controllers: string | null;
  readonly port: string | null;
  readonly baud: number | null;
}

interface ManifestRow {
  readonly device_id: string;
  /** Nothing for the device itself. */
  readonly part: string;
  readonly approved_digest: string | null;
  readonly approved_text: string | null;
  readonly approved_at: string | null;
  readonly waiting_digest: string | null;
  readonly waiting_text: string | null;
  readonly waiting_at: string | null;
}

interface ButtonRow {
  readonly device_id: string;
  readonly button: string;
  readonly say: string;
  readonly lang: string | null;
  readonly gesture: string;
}

interface UnitRow {
  readonly unit_id: string;
  readonly client: string;
  readonly board: string;
  readonly kind: string;
  readonly store: string;
  readonly token_sha256: string;
  readonly came_at: string;
  readonly seen_at: string;
  readonly manifest_digest: string | null;
  readonly manifest_text: string | null;
  readonly manifest_at: string | null;
  readonly port: string | null;
  readonly baud: number | null;
}

const cableOf = ({ port, baud }: Pick<UnitRow, "port" | "baud">): BoardCable | null =>
  port === null || baud === null ? null : { port, baud };
const unitOf = (row: UnitRow): WaitingUnit =>
  WaitingUnitSchema.parse({
    id: row.unit_id,
    client: row.client,
    board: row.board,
    kind: row.kind,
    store: row.store,
    cable: cableOf(row),
    cameAt: row.came_at,
    seenAt: row.seen_at,
    manifest: row.manifest_digest === null ? null : { digest: row.manifest_digest, at: row.manifest_at, held: row.manifest_text !== null },
  });

const partOf = (row: Pick<ManifestRow, "part">): string | null => (row.part === "" ? null : row.part);
const sent = (digest: string | null, at: string | null) => (digest === null || at === null ? null : { digest, at });

const TAKEN: readonly (readonly [column: string, what: string])[] = [
  ["tavi_devices.id_key", "id"],
  ["tavi_devices.handle", "handle"],
  ["tavi_devices.name_key", "name"],
];

/** What a device, or a board of it, last said: the codes of a list of faults go with the list. */
const SAID = ["tavi_device_last", "tavi_device_fault_lists"] as const;

/** The most released units that are remembered, beside those whose board is still listed. */
const RELEASED_MAX = 256;
/** A board that said it was reset stays listed, and its token is good for nothing all the same. */
const NOT_RELEASED = "token_sha256 NOT IN (SELECT token_sha256 FROM tavi_device_released)";

/** Has each device that stands in a room of `rooms` stand in what that is called now, or nowhere: all at once, for two rooms may trade names. */
export function moveDevices(db: Database, rooms: ReadonlyMap<string, string | null>): void {
  if (rooms.size === 0) return;
  const standing = db.prepare("SELECT id, area FROM tavi_devices WHERE area IS NOT NULL").all() as {
    readonly id: string;
    readonly area: string;
  }[];
  const move = db.prepare("UPDATE tavi_devices SET area = ? WHERE id = ?");
  for (const { id, area } of standing) {
    const to = rooms.get(area);
    if (to !== undefined) move.run(to, id);
  }
}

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
    const manifests = this.#db().prepare("SELECT * FROM tavi_device_manifests ORDER BY part").all() as ManifestRow[];
    const buttons = this.#db().prepare("SELECT * FROM tavi_device_buttons ORDER BY button").all() as ButtonRow[];
    return (this.#db().prepare("SELECT * FROM tavi_devices ORDER BY added_at, rowid").all() as DeviceRow[]).map((row) =>
      DeviceRecordSchema.parse({
        id: row.id,
        handle: row.handle,
        name: row.name,
        area: row.area,
        about: row.about,
        approves: row.approves === 1,
        language: row.language,
        voice: row.voice,
        voiceCore: row.voice_core === null ? null : (JSON.parse(row.voice_core) as unknown),
        shows: JSON.parse(row.shows) as unknown,
        showsAsked: JSON.parse(row.shows_asked) as unknown,
        belongsTo: row.belongs_to,
        keepsSaid: row.keeps_said === 1,
        keepsFaults: row.keeps_faults,
        missedAfterDays: row.missed_after_days,
        addedAt: row.added_at,
        parts: parts
          .filter((part) => part.device_id === row.id)
          .map(({ part, unit_id, added_at, seen_at, gone_at, port, baud, controllers }) => ({
            part,
            unitId: unit_id,
            addedAt: added_at,
            seenAt: seen_at,
            goneAt: gone_at,
            cable: port === null ? null : { port, baud },
            ...(controllers === null ? {} : { controllers: JSON.parse(controllers) as unknown }),
          })),
        manifests: manifests
          .filter((manifest) => manifest.device_id === row.id)
          .map((manifest) => ({
            part: partOf(manifest),
            approved: sent(manifest.approved_digest, manifest.approved_at),
            waiting: sent(manifest.waiting_digest, manifest.waiting_at),
          })),
        buttons: buttons
          .filter((button) => button.device_id === row.id)
          .map(({ button, say, lang, gesture }) => ({ button, say, lang, on: gesture })),
      }),
    );
  }

  get(id: string): DeviceRecord | undefined {
    return this.list().find((device) => device.id === id);
  }

  add({ by, ...device }: NewDevice, now: string): DeviceRecord {
    const made = DeviceRecordSchema.parse({
      ...device,
      ...{ language: null, voice: null, voiceCore: null, shows: [], showsAsked: [], belongsTo: null },
      ...{ keepsSaid: true, keepsFaults: "month", missedAfterDays: DEVICE_MISSED_DAYS },
      ...{ addedAt: now, parts: [], manifests: [], buttons: [] },
    });
    return this.#transaction(() => {
      if (this.list().length >= DEVICES_MAX)
        throw new TaviError("CONFLICT", `one tavi serves at most ${String(DEVICES_MAX)} devices: remove one first`);
      // A chat may have been called that since the handle was chosen.
      if (this.#db().prepare("SELECT 1 FROM tavi_chat_names WHERE handle = ?").get(made.handle) !== undefined)
        throw keyedError("CONFLICT", "error.hardware.handleTaken", { handle: made.handle });
      this.#unique(made, () =>
        this.#db()
          .prepare(
            "INSERT INTO tavi_devices (id, id_key, handle, name, name_key, area, about, approves, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            made.id,
            deviceKey(made.id),
            made.handle,
            made.name,
            deviceKey(made.name),
            made.area,
            made.about,
            made.approves ? 1 : 0,
            now,
          ),
      );
      if (by !== undefined) putPermit(this.#db(), { holder: { kind: "person", id: by }, device: made.id, can: [...PERMITS_AT_FIRST] }, now);
      return made;
    });
  }

  change(id: string, change: DeviceChange): DeviceRecord {
    return this.#transaction(() => {
      const next = DeviceRecordSchema.parse({ ...this.#existing(id), ...change });
      this.#unique(next, () =>
        this.#db()
          .prepare(
            `UPDATE tavi_devices SET handle = ?, name = ?, name_key = ?, area = ?, about = ?, approves = ?,
               language = ?, voice = ?, voice_core = ?, shows = ?, shows_asked = ?, belongs_to = ?,
               keeps_said = ?, keeps_faults = ?, missed_after_days = ? WHERE id = ?`,
          )
          .run(
            ...[next.handle, next.name, deviceKey(next.name), next.area, next.about, next.approves ? 1 : 0],
            ...[next.language, next.voice, next.voiceCore === null ? null : JSON.stringify(next.voiceCore)],
            ...[JSON.stringify(next.shows), JSON.stringify(next.showsAsked), next.belongsTo],
            ...[next.keepsSaid ? 1 : 0, next.keepsFaults, next.missedAfterDays, id],
          ),
      );
      if (!next.keepsSaid) for (const table of SAID) this.#db().prepare(`DELETE FROM ${table} WHERE device_id = ?`).run(id);
      return next;
    });
  }

  remove(id: string, now: string): DeviceRecord {
    return this.#transaction(() => {
      const device = this.#existing(id);
      for (const { part } of device.parts) this.#release(id, part, now);
      this.#db().prepare("DELETE FROM tavi_devices WHERE id = ?").run(id);
      return device;
    });
  }

  putPart({ deviceId, part, tokenSha256, unitId, replaces: named, cable, now }: NewDevicePart): DeviceRecord {
    const replaces = named ?? part;
    if (!LinkNameSchema.safeParse(part).success || !isTokenDigest(tokenSha256))
      throw new TaviError("INVALID_INPUT", "a board has a name and the digest of its token");
    if (cable !== undefined && !BoardCableSchema.safeParse(cable).success)
      throw new TaviError("INVALID_INPUT", "a board on a cable has a port and a rate");
    return this.#transaction(() => {
      this.#existing(deviceId);
      // Only one a person named: a board that comes again under its name keeps what it was given.
      if (named !== undefined) this.#release(deviceId, named, now, unitId);
      if (replaces !== part) {
        // Under another name, and with what was approved: a board like the one before it is asked about no second time.
        this.#dropPart(deviceId, part);
        for (const table of ["tavi_device_manifests", "tavi_device_settings", "tavi_device_fault_levels"])
          this.#db().prepare(`UPDATE ${table} SET part = ? WHERE device_id = ? AND part = ?`).run(part, deviceId, replaces);
        this.#dropPart(deviceId, replaces);
      }
      const { parts } = this.#existing(deviceId);
      if (parts.length >= DEVICE_PARTS_MAX && !parts.some((one) => one.part === part))
        throw new TaviError("CONFLICT", `a device is made of at most ${String(DEVICE_PARTS_MAX)} boards`);
      const other =
        cable === undefined
          ? undefined
          : (this.#db()
              .prepare("SELECT device_id, part FROM tavi_device_parts WHERE port = ? AND NOT (device_id = ? AND part = ?)")
              .get(cable.port, deviceId, part) as Pick<PartRow, "device_id" | "part"> | undefined);
      if (other !== undefined)
        throw new TaviError("CONFLICT", `${other.device_id}/${other.part} is on ${cable?.port ?? ""} already: take that board out first`);
      this.#db()
        .prepare(
          `INSERT INTO tavi_device_parts (device_id, part, token_sha256, unit_id, added_at, port, baud) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (device_id, part) DO UPDATE SET token_sha256 = excluded.token_sha256, unit_id = excluded.unit_id,
             added_at = excluded.added_at, seen_at = NULL, gone_at = NULL, trusts = NULL, controllers = NULL,
             port = excluded.port, baud = excluded.baud`,
        )
        .run(deviceId, part, tokenSha256, unitId, now, cable?.port ?? null, cable?.baud ?? null);
      // What the board before it measured, and the faults it had, are not what this one does and has.
      for (const table of SAID) this.#db().prepare(`DELETE FROM ${table} WHERE device_id = ? AND part = ?`).run(deviceId, part);
      // What was wanted of the board before it is wanted of this one, which has not said yet what it has.
      this.#db().prepare("UPDATE tavi_device_settings SET said_json = NULL WHERE device_id = ? AND part = ?").run(deviceId, part);
      if (cable !== undefined) this.#db().prepare("DELETE FROM tavi_device_units WHERE port = ?").run(cable.port);
      if (unitId !== null) {
        // It waits no more, and has this token now.
        this.#db().prepare("DELETE FROM tavi_device_units WHERE unit_id = ?").run(unitId);
        // The place it left when it was reset is nobody's. One that never said it left may be the real one, and away.
        this.#db()
          .prepare(
            `UPDATE tavi_device_parts SET unit_id = NULL
             WHERE unit_id = ? AND NOT (device_id = ? AND part = ?) AND NOT (${NOT_RELEASED})`,
          )
          .run(unitId, deviceId, part);
      }
      return this.#existing(deviceId);
    });
  }

  removePart(deviceId: string, part: string, now: string): DeviceRecord {
    return this.#transaction(() => {
      this.#existing(deviceId);
      this.#release(deviceId, part, now);
      if (!this.#dropPart(deviceId, part)) throw new TaviError("NOT_FOUND", `${deviceId} has no board ${part}`);
      return this.#existing(deviceId);
    });
  }

  setController(deviceId: string, part: string, id: string, passed: boolean): DeviceRecord {
    return this.#transaction(() => {
      const board = this.#existing(deviceId).parts.find((one) => one.part === part);
      if (board === undefined) throw new TaviError("NOT_FOUND", `${deviceId} has no board ${part}`);
      const others = (board.controllers ?? []).filter((one) => one !== id);
      const now = passed ? [...others, id].sort() : others;
      this.#db()
        .prepare("UPDATE tavi_device_parts SET controllers = ? WHERE device_id = ? AND part = ?")
        .run(now.length === 0 ? null : JSON.stringify(now), deviceId, part);
      // Read back through its schema: a name it refuses is not kept.
      return this.#existing(deviceId);
    });
  }

  setButton(deviceId: string, { button, say, lang, on }: DeviceButton): DeviceRecord {
    return this.#transaction(() => {
      const { buttons } = this.#existing(deviceId);
      if (buttons.length >= DEVICE_BUTTONS_MAX && !buttons.some((one) => one.button === button))
        throw new TaviError("CONFLICT", `at most ${String(DEVICE_BUTTONS_MAX)} buttons of a device ask something`);
      this.#db()
        .prepare(
          `INSERT INTO tavi_device_buttons (device_id, button, say, lang, gesture) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (device_id, button) DO UPDATE SET say = excluded.say, lang = excluded.lang, gesture = excluded.gesture`,
        )
        .run(deviceId, button, say, lang, on);
      // Read back through its schema: a question it refuses is not kept.
      return this.#existing(deviceId);
    });
  }

  clearButton(deviceId: string, button: string): DeviceRecord {
    return this.#transaction(() => {
      this.#db().prepare("DELETE FROM tavi_device_buttons WHERE device_id = ? AND button = ?").run(deviceId, button);
      return this.#existing(deviceId);
    });
  }

  partByToken(tokenSha256: string): { readonly deviceId: string; readonly part: string } | undefined {
    const row = this.#db()
      .prepare(`SELECT device_id, part FROM tavi_device_parts WHERE token_sha256 = ? AND ${NOT_RELEASED}`)
      .get(tokenSha256) as Pick<PartRow, "device_id" | "part"> | undefined;
    return row === undefined ? undefined : { deviceId: row.device_id, part: row.part };
  }

  seen(deviceId: string, part: string, now: string): void {
    this.#db()
      .prepare(`UPDATE tavi_device_parts SET seen_at = ?, gone_at = NULL WHERE device_id = ? AND part = ? AND ${NOT_RELEASED}`)
      .run(now, deviceId, part);
  }

  putTrust(tokenSha256: string, root: string): void {
    this.#db().prepare("UPDATE tavi_device_parts SET trusts = ? WHERE token_sha256 = ?").run(root, tokenSha256);
  }

  trusting(root: string): readonly { readonly deviceId: string; readonly part: string }[] {
    const rows = this.#db().prepare("SELECT device_id, part FROM tavi_device_parts WHERE trusts = ?").all(root);
    return (rows as Pick<PartRow, "device_id" | "part">[]).map((row) => ({ deviceId: row.device_id, part: row.part }));
  }

  takeManifest({ deviceId, part, digest, text, now }: TakenManifest): DeviceRecord | undefined {
    return this.#transaction(() => {
      const { manifests, parts } = this.#existing(deviceId);
      if (part !== null && !parts.some((one) => one.part === part)) throw new TaviError("NOT_FOUND", `${deviceId} has no board ${part}`);
      const kept = manifests.find((one) => one.part === part);
      const key = part ?? "";
      if (kept?.approved?.digest === digest) {
        this.#db()
          .prepare(
            "UPDATE tavi_device_manifests SET waiting_digest = NULL, waiting_text = NULL, waiting_at = NULL WHERE device_id = ? AND part = ?",
          )
          .run(deviceId, key);
        return this.#existing(deviceId);
      }
      if (kept?.waiting?.digest === digest) return this.#existing(deviceId);
      const words = text ?? this.#manifestText(digest);
      if (words === undefined) return undefined;
      this.#db()
        .prepare(
          `INSERT INTO tavi_device_manifests (device_id, part, waiting_digest, waiting_text, waiting_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (device_id, part) DO UPDATE SET waiting_digest = excluded.waiting_digest,
             waiting_text = excluded.waiting_text, waiting_at = excluded.waiting_at`,
        )
        .run(deviceId, key, digest, words, now);
      return this.#existing(deviceId);
    });
  }

  approveManifest({ deviceId, part, digest, now }: Omit<TakenManifest, "text">): DeviceRecord {
    return this.#transaction(() => {
      this.#existing(deviceId);
      const { changes } = this.#db()
        .prepare(
          `UPDATE tavi_device_manifests SET approved_digest = waiting_digest, approved_text = waiting_text, approved_at = ?,
             waiting_digest = NULL, waiting_text = NULL, waiting_at = NULL
           WHERE device_id = ? AND part = ? AND waiting_digest = ?`,
        )
        .run(now, deviceId, part ?? "", digest);
      if (changes === 0) throw new TaviError("CONFLICT", `${deviceId} has no such manifest waiting: it sent another since, or none`);
      return this.#existing(deviceId);
    });
  }

  manifests(deviceId: string): readonly DeviceManifestTexts[] {
    return (this.#db().prepare("SELECT * FROM tavi_device_manifests WHERE device_id = ? ORDER BY part").all(deviceId) as ManifestRow[]).map(
      (row) => ({ part: partOf(row), approved: row.approved_text, waiting: row.waiting_text }),
    );
  }

  units(): readonly WaitingUnit[] {
    return (this.#db().prepare("SELECT * FROM tavi_device_units ORDER BY came_at, rowid").all() as UnitRow[]).map(unitOf);
  }

  putUnit({ client, board, unit, tokenSha256, cable, now }: NewWaitingUnit): WaitingUnit {
    if (!isTokenDigest(tokenSha256)) throw new TaviError("INVALID_INPUT", "a unit is known by the digest of its token");
    const { port = null, baud = null } = cable ?? {};
    const { id, kind, store } = UnitFactsSchema.parse(unit);
    return this.#transaction(() => {
      this.#db().prepare("DELETE FROM tavi_device_units WHERE unit_id = ? OR port = ?").run(id, port);
      // A unit that has a home joins none: this one was reset. Its board's token stays, for one that only says it is that unit.
      this.#db().prepare("UPDATE tavi_device_parts SET gone_at = COALESCE(gone_at, ?) WHERE unit_id = ?").run(now, id);
      if (this.units().length >= UNITS_WAITING_MAX)
        throw new TaviError(
          "CONFLICT",
          `at most ${String(UNITS_WAITING_MAX)} units wait at once: say of one what it is to be, or decline it`,
        );
      this.#db()
        .prepare(
          `INSERT INTO tavi_device_units (unit_id, client, board, kind, store, token_sha256, came_at, seen_at, port, baud)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, client, board, kind, store, tokenSha256, now, now, port, baud);
      // Read back through its schema: what it refuses is not kept.
      return unitOf(this.#unit(id));
    });
  }

  unitByToken(tokenSha256: string, now: string): WaitingUnit | undefined {
    this.#db().prepare("UPDATE tavi_device_units SET seen_at = ? WHERE token_sha256 = ?").run(now, tokenSha256);
    const row = this.#db().prepare("SELECT * FROM tavi_device_units WHERE token_sha256 = ?").get(tokenSha256) as UnitRow | undefined;
    return row === undefined ? undefined : unitOf(row);
  }

  unitOnCable(port: string, now: string): WaitingUnit | undefined {
    this.#db().prepare("UPDATE tavi_device_units SET seen_at = ? WHERE port = ?").run(now, port);
    return this.units().find(({ cable }) => cable?.port === port);
  }

  takeUnitManifest({ unitId, digest, text, now }: Parameters<DeviceRegistryPort["takeUnitManifest"]>[0]): boolean | undefined {
    return this.#transaction(() => {
      const unit = this.units().find(({ id }) => id === unitId);
      if (unit === undefined) return undefined;
      if (unit.manifest?.digest === digest && unit.manifest.held) return true;
      const words = text ?? this.#manifestText(digest);
      this.#db()
        .prepare("UPDATE tavi_device_units SET manifest_digest = ?, manifest_text = ?, manifest_at = ? WHERE unit_id = ?")
        .run(digest, words ?? null, now, unitId);
      return words !== undefined;
    });
  }

  unitManifest(unitId: string): string | undefined {
    const row = this.#db().prepare("SELECT manifest_text FROM tavi_device_units WHERE unit_id = ?").get(unitId) as
      | Pick<UnitRow, "manifest_text">
      | undefined;
    return row?.manifest_text ?? undefined;
  }

  acceptUnit({ unitId, cameAt, device, part, replaces, approves, now }: AcceptedUnit): DeviceRecord {
    return this.#transaction(() => {
      const row = this.#unit(unitId);
      if (row.came_at !== cameAt || (approves !== undefined && row.manifest_digest !== approves))
        throw new TaviError("CONFLICT", "the unit joined again or says it is something else since: look at it again");
      const deviceId = "add" in device ? this.add(device.add, now).id : device.id;
      // Only by name: a board of the household's is never put out because another calls itself the same.
      if (replaces !== part && this.#existing(deviceId).parts.some((one) => one.part === part))
        throw new TaviError("CONFLICT", `${deviceId} has a board ${part} already`);
      const cable = cableOf(row) ?? undefined;
      // The id of one on a cable was made here, for as long as it waits: the board has none.
      this.putPart({ deviceId, part, tokenSha256: row.token_sha256, unitId: cable === undefined ? unitId : null, replaces, cable, now });
      this.#db().prepare("UPDATE tavi_device_parts SET seen_at = ? WHERE device_id = ? AND part = ?").run(row.seen_at, deviceId, part);
      const { manifest_digest: digest, manifest_text: text } = row;
      if (digest !== null && text !== null) {
        const taken = this.takeManifest({ deviceId, part, digest, text, now });
        // One like the board whose place it takes is approved already.
        const waits = taken?.manifests.some((one) => one.part === part && one.waiting?.digest === digest) === true;
        if (waits && approves === digest) this.approveManifest({ deviceId, part, digest, now });
      }
      return this.#existing(deviceId);
    });
  }

  removeUnit(unitId: string, now: string): boolean {
    return this.#transaction(() => {
      this.#noteReleased("SELECT token_sha256, ? FROM tavi_device_units WHERE unit_id = ? AND port IS NULL", now, unitId);
      return this.#db().prepare("DELETE FROM tavi_device_units WHERE unit_id = ?").run(unitId).changes > 0;
    });
  }

  released(tokenSha256: string): boolean {
    return this.#db().prepare("SELECT 1 FROM tavi_device_released WHERE token_sha256 = ?").get(tokenSha256) !== undefined;
  }

  leave(tokenSha256: string, now: string): LeftUnit | undefined {
    return this.#transaction(() => {
      const waiting = this.#db().prepare("SELECT unit_id FROM tavi_device_units WHERE token_sha256 = ?").get(tokenSha256) as
        | Pick<UnitRow, "unit_id">
        | undefined;
      if (waiting !== undefined) {
        this.removeUnit(waiting.unit_id, now);
        return { unitId: waiting.unit_id };
      }
      const board = this.partByToken(tokenSha256);
      if (board === undefined || this.#release(board.deviceId, board.part, now) === 0) return undefined;
      this.#db().prepare("UPDATE tavi_device_parts SET gone_at = COALESCE(gone_at, ?) WHERE token_sha256 = ?").run(now, tokenSha256);
      return { device: this.#existing(board.deviceId) };
    });
  }

  left(): readonly { readonly deviceId: string; readonly part: string }[] {
    const rows = this.#db()
      .prepare(`SELECT device_id, part FROM tavi_device_parts WHERE gone_at IS NOT NULL AND NOT (${NOT_RELEASED})`)
      .all();
    return (rows as Pick<PartRow, "device_id" | "part">[]).map((row) => ({ deviceId: row.device_id, part: row.part }));
  }

  /** Notes that the unit of a board, when it has one and it is not `stays`, is to be told that it was released. */
  #release(deviceId: string, part: string, now: string, stays: string | null = null): number {
    return this.#noteReleased(
      "SELECT token_sha256, ? FROM tavi_device_parts WHERE device_id = ? AND part = ? AND unit_id IS NOT NULL AND unit_id IS NOT ?",
      now,
      deviceId,
      part,
      stays,
    );
  }

  /** Keeps the last ones only: a unit that was let go and never dials again is most often broken or sold. */
  #noteReleased(tokens: string, ...values: readonly (string | null)[]): number {
    const { changes } = this.#db()
      .prepare(`INSERT OR REPLACE INTO tavi_device_released (token_sha256, released_at) ${tokens}`)
      .run(...values);
    this.#db()
      .prepare(
        `DELETE FROM tavi_device_released WHERE rowid NOT IN (SELECT rowid FROM tavi_device_released ORDER BY rowid DESC LIMIT ?)
           AND token_sha256 NOT IN (SELECT token_sha256 FROM tavi_device_parts)`,
      )
      .run(RELEASED_MAX);
    return changes;
  }

  #unit(unitId: string): UnitRow {
    const row = this.#db().prepare("SELECT * FROM tavi_device_units WHERE unit_id = ?").get(unitId) as UnitRow | undefined;
    if (row === undefined) throw new TaviError("NOT_FOUND", `no unit ${unitId} waits: see tavi device waiting`);
    return row;
  }

  /** The text of a manifest that any device sent, or a unit that waits: one model's is the same on every unit. */
  #manifestText(digest: string): string | undefined {
    const row = this.#db()
      .prepare(
        `SELECT CASE WHEN approved_digest = ? THEN approved_text ELSE waiting_text END AS text
         FROM tavi_device_manifests WHERE approved_digest = ? OR waiting_digest = ?
         UNION ALL
         SELECT manifest_text FROM tavi_device_units WHERE manifest_digest = ? AND manifest_text IS NOT NULL LIMIT 1`,
      )
      .get(digest, digest, digest, digest) as { readonly text: string } | undefined;
    return row?.text;
  }

  /** Takes a board out with its manifest, its settings and what it last said; false when there was none of that name. */
  #dropPart(deviceId: string, part: string): boolean {
    for (const table of ["tavi_device_manifests", "tavi_device_settings", "tavi_device_fault_levels", ...SAID])
      this.#db().prepare(`DELETE FROM ${table} WHERE device_id = ? AND part = ?`).run(deviceId, part);
    return this.#db().prepare("DELETE FROM tavi_device_parts WHERE device_id = ? AND part = ?").run(deviceId, part).changes > 0;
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
