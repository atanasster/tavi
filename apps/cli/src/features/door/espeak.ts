import { accessSync, constants, existsSync, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

import { definedOnly } from "@tavi/contracts/util";

/** Where installers put a program, whatever a service's own PATH says. */
const PROGRAMS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];

export interface Espeak {
  readonly program: string;
  /** Its data, where that is beside it: what is confined may read it there, on whatever disk it is. */
  readonly data?: string;
}

/**
 * espeak-ng, where the person installed it: it makes the phonemes that the voices say. Its licence is not Tavi's, so
 * Tavi carries no copy and runs it as a program of its own.
 */
export function findEspeak(path = process.env["PATH"] ?? "", places: readonly string[] = PROGRAMS): Espeak | undefined {
  for (const directory of [...path.split(delimiter), ...places]) {
    if (!directory.startsWith("/")) continue;
    try {
      const found = join(directory, "espeak-ng");
      accessSync(found, constants.X_OK);
      if (!statSync(found).isFile()) continue;
      const program = realpathSync(found);
      const data = join(dirname(dirname(program)), "share", "espeak-ng-data");
      return existsSync(data) ? { program, data } : { program };
    } catch {
      // Not there.
    }
  }
  return undefined;
}

/** The one `speech.json` names, while it is there, else the one that is found. `gone` is what it names and is not there. */
export function espeakOf(
  named: { readonly program: string; readonly data?: string | undefined } | undefined,
  find: () => Espeak | undefined,
): { readonly espeak: Espeak | undefined; readonly gone?: string } {
  const gone = [named?.program, named?.data].find((path) => path !== undefined && !existsSync(path));
  if (named === undefined || gone !== undefined) return { espeak: find(), ...definedOnly({ gone }) };
  return { espeak: definedOnly(named) };
}

/** How it is installed. */
export const espeakInstall = (platform: NodeJS.Platform): string =>
  platform === "darwin" ? "brew install espeak-ng" : "sudo apt install espeak-ng";
