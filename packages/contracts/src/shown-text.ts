import { z } from "zod";

/** Half of a surrogate pair is no character: text cut in the middle of one, which a JSON reader in another language refuses. */
export const isWholeText = (text: string): boolean => !/\p{Surrogate}/u.test(text);
export const HALF_CHARACTER_MESSAGE = "no half of a surrogate pair";

/**
 * Text for a person to read: 1 to `most` characters, counted as code points, with no control character. What is wrong with
 * one is said in words: whoever typed it is shown them, and a pattern tells them nothing.
 */
export const shownText = (most: number) =>
  z
    .string()
    .regex(
      new RegExp(`^[^\\u0000-\\u001f\\u007f-\\u009f]{1,${String(most)}}$`, "u"),
      `1 to ${String(most)} characters, and no control character`,
    )
    .refine(isWholeText, HALF_CHARACTER_MESSAGE);
