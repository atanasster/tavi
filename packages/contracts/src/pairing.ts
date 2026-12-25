import { z } from "zod";

/** The code a person reads off this computer and gives a screen or a board that is to be let in: its digits, how long it is good for, and how many wrong ones in a row void every code that is out. */
export const PAIRING_CODE_DIGITS = 6;
export const PAIRING_CODE_MS = 10 * 60_000;
export const PAIRING_TRIES = 5;
export const PairingCodeSchema = z.string().regex(new RegExp(`^\\d{${String(PAIRING_CODE_DIGITS)}}$`));
