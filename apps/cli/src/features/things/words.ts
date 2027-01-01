import { CONTROL_COLOURS, type ControlColour, type PlainValue } from "@tavi/contracts";

/**
 * What a page calls each colour in Bulgarian, in small letters. They are written here, and not read from the Bulgarian
 * catalogue: the owner of an English home loads no other language's words at its start, and these are needed there whatever
 * the home speaks. A test holds them to the catalogue.
 */
const IN_BULGARIAN: Readonly<Record<ControlColour["id"], string>> = {
  red: "червено",
  orange: "оранжево",
  yellow: "жълто",
  green: "зелено",
  turquoise: "тюркоазено",
  blue: "синьо",
  purple: "лилаво",
  pink: "розово",
};

/**
 * The colours that people name, in both languages: the ones that a page offers to press, by their English name and by what a
 * page calls each in Bulgarian, so that a word said to the home and a colour pressed are one colour.
 */
export const COLOR_WORDS: Readonly<Record<string, PlainValue<"color">>> = Object.fromEntries(
  CONTROL_COLOURS.flatMap(({ id, hue, saturation }) => [id, IN_BULGARIAN[id]].map((word) => [word, { hue, saturation }])),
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
