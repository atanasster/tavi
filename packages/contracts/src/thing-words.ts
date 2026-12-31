import type { Locale } from "./i18n.js";
import type { ThingKind } from "./things.js";

/**
 * What people call each kind, by language: said of a room, such a word would be taken for the things in it. Apart from the
 * rest of the contracts, as the page's first load speaks English alone.
 */
export const KIND_WORDS: Readonly<Record<Locale, Readonly<Record<ThingKind, readonly string[]>>>> = {
  en: {
    light: ["light", "lights", "lamp", "lamps", "lighting"],
    plug: ["plug", "plugs", "outlet", "outlets", "socket", "sockets"],
    switch: ["switch", "switches"],
    meter: ["meter", "meters"],
    sensor: ["sensor", "sensors"],
  },
  bg: {
    light: ["лампа", "лампата", "лампи", "лампите", "светлина", "светлината", "светлини", "светлините", "осветление", "осветлението"],
    plug: ["контакт", "контакта", "контактът", "контакти", "контактите"],
    switch: ["ключ", "ключа", "ключът", "ключове", "ключовете"],
    meter: ["електромер", "електромера", "електромерът", "електромери"],
    sensor: ["сензор", "сензора", "сензорът", "сензори", "сензорите"],
  },
};
export const isKindWord = (said: string): boolean =>
  Object.values(KIND_WORDS).some((kinds) => Object.values(kinds).some((words) => words.includes(said.trim().toLowerCase())));
