import type { Invite, Person, PersonRole, PersonState, SignIn } from "./people.js";
import type { AsyncRepository } from "./persistence-types.js";

/**
 * The household's people, their sign-ins and the links that make them, as the database keeps them.
 *
 * No secret comes back out: a token is looked up by its digest, and only `passwordOf` answers a password's hash, for
 * the one place that checks it. A time is always the caller's, so a test's clock and the owner's are one.
 */

/** What may change about a person: only the fields given do. */
export interface PersonChange {
  readonly name?: string;
  readonly role?: PersonRole;
  readonly state?: PersonState;
  readonly language?: Person["language"];
  readonly timezone?: Person["timezone"];
  readonly removedAt?: Person["removedAt"];
}

/** One person of one workspace. */
export interface PersonRef {
  readonly workspaceId: string;
  readonly principalId: string;
}

interface PeopleRepositoryPortDefinition {
  /** Everyone, the main admin first, then by when they were added; those removed only when asked for. */
  list(workspaceId: string, options?: { readonly removed?: boolean }): readonly Person[];
  get(workspaceId: string, principalId: string): Person | undefined;
  /** The person a typed name means, however it is spelled; never one who was removed. */
  byName(workspaceId: string, name: string): Person | undefined;
  /** Add a person. `CONFLICT` when the name is somebody's here, or the principal already has a row. */
  add(person: PersonRef & { readonly name: string; readonly role: PersonRole; readonly state: PersonState; readonly now: string }): Person;
  /**
   * Change a person. `NOT_FOUND` for one that is not here; `CONFLICT` for a name somebody else has, and for removing the
   * main admin or making them a member; `INVALID_INPUT` for a removal without its time, or the time without one.
   */
  update(ref: PersonRef, change: PersonChange): Person;
  /** The stored password hash; nothing for a person with none, or not here. */
  passwordOf(ref: PersonRef): string | undefined;
  /** Store the same password's hash at another cost, in the place of the one it was checked against; false when that has changed. */
  rehashPassword(ref: PersonRef, from: string, to: string): boolean;
  /**
   * Give a person a new password, all or nothing: they can sign in, and every sign-in of theirs but `except` is over.
   * Every reset link of theirs is void. Answers which sign-ins ended; nothing, and nothing changed, when their hash is no
   * longer `instead`, or the reset link of this digest (`link`) is not theirs to use any more. `NOT_FOUND` for a person that is not here.
   */
  changePassword(
    ref: PersonRef,
    change: { readonly hash: string; readonly now: string; readonly instead?: string; readonly except?: string; readonly link?: string },
  ): readonly string[] | undefined;
  /**
   * Give a person another role, or take them out, all or nothing: every sign-in of theirs is over, every link for them or
   * made by them is void, and one taken out is bound to no channel, is in nobody else's chat, and leaves the chats they
   * shared to the people in them. Answers which sign-ins ended; nothing, and nothing
   * changed, when `by`, the principal who asks, is no admin here any more. Refused as `update` is.
   */
  changeStanding(
    ref: PersonRef,
    change: { readonly role: PersonRole } | { readonly removed: true },
    now: string,
    by: string,
  ): readonly string[] | undefined;

  /** Keep a new sign-in under its token's SHA-256. */
  addSignIn(input: { readonly workspaceId: string; readonly tokenSha256: string; readonly signIn: Omit<SignIn, "endedAt"> }): void;
  /** The live sign-in a token's digest belongs to, with its workspace. */
  signInByToken(tokenSha256: string, now: string): StoredSignIn | undefined;
  /** Every live sign-in, the newest used first: a person's, or everybody's. */
  liveSignIns(now: string, ref?: PersonRef): readonly StoredSignIn[];
  /** Record a use and the end it moves to; false when it ended meanwhile. */
  touchSignIn(id: string, at: { readonly lastSeenAt: string; readonly expiresAt: string }): boolean;
  /** End one; false when it had ended. */
  endSignIn(id: string, now: string): boolean;
  /** End a person's sign-ins but `except`, and answer which. */
  endSignInsOf(ref: PersonRef, now: string, except?: string): readonly string[];

  /**
   * Keep a new link under its token's SHA-256. False, and nothing kept, when whoever makes it (`createdBy`) is not here
   * any more, or is no admin and the link is not one that signs in a device of their own.
   */
  addInvite(input: {
    readonly workspaceId: string;
    readonly tokenSha256: string;
    readonly invite: Omit<Invite, "usedAt">;
    /** A link this one takes the place of: withdrawn with it, or not at all. */
    readonly replaces?: string;
  }): boolean;
  /** The link a token's digest belongs to, used or past its time included: which it is, is the reader's to say. */
  inviteByToken(tokenSha256: string): StoredInvite | undefined;
  /** The links still good, the newest first. */
  openInvites(workspaceId: string, now: string): readonly Invite[];
  /** Use a link up. It answers for one caller only, however many ask at once: nothing once it is used, cancelled or past. */
  consumeInvite(tokenSha256: string, now: string): StoredInvite | undefined;
  /**
   * Use an invite up and make its account, all or nothing: someone new under `principalId`, or whom the invite names,
   * who keeps their own. Nothing once it is used, cancelled or past, or whom it names has an account or was removed;
   * `CONFLICT`, and the link still good, when the name is somebody else's here.
   */
  acceptInvite(
    tokenSha256: string,
    account: { readonly name: string; readonly hash: string; readonly principalId: string; readonly now: string },
  ): Person | undefined;
  /** Withdraw a link, and forget whom only it knew; false when it was already used, or is not here. */
  cancelInvite(workspaceId: string, id: string, now: string): boolean;
  /** Forget everybody nothing knows any more: no account, no link still good and no sender. Answers how many. */
  forgetUnknown(workspaceId: string, now: string): number;
}

export interface StoredSignIn extends SignIn {
  readonly workspaceId: string;
}
export type StoredInvite = Invite & { readonly workspaceId: string };

export type PeopleRepositoryPort = AsyncRepository<PeopleRepositoryPortDefinition>;
