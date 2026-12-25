import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  X509Certificate,
  type KeyObject,
} from "node:crypto";

import { DOOR_TLS_NAME, type DoorCertificate } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";

/**
 * The two certificates a board checks the door by. The household's root is made once and lives for years: a board keeps
 * it and trusts nothing else. The door's own is signed by it, carries one fixed name that is no address, and is made anew
 * each time the door starts, so a server may move and a certificate run out with no board touched.
 *
 * Node reads certificates and writes none, so the few fields these two have are written here, as DER (RFC 5280). Both keys
 * are P-256, which every board's TLS has.
 */

const DAY_MS = 24 * 60 * 60 * 1_000;
/** A board has no other way to learn of a new root than to be told one while it trusts the old: far longer than it lives. */
const ROOT_DAYS = 30 * 365;
const DOOR_DAYS = 397;
/**
 * Both are good from this day on, not from the moment they are made: a small Linux board with no clock of its own starts
 * at the time it last knew, and would refuse one from its future.
 */
const GOOD_FROM = new Date("2026-01-01T00:00:00Z");
/** `days` from now; or from that day, on a computer whose own clock is not set yet: an end before the start is no use to a board. */
const goodFor = (days: number, now: Date): Date => new Date(Math.max(now.getTime(), GOOD_FROM.getTime()) + days * DAY_MS);

/** The household's root as the owner keeps it: its private key and its certificate, each PEM. */
export interface HouseholdRoot {
  readonly key: string;
  readonly certificate: string;
}

/** Its certificate as a board is sent it, and what that is told by. */
export const rootDer = ({ certificate }: HouseholdRoot): Buffer => new X509Certificate(certificate).raw;
export const rootDigest = (root: HouseholdRoot): string => sha256Hex(rootDer(root));

type Bytes = Uint8Array;

/** One DER value: a tag, the length and the content. */
function der(tag: number, ...content: readonly Bytes[]): Buffer {
  const body = Buffer.concat(content);
  if (body.length < 0x80) return Buffer.concat([Uint8Array.of(tag, body.length), body]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  const digits = length.subarray(length.findIndex((byte) => byte !== 0));
  return Buffer.concat([Uint8Array.of(tag, 0x80 | digits.length), digits, body]);
}

const sequence = (...content: readonly Bytes[]): Buffer => der(0x30, ...content);
const octets = (content: Bytes): Buffer => der(0x04, content);
/** A bit string with no bits left over, but for `spare` at its end. */
const bits = (content: Bytes, spare = 0): Buffer => der(0x03, Uint8Array.of(spare), content);
const TRUE = der(0x01, Uint8Array.of(0xff));
/** Field `n` of a structure, in place of the tag it would have. */
const field = (n: number, content: Bytes): Buffer => der(0xa0 | n, content);

function oid(dotted: string): Buffer {
  const [first = 0, second = 0, ...rest] = dotted.split(".").map(Number);
  const digits = rest.flatMap((arc) => {
    const base128 = [arc & 0x7f];
    for (let left = arc >>> 7; left > 0; left >>>= 7) base128.unshift(0x80 | (left & 0x7f));
    return base128;
  });
  return der(0x06, Uint8Array.of(first * 40 + second, ...digits));
}

/** A moment, as a certificate writes it: with two digits for the year before 2050, and with four from then on. */
function moment(at: Date): Buffer {
  const digits = `${at.toISOString().slice(0, 19).replace(/[-:T]/gu, "")}Z`;
  return at.getUTCFullYear() < 2050 ? der(0x17, Buffer.from(digits.slice(2))) : der(0x18, Buffer.from(digits));
}

const ECDSA_SHA256 = sequence(oid("1.2.840.10045.4.3.2"));
const commonName = (name: string): Buffer => sequence(der(0x31, sequence(oid("2.5.4.3"), der(0x0c, Buffer.from(name)))));
const extension = (id: string, value: Bytes, critical = false): Buffer => sequence(oid(id), ...(critical ? [TRUE] : []), octets(value));

/** A P-256 public key as DER has a fixed length, its point last. */
const SPKI_BYTES = 91;
const POINT_BYTES = 65;
const spkiOf = (key: KeyObject): Buffer => key.export({ type: "spki", format: "der" });
/** What a certificate names a key by: twenty bytes of its point's digest (RFC 7093). */
const keyId = (spki: Bytes): Buffer => createHash("sha256").update(spki.subarray(-POINT_BYTES)).digest().subarray(0, 20);

const pem = (certificate: Bytes): string => {
  const lines =
    Buffer.from(certificate)
      .toString("base64")
      .match(/.{1,64}/gu) ?? [];
  return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`;
};

function certificate(options: {
  readonly issuer: string;
  readonly subject: string;
  readonly spki: Bytes;
  readonly until: Date;
  readonly extensions: readonly Bytes[];
  readonly signer: KeyObject;
}): string {
  // A positive number of a fixed length: its first byte is neither zero nor over 0x7f.
  const serial = randomBytes(16);
  serial[0] = 0x40 | ((serial[0] ?? 0) & 0x3f);
  const signed = sequence(
    field(0, der(0x02, Uint8Array.of(2))),
    der(0x02, serial),
    ECDSA_SHA256,
    commonName(options.issuer),
    sequence(moment(GOOD_FROM), moment(options.until)),
    commonName(options.subject),
    options.spki,
    field(3, sequence(...options.extensions)),
  );
  return pem(sequence(signed, ECDSA_SHA256, bits(sign("sha256", signed, options.signer))));
}

const SUBJECT_KEY = "2.5.29.14";
const KEY_USAGE = "2.5.29.15";
const SUBJECT_NAMES = "2.5.29.17";
const BASIC_CONSTRAINTS = "2.5.29.19";
const AUTHORITY_KEY = "2.5.29.35";
const EXTENDED_USAGE = "2.5.29.37";
const SERVER_AUTH = "1.3.6.1.5.5.7.3.1";

/** A new root. Its name is a random one: it says nothing of the household, and tells two roots apart. */
export function makeRoot(now: Date): HouseholdRoot {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = spkiOf(publicKey);
  const name = rootName(spki);
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    certificate: certificate({
      issuer: name,
      subject: name,
      spki,
      until: goodFor(ROOT_DAYS, now),
      extensions: [
        // It signs certificates of doors, and of nothing that signs others.
        extension(BASIC_CONSTRAINTS, sequence(TRUE, der(0x02, Uint8Array.of(0))), true),
        extension(KEY_USAGE, bits(Uint8Array.of(0b0000_0110), 1), true),
        extension(SUBJECT_KEY, octets(keyId(spki))),
      ],
      signer: privateKey,
    }),
  };
}

const rootName = (spki: Bytes): string => `tavi ${keyId(spki).subarray(0, 8).toString("hex")}`;

/** A certificate under `root` for the door's key (`publicKey`, DER), or nothing for what is no P-256 public key. */
export function signDoor(root: HouseholdRoot, publicKey: Uint8Array, now: Date): DoorCertificate | undefined {
  const spki = p256(publicKey);
  if (spki === undefined) return undefined;
  const signer = createPrivateKey(root.key);
  const issuer = spkiOf(createPublicKey(signer));
  const until = goodFor(DOOR_DAYS, now);
  return {
    root: root.certificate,
    // A certificate's times are whole seconds.
    expiresAt: `${until.toISOString().slice(0, 19)}Z`,
    certificate: certificate({
      issuer: rootName(issuer),
      subject: DOOR_TLS_NAME,
      spki,
      until,
      extensions: [
        extension(BASIC_CONSTRAINTS, sequence(), true),
        extension(KEY_USAGE, bits(Uint8Array.of(0b1000_0000), 7), true),
        extension(EXTENDED_USAGE, sequence(oid(SERVER_AUTH))),
        extension(SUBJECT_NAMES, sequence(der(0x82, Buffer.from(DOOR_TLS_NAME)))),
        extension(SUBJECT_KEY, octets(keyId(spki))),
        extension(AUTHORITY_KEY, sequence(der(0x80, keyId(issuer)))),
      ],
      signer,
    }),
  };
}

/** `given` as the DER of a P-256 public key, written as Node writes one. */
function p256(given: Uint8Array): Buffer | undefined {
  try {
    const key = createPublicKey({ key: Buffer.from(given), format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return undefined;
    const spki = spkiOf(key);
    return spki.length === SPKI_BYTES ? spki : undefined;
  } catch {
    return undefined;
  }
}
