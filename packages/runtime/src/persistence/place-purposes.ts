import {
  CHAT_INSTRUCTIONS_HISTORY_MAX,
  PURPOSE_PLACE_KINDS,
  TaviError,
  type HeldPlace,
  type PlacePurposeRevision,
  type PurposePlace,
  type RecordChatInstructionsInput,
} from "@tavi/contracts";

import { assertChatInstructionsBound } from "./chat-instructions.js";
import type { PlacePurposesRepositoryPort } from "./internal-contracts.js";
import type { Database } from "./sqlite-loader.js";
import { placeOf, PLACE_SQL } from "./store/sidebar.js";

interface Row {
  readonly purpose_id: string;
  readonly kind: PurposePlace["kind"];
  readonly revision: number;
  readonly text: string;
  readonly author: string;
  readonly recorded_at: string;
}

const toRevision = ({ revision, text, author, recorded_at: recordedAt }: Row): PlacePurposeRevision => ({
  revision,
  text,
  author,
  recordedAt,
});

/** The place whose purpose the turns of chat `taskId` begun now run under: none for a chat that keeps its own. */
export function purposePlaceOf(db: Database, taskId: string): HeldPlace | undefined {
  const row = db
    .prepare(`SELECT t.principal_id AS principalId, ${PLACE_SQL("t")} AS place FROM tavi_tasks t WHERE t.task_id = ?`)
    .get(taskId) as { readonly principalId: string; readonly place: string } | undefined;
  if (row === undefined) return undefined;
  const { kind, id } = placeOf(row.place);
  const known = PURPOSE_PLACE_KINDS.find((one) => one === kind);
  return known === undefined ? undefined : { kind: known, id, principalId: row.principalId };
}

/** The purpose in force of `place`, with the id that an admission pins it by. */
export const currentPurpose = (db: Database, { kind, id, principalId }: HeldPlace): Row | undefined =>
  db
    .prepare("SELECT * FROM tavi_place_purposes WHERE kind = ? AND subject_id = ? AND principal_id = ? ORDER BY revision DESC LIMIT 1")
    .get(kind, id, principalId) as Row | undefined;

/** What each device and each conversation is for, by revision, in the hands of whoever has it. */
export class SqlitePlacePurposesRepository implements PlacePurposesRepositoryPort {
  readonly #db: () => Database;
  readonly #transaction: <T>(work: () => T) => T;

  constructor(db: () => Database, transaction: <T>(work: () => T) => T) {
    this.#db = db;
    this.#transaction = transaction;
  }

  placeOf(taskId: string): HeldPlace | undefined {
    return purposePlaceOf(this.#db(), taskId);
  }

  current(place: HeldPlace): PlacePurposeRevision | undefined {
    const row = currentPurpose(this.#db(), place);
    return row === undefined ? undefined : toRevision(row);
  }

  forAdmission(admissionId: string): (PlacePurposeRevision & Pick<PurposePlace, "kind">) | undefined {
    const row = this.#db()
      .prepare("SELECT p.* FROM tavi_admissions a JOIN tavi_place_purposes p ON p.purpose_id = a.place_purpose_id WHERE a.admission_id = ?")
      .get(admissionId) as Row | undefined;
    return row === undefined ? undefined : { ...toRevision(row), kind: row.kind };
  }

  history({ kind, id, principalId }: HeldPlace, limit: number): readonly PlacePurposeRevision[] {
    if (!Number.isInteger(limit) || limit < 1) throw new TaviError("INVALID_INPUT", "A history limit is a positive integer");
    const rows = this.#db()
      .prepare("SELECT * FROM tavi_place_purposes WHERE kind = ? AND subject_id = ? AND principal_id = ? ORDER BY revision DESC LIMIT ?")
      .all(kind, id, principalId, Math.min(limit, CHAT_INSTRUCTIONS_HISTORY_MAX)) as Row[];
    return rows.map(toRevision);
  }

  record(input: HeldPlace & Omit<RecordChatInstructionsInput, "taskId">): PlacePurposeRevision {
    const { text, author, expectedRevision, now } = input;
    assertChatInstructionsBound(text, author);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
      throw new TaviError("INVALID_INPUT", "The revision a save expects is a non-negative integer");
    }
    return this.#transaction(() => {
      const current = currentPurpose(this.#db(), input)?.revision ?? 0;
      if (current !== expectedRevision) {
        throw new TaviError("CONFLICT", "The purpose changed since it was read", {
          details: { kind: input.kind, id: input.id, expectedRevision, currentRevision: current },
        });
      }
      return this.#insert(input, { revision: current + 1, text, author, recordedAt: now });
    });
  }

  handOver(place: PurposePlace, { from, to, keep }: { readonly from: string; readonly to: string; readonly keep: boolean }): void {
    this.#transaction(() => {
      const db = this.#db();
      const current = keep ? currentPurpose(db, { ...place, principalId: from }) : undefined;
      const kept = current === undefined || current.text.trim() === "" ? undefined : toRevision(current);
      // What `to` said of it stays unless other words take its place: it is there only where nobody gave the place away.
      db.prepare("DELETE FROM tavi_place_purposes WHERE kind = ? AND subject_id = ? AND (principal_id <> ? OR ?)").run(
        place.kind,
        place.id,
        to,
        kept === undefined ? 0 : 1,
      );
      if (kept !== undefined) this.#insert({ ...place, principalId: to }, kept);
    });
  }

  #insert({ kind, id, principalId }: HeldPlace, revision: PlacePurposeRevision): PlacePurposeRevision {
    this.#db()
      .prepare(
        `INSERT INTO tavi_place_purposes (purpose_id, kind, subject_id, principal_id, revision, text, author, recorded_at)
         VALUES (lower(hex(randomblob(16))), ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(kind, id, principalId, revision.revision, revision.text, revision.author, revision.recordedAt);
    return revision;
  }
}
