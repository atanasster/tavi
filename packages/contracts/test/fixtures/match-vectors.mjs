/**
 * The number on a unit's screen, and the password that goes with it (`docs/schemas/vectors/match-number.json`), reckoned apart from
 * Tavi's own (`packages/joining`), and written by `scripts/export-schemas.mjs`.
 */
import { createHash } from "node:crypto";

const digest = (what, ...parts) => {
  const hash = createHash("sha512").update(`tavi-match-${what}\0`);
  for (const part of parts) hash.update(part);
  return hash.digest().subarray(0, 32);
};
const hex = (value) => Buffer.from(value, "hex");
const filled = (from, count) => Buffer.from(Array.from({ length: count }, (_, at) => (from + at * 11) & 255)).toString("hex");

function match({ unit, server, certificate, unitNonce, serverNonce }) {
  const parts = [hex(unit), hex(server), digest("certificate", hex(certificate)), hex(unitNonce), hex(serverNonce)];
  const number = digest("number", ...parts).readBigUInt64BE(0) % 1_000_000n;
  return {
    commit: digest("commit", hex(unit), hex(unitNonce)).toString("hex"),
    number: String(number).padStart(6, "0"),
    secret: digest("secret", ...parts).toString("hex"),
  };
}

const BASE = {
  unit: "5f0c1d2e3b4a59687786950a1b2c3d4e",
  server: "4f2a9c0711d3e8b6",
  certificate: filled(48, 420),
  unitNonce: filled(1, 32),
  serverNonce: filled(2, 32),
};
/** The first of the server's values from which the number begins with a zero: it is written all the same. */
function withZero() {
  for (let from = 3; ; from += 1) {
    const serverNonce = createHash("sha256").update(String(from)).digest("hex");
    if (match({ ...BASE, serverNonce }).number.startsWith("00")) return serverNonce;
  }
}

/** Numbers as either end reckons them; each but the first differs from it in one thing. */
export function matchVectors() {
  const cases = [
    ["a unit and a server that hear each other", {}],
    ["a number that begins with zeros", { serverNonce: withZero() }],
    ["somebody between them, who showed a certificate of their own", { certificate: filled(49, 420) }],
    ["another server", { server: "a1b2c3d4e5f60718" }],
    ["another unit", { unit: "0a".repeat(16) }],
    ["another value of the unit's", { unitNonce: filled(4, 32) }],
  ];
  return {
    matches: cases.map(([name, over]) => {
      const said = { ...BASE, ...over };
      return { name, ...said, ...match(said) };
    }),
  };
}
