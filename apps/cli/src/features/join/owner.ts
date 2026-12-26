import { isIP } from "node:net";

import {
  hostAndPort,
  JOIN_TICKET_MS,
  keyedError,
  readSetupCode,
  UNIT_HTTP_PORT,
  type HardwareJoin,
  type JoinTicket,
  type JoinUnit,
  type LinkNotAsked,
} from "@tavi/contracts";
import { clientNamed, openUnitJoin, type UnitJoin } from "@tavi/joining";
import { NODE_JOIN } from "@tavi/joining/node";

import { isHomeNetwork, isLinkLocal, isOneOf, isTailnet, isUniqueLocal } from "../../shared/address-ranges.js";
import { createAskers, type Asker } from "./askers.js";
import { openHttpCarrier } from "./http-carrier.js";
import { findUnits, type FindUnits, type UnitPlace } from "./nearby.js";

/** How long a unit may take to say what it is, which costs it nothing. */
const SAYS_MS = 5_000;
/** How long the tries at one unit's code are counted together. */
const JOIN_HOLDS_MS = JOIN_TICKET_MS;
/** The most units being joined at once: the oldest is forgotten for one more. */
const JOINS_MAX = 8;

export interface UnitJoinerOptions {
  /** This computer's addresses on home networks. */
  readonly addresses: () => readonly string[];
  /** Every address of this computer, on any network. */
  readonly own: () => readonly string[];
  readonly now: () => number;
  readonly warn: (what: string, error: unknown) => void;
  /** Whether a unit may be asked at that address; a home's own, unless a test says otherwise. */
  readonly near?: (address: string) => boolean;
  readonly find?: FindUnits;
}

/** The owner's side of joining a unit that is on the home network already. */
export interface UnitJoiner {
  /** Who is there: whoever announces itself, or whoever answers at `at`. */
  readonly nearby: (at?: string) => Promise<readonly { readonly at: string; readonly says: JoinUnit }[]>;
  /** One asks at the door to be added, from this address: undefined once it is listed, or why it is not. */
  readonly asks: (from: { readonly unit: string; readonly address: string; readonly port: number }) => Promise<LinkNotAsked | undefined>;
  /** Those that ask, the one that has asked longest first. */
  readonly asking: () => readonly Asker[];
  /** A person says that one of them is not theirs. */
  readonly turnAway: (unit: { readonly at: string; readonly unit: string }) => void;
  /** Proves its code and hands it what `ticket` makes, once the code is right, under a name made of its maker's for the model. */
  readonly join: (
    unit: { readonly at: string; readonly unit: string; readonly code?: string | undefined },
    ticket: () => Promise<JoinTicket>,
  ) => Promise<HardwareJoin>;
}

/** On the home's own network, or a cable to this computer. Not what is further away, a tailnet's computers with it: whoever asks would reach it as this computer does. */
const isNear = (address: string): boolean =>
  !isTailnet(address) && (isHomeNetwork(address) || isUniqueLocal(address) || isLinkLocal(address));

/** An address, with a port or without: `192.168.1.40`, `192.168.1.40:80`, `[fd00::1]:80`. */
export function readUnitPlace(at: string): UnitPlace | undefined {
  const text = at.trim();
  const [, bracketed, plain, port] = /^(?:\[([^\]]+)\]|([^:]+))(?::(\d{1,5}))?$/.exec(text) ?? [];
  const address = isIP(text) === 6 ? text : (bracketed ?? plain ?? "");
  const number = port === undefined ? UNIT_HTTP_PORT : Number(port);
  return isIP(address) === 0 || number === 0 || number > 65_535 ? undefined : { address, port: number };
}

const keyOf = ({ address, port }: UnitPlace, unit: string): string => `${hostAndPort(address, port)} ${unit}`;

export function createUnitJoiner({ addresses, own, now, warn, near = isNear, find = findUnits }: UnitJoinerOptions): UnitJoiner {
  /** `spent`: its five codes were tried. */
  const joins = new Map<string, { readonly join: Promise<UnitJoin>; readonly untilMs: number; spent?: true }>();
  /** Nor this computer itself, whose ports whoever asks may not see from where they are. */
  const mayAsk = ({ address }: UnitPlace): boolean => near(address) && !isOneOf(own())(address);
  const askers = createAskers({
    mayCall: mayAsk,
    call: async (place, unit) => {
      // It asks anew, so a person pressed for another code on it: the tries at the one before are over.
      const key = keyOf(place, unit);
      if (joins.get(key)?.spent === true) forget(key);
      return (await says(place)).says;
    },
    now,
  });
  const placeOf = (at: string): UnitPlace => {
    const place = readUnitPlace(at);
    if (place === undefined) throw keyedError("INVALID_INPUT", "error.join.badPlace");
    if (!mayAsk(place)) throw keyedError("INVALID_INPUT", "error.join.farAway");
    return place;
  };
  const open = async ({ address, port }: UnitPlace, answerMs?: number): Promise<UnitJoin> =>
    await openUnitJoin(openHttpCarrier(address, port, answerMs), NODE_JOIN);
  const says = async (place: UnitPlace) => {
    const join = await open(place, SAYS_MS);
    join.close();
    return { at: hostAndPort(place.address, place.port), says: join.says };
  };
  const forget = (key: string): void => {
    const under = joins.get(key);
    joins.delete(key);
    void under?.join.then(({ close }) => close()).catch(() => undefined);
  };
  /** The join of that unit there: the one under way, whose wrong codes count, or a new one. */
  const joinOf = async (place: UnitPlace, unit: string): Promise<UnitJoin> => {
    for (const [other, { untilMs }] of joins) if (untilMs <= now()) forget(other);
    const key = keyOf(place, unit);
    const under = joins.get(key);
    if (under !== undefined) return await under.join;
    // Whoever asks while it is opened is told the same.
    const join = open(place).then((opened) => {
      if (opened.says.unit === unit) return opened;
      opened.close();
      throw keyedError("CONFLICT", "error.join.otherUnit");
    });
    const [oldest] = joins.keys();
    if (oldest !== undefined && joins.size >= JOINS_MAX) forget(oldest);
    joins.set(key, { join, untilMs: now() + JOIN_HOLDS_MS });
    try {
      return await join;
    } catch (error) {
      forget(key);
      throw error;
    }
  };
  return {
    nearby: async (at) => {
      if (at !== undefined) return [await says(placeOf(at))];
      let places: readonly UnitPlace[];
      try {
        places = await find(addresses());
      } catch (error) {
        warn("could not look for units on the network", error);
        throw keyedError("UNAVAILABLE", "error.join.cannotLook");
      }
      const asked = await Promise.allSettled(places.filter(mayAsk).map(says));
      for (const one of asked) if (one.status === "rejected") warn("what announces itself as a unit did not say what it is", one.reason);
      // One that has two addresses here is one unit.
      const units = asked.flatMap((one) => (one.status === "fulfilled" ? [one.value] : []));
      return units.filter(({ says: { unit } }, index) => units.findIndex((other) => other.says.unit === unit) === index);
    },
    asks: async ({ unit, address, port }) => await askers.ask(unit, { address, port }),
    asking: askers.list,
    turnAway: ({ at, unit }) => {
      const place = readUnitPlace(at);
      if (place !== undefined) askers.turnAway(unit, place);
    },
    join: async ({ at, unit, code }, ticket) => {
      const given = code === undefined ? undefined : readSetupCode(code);
      if (code !== undefined && given === undefined) throw keyedError("INVALID_INPUT", "error.join.badCode");
      if (given?.unit !== undefined && given.unit !== unit) throw keyedError("INVALID_INPUT", "error.join.otherLabel");
      const place = placeOf(at);
      const join = await joinOf(place, unit);
      const { state, network } = join.says;
      if (state === "joined" || !network) {
        // No code was tried, and the person goes and changes just this: it is asked afresh.
        forget(keyOf(place, unit));
        throw keyedError("CONFLICT", state === "joined" ? "error.join.hasHome" : "error.join.noNetwork");
      }
      const proof = await join.prove(given === undefined ? { button: true } : { code: given.code });
      if (proof.state === "wrong" && proof.left === 0) {
        const under = joins.get(keyOf(place, unit));
        if (under !== undefined) under.spent = true;
        // Its screen shows that code no more.
        askers.forget(unit, place);
      }
      if (proof.state !== "proved") return proof;
      const why = await proof.unit.give(clientNamed(await ticket(), proof.unit.says));
      forget(keyOf(place, unit));
      if (why === undefined) askers.forget(unit, place);
      return why === undefined ? { state: "joined", unit } : { state: "refused", why };
    },
  };
}
