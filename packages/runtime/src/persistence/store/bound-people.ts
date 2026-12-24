import {
  IdSchema,
  LOCAL_CONNECTION_PREFIX,
  OPERATOR_NAME_MAX,
  personNameKey,
  PersonNameSchema,
  TaviError,
  type BindingNameFrom,
  type MessagingIdentityBinding,
} from "@tavi/contracts";
import { nowTimestamp } from "@tavi/contracts/util";

import type { Database } from "../sqlite-loader.js";

/**
 * The people a messaging channel knows are the household's people: allowing a sender makes its person known, under the
 * principal the sender acts as, and an account made for them later keeps that principal, and with it what is theirs.
 */

/** The connections whose senders are a terminal's, as `GLOB` matches them. */
const LOCAL_BINDINGS = `${LOCAL_CONNECTION_PREFIX}*`;

/** The first of `names` a person may have, told apart from those `taken` (by `personNameKey`) with a number. */
export function freePersonName(names: readonly unknown[], taken: (key: string) => boolean): string {
  const base = names.map((name) => PersonNameSchema.safeParse(name)).find((name) => name.success)?.data ?? "Someone";
  let name = base;
  for (let number = 2; taken(personNameKey(name)); number += 1) {
    const suffix = ` ${String(number)}`;
    // Never half of an emoji: SQLite would store every such half as the same character.
    name = `${base.slice(0, OPERATOR_NAME_MAX - suffix.length).replace(/\p{Surrogate}$/u, "")}${suffix}`;
  }
  return name;
}

interface KnownRow {
  readonly name: string;
  readonly state: string;
  readonly is_primary: number;
}

/**
 * Makes sure the person a sender is allowed as is known here, in the caller's transaction, and answers the name the
 * binding carries: an account's own, else the one given now, else the one they go by. Refused for somebody who was
 * taken out: what they left is waiting to be erased.
 *
 * A name an admin gave says who somebody is. One the `sender` chose for themself on the platform only fills in for a name
 * nobody gave: it renames nobody, and is nobody's invite.
 */
export function knowBoundPerson(db: Database, binding: MessagingIdentityBinding, nameFrom: BindingNameFrom = "admin"): string | undefined {
  const { workspaceId, principalId, displayName } = binding;
  // A local chat's binding is a terminal's; a principal no person can have keeps working, and is nobody here.
  if (binding.connectionId.startsWith(LOCAL_CONNECTION_PREFIX) || !IdSchema.safeParse(principalId).success) return displayName;
  const known = db
    .prepare("SELECT name, state, is_primary FROM tavi_people WHERE workspace_id = ? AND principal_id = ?")
    .get(workspaceId, principalId) as KnownRow | undefined;
  if (known?.state === "removed")
    throw new TaviError("CONFLICT", `${known.name} (${principalId}) was removed from this Tavi; allow the sender as another person`);
  if (known?.state === "active") return known.name;
  if (known?.is_primary === 1) return displayName;
  const byAdmin = nameFrom === "admin";
  const invites = openInvitesWithNobody(db, binding);
  const freeName = (names: readonly unknown[]): string =>
    freePersonName(
      names,
      (key) =>
        // A name somebody else was invited by stays free for them.
        (!byAdmin && invites.some((invite) => personNameKey(invite.name) === key)) ||
        db
          .prepare("SELECT 1 FROM tavi_people WHERE workspace_id = ? AND name_key = ? AND removed_at IS NULL AND principal_id <> ?")
          .get(workspaceId, key, principalId) !== undefined,
    );
  if (known === undefined) {
    const name = freeName([displayName, principalId]);
    db.prepare(
      `INSERT INTO tavi_people (workspace_id, principal_id, name, name_key, role, is_primary, state, created_at)
       VALUES (?, ?, ?, ?, 'member', 0, 'no-sign-in', ?)`,
    ).run(workspaceId, principalId, name, personNameKey(name), binding.createdAt);
    if (byAdmin) adoptInvite(db, binding, name, invites);
    return displayName;
  }
  // Somebody nobody named goes by their principal, which needs no writing down.
  const unnamed = known.name === principalId;
  if (displayName === undefined || (!byAdmin && !unnamed)) return nameOnChannels(db, binding) ?? (unnamed ? undefined : known.name);
  const name = freeName([displayName, known.name]);
  db.prepare("UPDATE tavi_people SET name = ?, name_key = ? WHERE workspace_id = ? AND principal_id = ?").run(
    name,
    personNameKey(name),
    workspaceId,
    principalId,
  );
  if (byAdmin) adoptInvite(db, binding, name, invites);
  return displayName;
}

/** The name the person's senders carry, as it was given: `tavi_people` may tell it apart from another's with a number. */
function nameOnChannels(db: Database, { workspaceId, principalId }: MessagingIdentityBinding): string | undefined {
  return db
    .prepare(
      `SELECT display_name FROM tavi_messaging_identity_bindings
        WHERE workspace_id = ? AND principal_id = ? AND connection_id NOT GLOB ? AND display_name <> '' LIMIT 1`,
    )
    .pluck()
    .get(workspaceId, principalId, LOCAL_BINDINGS) as string | undefined;
}

interface WaitingInvite {
  readonly id: string;
  readonly name: string;
}

/** The invites still good that are for nobody known here. */
function openInvitesWithNobody(
  db: Database,
  { workspaceId, createdAt }: Pick<MessagingIdentityBinding, "workspaceId" | "createdAt">,
): readonly WaitingInvite[] {
  return db
    .prepare(
      `SELECT id, name FROM tavi_invites
        WHERE workspace_id = ? AND kind = 'invite' AND principal_id IS NULL AND used_at IS NULL AND expires_at > ?`,
    )
    .all(workspaceId, createdAt) as WaitingInvite[];
}

/**
 * An invite waiting for the name an admin just gave this person is theirs, unless they have one: an admin made both.
 * Without it the link would make a second person, and find the name taken.
 */
function adoptInvite(
  db: Database,
  { workspaceId, principalId, createdAt }: MessagingIdentityBinding,
  name: string,
  invites: readonly WaitingInvite[],
): void {
  const theirs = invites.find((invite) => personNameKey(invite.name) === personNameKey(name));
  if (theirs === undefined || hasOpenInvite(db, workspaceId, principalId, createdAt)) return;
  db.prepare("UPDATE tavi_invites SET principal_id = ? WHERE id = ?").run(principalId, theirs.id);
}

const hasOpenInvite = (db: Database, workspaceId: string, principalId: string, now: string): boolean =>
  db
    .prepare("SELECT 1 FROM tavi_invites WHERE workspace_id = ? AND principal_id = ? AND used_at IS NULL AND expires_at > ?")
    .get(workspaceId, principalId, now) !== undefined;

/** Writes a person's name to every sender allowed as them: a person has one name. */
export function nameBindings(db: Database, workspaceId: string, principalId: string, name: string | null): void {
  db.prepare("UPDATE tavi_messaging_identity_bindings SET display_name = ? WHERE workspace_id = ? AND principal_id = ?").run(
    name,
    workspaceId,
    principalId,
  );
}

/**
 * Remove identity bindings, and with them each person only they knew: someone who has an account or an invite, or whom
 * another channel still knows, stays. Answers how many bindings went.
 */
export function removeBindings(db: Database, where: string, ...values: readonly string[]): number {
  const removed = db
    .prepare(`DELETE FROM tavi_messaging_identity_bindings WHERE ${where} RETURNING workspace_id, principal_id`)
    .all(...values) as { readonly workspace_id: string; readonly principal_id: string }[];
  const now = nowTimestamp();
  for (const binding of removed) forgetUnknownPeople(db, binding.workspace_id, now, binding.principal_id);
  return removed.length;
}

/** Forgets the people nothing knows any more, or that one: no account, no invite still good at `now`, and no sender. */
export function forgetUnknownPeople(db: Database, workspaceId: string, now: string, principalId?: string): number {
  return db
    .prepare(
      `DELETE FROM tavi_people
        WHERE workspace_id = @workspaceId AND principal_id = COALESCE(@principalId, principal_id) AND is_primary = 0 AND state = 'no-sign-in'
          AND NOT EXISTS (SELECT 1 FROM tavi_invites i
            WHERE i.workspace_id = tavi_people.workspace_id AND i.principal_id = tavi_people.principal_id
              AND i.used_at IS NULL AND i.expires_at > @now)
          AND NOT EXISTS (SELECT 1 FROM tavi_messaging_identity_bindings b
            WHERE b.workspace_id = tavi_people.workspace_id AND b.principal_id = tavi_people.principal_id AND b.connection_id NOT GLOB @local)`,
    )
    .run({ workspaceId, principalId: principalId ?? null, now, local: LOCAL_BINDINGS }).changes;
}
