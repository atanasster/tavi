import { CONTROL_COLOURS, type PlainValue } from "@tavi/contracts";
import { CORE_CANVAS_BG } from "@tavi/contracts/locales/core-canvas-bg";

/**
 * The colours that people name, in both languages: the ones that a page offers to press, by their English name and by what a
 * page calls each in Bulgarian, so that a word said to the home and a colour pressed are one colour.
 */
export const COLOR_WORDS: Readonly<Record<string, PlainValue<"color">>> = Object.fromEntries(
  CONTROL_COLOURS.flatMap(({ id, hue, saturation }) =>
    [id, CORE_CANVAS_BG[`control.colour.${id}`].toLocaleLowerCase("bg")].map((word) => [word, { hue, saturation }]),
  ),
);

/** The whites that people name, in kelvin. */
export const WHITE_WORDS: Readonly<Record<string, number>> = {
  warm: 2_700,
  neutral: 4_000,
  cool: 5_500,
  cold: 5_500,
  топло: 2_700,
  неутрално: 4_000,
  студено: 5_500,
};
