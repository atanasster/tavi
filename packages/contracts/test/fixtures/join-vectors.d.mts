import type { JOIN_ENDPOINTS, JOIN_USER } from "@tavi/contracts";

/** What a unit keeps in place of its code. */
export function verifierOf(code: { readonly user: string; readonly code: string; readonly salt: Uint8Array }): Buffer;

/** Seals and opens in turn, each message under the next count. */
export interface Sealer {
  readonly seal: (plain: Uint8Array) => Buffer;
  readonly open: (sealed: Uint8Array) => Buffer;
}
/** A unit's half of the key exchange. */
export interface UnitHalf {
  /** The reply to a command; nothing for a wrong proof. */
  readonly answer: (message: Uint8Array) => Buffer | undefined;
  readonly seal: () => Sealer;
}
export function unitHalf(unit: {
  readonly salt: Uint8Array;
  readonly verifier: Uint8Array;
  readonly secret: Uint8Array;
  readonly nonce: Uint8Array;
}): UnitHalf;

export const JOIN_UNIT: Readonly<Record<string, unknown>> & { readonly unit: string };

interface Exchange {
  readonly command: Buffer;
  readonly response: Buffer;
}
export const NETWORK_MESSAGES: Readonly<
  Record<
    "listens" | "count" | "page" | "given" | "applied" | "connecting" | "connected" | "wrongPassword" | "ready" | "notFound",
    Exchange
  >
>;

export interface JoinSessionVector {
  readonly name: string;
  readonly user: string;
  readonly code: string;
  readonly salt: string;
  readonly verifier: string;
  readonly clientSecret: string;
  readonly unitSecret: string;
  readonly exchange: { readonly command0: string; readonly response0: string; readonly command1: string; readonly response1: string };
  readonly nonce: string;
  readonly sealed: readonly { readonly endpoint: string; readonly from: "client" | "unit"; readonly text: string; readonly bytes: string }[];
}
export function joinSessionVectors(contracts: {
  readonly JOIN_USER: typeof JOIN_USER;
  readonly JOIN_ENDPOINTS: typeof JOIN_ENDPOINTS;
}): {
  readonly sessions: readonly JoinSessionVector[];
  readonly networks: readonly { readonly name: string; readonly command: string; readonly response: string }[];
};
