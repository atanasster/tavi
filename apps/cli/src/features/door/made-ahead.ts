import type { Locale } from "@tavi/contracts/i18n";

import type { Speaking } from "./speech.js";

/** What is said in the same words each time, made into sound before it is wanted: a word at once is what it is for. */
export interface MadeAhead extends Speaking {
  /** Makes these, once nothing else is to be said. */
  readonly prepare: (lines: readonly { readonly text: string; readonly lang: Locale; readonly voice?: string | undefined }[]) => void;
}

/** The most kept: the words of two languages, and as many again for a household that changed its own, in each of a few voices. */
const KEPT_MAX = 256;

/** `speech`, which says at once what was made ahead. */
export function madeAhead(speech: () => Speaking | undefined): MadeAhead {
  type Sounds = Parameters<Parameters<Speaking["say"]>[2]>[0][];
  const kept = new Map<string, Sounds>();
  const making = new Set<string>();
  /** The speech that made them: another may have another voice. */
  let from: Speaking | undefined;
  const speechNow = (): Speaking | undefined => {
    const by = speech();
    if (by !== from) {
      kept.clear();
      making.clear();
      from = by;
    }
    return by;
  };
  const keyOf = (text: string, lang: Locale, voice = ""): string => `${lang} ${voice} ${text}`;

  return {
    say: (text, lang, onSound, options) => {
      const by = speechNow();
      const sounds = kept.get(keyOf(text, lang, options?.voice));
      if (sounds === undefined)
        return by?.say(text, lang, onSound, options) ?? { done: Promise.reject(new Error("there is no speech")), drop: () => {} };
      for (const sound of sounds) onSound(sound);
      return { done: Promise.resolve(), drop: () => {} };
    },
    prepare: (lines) => {
      const by = speechNow();
      if (by === undefined) return;
      for (const { text, lang, voice } of lines) {
        const key = keyOf(text, lang, voice);
        if (kept.has(key) || making.has(key)) continue;
        const sounds: Sounds = [];
        making.add(key);
        by.say(text, lang, (sound) => void sounds.push(sound), { ahead: true, voice })
          .done.then(() => {
            if (by !== from) return;
            const [oldest] = kept.keys();
            if (kept.size >= KEPT_MAX && oldest !== undefined) kept.delete(oldest);
            kept.set(key, sounds);
          })
          // It is made when it is said, or said to be impossible then.
          .catch(() => undefined)
          .finally(() => by === from && making.delete(key));
      }
    },
  };
}
