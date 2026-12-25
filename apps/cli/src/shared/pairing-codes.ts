import { randomInt, timingSafeEqual } from "node:crypto";

import { PAIRING_CODE_DIGITS, PAIRING_CODE_MS, PAIRING_TRIES } from "@tavi/contracts";

export interface PairingCode<Name extends string = string> {
  /** Whom it lets in: a screen's name, or the device a board is to be part of. */
  readonly name: Name;
  readonly code: string;
  readonly expiresAt: number;
}

/**
 * The codes a person was given to let something in, kept in memory alone: a process that stops forgets them. There is
 * one for each name at a time, it is good once, and whoever reads it off this computer types it where it is asked for.
 */
export function createPairingCodes<Name extends string>(now: () => number) {
  const codes = new Map<Name, PairingCode<Name>>();
  let wrong = 0;
  const waiting = (): readonly PairingCode<Name>[] => {
    for (const [name, { expiresAt }] of codes) if (expiresAt <= now()) codes.delete(name);
    return [...codes.values()];
  };

  return {
    /** A new code for `name`, in place of the one it had. The person asked for it, so the wrong tries count afresh. */
    begin: (name: Name): PairingCode<Name> => {
      codes.delete(name);
      const others = waiting();
      let code: string;
      do code = String(randomInt(10 ** PAIRING_CODE_DIGITS)).padStart(PAIRING_CODE_DIGITS, "0");
      while (others.some((one) => one.code === code));
      const made = { name, code, expiresAt: now() + PAIRING_CODE_MS };
      codes.set(name, made);
      wrong = 0;
      return made;
    },
    /** What `code` is for, once; a wrong one counts against every code that is out. */
    take: (code: string): PairingCode<Name> | undefined => {
      const given = Buffer.from(code);
      // Each is compared in full, so the time it takes says nothing of how close a guess was.
      const [found] = waiting().filter((one) => given.length === one.code.length && timingSafeEqual(given, Buffer.from(one.code)));
      if (found !== undefined) {
        codes.delete(found.name);
        wrong = 0;
        return found;
      }
      wrong += 1;
      if (wrong >= PAIRING_TRIES) {
        codes.clear();
        wrong = 0;
      }
      return undefined;
    },
    /** Puts back a code that was right and let nobody in, unless there is another for its name since. */
    restore: (code: PairingCode<Name>): void => {
      if (!codes.has(code.name)) codes.set(code.name, code);
    },
    /** The code for `name` is good for nothing: whom it was for is gone. */
    forget: (name: Name): void => void codes.delete(name),
    waiting,
  };
}
