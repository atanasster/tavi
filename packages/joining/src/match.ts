import { fromHex, isSame, joined, toHex, utf8 } from "./bytes.js";
import type { JoinCrypto } from "./platform.js";

/**
 * The number that stands on a unit's screen and among those the server shows a person, in place of a setup code (docs/JOIN.md, 2).
 * Each end makes a value at random. The unit is bound to its own (`commit`) before it hears the server's, so nobody between the two
 * can choose what comes out. The number holds both to the certificate the unit was shown: with somebody between them that is another
 * one, and so is the number. What only the two then know is the password of the session the unit is joined in.
 */

export interface Match {
  /** The unit's id, and the server's. */
  readonly unit: string;
  readonly server: string;
  /** What the unit was shown at the door, or the door showed: DER, its own alone. */
  readonly certificate: Uint8Array;
  /** The unit's value, and the server's, in hex. */
  readonly unitNonce: string;
  readonly serverNonce: string;
}

const VALUE_BYTES = 32;
const NUMBERS = 1_000_000n;
const DIGITS = 6;

/** Each part is as long as it always is, so that no two things hash alike. */
const digest = ({ sha512 }: Pick<JoinCrypto, "sha512">, what: string, ...parts: readonly Uint8Array[]): Uint8Array =>
  sha512(joined(utf8(`tavi-match-${what}`), new Uint8Array(1), ...parts)).subarray(0, VALUE_BYTES);

/** A value for one number alone, in hex. */
export const matchNonce = ({ randomBytes }: Pick<JoinCrypto, "randomBytes">): string => toHex(randomBytes(VALUE_BYTES));

/** What binds a unit to a value it has not said yet. */
export const matchCommit = (crypto: Pick<JoinCrypto, "sha512">, unit: string, unitNonce: string): string =>
  toHex(digest(crypto, "commit", fromHex(unit), fromHex(unitNonce)));

export const isCommitted = (crypto: Pick<JoinCrypto, "sha512">, commit: string, unit: string, unitNonce: string): boolean =>
  isSame(fromHex(commit), fromHex(matchCommit(crypto, unit, unitNonce)));

/** The six digits a person compares; and the password of the session after, which is said to nobody. */
export function matchOf(
  crypto: Pick<JoinCrypto, "sha512">,
  { unit, server, certificate, unitNonce, serverNonce }: Match,
): { readonly number: string; readonly secret: string } {
  const parts = [fromHex(unit), fromHex(server), digest(crypto, "certificate", certificate), fromHex(unitNonce), fromHex(serverNonce)];
  const first = BigInt(`0x${toHex(digest(crypto, "number", ...parts).subarray(0, 8))}`);
  return { number: String(first % NUMBERS).padStart(DIGITS, "0"), secret: toHex(digest(crypto, "secret", ...parts)) };
}
