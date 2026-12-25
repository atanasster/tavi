import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * SRP-6a as Espressif's security 2 has it: SHA-512 over the 3072-bit group of RFC 5054, whose generator is 5. The
 * numbers are hashed as a board hashes them: padded to the group's size for `k` and `u`; for the proofs each public
 * number as the bytes it was sent as; the secret with no zeros before it.
 */

/** The 3072-bit prime of RFC 3526 and RFC 5054. */
const N = BigInt(
  `0x${[
    "ffffffffffffffffc90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b139b22514a08798e3404dd",
    "ef9519b3cd3a431b302b0a6df25f14374fe1356d6d51c245e485b576625e7ec6f44c42e9a637ed6b0bff5cb6f406b7ed",
    "ee386bfb5a899fa5ae9f24117c4b1fe649286651ece45b3dc2007cb8a163bf0598da48361c55d39a69163fa8fd24cf5f",
    "83655d23dca3ad961c62f356208552bb9ed529077096966d670c354e4abc9804f1746c08ca18217c32905e462e36ce3b",
    "e39e772c180e86039b2783a2ec07a28fb5c55df06f4c52c9de2bcbf6955817183995497cea956ae515d2261898fa0510",
    "15728e5a8aaac42dad33170d04507a33a85521abdf1cba64ecfb850458dbef0a8aea71575d060c7db3970f85a6e1e4c7",
    "abf5ae8cdb0933d71e8c94e04a25619dcee3d2261ad2ee6bf12ffa06d98a0864d87602733ec86a64521f2b18177b200c",
    "bbe117577a615d6c770988c0bad946e208e24fa074e5ab3143db5bfce0fd108e4b82d120a93ad2caffffffffffffffff",
  ].join("")}`,
);
const G = 5n;
const GROUP_BYTES = 384;

const sha512 = (...parts: readonly Uint8Array[]): Buffer => {
  const hash = createHash("sha512");
  for (const part of parts) hash.update(part);
  return hash.digest();
};
const toNumber = (bytes: Uint8Array): bigint => (bytes.length === 0 ? 0n : BigInt(`0x${Buffer.from(bytes).toString("hex")}`));
const padded = (value: bigint): Buffer => Buffer.from(value.toString(16).padStart(GROUP_BYTES * 2, "0"), "hex");
/** With no zeros before it. */
const bare = (value: bigint): Buffer => {
  const hex = value.toString(16);
  return Buffer.from(hex.length % 2 === 0 ? hex : `0${hex}`, "hex");
};

/** `base ** exponent mod N`, four bits of the exponent at a time. */
function power(base: bigint, exponent: bigint): bigint {
  const powers = [1n];
  for (let at = 1; at < 16; at += 1) powers.push(((powers[at - 1] as bigint) * base) % N);
  let result = 1n;
  for (const digit of exponent.toString(16)) {
    result = (result * result) % N;
    result = (result * result) % N;
    result = (result * result) % N;
    result = (result * result) % N;
    result = (result * (powers[Number.parseInt(digit, 16)] as bigint)) % N;
  }
  return result;
}

const PADDED_N = padded(N);
const PADDED_G = padded(G);
const K = toNumber(sha512(PADDED_N, PADDED_G));
const HASH_N_XOR_G = ((): Buffer => {
  const ofG = sha512(PADDED_G);
  return Buffer.from(sha512(PADDED_N).map((byte, at) => byte ^ (ofG[at] as number)));
})();

interface SrpProof {
  /** Shows the unit that this end knows the code. */
  readonly proof: Buffer;
  /** What both ends now share. */
  readonly key: Buffer;
  /** Whether the unit's answer shows that it has the code's verifier, and so is no other. */
  readonly proves: (answer: Uint8Array) => boolean;
}

export interface SrpClient {
  /** The group's size exactly: a board takes no other. */
  readonly publicKey: Buffer;
  /** Nothing for a public number that would give the key away. */
  readonly answer: (salt: Uint8Array, unitKey: Uint8Array) => SrpProof | undefined;
}

/** One try at a code. The secret number is made anew for each. */
export function srpClient(user: string, code: string, secret: Uint8Array = randomBytes(32)): SrpClient {
  const a = toNumber(secret);
  const publicKey = padded(power(G, a));
  return {
    publicKey,
    answer: (salt, unitKey) => {
      const B = toNumber(unitKey);
      if (unitKey.length > GROUP_BYTES || B % N === 0n) return undefined;
      const u = toNumber(sha512(publicKey, padded(B)));
      if (u === 0n) return undefined;
      const x = toNumber(sha512(salt, sha512(Buffer.from(`${user}:${code}`, "utf8"))));
      const base = (((B - K * power(G, x)) % N) + N) % N;
      const key = sha512(bare(power(base, a + u * x)));
      const proof = sha512(HASH_N_XOR_G, sha512(Buffer.from(user, "utf8")), salt, publicKey, unitKey, key);
      const expected = sha512(publicKey, proof, key);
      return { proof, key, proves: (answer) => answer.length === expected.length && timingSafeEqual(answer, expected) };
    },
  };
}
