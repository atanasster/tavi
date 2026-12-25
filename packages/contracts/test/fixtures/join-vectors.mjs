/**
 * The unit's half of a join, written apart from Tavi's own half (`apps/cli/src/features/join`), and whole sessions made
 * with both ends' secret numbers fixed (`docs/schemas/vectors/join-session.json`). An implementation of either end that
 * is given the secrets says these bytes. The arithmetic is Espressif's security 2: SRP-6a with SHA-512 over the 3072-bit
 * group of RFC 5054, then AES-256-GCM.
 */
import { createCipheriv, createDecipheriv, createHash, getDiffieHellman } from "node:crypto";

const N = BigInt(`0x${getDiffieHellman("modp15").getPrime("hex")}`);
const G = 5n;
const WIDTH = 384;

const sha512 = (...parts) => parts.reduce((hash, part) => hash.update(part), createHash("sha512")).digest();
const big = (bytes) => BigInt(`0x${Buffer.from(bytes).toString("hex")}`);
const wide = (value) => Buffer.from(value.toString(16).padStart(WIDTH * 2, "0"), "hex");
const bare = (value) => {
  const hex = value.toString(16);
  return Buffer.from(hex.padStart(hex.length + (hex.length % 2), "0"), "hex");
};
function power(base, exponent) {
  let result = 1n;
  for (let square = base % N, left = exponent; left > 0n; left >>= 1n, square = (square * square) % N) if (left & 1n) result = (result * square) % N;
  return result;
}
const K = big(sha512(wide(N), wide(G)));

/** A field of a protobuf message: a number, or bytes. A number below zero is written as 2 ** 32 and it, in five bytes. */
const length = (value) => (value < 128 ? [value] : [(value % 128) + 128, ...length(Math.floor(value / 128))]);
const number = (field, value) => Buffer.from([...length(field * 8), ...length(value)]);
const bytes = (field, value) => Buffer.concat([Buffer.from([...length(field * 8 + 2), ...length(value.length)]), value]);
/** What a message holds: its fields' numbers and bytes, the last of each. */
function readFields(message) {
  const fields = {};
  let at = 0;
  const read = () => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = message[at++];
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
  };
  while (at < message.length) {
    const tag = read();
    const value = read();
    fields[tag >> 3] = tag % 8 === 0 ? value : message.subarray(at, (at += value));
  }
  return fields;
}
const writeFields = (fields) =>
  Buffer.concat(fields.map(([field, value]) => (typeof value === "number" ? number(field, value) : bytes(field, Buffer.from(value)))));
const sessionMessage = (kind, field, body) =>
  writeFields([
    [2, 2],
    [12, writeFields([...(kind === 0 ? [] : [[1, kind]]), [field, body]])],
  ]);

/** What a unit keeps in place of its code. */
export function verifierOf({ user, code, salt }) {
  return wide(power(G, big(sha512(salt, sha512(`${user}:${code}`)))));
}

/** A unit's half of the key exchange: a reply to each of the two commands, nothing for a wrong proof. */
export function unitHalf({ salt, verifier, secret, nonce }) {
  const b = big(secret);
  const v = big(verifier);
  const B = bare((K * v + power(G, b)) % N);
  let A;
  let key;
  let user;
  return {
    answer: (message) => {
      const payload = readFields(readFields(message)[12]);
      if (payload[20] !== undefined) {
        const said = readFields(payload[20]);
        user = said[1];
        A = said[2];
        const u = big(sha512(A, wide(big(B))));
        key = sha512(bare(power(big(A) * power(v, u), b)));
        return sessionMessage(1, 21, writeFields([[2, B], [3, salt]]));
      }
      const mask = sha512(wide(G));
      const group = Buffer.from(sha512(wide(N)).map((byte, at) => byte ^ mask[at]));
      const proof = sha512(group, sha512(user), salt, A, B, key);
      if (!proof.equals(Buffer.from(readFields(payload[22])[1]))) return undefined;
      return sessionMessage(3, 23, writeFields([[2, sha512(A, proof, key)], [3, nonce]]));
    },
    /** What seals and opens everything after, from either end. */
    seal: () => sealer(key.subarray(0, 32), nonce),
  };
}

/** Seals and opens in turn, each message under the next count. */
function sealer(key, first) {
  const nonce = Buffer.from(first);
  const next = () => {
    const now = Buffer.from(nonce);
    nonce.writeUInt32BE(nonce.readUInt32BE(8) + 1, 8);
    return now;
  };
  return {
    seal: (plain) => {
      const cipher = createCipheriv("aes-256-gcm", key, next());
      return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    },
    open: (sealed) => {
      const decipher = createDecipheriv("aes-256-gcm", key, next());
      decipher.setAuthTag(sealed.subarray(-16));
      return Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
    },
  };
}

/** Tavi's half, only as far as a vector needs it. */
function clientHalf({ user, code, secret }) {
  const a = big(secret);
  const A = wide(power(G, a));
  return {
    first: sessionMessage(0, 20, writeFields([[1, Buffer.from(user)], [2, A]])),
    second: (reply) => {
      const { 2: B, 3: salt } = readFields(readFields(readFields(reply)[12])[21]);
      const u = big(sha512(A, wide(big(B))));
      const x = big(sha512(salt, sha512(`${user}:${code}`)));
      const key = sha512(bare(power((((big(B) - K * power(G, x)) % N) + N) % N, a + u * x)));
      const mask = sha512(wide(G));
      const group = Buffer.from(sha512(wide(N)).map((byte, at) => byte ^ mask[at]));
      return sessionMessage(2, 22, writeFields([[1, sha512(group, sha512(user), salt, A, B, key)]]));
    },
  };
}

const filled = (from, count) => Buffer.from(Array.from({ length: count }, (_, at) => (from + at * 7) & 255));
const hex = (value) => Buffer.from(value).toString("hex");

export const JOIN_UNIT = {
  type: "unit",
  join: 1,
  unit: "5f0c1d2e3b4a59687786950a1b2c3d4e",
  device: { model: "mini-tavi", title: "Mini Tavi", maker: "Tavi", firmware: "1.2.0" },
  kind: "bench",
  store: "open",
  channels: ["console", "http"],
  suites: ["esp-security2"],
  proof: "code",
  state: "new",
  network: true,
};

/** A secret of the unit's, found by trying when it ends in two bytes that are said. */
const unitSecret = (...end) => Buffer.concat([filled(5, 32 - end.length), Buffer.from(end)]);
const SESSIONS = [
  { name: "a session, and what is said in it", unit: unitSecret() },
  { name: "the number both ends come to begins with a zero byte, which is left out where it is hashed", unit: unitSecret(2, 0) },
  { name: "the unit's public number begins with a zero byte, is sent without it, and is hashed as it was sent", unit: unitSecret(0, 110) },
];

/** Espressif's messages about networks, inside the session, as the two ends say them. */
export const NETWORK_MESSAGES = (() => {
  const scan = (kind, field, body) => writeFields([...(kind === 0 ? [] : [[1, kind]]), [field, body]]);
  const none = Buffer.alloc(0);
  const heard = (name, strength, secured, channel) =>
    writeFields([[1, Buffer.from(name)], [2, channel], [3, 2 ** 32 + strength], [4, filled(2, 6)], ...(secured ? [[5, 3]] : [])]);
  return {
    listens: { command: scan(0, 10, writeFields([[1, 1], [4, 120]])), response: scan(1, 11, none) },
    count: { command: scan(2, 12, none), response: scan(3, 13, writeFields([[1, 1], [2, 3]])) },
    page: {
      command: scan(4, 14, writeFields([[2, 3]])),
      response: scan(5, 15, Buffer.concat([heard("Home", -71, true, 1), heard("Кафе", -48, false, 6), heard("Home", -52, true, 11)].map((one) => writeFields([[1, one]])))),
    },
    given: { command: scan(2, 12, writeFields([[1, Buffer.from("Home")], [2, Buffer.from("open sesame")]])), response: scan(3, 13, none) },
    applied: { command: scan(4, 14, none), response: scan(5, 15, none) },
    connecting: { command: scan(0, 10, none), response: scan(1, 11, writeFields([[2, 1], [12, writeFields([[1, 4]])]])) },
    connected: { command: scan(0, 10, none), response: scan(1, 11, writeFields([[11, writeFields([[1, Buffer.from("192.168.1.40")], [2, 3], [3, Buffer.from("Home")]])]])) },
    wrongPassword: { command: scan(0, 10, none), response: scan(1, 11, writeFields([[2, 3], [10, 0]])) },
    ready: { command: scan(1, 11, none), response: scan(2, 12, none) },
    notFound: { command: scan(0, 10, none), response: scan(1, 11, writeFields([[2, 3], [10, 1]])) },
  };
})();

/** Whole sessions, each message in hex, with the secrets that make them. */
export function joinSessionVectors({ JOIN_USER, JOIN_ENDPOINTS }) {
  const [code, salt, client] = ["48151623", filled(1, 16), filled(3, 32)];
  const sessions = SESSIONS.map(({ name, unit }) => {
    const nonce = Buffer.concat([filled(9, 8), Buffer.from([0, 0, 0, 1])]);
    const verifier = verifierOf({ user: JOIN_USER, code, salt });
    const theirs = unitHalf({ salt, verifier, secret: unit, nonce });
    const ours = clientHalf({ user: JOIN_USER, code, secret: client });
    const response0 = theirs.answer(ours.first);
    const command1 = ours.second(response0);
    const response1 = theirs.answer(command1);
    const { seal } = theirs.seal();
    const said = [
      { from: "client", message: { type: "who" } },
      { from: "unit", message: JOIN_UNIT },
    ];
    return {
      name,
      user: JOIN_USER,
      code,
      salt: hex(salt),
      verifier: hex(verifier),
      clientSecret: hex(client),
      unitSecret: hex(unit),
      exchange: { command0: hex(ours.first), response0: hex(response0), command1: hex(command1), response1: hex(response1) },
      nonce: hex(nonce),
      sealed: said.map(({ from, message }) => {
        const text = JSON.stringify(message);
        return { endpoint: JOIN_ENDPOINTS.join, from, text, bytes: hex(seal(Buffer.from(text))) };
      }),
    };
  });
  const networks = Object.entries(NETWORK_MESSAGES).map(([name, { command, response }]) => ({ name, command: hex(command), response: hex(response) }));
  return { sessions, networks };
}
