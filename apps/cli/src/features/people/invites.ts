import { randomBytes } from "node:crypto";

import {
  personNameKey,
  TaviError,
  type Invite,
  type InviteForPerson,
  type LinkKind,
  type LinkLook,
  type PeopleRepositoryPort,
  type Person,
  type PersonRole,
  type SignInDevice,
  type SignInEnterResult,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { serialLock, sha256Hex } from "@tavi/node-kit";

import { refuseKeyed, type IpcRefusal } from "../../shared/ipc-decisions.js";
import { hashPassword, passwordRefusal } from "./passwords.js";
import type { SignIns } from "./sign-ins.js";

/**
 * Links that each work once: an invite makes an account, a reset link sets its person's new password.
 *
 * A link's token is said when it is made and never again; the database holds its digest. Whoever opens the link chooses
 * their own password, so nobody else ever knew it.
 */

const RESET_MS = 60 * 60_000;
const INVITE_MS = 7 * 24 * RESET_MS;
const TOKEN_BYTES = 32;

export interface InvitesOptions {
  readonly people: PeopleRepositoryPort;
  readonly workspaceId: string;
  readonly signIns: SignIns;
  /** Milliseconds since the epoch. */
  readonly now: () => number;
  readonly newId: (prefix: string) => string;
  /** Told, before its person is signed in, of an account just made. */
  readonly onPeople?: () => Promise<void>;
}

/** A link just made, and its token, said this once. */
interface Made<L extends LinkForPerson> {
  readonly invite: L;
  readonly token: string;
}

export interface Invites {
  /** Someone new, or someone Tavi knows from a channel, by `personId` or that name, who then keeps what is theirs. */
  readonly make: (
    person: {
      readonly name: string;
      readonly role: PersonRole;
      readonly personId?: string | undefined;
      /** An invite of theirs whose link was lost: it stops working once this one is made. */
      readonly replaces?: string | undefined;
    },
    by: Person,
  ) => Promise<Made<InviteForPerson> | IpcRefusal>;
  /** A link for a person with an account to choose a new password with; one made before it stops working. */
  readonly makeReset: (person: Person, by: Person) => Promise<Made<ResetForPerson> | IpcRefusal>;
  /** The invites still good, the newest first. */
  readonly list: () => Promise<readonly InviteForPerson[]>;
  readonly cancel: (inviteId: string) => Promise<boolean>;
  /** What whoever holds a link is told before they answer it. */
  readonly look: (token: string) => Promise<LinkLook | IpcRefusal>;
  /** Make the account, and sign its person in on the device they opened the link on. */
  readonly join: (given: {
    readonly token: string;
    readonly name: string;
    readonly password: string;
    readonly keep: boolean;
    readonly device: SignInDevice;
  }) => Promise<SignInEnterResult | IpcRefusal>;
  /** Set the new password, and sign its person in on the device they opened the link on, out on every other. */
  readonly reset: (given: {
    readonly token: string;
    readonly password: string;
    readonly keep: boolean;
    readonly device: SignInDevice;
  }) => Promise<SignInEnterResult | IpcRefusal>;
}

type LinkForPerson = Extract<Invite, { readonly kind: LinkKind }>;
type ResetForPerson = Extract<Invite, { readonly kind: "reset" }>;

export function createInvites({ people, workspaceId, signIns, now, newId, onPeople }: InvitesOptions): Invites {
  /** One at a time, so two at once do not each make one for the same name. */
  const alone = serialLock();
  const stamp = (at: number = now()): string => new Date(at).toISOString();

  const list = async (): Promise<readonly InviteForPerson[]> =>
    (await people.openInvites(workspaceId, stamp())).filter((one) => one.kind === "invite");

  /** The link a token is, or why it is none now. */
  const find = async (token: string): Promise<LinkForPerson | IpcRefusal> => {
    const found = await people.inviteByToken(sha256Hex(token));
    if (found === undefined || found.workspaceId !== workspaceId) return unknown();
    if (found.usedAt !== null) return refuseKeyed("CONFLICT", "error.people.linkUsed");
    if (Date.parse(found.expiresAt) <= now()) return refuseKeyed("CONFLICT", "error.people.linkExpired");
    // Whom it is for has an account by now, or was removed.
    if (found.kind === "invite" && found.principalId !== null && (await people.get(workspaceId, found.principalId))?.state !== "no-sign-in")
      return refuseKeyed("CONFLICT", "error.people.linkUsed");
    const { workspaceId: _workspace, ...link } = found;
    return link;
  };
  const unknown = (): IpcRefusal => refuseKeyed("NOT_FOUND", "error.people.linkUnknown");
  /** A link that was good a moment ago, as it is now. */
  const spent = async (token: string): Promise<IpcRefusal> => {
    const now = await find(token);
    return "ok" in now ? now : refuseKeyed("CONFLICT", "error.people.linkUsed");
  };

  /** Keep a new link, and answer it with its token; refused when whoever makes it is no admin any more. */
  const keep = async <L extends Omit<LinkForPerson, "usedAt">>(
    link: L,
    replaces?: string,
  ): Promise<{ readonly invite: L & { usedAt: null }; readonly token: string } | IpcRefusal> => {
    const token = randomBytes(TOKEN_BYTES).toString("base64url");
    const invite = link as Omit<Invite, "usedAt">;
    const kept = await people.addInvite({ workspaceId, tokenSha256: sha256Hex(token), invite, ...definedOnly({ replaces }) });
    if (!kept) return refuseKeyed("NOT_AUTHORIZED", "error.people.adminOnly");
    return { invite: { ...link, usedAt: null }, token };
  };

  const nameTaken = (name: string): IpcRefusal => refuseKeyed("CONFLICT", "error.people.nameTaken", { name });

  return {
    make: async ({ name, role, personId, replaces }, by) =>
      await alone(async () => {
        const named = await people.byName(workspaceId, name);
        const known = personId === undefined ? named : await people.get(workspaceId, personId);
        if (personId !== undefined && (known === undefined || known.state === "removed"))
          return refuseKeyed("NOT_FOUND", "error.people.notHere");
        if (known !== undefined && (known.primary || known.state !== "no-sign-in")) return nameTaken(known.name);
        if (named !== undefined && named.principalId !== known?.principalId) return nameTaken(named.name);
        const waiting = (one: InviteForPerson): boolean =>
          one.id !== replaces &&
          (personNameKey(one.name) === personNameKey(name) || (known !== undefined && one.principalId === known.principalId));
        if ((await list()).some(waiting)) return refuseKeyed("CONFLICT", "error.people.invitePending", { name });
        return await keep(
          {
            kind: "invite",
            id: newId("invite"),
            principalId: known?.principalId ?? null,
            name,
            role,
            createdBy: by.principalId,
            createdAt: stamp(),
            expiresAt: stamp(now() + INVITE_MS),
          } as const,
          replaces,
        );
      }),

    makeReset: async ({ principalId }, by) =>
      await alone(async () => {
        for (const one of await people.openInvites(workspaceId, stamp()))
          if (one.kind === "reset" && one.principalId === principalId) await people.cancelInvite(workspaceId, one.id, stamp());
        return await keep({
          kind: "reset",
          id: newId("reset"),
          principalId,
          name: null,
          role: null,
          createdBy: by.principalId,
          createdAt: stamp(),
          expiresAt: stamp(now() + RESET_MS),
        } as const);
      }),

    list,

    cancel: async (inviteId) =>
      (await list()).some((one) => one.id === inviteId) && (await people.cancelInvite(workspaceId, inviteId, stamp())),

    look: async (token) => {
      const link = await find(token);
      if ("ok" in link) return link;
      const name = link.name ?? (await people.get(workspaceId, link.principalId))?.name;
      if (name === undefined) return unknown();
      const by = await people.get(workspaceId, link.createdBy);
      return {
        kind: link.kind,
        name,
        expiresAt: link.expiresAt,
        ...(by === undefined || by.state === "removed" ? {} : { invitedBy: by.name }),
      };
    },

    join: async ({ token, name, password, keep, device }) => {
      const invite = await find(token);
      if ("ok" in invite) return invite;
      if (invite.kind !== "invite") return unknown();
      const refused = passwordRefusal(password, name);
      if (refused !== undefined) return refused;
      const named = await people.byName(workspaceId, name);
      if (named !== undefined && named.principalId !== invite.principalId) return nameTaken(name);
      const hash = await hashPassword(password);
      let person: Person | undefined;
      try {
        person = await people.acceptInvite(sha256Hex(token), { name, hash, principalId: newId("person"), now: stamp() });
      } catch (error) {
        // Somebody took the name while the password was hashed; the link is still good.
        if (error instanceof TaviError && error.code === "CONFLICT") return nameTaken(name);
        throw error;
      }
      if (person === undefined) return await spent(token);
      await onPeople?.();
      return await signIns.begin(person, { keep, device });
    },

    reset: async ({ token, password, keep, device }) => {
      const link = await find(token);
      if ("ok" in link) return link;
      const person = link.kind === "reset" ? await people.get(workspaceId, link.principalId) : undefined;
      if (person?.state !== "active") return unknown();
      const refused = passwordRefusal(password, person.name);
      if (refused !== undefined) return refused;
      if (!(await signIns.setPassword(person, password, { link: sha256Hex(token) }))) return await spent(token);
      return await signIns.begin(person, { keep, device });
    },
  };
}
