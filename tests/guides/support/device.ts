/**
 * What the device guides' walks share: the reader's spoken files, which the
 * simulated device hears by the words beside each WAV.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { wavOf } from "../../../apps/cli/src/features/device/audio.js";

/** `<folder>/<name>.wav`, a second's silence, with `words` in `<name>.txt` beside it: the simulated device hears the words. */
export function said(folder: string, name: string, words: string): string {
  const wav = join(folder, `${name}.wav`);
  writeFileSync(wav, wavOf(new Int16Array(16_000)));
  writeFileSync(join(folder, `${name}.txt`), `${words}\n`);
  return wav;
}
