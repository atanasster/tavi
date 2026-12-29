import {
  InviteSchema,
  isHousehold,
  PersonNameSchema,
  personNameKey,
  PersonSchema,
  SignInSchema,
  TaviError,
  type Invite,
  type Person,
  type PersonChange,
  type PersonRef,
  type PersonRole,
  type PersonState,
  type SignIn,
  type StoredInvite,
  type StoredSignIn,
} from "@tavi/contracts";

import type { PeopleRepositoryPort } from "../internal-contracts.js";
import type { Database } from "../sqlite-loader.js";
import { forgetUnknownPeople, nameBindings } from "./bound-people.js";
import { passSharedChats } from "./shared-chats.js";

interface PersonRow {
  readonly principal_id: string;
  readonly name: string;
  readonly role: string;
  readonly is_primary: number;
  readonly state: string;
  readonly language: string | null;
  readonly timezone: string | null;
  readonly created_at: string;
  readonly removed_at: string | null;
}

interface SignInRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly principal_id: string;
  readonly label: string;
  readonly via: string;
  readonly keep: number;
  readonly created_at: string;
  readonly last_seen_at: string;
  readonly expires_at: string;
  readonly ended_at: string | null;
}

interface InviteRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly kind: string;
  readonly principal_id: string | null;
  readonly name: string | null;
  readonly role: string | null;
  readonly created_by: string;
  readonly created_at: string;
  readonly expires_at: string;
  readonly used_at: string | null;
}

const toPerson = (row: PersonRow): Person =>
  PersonSchema.parse({
    principalId: row.principal_id,
    name: row.name,
    role: row.role,
    primary: row.is_primary === 1,
    state: row.state,
    language: row.language,
    timezone: row.timezone,
    createdAt: row.created_at,
    removedAt: row.removed_at,
  });

const toSignIn = (row: SignInRow): StoredSignIn => ({
  ...SignInSchema.parse({
    id: row.id,
    principalId: row.principal_id,
    label: row.label,
    via: row.via,
    keep: row.keep === 1,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    expiresAt: row.expires_at,
    endedAt: row.ended_at,
  }),
  workspaceId: row.workspace_id,
});

const toInvite = (row: InviteRow): Invite =>
  InviteSchema.parse({
    id: row.id,
    kind: row.kind,
    principalId: row.principal_id,
    name: row.name,
    role: row.role,
    createdBy: row.created_by,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    usedAt: row.used_at,
  });

/** A write SQLite refused because a row like it is there: the principal is looked up first, so it is the name. */
const isTaken = (error: unknown): boolean =>
  error instanceof Error && (error as { readonly code?: unknown }).code === "SQLITE_CONSTRAINT_UNIQUE";

const LIVE = "ended_at IS NULL AND expires_at > ?";

/** The household's people, their sign-ins, and the links that make them. */
export class SqlitePeopleRepository implements PeopleRepositoryPort {
  readonly #db: () => Database;

  constructor(db: () => Database) {
    this.#db = db;
  }

  list(workspaceId: string, options: { readonly removed?: boolean } = {}): readonly Person[] {
    const rows = this.#db()
      .prepare(
        `SELECT * FROM tavi_people WHERE workspace_id = ?${options.removed === true ? "" : " AND removed_at IS NULL"}
          ORDER BY is_primary DESC, created_at, principal_id`,
      )
      .all(workspaceId) as PersonRow[];
    return rows.map(toPerson);
  }

  get(workspaceId: string, principalId: string): Person | undefined {
    const row = this.#db().prepare("SELECT * FROM tavi_people WHERE workspace_id = ? AND principal_id = ?").get(workspaceId, principalId) as
      | PersonRow
      | undefined;
    return row === undefined ? undefined : toPerson(row);
  }

  byName(workspaceId: string, name: string): Person | undefined {
    const row = this.#db()
      .prepare("SELECT * FROM tavi_people WHERE workspace_id = ? AND name_key = ? AND removed_at IS NULL")
      .get(workspaceId, personNameKey(name)) as PersonRow | undefined;
    return row === undefined ? undefined : toPerson(row);
  }

  add(person: PersonRef & { readonly name: string; readonly role: PersonRole; readonly state: PersonState; readonly now: string }): Person {
    const name = PersonNameSchema.parse(person.name);
    if (isHousehold(person.principalId)) throw new TaviError("INVALID_INPUT", `the id ${person.principalId} is everybody's at home`);
    if (this.get(person.workspaceId, person.principalId) !== undefined)
      throw new TaviError("CONFLICT", `${person.principalId} is already a person of workspace ${person.workspaceId}`);
    this.#write(name, () =>
      this.#db()
        .prepare(
          `INSERT INTO tavi_people (workspace_id, principal_id, name, name_key, role, is_primary, state, created_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
        )
        .run(person.workspaceId, person.principalId, name, personNameKey(name), person.role, person.state, person.now),
    );
    return this.#existing(person);
  }

  update(ref: PersonRef, change: PersonChange): Person {
    const current = this.#existing(ref);
    // Checked whole before it is stored: a change that makes no person is refused here, not at the next read.
    const next = PersonSchema.parse({
      ...current,
      ...Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)),
    });
    if (next.primary && (next.role !== "admin" || next.state === "removed"))
      throw new TaviError("CONFLICT", "the main admin can be neither removed nor made a member");
    if ((next.state === "removed") !== (next.removedAt !== null))
      throw new TaviError("INVALID_INPUT", "a person is removed at a time, and only a removed one has it");
    const db = this.#db();
    // Whoever has an account goes by its name on their channels too.
    const renamed = next.state === "active" && (current.state !== "active" || next.name !== current.name);
    db.transaction(() => {
      this.#write(next.name, () =>
        db
          .prepare(
            `UPDATE tavi_people SET name = ?, name_key = ?, role = ?, state = ?, language = ?, timezone = ?, removed_at = ?
            WHERE workspace_id = ? AND principal_id = ?`,
          )
          .run(
            next.name,
            personNameKey(next.name),
            next.role,
            next.state,
            next.language,
            next.timezone,
            next.removedAt,
            ref.workspaceId,
            ref.principalId,
          ),
      );
      if (renamed) nameBindings(db, ref.workspaceId, ref.principalId, next.name);
    })();
    return next;
  }

  passwordOf(ref: PersonRef): string | undefined {
    const row = this.#db()
      .prepare("SELECT password FROM tavi_people WHERE workspace_id = ? AND principal_id = ? AND removed_at IS NULL")
      .get(ref.workspaceId, ref.principalId) as { readonly password: string | null } | undefined;
    return row?.password ?? undefined;
  }

  rehashPassword(ref: PersonRef, from: string, to: string): boolean {
    return (
      this.#db()
        .prepare("UPDATE tavi_people SET password = ? WHERE workspace_id = ? AND principal_id = ? AND password = ? AND removed_at IS NULL")
        .run(to, ref.workspaceId, ref.principalId, from).changes > 0
    );
  }

  changePassword(
    ref: PersonRef,
    change: { readonly hash: string; readonly now: string; readonly instead?: string; readonly except?: string; readonly link?: string },
  ): readonly string[] | undefined {
    const db = this.#db();
    return db.transaction(() => {
      if (change.instead !== undefined && this.passwordOf(ref) !== change.instead) return undefined;
      if (change.link !== undefined && !this.#isResetOf(ref, change.link, change.now)) return undefined;
      db.prepare(
        "UPDATE tavi_invites SET used_at = ? WHERE workspace_id = ? AND principal_id = ? AND kind = 'reset' AND used_at IS NULL",
      ).run(change.now, ref.workspaceId, ref.principalId);
      const written = db
        .prepare("UPDATE tavi_people SET password = ?, state = 'active' WHERE workspace_id = ? AND principal_id = ? AND removed_at IS NULL")
        .run(change.hash, ref.workspaceId, ref.principalId);
      if (written.changes === 0) throw notHere(ref);
      return this.endSignInsOf(ref, change.now, change.except);
    })();
  }

  changeStanding(
    ref: PersonRef,
    change: { readonly role: PersonRole } | { readonly removed: true },
    now: string,
    by: string,
  ): readonly string[] | undefined {
    const db = this.#db();
    return db.transaction(() => {
      if (!this.#isAdmin({ workspaceId: ref.workspaceId, principalId: by })) return undefined;
      this.update(ref, "role" in change ? { role: change.role } : { state: "removed", removedAt: now });
      db.prepare(
        "UPDATE tavi_invites SET used_at = ? WHERE workspace_id = ? AND (principal_id = ? OR created_by = ?) AND used_at IS NULL",
      ).run(now, ref.workspaceId, ref.principalId, ref.principalId);
      // One who is no admin any more reaches no device, and is asked about afresh if they are one again.
      if ("removed" in change || change.role === "member")
        db.prepare("DELETE FROM tavi_permits WHERE holder_kind = 'person' AND holder_id = ?").run(ref.principalId);
      if ("removed" in change) {
        this.#keepSentFiles(ref);
        db.prepare("DELETE FROM tavi_messaging_identity_bindings WHERE workspace_id = ? AND principal_id = ?").run(
          ref.workspaceId,
          ref.principalId,
        );
        passSharedChats(db, ref);
      }
      return this.endSignInsOf(ref, now);
    })();
  }

  addSignIn(input: { readonly workspaceId: string; readonly tokenSha256: string; readonly signIn: Omit<SignIn, "endedAt"> }): void {
    const value = SignInSchema.omit({ endedAt: true }).parse(input.signIn);
    this.#db()
      .prepare(
        `INSERT INTO tavi_sign_ins (id, token_sha256, workspace_id, principal_id, label, via, keep, created_at, last_seen_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        value.id,
        input.tokenSha256,
        input.workspaceId,
        value.principalId,
        value.label,
        value.via,
        value.keep ? 1 : 0,
        value.createdAt,
        value.lastSeenAt,
        value.expiresAt,
      );
  }

  signInByToken(tokenSha256: string, now: string): StoredSignIn | undefined {
    const row = this.#db().prepare(`SELECT * FROM tavi_sign_ins WHERE token_sha256 = ? AND ${LIVE}`).get(tokenSha256, now) as
      | SignInRow
      | undefined;
    return row === undefined ? undefined : toSignIn(row);
  }

  liveSignIns(now: string, ref?: PersonRef): readonly StoredSignIn[] {
    const rows = (
      ref === undefined
        ? this.#db().prepare(`SELECT * FROM tavi_sign_ins WHERE ${LIVE} ORDER BY last_seen_at DESC, id`).all(now)
        : this.#db()
            .prepare(`SELECT * FROM tavi_sign_ins WHERE workspace_id = ? AND principal_id = ? AND ${LIVE} ORDER BY last_seen_at DESC, id`)
            .all(ref.workspaceId, ref.principalId, now)
    ) as SignInRow[];
    return rows.map(toSignIn);
  }

  touchSignIn(id: string, at: { readonly lastSeenAt: string; readonly expiresAt: string }): boolean {
    return (
      this.#db()
        .prepare(`UPDATE tavi_sign_ins SET last_seen_at = ?, expires_at = ? WHERE id = ? AND ${LIVE}`)
        .run(at.lastSeenAt, at.expiresAt, id, at.lastSeenAt).changes > 0
    );
  }

  endSignIn(id: string, now: string): boolean {
    return this.#db().prepare("UPDATE tavi_sign_ins SET ended_at = ? WHERE id = ? AND ended_at IS NULL").run(now, id).changes > 0;
  }

  endSignInsOf(ref: PersonRef, now: string, except?: string): readonly string[] {
    const rows = this.#db()
      .prepare(
        "UPDATE tavi_sign_ins SET ended_at = ? WHERE workspace_id = ? AND principal_id = ? AND ended_at IS NULL AND id IS NOT ? RETURNING id",
      )
      .all(now, ref.workspaceId, ref.principalId, except ?? null) as { readonly id: string }[];
    return rows.map((row) => row.id);
  }

  addInvite(input: {
    readonly workspaceId: string;
    readonly tokenSha256: string;
    readonly invite: Omit<Invite, "usedAt">;
    readonly replaces?: string;
  }): boolean {
    const value = InviteSchema.parse({ ...input.invite, usedAt: null });
    const db = this.#db();
    return db.transaction(() => {
      const by = { workspaceId: input.workspaceId, principalId: value.createdBy };
      if (!this.#isAdmin(by)) return false;
      if (input.replaces !== undefined) this.#useUp(input.workspaceId, input.replaces, value.createdAt);
      // Allowed on a channel by that name since the invite was asked for: it is theirs.
      const named = value.kind === "invite" && value.principalId === null ? this.byName(input.workspaceId, value.name) : undefined;
      const known = named?.state === "no-sign-in" && !named.primary ? named.principalId : null;
      db.prepare(
        `INSERT INTO tavi_invites (id, token_sha256, workspace_id, kind, principal_id, name, role, created_by, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        value.id,
        input.tokenSha256,
        input.workspaceId,
        value.kind,
        value.principalId ?? known,
        value.name,
        value.role,
        value.createdBy,
        value.createdAt,
        value.expiresAt,
      );
      return true;
    })();
  }

  inviteByToken(tokenSha256: string): StoredInvite | undefined {
    const row = this.#db().prepare("SELECT * FROM tavi_invites WHERE token_sha256 = ?").get(tokenSha256) as InviteRow | undefined;
    return row === undefined ? undefined : { ...toInvite(row), workspaceId: row.workspace_id };
  }

  openInvites(workspaceId: string, now: string): readonly Invite[] {
    const rows = this.#db()
      .prepare("SELECT * FROM tavi_invites WHERE workspace_id = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC, id")
      .all(workspaceId, now) as InviteRow[];
    return rows.map(toInvite);
  }

  consumeInvite(tokenSha256: string, now: string): StoredInvite | undefined {
    // One statement, so of two that ask at once the second finds it used.
    const row = this.#db()
      .prepare("UPDATE tavi_invites SET used_at = ? WHERE token_sha256 = ? AND used_at IS NULL AND expires_at > ? RETURNING *")
      .get(now, tokenSha256, now) as InviteRow | undefined;
    return row === undefined ? undefined : { ...toInvite(row), workspaceId: row.workspace_id };
  }

  acceptInvite(
    tokenSha256: string,
    account: { readonly name: string; readonly hash: string; readonly principalId: string; readonly now: string },
  ): Person | undefined {
    const { name, hash, now } = account;
    return this.#db().transaction(() => {
      const invite = this.consumeInvite(tokenSha256, now);
      if (invite === undefined) return undefined;
      // Thrown, so the link is not used up.
      if (invite.kind !== "invite") throw new TaviError("INVALID_INPUT", `a ${invite.kind} link makes no account`);
      const { workspaceId, role } = invite;
      const ref = { workspaceId, principalId: invite.principalId ?? account.principalId };
      if (invite.principalId === null) {
        this.add({ ...ref, name, role, state: "active", now });
        // The link has their name in it: it is theirs from now on.
        this.#db().prepare("UPDATE tavi_invites SET principal_id = ? WHERE id = ?").run(ref.principalId, invite.id);
      } else {
        // They have an account by now, or were removed: the link is over, and changes nothing of theirs.
        if (this.#existing(ref).state !== "no-sign-in") return undefined;
        this.update(ref, { name, role, state: "active" });
      }
      this.changePassword(ref, { hash, now });
      return this.#existing(ref);
    })();
  }

  cancelInvite(workspaceId: string, id: string, now: string): boolean {
    return this.#db().transaction(() => {
      const principalId = this.#useUp(workspaceId, id, now);
      if (principalId === undefined) return false;
      if (principalId !== null) forgetUnknownPeople(this.#db(), workspaceId, now, principalId);
      return true;
    })();
  }

  forgetUnknown(workspaceId: string, now: string): number {
    return forgetUnknownPeople(this.#db(), workspaceId, now);
  }

  /** Uses a link up, and answers whom it was for: `null` for somebody not known here, nothing when it was not good. */
  #useUp(workspaceId: string, id: string, now: string): string | null | undefined {
    const row = this.#db()
      .prepare("UPDATE tavi_invites SET used_at = ? WHERE workspace_id = ? AND id = ? AND used_at IS NULL RETURNING principal_id")
      .get(now, workspaceId, id) as Pick<InviteRow, "principal_id"> | undefined;
    return row?.principal_id;
  }

  /** Names the person in the files they sent that no chat took: until now their account on a channel said whose those are. */
  #keepSentFiles({ workspaceId, principalId }: PersonRef): void {
    const sentBy = `SELECT 'member:' || connection_id || ':' || external_sender_id FROM tavi_messaging_identity_bindings
      WHERE workspace_id = @workspaceId AND principal_id = @principalId`;
    const principals = "json_each(CASE WHEN json_valid(label_json) THEN label_json ELSE '{}' END, '$.principals')";
    this.#db()
      .prepare(
        `UPDATE tavi_artifacts SET label_json = json_set(label_json, '$.principals',
           json((SELECT json_group_array(CASE WHEN value IN (${sentBy}) THEN @principalId ELSE value END) FROM ${principals})))
          WHERE workspace_id = @workspaceId AND run_id IS NULL AND EXISTS (SELECT 1 FROM ${principals} WHERE value IN (${sentBy}))`,
      )
      .run({ workspaceId, principalId });
  }

  #isAdmin(ref: PersonRef): boolean {
    const person = this.get(ref.workspaceId, ref.principalId);
    return person?.role === "admin" && person.state !== "removed";
  }

  #isResetOf(ref: PersonRef, tokenSha256: string, now: string): boolean {
    const link = this.inviteByToken(tokenSha256);
    return (
      link?.kind === "reset" &&
      link.workspaceId === ref.workspaceId &&
      link.principalId === ref.principalId &&
      link.usedAt === null &&
      link.expiresAt > now
    );
  }

  #existing(ref: PersonRef): Person {
    const person = this.get(ref.workspaceId, ref.principalId);
    if (person === undefined) throw notHere(ref);
    return person;
  }

  #write(name: string, write: () => unknown): void {
    try {
      write();
    } catch (error) {
      if (isTaken(error)) throw new TaviError("CONFLICT", `there is already a person called ${name} here`, { cause: error });
      throw error;
    }
  }
}

const notHere = (ref: PersonRef): TaviError => new TaviError("NOT_FOUND", `no person ${ref.principalId} in workspace ${ref.workspaceId}`);
