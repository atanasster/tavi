import { cpSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * The voices a reader fetches with `tavi setup speech --voices --yes` (127 MB), kept between walks: the first walk
 * fetches them as the reader does, and the ones after it copy what that one fetched.
 */
const kept = process.env["TAVI_GUIDE_SPEECH_VOICES"] ?? join(homedir(), ".cache/tavi-speech-voices");

/**
 * Sets the voices up in `dataDir`: what a walk kept before is copied in, and `tavi` then fetches whatever of it is
 * missing or no longer the listed file, so a copy that was cut short or an older list mends itself.
 */
export function installVoices(dataDir: string, tavi: (...args: string[]) => string): void {
  const into = join(dataDir, "speech");
  if (existsSync(kept)) {
    mkdirSync(into, { recursive: true });
    cpSync(kept, into, { recursive: true });
  }
  tavi("setup", "speech", "--voices", "--yes");
  cpSync(into, kept, { recursive: true });
}
