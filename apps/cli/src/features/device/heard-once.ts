import { editDistance } from "../../shared/nearest.js";
import { REAL_DEVICE_TIME, type DeviceTime } from "./device-time.js";

/** How long after a device the others may bring the same words: each decides by itself when the person was done. */
const SAME_WORDS_MS = 3_000;
/** How long one that heard them first waits to see whether another heard them too: longer than most take, and still at once for a person. */
const OTHERS_MS = 350;
/** The words compared, at most: their beginning tells two sentences apart. */
const COMPARED_MAX = 300;
/** How many utterances are remembered as taken, by their keys alone, for a device that asks again. */
const TAKEN_MAX = 64;

const wordsOf = (text: string): string => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ").slice(0, COMPARED_MAX);

/** One recogniser hears a word a little otherwise than another: a fifth of the letters may differ, and none of a few. */
const alike = (one: string, other: string): boolean => {
  const letters = Math.min(one.length, other.length);
  return Math.abs(one.length - other.length) <= letters / 5 && editDistance(one, other) <= letters / 5;
};

export interface HeardOnce {
  /** Whether another device brought these words just now; if none did, they are `device`'s, and so is `key` from then on. */
  elsewhere(device: string, key: string, text: string): boolean;
  /** Whether no other device brings the words of `key` too: `others` says whether there are any that may, which are waited for a moment. */
  alone(key: string, others: boolean): Promise<boolean>;
  /** The device that brought `key` answers nothing after all. */
  letGo(key: string): void;
}

/**
 * Two devices in earshot of one person hear the same words, and one answers: the first to bring them. The words are kept
 * in memory alone, for as long as it takes.
 */
export function heardOnce(time: DeviceTime = REAL_DEVICE_TIME): HeardOnce {
  const lately = new Map<string, { readonly device: string; readonly words: string; also: boolean }>();
  const taken = new Set<string>();
  return {
    elsewhere: (device, key, text) => {
      if (taken.has(key)) return false;
      const words = wordsOf(text);
      const same = [...lately.values()].find((one) => one.device !== device && alike(one.words, words));
      if (same !== undefined) {
        same.also = true;
        return true;
      }
      lately.set(key, { device, words, also: false });
      time.setTimeout(() => lately.delete(key), SAME_WORDS_MS).unref?.();
      taken.add(key);
      const [oldest] = taken;
      if (taken.size > TAKEN_MAX && oldest !== undefined) taken.delete(oldest);
      return false;
    },
    alone: async (key, others) => {
      const its = lately.get(key);
      if (its === undefined || !others) return its?.also !== true;
      await new Promise<void>((resolve) => void time.setTimeout(resolve, OTHERS_MS));
      return !its.also;
    },
    letGo: (key) => {
      lately.delete(key);
      taken.delete(key);
    },
  };
}
