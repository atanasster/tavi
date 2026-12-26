import { TaviError } from "@tavi/contracts";

import { fromUtf8, joined, NO_BYTES, utf8 } from "./bytes.js";

/**
 * The little of Protocol Buffers that Espressif's messages need: whole numbers, and bytes, which hold text and
 * messages inside messages.
 */

type Field = readonly [number: number, value: number | Uint8Array | string];

const VARINT = 0;
const BYTES = 2;

function varint(value: number): number[] {
  const out: number[] = [];
  let rest = BigInt.asUintN(64, BigInt(value));
  do {
    const low = Number(rest & 0x7fn);
    rest >>= 7n;
    out.push(rest === 0n ? low : low | 0x80);
  } while (rest !== 0n);
  return out;
}

/** A number of 0 is left out, as the format has it. A message inside another is written even when it is empty: which one it is says something. */
export function encodeMessage(fields: readonly Field[]): Uint8Array {
  return joined(
    ...fields.flatMap(([number, value]) => {
      if (typeof value === "number") return value === 0 ? [] : [Uint8Array.from([...varint(number * 8 + VARINT), ...varint(value)])];
      const bytes = typeof value === "string" ? utf8(value) : value;
      return [Uint8Array.from([...varint(number * 8 + BYTES), ...varint(bytes.length)]), bytes];
    }),
  );
}

export interface Message {
  /** 0 when it was left out. A negative number comes as it was sent, in 32 bits. */
  readonly number: (field: number) => number;
  /** Empty when it was left out. */
  readonly bytes: (field: number) => Uint8Array;
  readonly text: (field: number) => string;
  readonly message: (field: number) => Message;
  readonly messages: (field: number) => readonly Message[];
  readonly has: (field: number) => boolean;
}

const unreadable = (): TaviError => new TaviError("UNAVAILABLE", "the unit sent a message that cannot be read");

/** Reads a message whole, or throws. Fields nobody asks for are passed over; of a field said twice the last one counts. */
export function decodeMessage(bytes: Uint8Array): Message {
  const numbers = new Map<number, number>();
  const parts = new Map<number, Uint8Array[]>();
  let at = 0;
  const readVarint = (): bigint => {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = bytes[at];
      if (byte === undefined) throw unreadable();
      at += 1;
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return value;
    }
    throw unreadable();
  };
  const skip = (length: number): Uint8Array => {
    if (length > bytes.length - at) throw unreadable();
    at += length;
    return bytes.subarray(at - length, at);
  };
  while (at < bytes.length) {
    const tag = Number(readVarint());
    const field = Math.floor(tag / 8);
    switch (tag % 8) {
      case VARINT:
        numbers.set(field, Number(BigInt.asIntN(32, readVarint())));
        break;
      case BYTES: {
        const part = skip(Number(readVarint()));
        const said = parts.get(field);
        if (said === undefined) parts.set(field, [part]);
        else said.push(part);
        break;
      }
      case 1:
        skip(8);
        break;
      case 5:
        skip(4);
        break;
      default:
        throw unreadable();
    }
  }
  const last = (field: number): Uint8Array => parts.get(field)?.at(-1) ?? NO_BYTES;
  return {
    number: (field) => numbers.get(field) ?? 0,
    bytes: last,
    text: (field) => fromUtf8(last(field)),
    message: (field) => decodeMessage(last(field)),
    messages: (field) => (parts.get(field) ?? []).map(decodeMessage),
    has: (field) => parts.has(field) || numbers.has(field),
  };
}
