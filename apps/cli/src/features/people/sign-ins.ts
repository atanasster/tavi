import { randomBytes } from "node:crypto";

import {
  personNameKey,
  keyedError,
  type IpcCaller,
  type PeopleRepositoryPort,
  type Person,
  type PersonRef,
  type PersonRole,
  type ResolvedSignIn,
  type SignIn,
  type SignInDevice,
  type SignInEnterResult,
  type StoredSignIn,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { sha256Hex } from "@tavi/node-kit";

import { hashPassword, needsRehash, verifyPassword } from "./passwords.js";
import { createThrottle, type Throttle } from "./throttle.js";

/**
 * Who is signed in, on which device, and until when.
 *
 * The database holds every sign-in under its token's digest; the ones live now are held here too, because every request
 * of every page is checked against them. All that makes, uses or ends one goes through here, so the two never disagree
 * and whoever watches is told the moment one ends.
 */

const HOUR_MS = 60 * 60_000;
/** "Keep me signed in": this long from the last use. */
const KEPT_MS = 30 * 24 * HOUR_MS;
/** Otherwise this long from signing in, used or not. */
const UNKEPT_MS = 12 * HOUR_MS;
/** What asks for the password again does not within this long of signing in, or of giving it. */
const PROVEN_MS = 15 * 60_000;
/** A use is written down at most this often. */
const TOUCH_EVERY_MS = HOUR_MS;
const TOKEN_BYTES = 32;

export interface SignInsOptions {
  readonly people: PeopleRepositoryPort;
  readonly workspaceId: string;
  /** Milliseconds since the epoch. */
  readonly now: () => number;
  readonly newId: () => string;
  /** Told of a write that failed where nobody waits for it. */
  readonly onError: (message: string, error: unknown) => void;
}

/** What a name and a password came to. */
export type Entered =
  | { readonly kind: "in"; readonly result: SignInEnterResult }
  /** Wrong, for whatever reason: which one is never said. */
  | { readonly kind: "wrong" }
  | { readonly kind: "wait"; readonly forMs: number };

export interface SignIns {
  readonly enter: (input: {
    readonly name: string;
    readonly password: string;
    readonly keep: boolean;
    readonly device: SignInDevice;
  }) => Promise<Entered>;
  /** Sign a person in with no password asked: after a link that is itself the proof. */
  readonly begin: (person: Person, input: { readonly keep: boolean; readonly device: SignInDevice }) => Promise<SignInEnterResult>;
  /** The live sign-in a cookie's token is, which this counts as a use of. */
  readonly resolve: (token: string) => Promise<ResolvedSignIn | undefined>;
  /** Whether a request's caller is signed in now, as the person they are said to be; counts as a use when so. */
  readonly isLive: (caller: IpcCaller) => boolean;
  readonly list: (personId: string) => Promise<readonly SignIn[]>;
  readonly end: (signInId: string) => Promise<boolean>;
  /** End a person's sign-ins, all but `except`. */
  readonly endAll: (personId: string, except?: string) => Promise<void>;
  /**
   * Check the present password of somebody already signed in, and answer the hash it matches. Their waits are their own:
   * a stranger guessing at their name on the sign-in page does not keep them from changing it.
   */
  readonly check: (person: Person, password: string) => Promise<"wrong" | { readonly waitMs: number } | { readonly stored: string }>;
  /**
   * Whether whoever is at a sign-in is still its person: they gave their password lately, or give it now. `needed` when it
   * was a while ago and none is given, `ended` when they are signed in there no more. With `leavesMs` it holds for that long
   * from now, for what cannot ask later.
   */
  readonly confirm: (
    signInId: string,
    person: Person,
    password: string | undefined,
    leavesMs?: number,
  ) => Promise<"confirmed" | "needed" | "wrong" | "ended" | { readonly waitMs: number }>;
  /** Whose live sign-in this is. */
  readonly whose: (signInId: string) => string | undefined;
  /**
   * Give a person a new password: they can sign in with it, and every device but `except` is signed out. False, and
   * nothing changed, when their password is no longer `instead`, the hash the present one was checked against, or the
   * reset link of the digest `link` is no longer good.
   */
  readonly setPassword: (
    person: Person,
    password: string,
    options?: { readonly except?: string | undefined; readonly instead?: string; readonly link?: string },
  ) => Promise<boolean>;
  /**
   * Give a person another role, or take them out (`PeopleRepositoryPort.changeStanding`): signed out everywhere. False,
   * and nothing changed, when `by` is no admin any more.
   */
  readonly changeStanding: (
    person: Person,
    change: { readonly role: PersonRole } | { readonly removed: true },
    by: Person,
  ) => Promise<boolean>;
  /** Hear of each sign-in as it ends. Returns the way to stop. */
  readonly onEnded: (listener: (signInId: string) => void) => () => void;
  readonly close: () => void;
}

interface Live {
  readonly personId: string;
  readonly keep: boolean;
  readonly expiresAt: number;
  /** When its use was last written down. */
  readonly writtenAt: number;
  /** When its person last gave their password. */
  readonly provenAt: number;
}

export async function openSignIns(options: SignInsOptions): Promise<SignIns> {
  const { people, workspaceId, now } = options;
  const stamp = (at: number = now()): string => new Date(at).toISOString();
  const ref = (principalId: string): PersonRef => ({ workspaceId, principalId });
  const live = new Map<string, Live>();
  const listeners = new Set<(signInId: string) => void>();
  const [guesses, checks] = [createThrottle(now), createThrottle(now)];
  /** How often each person was signed out everywhere while this owner runs: a sign-in under way at the time is not kept. */
  const signedOut = new Map<string, number>();
  const signOutsOf = (personId: string): number => signedOut.get(personId) ?? 0;

  const liveOf = (stored: SignIn): Live => ({
    personId: stored.principalId,
    keep: stored.keep,
    expiresAt: Date.parse(stored.expiresAt),
    writtenAt: Date.parse(stored.lastSeenAt),
    provenAt: Date.parse(stored.createdAt),
  });
  const gone = (signInId: string): void => {
    live.delete(signInId);
    for (const listener of listeners) listener(signInId);
  };

  // A page that only listens asks for nothing, so nothing would find its sign-in past its time: this does.
  let timer: NodeJS.Timeout | undefined;
  const arm = (): void => {
    clearTimeout(timer);
    timer = undefined;
    if (live.size === 0) return;
    const next = Math.min(...[...live.values()].map((one) => one.expiresAt));
    // At least hourly: a clock that was stepped is noticed, and a timer holds no longer than 24 days.
    timer = setTimeout(sweep, Math.min(Math.max(next - now(), 0) + 1, HOUR_MS));
    timer.unref();
  };
  const sweep = (): void => {
    const at = now();
    for (const [id, one] of live) if (one.expiresAt <= at) gone(id);
    arm();
  };

  for (const stored of await people.liveSignIns(stamp())) if (stored.workspaceId === workspaceId) live.set(stored.id, liveOf(stored));
  arm();

  /** Note a use: at most hourly in the database, and a kept sign-in's end moves with it. */
  const use = (signInId: string, one: Live): Live => {
    const at = now();
    if (at - one.writtenAt < TOUCH_EVERY_MS) return one;
    const next = { ...one, writtenAt: at, expiresAt: one.keep ? at + KEPT_MS : one.expiresAt };
    live.set(signInId, next);
    people.touchSignIn(signInId, { lastSeenAt: stamp(at), expiresAt: stamp(next.expiresAt) }).catch((error: unknown) => {
      options.onError("a sign-in's use could not be written down", error);
    });
    return next;
  };

  const resolved = (signInId: string, one: Live, name: string): ResolvedSignIn => ({
    signInId,
    personId: one.personId,
    name,
    keep: one.keep,
    expiresAt: one.expiresAt,
  });

  const begin: SignIns["begin"] = async (person, { keep, device }) => {
    const signOuts = signOutsOf(person.principalId);
    const at = now();
    const token = randomBytes(TOKEN_BYTES).toString("base64url");
    const signIn = {
      id: options.newId(),
      principalId: person.principalId,
      label: device.label,
      via: device.via,
      keep,
      createdAt: stamp(at),
      lastSeenAt: stamp(at),
      expiresAt: stamp(at + (keep ? KEPT_MS : UNKEPT_MS)),
    };
    await people.addSignIn({ workspaceId, tokenSha256: sha256Hex(token), signIn });
    // Signed out everywhere while this was being written: this one with the rest.
    if (signOutsOf(person.principalId) !== signOuts) {
      await people.endSignIn(signIn.id, stamp());
      throw keyedError("CONFLICT", "error.people.signedOutMeanwhile");
    }
    const one = liveOf({ ...signIn, endedAt: null });
    live.set(signIn.id, one);
    arm();
    return { token, signIn: resolved(signIn.id, one, person.name) };
  };

  /** One try at `key`'s password, which `stored` finds: the hash it matched, or nothing when it was wrong. */
  const attempt = async (
    throttle: Throttle,
    key: string,
    password: string,
    stored: () => Promise<string | undefined>,
  ): Promise<{ readonly waitMs: number } | { readonly matched: string | undefined }> => {
    const taken = throttle.take(key);
    if ("waitMs" in taken) return taken;
    try {
      const hash = await stored();
      // Checked against nothing too: a name nobody has takes as long.
      if (!(await verifyPassword(password, hash))) return { matched: undefined };
      taken.right();
      return { matched: hash };
    } catch (error) {
      taken.undo();
      throw error;
    }
  };

  /** Its person gave their password just now; false when they are signed in there no more. */
  const proven = (signInId: string): boolean => {
    const one = live.get(signInId);
    if (one !== undefined) live.set(signInId, { ...one, provenAt: now() });
    return one !== undefined;
  };

  const check: SignIns["check"] = async (person, password) => {
    const checked = await attempt(checks, person.principalId, password, () => people.passwordOf(ref(person.principalId)));
    if ("waitMs" in checked) return checked;
    return checked.matched === undefined ? "wrong" : { stored: checked.matched };
  };

  const end = async (signInId: string): Promise<boolean> => {
    const ended = await people.endSignIn(signInId, stamp());
    if (live.has(signInId)) gone(signInId);
    arm();
    return ended;
  };
  const signedOutEverywhere = (personId: string, endedIds: readonly string[]): void => {
    signedOut.set(personId, signOutsOf(personId) + 1);
    for (const id of endedIds) if (live.has(id)) gone(id);
    arm();
  };
  const endAll = async (personId: string, except?: string): Promise<void> => {
    signedOutEverywhere(personId, await people.endSignInsOf(ref(personId), stamp(), except));
  };

  return {
    enter: async ({ name, password, keep, device }) => {
      const found: { person?: Person; signOuts: number } = { signOuts: 0 };
      const tried = await attempt(guesses, personNameKey(name), password, async () => {
        const person = await people.byName(workspaceId, name);
        if (person?.state !== "active") return undefined;
        found.person = person;
        found.signOuts = signOutsOf(person.principalId);
        return await people.passwordOf(ref(person.principalId));
      });
      if ("waitMs" in tried) return { kind: "wait", forMs: tried.waitMs };
      const { person, signOuts } = found;
      if (tried.matched === undefined || person === undefined) return { kind: "wrong" };
      // At today's cost from now on, unless another password took its place meanwhile.
      if (needsRehash(tried.matched)) await people.rehashPassword(ref(person.principalId), tried.matched, await hashPassword(password));
      // The password this was checked against may be the one just replaced.
      if (signOutsOf(person.principalId) !== signOuts) return { kind: "wrong" };
      return { kind: "in", result: await begin(person, { keep, device }) };
    },
    begin,
    resolve: async (token) => {
      const stored = await people.signInByToken(sha256Hex(token), stamp());
      if (stored === undefined || stored.workspaceId !== workspaceId) return undefined;
      const one = live.get(stored.id);
      if (one === undefined || one.expiresAt <= now()) return undefined;
      const person = await people.get(workspaceId, stored.principalId);
      // Read again: it may have ended while the person was looked up.
      const still = live.get(stored.id);
      if (person === undefined || person.state !== "active" || still === undefined || still.expiresAt <= now()) return undefined;
      return resolved(stored.id, use(stored.id, still), person.name);
    },
    isLive: ({ signInId, personId }) => {
      const one = live.get(signInId);
      if (one === undefined || one.personId !== personId || one.expiresAt <= now()) return false;
      use(signInId, one);
      return true;
    },
    list: async (personId) =>
      (await people.liveSignIns(stamp(), ref(personId))).map(({ workspaceId: _workspace, ...signIn }: StoredSignIn) => signIn),
    end,
    endAll,
    check,
    whose: (signInId) => live.get(signInId)?.personId,
    confirm: async (signInId, person, password, leavesMs = 0) => {
      const one = live.get(signInId);
      if (one === undefined) return "ended";
      const since = now() - one.provenAt;
      if (since >= 0 && since < PROVEN_MS - leavesMs) return "confirmed";
      if (password === undefined) return "needed";
      const checked = await check(person, password);
      if (checked === "wrong" || "waitMs" in checked) return checked;
      return proven(signInId) ? "confirmed" : "ended";
    },
    changeStanding: async (person, change, by) => {
      const endedIds = await people.changeStanding(ref(person.principalId), change, stamp(), by.principalId);
      if (endedIds === undefined) return false;
      signedOutEverywhere(person.principalId, endedIds);
      return true;
    },
    setPassword: async (person, password, { except, instead, link } = {}) => {
      const hash = await hashPassword(password);
      const endedIds = await people.changePassword(ref(person.principalId), {
        hash,
        now: stamp(),
        ...definedOnly({ except, instead, link }),
      });
      if (endedIds === undefined) return false;
      signedOutEverywhere(person.principalId, endedIds);
      if (except !== undefined) proven(except);
      guesses.clear(personNameKey(person.name));
      checks.clear(person.principalId);
      return true;
    },
    onEnded: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close: () => {
      clearTimeout(timer);
      listeners.clear();
    },
  };
}
