import { createCipheriv, createDecipheriv } from "node:crypto";

import { JOIN_ENDPOINTS, TaviError, type JoinEndpoint } from "@tavi/contracts";

import { decodeMessage, encodeMessage, type Message } from "./protobuf.js";
import { srpClient } from "./srp.js";

/** What takes one question at a time to a unit and brings its answer: a cable's console, or HTTP. */
export interface UnitCarrier {
  /** The unit's answer; `refused` when it answered that it would not. Throws when no answer came. */
  readonly ask: (endpoint: JoinEndpoint, body: Uint8Array) => Promise<Buffer | "refused">;
  readonly close: () => void;
}

/** What is said once the code is proved: nobody else reads it or changes it. */
export interface UnitSession {
  readonly ask: (endpoint: JoinEndpoint, body: Uint8Array) => Promise<Buffer>;
}

/** Why there is no session: the code is not this unit's, or the unit begins none just now. */
export type SessionRefusal = "code" | "later";

/* Espressif's `SessionData`, `Sec2Payload` and what they hold, by field. */
const SECURITY = 2;
const SECURITY_VERSION = 2;
const PAYLOAD = 12;
const KIND = 1;
const COMMAND_0 = { kind: 0, field: 20 };
const RESPONSE_0 = { kind: 1, field: 21 };
const COMMAND_1 = { kind: 2, field: 22 };
const RESPONSE_1 = { kind: 3, field: 23 };
const STATUS_TOO_MANY = 3;

const KEY_BYTES = 32;
const TAG_BYTES = 16;
/** Eight bytes the unit made up for this session, and a count of four. */
const NONCE_BYTES = 12;
const COUNT_AT = 8;

const command = (which: { readonly kind: number; readonly field: number }, body: Uint8Array): Buffer =>
  encodeMessage([
    [SECURITY, SECURITY_VERSION],
    [
      PAYLOAD,
      encodeMessage([
        [KIND, which.kind],
        [which.field, body],
      ]),
    ],
  ]);

const response = (answer: Buffer, which: { readonly kind: number; readonly field: number }): Message => {
  const said = decodeMessage(answer);
  const payload = said.message(PAYLOAD);
  if (said.number(SECURITY) !== SECURITY_VERSION || payload.number(KIND) !== which.kind)
    throw new TaviError("UNAVAILABLE", "the unit answered with something other than its half of the key exchange");
  return payload.message(which.field);
};

/**
 * Espressif's security 2, from the side of who joins a unit. The unit shows that it has the code's verifier just as
 * this end shows that it knows the code, so an answer from anything else is `code` too. A unit takes one session at a
 * time, and a new one ends the last.
 */
export async function openUnitSession(
  carrier: UnitCarrier,
  user: string,
  code: string,
  /** `proving` is called as the proof goes out: from then on, whatever answers has had one guess at the code. */
  { secret, proving }: { readonly secret?: Uint8Array; readonly proving?: () => void } = {},
): Promise<UnitSession | SessionRefusal> {
  const srp = srpClient(user, code, secret);
  const first = await carrier.ask(
    JOIN_ENDPOINTS.session,
    command(
      COMMAND_0,
      encodeMessage([
        [1, user],
        [2, srp.publicKey],
      ]),
    ),
  );
  if (first === "refused") return "later";
  const offered = response(first, RESPONSE_0);
  if (offered.number(1) === STATUS_TOO_MANY) return "later";
  const proof = offered.number(1) === 0 ? srp.answer(offered.bytes(3), offered.bytes(2)) : undefined;
  if (proof === undefined) throw new TaviError("UNAVAILABLE", "the unit's half of the key exchange is not usable");
  proving?.();
  const second = await carrier.ask(JOIN_ENDPOINTS.session, command(COMMAND_1, encodeMessage([[1, proof.proof]])));
  if (second === "refused") return "code";
  const proved = response(second, RESPONSE_1);
  const nonce = Buffer.from(proved.bytes(3));
  if (proved.number(1) !== 0 || !proof.proves(proved.bytes(2))) return "code";
  // Neither proof covers it, so anybody on the way could have changed it: another count than the first is not a unit's.
  if (nonce.length !== NONCE_BYTES || nonce.readUInt32BE(COUNT_AT) !== 1)
    throw new TaviError("UNAVAILABLE", "the unit's half of the key exchange is not usable");
  return sealed(carrier, proof.key.subarray(0, KEY_BYTES), nonce);
}

/** Every message, either way, takes the next count, so one that is lost leaves the ends apart and the session is over. */
function sealed(carrier: UnitCarrier, key: Buffer, nonce: Buffer): UnitSession {
  let over = false;
  let last: Promise<unknown> = Promise.resolve();
  const next = (): Buffer => {
    const now = Buffer.from(nonce);
    nonce.writeUInt32BE(nonce.readUInt32BE(COUNT_AT) + 1, COUNT_AT);
    return now;
  };
  const ask = async (endpoint: JoinEndpoint, body: Uint8Array): Promise<Buffer> => {
    if (over) throw new TaviError("UNAVAILABLE", "the session with the unit is over");
    over = true;
    const cipher = createCipheriv("aes-256-gcm", key, next());
    const answer = await carrier.ask(endpoint, Buffer.concat([cipher.update(body), cipher.final(), cipher.getAuthTag()]));
    if (answer === "refused") throw new TaviError("UNAVAILABLE", "the unit did not take what it was told");
    if (answer.length < TAG_BYTES) throw new TaviError("UNAVAILABLE", "the unit's answer was cut short");
    const decipher = createDecipheriv("aes-256-gcm", key, next(), { authTagLength: TAG_BYTES });
    decipher.setAuthTag(answer.subarray(answer.length - TAG_BYTES));
    let opened: Buffer;
    try {
      opened = Buffer.concat([decipher.update(answer.subarray(0, answer.length - TAG_BYTES)), decipher.final()]);
    } catch {
      throw new TaviError("UNAVAILABLE", "the unit's answer was changed on its way");
    }
    over = false;
    return opened;
  };
  return {
    ask: (endpoint, body) => {
      const asked = last.then(() => ask(endpoint, body));
      last = asked.catch(() => undefined);
      return asked;
    },
  };
}
