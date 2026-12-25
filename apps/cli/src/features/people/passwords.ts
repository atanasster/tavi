import { argon2, randomBytes, timingSafeEqual } from "node:crypto";

import { PASSWORD_MIN, TaviError } from "@tavi/contracts";

import { refuseKeyed, type IpcRefusal } from "../../shared/ipc-decisions.js";
import { isCommonPassword } from "./blocklist.js";

/**
 * Passwords: how one is stored, how one is checked, and which are taken.
 *
 * Stored as Argon2id in the PHC format, `$argon2id$v=19$m=…,t=…,p=…$salt$hash`: its cost travels with it, so raising
 * the cost later leaves every stored password good. A check is slow on purpose and runs off the event loop, a few at
 * a time: a burst of sign-ins waits its turn instead of taking all the memory there is.
 */

export const PASSWORD_MAX = 128;

interface Cost {
  /** KiB. */
  readonly memory: number;
  readonly passes: number;
  readonly parallelism: number;
}
const COST: Cost = { memory: 19_456, passes: 2, parallelism: 1 };
/** The most a stored hash may ask for, never under `COST`: a damaged row must not take the host's memory, even several at once. */
const COST_MAX: Cost = { memory: 65_536, passes: 16, parallelism: 16 };
const SALT_BYTES = 16;
const HASH_BYTES = 32;

/** Hashes worked out at once: at this cost, under 80 MiB together. */
export const PASSWORDS_AT_ONCE = 4;
/** Checks that may wait behind them; past it one is refused rather than queued for minutes. */
const WAITING_MAX = 64;

let working = 0;
const waiting: (() => void)[] = [];

async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (working >= PASSWORDS_AT_ONCE) {
    if (waiting.length >= WAITING_MAX)
      throw new TaviError("UNAVAILABLE", "too many passwords are being checked at once: try again shortly");
    // Whoever finishes hands its place on, so the count stays as it is.
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    working += 1;
  }
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next === undefined) working -= 1;
    else next();
  }
}

/** The key Argon2id makes of a password: one spelling for the same letters, however a keyboard composed them. */
const hashed = async (password: string, salt: Uint8Array, cost: Cost, tagLength: number): Promise<Buffer> =>
  await new Promise<Buffer>((resolve, reject) => {
    argon2("argon2id", { message: password.normalize("NFC"), nonce: salt, tagLength, ...cost }, (error, key) => {
      if (error === null) resolve(key);
      else reject(error);
    });
  });
const derive = async (...asked: Parameters<typeof hashed>): Promise<Buffer> => await inTurn(async () => await hashed(...asked));

/** Base64 as PHC writes it: no padding. */
const encoded = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64").replaceAll("=", "");

/** A new password as it is stored. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const hash = await derive(password, salt, COST, HASH_BYTES);
  return `$argon2id$v=19$m=${String(COST.memory)},t=${String(COST.passes)},p=${String(COST.parallelism)}$${encoded(salt)}$${encoded(hash)}`;
}

interface StoredHash {
  readonly cost: Cost;
  readonly salt: Buffer;
  readonly hash: Buffer;
}

const PHC = /^\$argon2id\$v=19\$m=(\d{1,8}),t=(\d{1,3}),p=(\d{1,3})\$([A-Za-z0-9+/]{11,86})\$([A-Za-z0-9+/]{22,86})$/u;

function readHash(stored: string): StoredHash | undefined {
  const [, memory, passes, parallelism, salt, hash] = PHC.exec(stored) ?? [];
  if (salt === undefined || hash === undefined) return undefined;
  const cost = { memory: Number(memory), passes: Number(passes), parallelism: Number(parallelism) };
  const fits =
    cost.passes >= 1 &&
    cost.parallelism >= 1 &&
    cost.memory >= 8 * cost.parallelism &&
    cost.memory <= COST_MAX.memory &&
    cost.passes <= COST_MAX.passes &&
    cost.parallelism <= COST_MAX.parallelism;
  return fits ? { cost, salt: Buffer.from(salt, "base64"), hash: Buffer.from(hash, "base64") } : undefined;
}

/** Nobody's hash, at today's cost: what a check is worked out against when there is none. */
const NOBODY: StoredHash = { cost: COST, salt: Buffer.alloc(SALT_BYTES), hash: Buffer.alloc(HASH_BYTES) };

const lengthOf = (password: string): number => [...password.normalize("NFC")].length;

/**
 * Whether `password` is the one `stored` was made from. With nothing stored (a name nobody has, a person with no
 * password) the same work is done and the answer is no, so how long it takes does not say which names exist.
 */
export async function verifyPassword(password: string, stored: string | undefined): Promise<boolean> {
  const known = stored === undefined ? undefined : readHash(stored);
  const against = known ?? NOBODY;
  const tried = await derive(password, against.salt, against.cost, against.hash.length);
  return timingSafeEqual(tried, against.hash) && known !== undefined;
}

/**
 * How long a check takes on this computer, in milliseconds, the wait behind others left out: what everybody who signs
 * in waits. Nothing while too many wait to time one.
 */
export async function passwordCheckMs(): Promise<number | undefined> {
  if (waiting.length >= WAITING_MAX) return undefined;
  return await inTurn(async () => {
    const from = performance.now();
    await hashed("a password nobody has", NOBODY.salt, NOBODY.cost, NOBODY.hash.length);
    return Math.round(performance.now() - from);
  });
}

/** Whether a stored hash was made at a lower cost than today's: it is made again when its password is next typed. */
export function needsRehash(stored: string): boolean {
  const cost = readHash(stored)?.cost;
  return cost === undefined || cost.memory < COST.memory || cost.passes < COST.passes;
}

export type PasswordProblem = "too-short" | "too-long" | "too-common";

/** What each is said as. */
export const PASSWORD_PROBLEM_WORDS = {
  "too-short": ["error.people.passwordTooShort", { min: PASSWORD_MIN }],
  "too-long": ["error.people.passwordTooLong", { max: PASSWORD_MAX }],
  "too-common": ["error.people.passwordTooCommon", {}],
} as const satisfies Record<PasswordProblem, readonly [string, Readonly<Record<string, number>>]>;

/** Why a password will not do for the person of this name, as they are told it; nothing when it will. */
export function passwordRefusal(password: string, name: string): IpcRefusal | undefined {
  const problem = passwordProblem(password, [name]);
  if (problem === undefined) return undefined;
  const [key, said] = PASSWORD_PROBLEM_WORDS[problem];
  return refuseKeyed("INVALID_INPUT", key, said);
}

/** Why a new password is not taken for a person called one of `names`, or nothing when it is. No other rule applies. */
export function passwordProblem(password: string, names: readonly string[] = []): PasswordProblem | undefined {
  const length = lengthOf(password);
  if (length < PASSWORD_MIN) return "too-short";
  if (length > PASSWORD_MAX) return "too-long";
  return isCommonPassword(password, names) ? "too-common" : undefined;
}
