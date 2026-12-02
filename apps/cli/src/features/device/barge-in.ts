import { BARGE_IN_MIN_SPEECH_MS, type DeviceInterruptResult } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";

/**
 * Barge-in: the person speaks while the device is talking. Not every sound
 * does: a backchannel ("mm-hm", "yeah", „аха“) says "go on", and a burst
 * shorter than `BARGE_IN_MIN_SPEECH_MS` with nothing recognised yet is a
 * cough or a click. Anything else stops the turn.
 */

/** Words that, alone or together, only say "I'm listening, go on", per language, lower-cased. */
const BACKCHANNELS: Readonly<Record<Locale, ReadonlySet<string>>> = {
  // A hyphen splits a word ("mm-hmm" is "mm" "hmm"), so each spelling a recogniser writes is covered by its parts.
  en: new Set([..."mm mmm hm hmm mhm mhmm uh huh aha ah oh yeah yes yep ok okay right sure cool nice wow".split(" "), "i see", "got it"]),
  // Not a lone „а“ or „о“: „а?“ asks something. Latin "ok" is how a recogniser often writes „окей“.
  bg: new Set([..."мм ммм мхм хм аха ъхъ да добре ясно така разбирам окей ок супер уау ok okay".split(" "), "аз разбирам"]),
};

/** Whether `transcript` is only backchannel words: "yeah, yeah", „аха, ясно“. An empty one is not. */
export function isBackchannel(transcript: string, locale: Locale): boolean {
  const said = transcript
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((word) => word !== "");
  if (said.length === 0) return false;
  const words = BACKCHANNELS[locale];
  // Greedy, two words before one: "got it", „аз разбирам“.
  for (let i = 0; i < said.length; ) {
    const two = `${said[i]} ${said[i + 1] ?? ""}`;
    if (i + 1 < said.length && words.has(two)) i += 2;
    else if (words.has(said[i] ?? "")) i += 1;
    else return false;
  }
  return true;
}

/** Why speech over the device does not stop its turn, or undefined when it does. */
export function bargeInRefusal(
  input: { readonly speechMs: number; readonly transcript?: string | undefined },
  locale: Locale,
): DeviceInterruptResult["reason"] {
  const transcript = input.transcript?.trim() ?? "";
  if (transcript !== "") return isBackchannel(transcript, locale) ? "backchannel" : undefined;
  return input.speechMs < BARGE_IN_MIN_SPEECH_MS ? "short" : undefined;
}
