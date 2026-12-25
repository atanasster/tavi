import { z } from "zod";

/**
 * How a unit is joined, whoever does it: the constants both ends of the exchange hold. What is said is in
 * `device-messages.ts` (`who`, `unit`, `ticket`, `kept`); the session it is said in is Espressif's provisioning
 * session, its security 2, as their own phone libraries speak it.
 */

/** The user the session names; the setup code is its password. */
export const JOIN_USER = "tavi";
/** A unit's setup code: eight digits, made at random for that unit alone. */
export const SetupCodeSchema = z.string().regex(/^[0-9]{8}$/);
/** The code of a unit that proves itself by a press of its button and has none. */
export const JOIN_BUTTON_CODE = "00000000";
/** Wrong codes in a row that end a join. */
export const JOIN_WRONG_CODES_MAX = 5;

/** What a unit answers on, by any carrier. The first answers anyone; the second opens the session; the rest are inside it. */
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
} as const;
export type JoinEndpoint = (typeof JOIN_ENDPOINTS)[keyof typeof JOIN_ENDPOINTS];

/** The longest line a console carries, its end left out. */
export const JOIN_LINE_MAX = 4_096;

/** A code as a person typed it: the spaces and hyphens a label is easier to read with are nothing. */
export function readSetupCode(typed: string): string | undefined {
  const code = SetupCodeSchema.safeParse(typed.replace(/[\s-]/g, ""));
  return code.success ? code.data : undefined;
}
