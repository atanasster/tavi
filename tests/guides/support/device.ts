/**
 * What the device guides' walks share: the reader's spoken files, which the
 * simulated device hears by the words beside each WAV.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { wavOf } from "../../../apps/cli/src/features/device/audio.js";
import { MODEL } from "../../../scripts/docs/session.mjs";

/**
 * The walks' model connection marked `--local-only`: the device profile sends
 * nothing to a connection that is not local, and the walks' hosted model
 * stands in for the board's own, as a reader's server on their own network is
 * marked. Run before the owner starts with `--profile device`.
 */
export const LOCAL_STAND_IN = [
  "models",
  "add",
  MODEL.connection,
  "--base-url",
  MODEL.baseUrl,
  "--model",
  MODEL.main,
  "--credential",
  MODEL.connection,
  "--local-only",
] as const;

/** `<folder>/<name>.wav`, a second's silence, with `words` in `<name>.txt` beside it: the simulated device hears the words. */
export function said(folder: string, name: string, words: string): string {
  const wav = join(folder, `${name}.wav`);
  writeFileSync(wav, wavOf(new Int16Array(16_000)));
  writeFileSync(join(folder, `${name}.txt`), `${words}\n`);
  return wav;
}
