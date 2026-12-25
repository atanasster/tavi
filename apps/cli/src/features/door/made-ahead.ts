import type { Locale } from "@tavi/contracts/i18n";

import type { Speaking } from "./speech.js";

/** What is said in the same words each time, made into sound before it is wanted: a word at once is what it is for. */
export interface MadeAhead extends Speaking {
  /** Makes these, once nothing else is to be said. */
  readonly prepare: (lines: readonly { readonly text: string; readonly lang: Locale }[]) => void;
}

/** The most kept: the words of two languages, and as many again for a household that changed its own. */
const KEPT_MAX = 64;

/** `speech`, which says at once what was made ahead. */
export function madeAhead(speech: () => Speaking | undefined): MadeAhead {
  type Sounds = Parameters<Parameters<Speaking["say"]>[2]>[0][];
  const kept = new Map<string, Sounds>();
  const making = new Set<string>();
  const keyOf = (text: string, lang: Locale): string => `${lang} ${text}`;

  return {
    say: (text, lang, onSound, options) => {
      const sounds = kept.get(keyOf(text, lang));
      const by = speech();
      if (sounds === undefined)
        return by?.say(text, lang, onSound, options) ?? { done: Promise.reject(new Error("there is no speech")), drop: () => {} };
      for (const sound of sounds) onSound(sound);
      return { done: Promise.resolve(), drop: () => {} };
    },
    prepare: (lines) => {
      for (const { text, lang } of lines) {
        const key = keyOf(text, lang);
        if (kept.has(key) || making.has(key)) continue;
        const sounds: Sounds = [];
        const saying = speech()?.say(text, lang, (sound) => void sounds.push(sound), { ahead: true });
        if (saying === undefined) return;
        making.add(key);
        saying.done
          .then(() => {
            const [oldest] = kept.keys();
            if (kept.size >= KEPT_MAX && oldest !== undefined) kept.delete(oldest);
            kept.set(key, sounds);
          })
          // It is made when it is said, or said to be impossible then.
          .catch(() => undefined)
          .finally(() => making.delete(key));
      }
    },
  };
}
