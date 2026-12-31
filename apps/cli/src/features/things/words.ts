import type { PlainValue } from "@tavi/contracts";

const at = (hue: number, saturation = 100): PlainValue<"color"> => ({ hue, saturation });

/** The colours that people name, in both languages. */
export const COLOR_WORDS: Readonly<Record<string, PlainValue<"color">>> = {
  red: at(0),
  orange: at(30),
  yellow: at(55),
  green: at(120),
  turquoise: at(175),
  blue: at(235),
  purple: at(275),
  pink: at(325, 65),
  червено: at(0),
  оранжево: at(30),
  жълто: at(55),
  зелено: at(120),
  тюркоазено: at(175),
  синьо: at(235),
  лилаво: at(275),
  розово: at(325, 65),
};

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
