import { randomBytes, randomInt } from "node:crypto";

import {
  SIGN_IN_CODE_ALPHABET,
  SIGN_IN_CODE_LENGTH,
  type Pairing,
  type PeopleRepositoryPort,
  type Person,
  type SignInClaimResult,
  type SignInDevice,
  type SignInEnterResult,
} from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";

import { refuseKeyed, type IpcRefusal } from "../../shared/ipc-decisions.js";
import type { SignIns } from "./sign-ins.js";

/**
 * "Sign in on another device": a device somebody is signed in on makes a short code, the new one gives it, and the
 * first says whether that is theirs. A code by itself signs nobody in.
 *
 * Held here alone: a code is good for five minutes, and an owner that starts again knows none.
 */

const PAIRING_MS = 5 * 60_000;
/** Wrong codes, whoever gives them, before the codes shown just now are worth nothing. */
const WRONG_MAX = 5;
/** How long the outcome of one that is over is still told. */
const TOLD_MS = 60_000;
const CLAIM_BYTES = 32;

export interface PairingsOptions {
  readonly people: PeopleRepositoryPort;
  readonly workspaceId: string;
  readonly signIns: SignIns;
  /** Milliseconds since the epoch. */
  readonly now: () => number;
  readonly newId: (prefix: string) => string;
}

/** Who made a pairing, and on which of their devices: only there is it answered. No sign-in is a terminal link's page. */
export interface PairingMaker {
  readonly person: Person;
  readonly signInId: string | undefined;
}

export interface Pairings {
  /** A new code; one this device made before stops working. */
  readonly make: (by: PairingMaker) => { readonly pairing: Pairing; readonly code: string; readonly forMs: number };
  readonly look: (pairingId: string, by: PairingMaker) => Pairing | undefined;
  /** Whether the new device is its person's; one that is over, or not claimed, stays as it is. */
  readonly answer: (pairingId: string, allow: boolean, by: PairingMaker) => Pairing | undefined;
  readonly cancel: (pairingId: string, by: PairingMaker) => boolean;
  /** The new device gives the code. */
  readonly claim: (given: {
    readonly code: string;
    readonly keep: boolean;
    readonly device: SignInDevice;
  }) => SignInClaimResult | IpcRefusal;
  /** The new device asks whether it is allowed: nothing while nobody answered, and its sign-in once. */
  readonly claimed: (claim: string) => Promise<SignInEnterResult | IpcRefusal | undefined>;
}

interface Held {
  readonly id: string;
  readonly by: PairingMaker;
  readonly code: string;
  readonly expiresAt: number;
  /** `void`: given up after wrong codes. `taken`: allowed, and the new device has its sign-in. */
  state: Exclude<Pairing["state"], "over"> | "void" | "taken";
  wrong: number;
  claim?: { readonly sha256: string; readonly keep: boolean; readonly device: SignInDevice };
}

export function createPairings({ people, workspaceId, signIns, now, newId }: PairingsOptions): Pairings {
  const held = new Map<string, Held>();
  const drop = (): void => {
    for (const [id, one] of held) if (one.expiresAt + TOLD_MS <= now()) held.delete(id);
  };
  /** Waiting for a device or for its person's answer, and in time. */
  const isOpen = (one: Held): boolean => (one.state === "waiting" || one.state === "claimed") && one.expiresAt > now();

  const shown = (one: Held): Pairing => {
    const { id, state, claim } = one;
    const base = { id, expiresAt: new Date(one.expiresAt).toISOString() };
    const device = claim?.device ?? null;
    if (device === null) return isOpen(one) ? { ...base, state: "waiting", device } : { ...base, state: "over", device };
    if (state === "taken") return { ...base, state: "allowed", device };
    return state === "allowed" || state === "refused" || (state === "claimed" && isOpen(one))
      ? { ...base, state, device }
      : { ...base, state: "over", device };
  };
  const madeBy = (pairingId: string, { person, signInId }: PairingMaker): Held | undefined => {
    const one = held.get(pairingId);
    return one?.by.person.principalId === person.principalId && one.by.signInId === signInId ? one : undefined;
  };
  const over = (): IpcRefusal => refuseKeyed("CONFLICT", "error.people.pairingOver");

  return {
    make: (by) => {
      drop();
      for (const [id, one] of held)
        if (one.by.person.principalId === by.person.principalId && one.by.signInId === by.signInId) held.delete(id);
      const code = Array.from({ length: SIGN_IN_CODE_LENGTH }, () => SIGN_IN_CODE_ALPHABET[randomInt(SIGN_IN_CODE_ALPHABET.length)]).join(
        "",
      );
      const one: Held = { id: newId("pairing"), by, code, expiresAt: now() + PAIRING_MS, state: "waiting", wrong: 0 };
      held.set(one.id, one);
      return { pairing: shown(one), code, forMs: PAIRING_MS };
    },

    look: (pairingId, by) => {
      const one = madeBy(pairingId, by);
      return one === undefined ? undefined : shown(one);
    },

    answer: (pairingId, allow, by) => {
      const one = madeBy(pairingId, by);
      if (one === undefined) return undefined;
      if (one.state === "claimed" && isOpen(one)) one.state = allow ? "allowed" : "refused";
      return shown(one);
    },

    cancel: (pairingId, by) => madeBy(pairingId, by) !== undefined && held.delete(pairingId),

    claim: ({ code, keep, device }) => {
      drop();
      const waiting = [...held.values()].filter((one) => one.state === "waiting" && isOpen(one));
      const one = waiting.find((candidate) => candidate.code === code);
      if (one === undefined) {
        // Whose it was meant to be cannot be told, so it counts against every code shown now.
        for (const other of waiting) if ((other.wrong += 1) >= WRONG_MAX) other.state = "void";
        return refuseKeyed("NOT_FOUND", "error.people.codeUnknown");
      }
      const claim = randomBytes(CLAIM_BYTES).toString("base64url");
      one.claim = { sha256: sha256Hex(claim), keep, device };
      one.state = "claimed";
      return { claim, name: one.by.person.name };
    },

    claimed: async (claim) => {
      // An allowed device that never came for its sign-in does not get it hours later.
      drop();
      const sha256 = sha256Hex(claim);
      const one = [...held.values()].find((candidate) => candidate.claim?.sha256 === sha256);
      if (one?.claim === undefined) return over();
      if (one.state === "refused") return refuseKeyed("CONFLICT", "error.people.pairingRefused");
      if (one.state !== "allowed") return isOpen(one) ? undefined : over();
      const { keep, device } = one.claim;
      // Before anything is awaited: asked again, or twice at the same time, it is over.
      one.state = "taken";
      const { person: maker, signInId } = one.by;
      const person = await people.get(workspaceId, maker.principalId);
      // Signed out on the device that allowed it, it allows nothing any more.
      if (person?.state !== "active" || (signInId !== undefined && signIns.whose(signInId) !== maker.principalId)) return over();
      return await signIns.begin(person, { keep, device });
    },
  };
}
