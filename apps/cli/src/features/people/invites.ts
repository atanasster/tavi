import { randomBytes } from "node:crypto";

import {
  personNameKey,
  TaviError,
  type InviteForPerson,
  type LinkLook,
  type PeopleRepositoryPort,
  type Person,
  type PersonRole,
  type SignInDevice,
  type SignInEnterResult,
} from "@tavi/contracts";
import { serialLock, sha256Hex } from "@tavi/node-kit";

import { refuseKeyed, type IpcRefusal } from "../../shared/ipc-decisions.js";
import { hashPassword, passwordRefusal } from "./passwords.js";
import type { SignIns } from "./sign-ins.js";

/**
 * Invites: links that each make one account, once.
 *
 * A link's token is said when it is made and never again; the database holds its digest. Whoever opens the link chooses
 * their own password, so nobody else ever knew it.
 */

const INVITE_MS = 7 * 24 * 60 * 60_000;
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

export interface Invites {
  /** Someone new, or someone Tavi knows from a channel by that name, who then keeps what is theirs. */
  readonly make: (
    person: { readonly name: string; readonly role: PersonRole },
    by: Person,
  ) => Promise<{ readonly invite: InviteForPerson; readonly token: string } | IpcRefusal>;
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
}

export function createInvites({ people, workspaceId, signIns, now, newId, onPeople }: InvitesOptions): Invites {
  /** One at a time, so two at once do not each make one for the same name. */
  const alone = serialLock();
  const stamp = (at: number = now()): string => new Date(at).toISOString();

  const list = async (): Promise<readonly InviteForPerson[]> =>
    (await people.openInvites(workspaceId, stamp())).filter((one) => one.kind === "invite");

  /** The invite a token is, or why it is none now. */
  const find = async (token: string): Promise<InviteForPerson | IpcRefusal> => {
    const found = await people.inviteByToken(sha256Hex(token));
    if (found === undefined || found.workspaceId !== workspaceId || found.kind !== "invite")
      return refuseKeyed("NOT_FOUND", "error.people.linkUnknown");
    if (found.usedAt !== null) return refuseKeyed("CONFLICT", "error.people.linkUsed");
    if (Date.parse(found.expiresAt) <= now()) return refuseKeyed("CONFLICT", "error.people.linkExpired");
    // Whom it is for has an account by now, or was removed.
    if (found.principalId !== null && (await people.get(workspaceId, found.principalId))?.state !== "no-sign-in")
      return refuseKeyed("CONFLICT", "error.people.linkUsed");
    const { workspaceId: _workspace, ...invite } = found;
    return invite;
  };

  const nameTaken = (name: string): IpcRefusal => refuseKeyed("CONFLICT", "error.people.nameTaken", { name });

  return {
    make: async ({ name, role }, by) =>
      await alone(async () => {
        const known = await people.byName(workspaceId, name);
        if (known !== undefined && (known.primary || known.state !== "no-sign-in")) return nameTaken(known.name);
        if ((await list()).some((one) => personNameKey(one.name) === personNameKey(name)))
          return refuseKeyed("CONFLICT", "error.people.invitePending", { name });
        const token = randomBytes(TOKEN_BYTES).toString("base64url");
        const invite = {
          kind: "invite",
          id: newId("invite"),
          principalId: known?.principalId ?? null,
          name,
          role,
          createdBy: by.principalId,
          createdAt: stamp(),
          expiresAt: stamp(now() + INVITE_MS),
        } as const;
        await people.addInvite({ workspaceId, tokenSha256: sha256Hex(token), invite });
        return { invite: { ...invite, usedAt: null }, token };
      }),

    list,

    cancel: async (inviteId) =>
      (await list()).some((one) => one.id === inviteId) && (await people.cancelInvite(workspaceId, inviteId, stamp())),

    look: async (token) => {
      const invite = await find(token);
      if ("ok" in invite) return invite;
      const by = await people.get(workspaceId, invite.createdBy);
      return {
        name: invite.name,
        expiresAt: invite.expiresAt,
        ...(by === undefined || by.state === "removed" ? {} : { invitedBy: by.name }),
      };
    },

    join: async ({ token, name, password, keep, device }) => {
      const invite = await find(token);
      if ("ok" in invite) return invite;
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
      if (person === undefined) {
        // Used, cancelled or run out meanwhile: said as it is now.
        const now = await find(token);
        return "ok" in now ? now : refuseKeyed("CONFLICT", "error.people.linkUsed");
      }
      await onPeople?.();
      return await signIns.begin(person, { keep, device });
    },
  };
}
