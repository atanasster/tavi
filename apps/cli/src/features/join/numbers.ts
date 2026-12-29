import { randomInt } from "node:crypto";

import { JOIN_TICKET_MS, MATCH_CHOICES } from "@tavi/contracts";
import { isCommitted, matchNonce, matchOf } from "@tavi/joining";
import { NODE_JOIN } from "@tavi/joining/node";

/**
 * The most values given out in ten minutes, to all that ask together. Whoever stands between a unit and this computer hopes
 * that two numbers come out the same, one time in a million: this is how often they may try.
 */
const VALUES_MAX = 10;
const VALUES_MS = 10 * 60_000;
/** How long a number is good for: as long as a code. */
const NUMBER_HOLDS_MS = JOIN_TICKET_MS;
/** In how many of its six places each number shown differs from every other: a person looks at them only for a moment. */
const DIFFERS_IN = 4;

/** What a unit is held to by the value it said first, and the number once it said that value. */
export interface UnitNumber {
  readonly commit: string;
  /** This server's own value. */
  readonly nonce: string;
  readonly untilMs: number;
  made: { readonly number: string; readonly secret: string; readonly among: readonly string[] } | undefined;
}

/** What a unit said its value is, on a connection where it was shown that certificate. */
export interface Revealed {
  readonly unit: string;
  readonly server: string;
  readonly nonce: string;
  readonly certificate: Uint8Array;
}

const differIn = (one: string, other: string): number => [...one].filter((digit, at) => digit !== other[at]).length;

/** `number` among others that are nobody's, in an order that says nothing. */
export function amongOthers(number: string, upTo: (end: number) => number = randomInt): readonly string[] {
  const all = [number];
  while (all.length < MATCH_CHOICES) {
    const other = String(upTo(1_000_000)).padStart(number.length, "0");
    if (all.every((one) => differIn(one, other) >= DIFFERS_IN)) all.splice(upTo(all.length + 1), 0, other);
  }
  return all;
}

/** Makes the numbers of the units that ask: whose they are, and until when, is kept with each. */
export function createNumbers(now: () => number) {
  let given: readonly number[] = [];
  return {
    /** Holds a unit to its value; undefined where no more are given just now: it shows a code. */
    begin: (commit: string): UnitNumber | undefined => {
      const at = now();
      given = given.filter((ms) => at - ms < VALUES_MS);
      if (given.length >= VALUES_MAX) return undefined;
      given = [...given, at];
      return { commit, nonce: matchNonce(NODE_JOIN), untilMs: at + NUMBER_HOLDS_MS, made: undefined };
    },
    isOver: ({ untilMs }: UnitNumber): boolean => untilMs <= now(),
    /** Makes its number, unless that is not the value it was held to. The same said again is the same number. */
    make: (kept: UnitNumber, { unit, server, nonce, certificate }: Revealed): boolean => {
      if (!isCommitted(NODE_JOIN, kept.commit, unit, nonce)) return false;
      if (kept.made !== undefined) return true;
      const { number, secret } = matchOf(NODE_JOIN, { unit, server, certificate, unitNonce: nonce, serverNonce: kept.nonce });
      kept.made = { number, secret, among: amongOthers(number) };
      return true;
    },
  };
}
