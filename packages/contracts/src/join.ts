import { z } from "zod";

import { UnitIdSchema } from "./units.js";

/**
 * How a unit is joined, whoever does it: the constants both ends of the exchange hold. What is said is in
 * `device-messages.ts` (`who`, `unit`, `ticket`, `kept`, `label`); the session it is said in is Espressif's provisioning
 * session, its security 2, as their own phone libraries speak it.
 */

/** The user the session names; the setup code is its password. */
export const JOIN_USER = "tavi";
/** A unit's setup code: eight digits, made at random for that unit alone. */
export const SetupCodeSchema = z.string().regex(/^[0-9]{8}$/);
/** The code of a unit that proves itself by a press of its button and has none. */
export const JOIN_BUTTON_CODE = "00000000";
/** What stands on the screen of a unit in place of its setup code, for a person to find among those the server shows them. */
export const MatchNumberSchema = z.string().regex(/^[0-9]{6}$/);
/** What either end makes at random for a number, and what says beforehand which one the unit made: 32 bytes, in hex. */
export const MatchValueSchema = z.string().regex(/^[0-9a-f]{64}$/);
/** How many numbers a person picks from. */
export const MATCH_CHOICES = 3;
/** Wrong codes in a row that end a join. */
export const JOIN_WRONG_CODES_MAX = 5;

/** What a unit answers on. `about` answers anyone, `session` opens the session, `label` is asked outside it; the rest are inside. */
export const JOIN_ENDPOINTS = {
  /** Espressif's account of the session offered, with ours beside it under `tavi`. */
  about: "proto-ver",
  session: "prov-session",
  /** Espressif's own: the networks a unit can see, and the one it is given. */
  scan: "prov-scan",
  network: "prov-config",
  /** Espressif's own: a unit that did not get on a network is made ready for another. */
  control: "prov-ctrl",
  /** Our messages, as JSON. */
  join: "tavi-join",
  /** On a cable alone, and answers anyone who holds it: a new setup code, for a unit whose label was lost or never made. */
  label: "tavi-label",
} as const;
export type JoinEndpoint = (typeof JOIN_ENDPOINTS)[keyof typeof JOIN_ENDPOINTS];

/** What a unit that can be joined announces itself as on the network it is on (DNS-SD), and where it answers when it does not say. */
export const UNIT_SERVICE = "tavi-unit";
export const UNIT_HTTP_PORT = 80;

/** The longest line a console carries, its end left out. */
export const JOIN_LINE_MAX = 4_096;

/** What a unit's label holds as a QR code: whose code it is, and the code. */
export const unitLabel = (unit: string, code: string): string => `tavi-unit:${unit}:${code}`;

/** A code as a person typed it, with the spaces and hyphens a label is easier to read with, or as its label was scanned. */
export function readSetupCode(given: string): { readonly code: string; readonly unit?: string } | undefined {
  const [, unit, labelled] = /^\s*tavi-unit:([^:]*):([^:]*?)\s*$/i.exec(given) ?? [];
  const code = SetupCodeSchema.safeParse(labelled ?? given.replace(/[\s-]/g, ""));
  if (!code.success) return undefined;
  if (unit === undefined) return { code: code.data };
  const whose = UnitIdSchema.safeParse(unit.toLowerCase());
  return whose.success ? { code: code.data, unit: whose.data } : undefined;
}
