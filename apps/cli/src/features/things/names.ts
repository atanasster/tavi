import { deviceKey, togetherAs, type Home, type HomePicture, type HomePlace, type HomeThing, type ThingKind } from "@tavi/contracts";
import { KIND_WORDS } from "@tavi/contracts/thing-words";
import { SUPPORTED_LOCALES, type Locale } from "@tavi/contracts/i18n";
import { groupedBy } from "@tavi/contracts/util";

import { commandText } from "../device/command-model.js";
import { thingsOf } from "./meant.js";

/**
 * A home's names are its own, and the command model knows none of them: so they are cut out of a sentence before it is
 * read, each for a mark of what it is ("turn the <room> <kind> off"), and with them the numbers and the colours. Only
 * what is said just so is a name here: a sentence that is acted on with nobody asked may not nearly fit.
 */

/** A colour or a white, as `home.set` takes it. */
type SaidColor = Readonly<{ trait: "color" | "colorTemp"; value: string }>;
/** `isNarrow`: a lamp is not every light of a room that has other lights too. `called`: the things whose whole name is that word. */
type SaidKind = Readonly<{ kind: ThingKind; isNarrow: boolean; called?: readonly HomeThing[] }>;
export interface CutSentence {
  readonly text: string;
  readonly room?: HomePlace;
  readonly thing?: HomeThing;
  readonly kind?: SaidKind;
  readonly number?: number;
  readonly color?: SaidColor;
}

/** What a room is called by what it is for, in both languages, where nobody called one so. */
const BY_PICTURE: Readonly<Record<Exclude<HomePicture, "room">, readonly string[]>> = {
  sofa: ["living room", "lounge", "sitting room", "хол", "дневна", "всекидневна"],
  bed: ["bedroom", "спалня"],
  pot: ["kitchen", "кухня"],
  tub: ["bathroom", "баня"],
  desk: ["office", "study", "офис", "кабинет"],
};
/** The kinds that a person switches by their kind. "Switch" is what is done, and no thing here. */
const SAID_KINDS = ["light", "plug"] as const satisfies readonly ThingKind[];
const NARROW: ReadonlySet<string> = new Set(["lamp", "lamps", "лампа", "лампата"]);

const COLORS: readonly (SaidColor & { readonly words: readonly string[] })[] = [
  ...(
    [
      ["red", "червен"],
      ["orange", "оранжев"],
      ["yellow", "жълт"],
      ["green", "зелен"],
      ["turquoise", "тюркоазен", "тюркоазн"],
      ["purple", "лилав"],
      ["pink", "розов"],
    ] as const
  ).map(([value, stem, inflected = stem]) => ({
    ...{ trait: "color" as const, value },
    words: [value, stem, ...["а", "о", "и"].map((end) => `${inflected}${end}`)],
  })),
  { trait: "color", value: "blue", words: ["blue", "син", "синя", "синьо", "сини"] },
  { trait: "colorTemp", value: "warm", words: ["warm", "warm white", "топъл", "топла", "топло", "топли", "топло бяло"] },
  { trait: "colorTemp", value: "neutral", words: ["neutral", "neutral white", "неутрално бяло", "неутрална", "неутрално", "неутрални"] },
  {
    ...{ trait: "colorTemp", value: "cool" },
    words: ["cool", "cool white", "cold", "cold white", "студен", "студена", "студено", "студени", "студено бяло"],
  },
];

const counted = (words: string, from: number): readonly [string, number][] => words.split(" ").map((word, at) => [word, from + at]);
const tens = (words: string): readonly [string, number][] => words.split(" ").map((word, at) => [word, (at + 2) * 10]);
const NUMBERS: ReadonlyMap<string, number> = new Map([
  ...counted("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen", 0),
  ...counted("sixteen seventeen eighteen nineteen", 16),
  ...tens("twenty thirty forty fifty sixty seventy eighty ninety"),
  ...counted("нула едно две три четири пет шест седем осем девет десет единайсет дванайсет тринайсет", 0),
  ...counted("четиринайсет петнайсет шестнайсет седемнайсет осемнайсет деветнайсет", 14),
  ...tens("двайсет трийсет четирийсет петдесет шейсет седемдесет осемдесет деветдесет"),
  ...tens("двадесет тридесет четиридесет петдесет шестдесет седемдесет осемдесет деветдесет"),
  ...([
    ["един", 1],
    ["една", 1],
    ["два", 2],
    ["hundred", 100],
    ["сто", 100],
    ["half", 50],
    ["половина", 50],
    ["full", 100],
    ["maximum", 100],
    ["максимум", 100],
  ] as const),
]);
const numberOf = (word: string): number | undefined => (/^\d+$/.test(word) ? Number(word) : NUMBERS.get(word));

/** A number begins at `at`, and is so many words long: "twenty five", "двайсет и пет". */
function numberAt(words: readonly string[], at: number): { readonly value: number; readonly size: number } | undefined {
  const [first = "", second = "", third = ""] = words.slice(at);
  // "A hundred", "one hundred".
  if ((first === "a" || first === "one") && second === "hundred") return { value: 100, size: 2 };
  const value = numberOf(first);
  if (value === undefined) return undefined;
  const isTens = !/^\d/.test(first) && value >= 20 && value <= 90 && value % 10 === 0;
  const [unit, size] = second === "и" ? [numberOf(third), 3] : [numberOf(second), 2];
  return isTens && unit !== undefined && unit > 0 && unit < 10 ? { value: value + unit, size } : { value, size: 1 };
}

/** The article of a Bulgarian name is the end of one of its words, and there or not. */
const ARTICLES = ["та", "то", "те", "ът", "ят", "а", "я"] as const;
const isSameWord = (said: string, written: string): boolean => {
  if (said === written) return true;
  const [number, other] = [numberOf(said), numberOf(written)];
  if (number !== undefined || other !== undefined) return number === other;
  const [short, long] = said.length < written.length ? [said, written] : [written, said];
  return /^\p{Script=Cyrillic}{3,}$/u.test(short) && long.startsWith(short) && ARTICLES.some((end) => long === `${short}${end}`);
};
const wordsOf = (name: string): readonly string[] =>
  commandText(name.normalize("NFC"))
    .split(" ")
    .map((word) => word.replaceAll("'", ""));

/** What was asked first and last of a sentence that is no part of what is wanted. */
const AROUND: Readonly<Record<Locale, readonly [lead: RegExp, trail: RegExp]>> = {
  en: [
    /^(?:(?:hey|ok|okay|tavi|please|now|and|(?:can|could|will|would) you) )+/,
    /(?: (?:please|right now|now|thanks|thank you|tavi|for me))+$/,
  ],
  bg: [
    /^(?:(?:хей|ей|ок|добре|тави|моля те|моля|сега|хайде|айде|може ли да|можеш ли да|би ли) )+/,
    /(?: (?:моля те|моля|сега|веднага|в момента|благодаря|тави))+$/,
  ],
};
/** `text` in lower case and without its marks, and without what is only polite. */
export function plainCommand(text: string, locale: Locale): string {
  const [lead, trail] = AROUND[locale];
  return commandText(text.normalize("NFC").replaceAll("%", locale === "bg" ? " процента " : " percent "))
    .replace(lead, "")
    .replace(trail, "");
}

type Found =
  | { readonly is: "room"; readonly room: HomePlace }
  | { readonly is: "thing"; readonly thing: HomeThing }
  | { readonly is: "kind"; readonly kind: SaidKind }
  | { readonly is: "color"; readonly color: SaidColor };
type Name = { readonly words: readonly string[] } & Found;

/** Every name there is to find: a thing's only where a person wrote it. */
function namesIn(home: Home): readonly Name[] {
  const pictured = groupedBy(home.rooms, ({ picture }) => picture ?? "room");
  return [
    ...home.rooms.flatMap((room) => [room.name, ...(room.also ?? [])].map((name): Name => ({ words: wordsOf(name), is: "room", room }))),
    ...Object.entries(BY_PICTURE).flatMap(([picture, names]) => {
      const [room, ...more] = pictured.get(picture as HomePicture) ?? [];
      return room === undefined || more.length > 0 ? [] : names.map((name): Name => ({ words: wordsOf(name), is: "room", room }));
    }),
    ...thingsOf(home).flatMap((thing): readonly Name[] =>
      thing.name === undefined || thing.foreign === true ? [] : [{ words: wordsOf(thing.name), is: "thing", thing }],
    ),
    ...SUPPORTED_LOCALES.flatMap((locale) =>
      SAID_KINDS.flatMap((kind) =>
        KIND_WORDS[locale][kind].map((word): Name => ({ words: [word], is: "kind", kind: { kind, isNarrow: NARROW.has(word) } })),
      ),
    ),
    ...COLORS.flatMap(({ words, trait, value }) =>
      words.map((word): Name => ({ words: word.split(" "), is: "color", color: { trait, value } })),
    ),
  ];
}

/** The one that begins at `at`: the longest. Null where two are called so. */
function nameAt(names: readonly Name[], words: readonly string[], at: number): Name | null | undefined {
  const all = names.filter(({ words: its }) => its.length > 0 && its.every((word, i) => isSameWord(words[at + i] ?? "", word)));
  const longest = Math.max(0, ...all.map(({ words: its }) => its.length));
  const found = all.filter(({ words: its }) => its.length === longest);
  const kind = found.find((one) => one.is === "kind");
  // One that is called "Lamp" is a lamp too: which is meant is seen by what else is in the room.
  if (kind !== undefined)
    return { ...kind, kind: { ...kind.kind, called: found.flatMap((one) => (one.is === "thing" ? [one.thing] : [])) } };
  const own = (one: Name): unknown => (one.is === "room" ? one.room : one.is === "thing" ? togetherAs(one.thing) : one.is);
  const [first] = found;
  if (first === undefined) return undefined;
  if (found.every((one) => own(one) === own(first))) return first;
  // A room that is called just so, before the one that is only used so.
  const called = found.filter((one) => one.is === "room" && deviceKey(one.room.name) === words.slice(at, at + longest).join(" "));
  return called.length === 1 && found.every(({ is }) => is === "room") ? called[0] : null;
}

/** `text` (`plainCommand`) with each name, number and colour of it cut out; undefined where two of a sort were said, or a name is of two. */
export function cutNames(text: string, home: Home): CutSentence | undefined {
  const names = namesIn(home);
  const written = text.split(" ");
  const words = written.map((word) => word.replaceAll("'", ""));
  const out: string[] = [];
  const found: { -readonly [Key in Exclude<keyof CutSentence, "text">]?: CutSentence[Key] } = {};
  for (let at = 0; at < words.length; ) {
    // Somebody who says the mark itself says nothing that is known here.
    if (/[<>]/.test(words[at] ?? "")) return undefined;
    const name = nameAt(names, words, at);
    if (name === null) return undefined;
    const number = name === undefined ? numberAt(words, at) : undefined;
    const is = name?.is ?? (number === undefined ? undefined : "number");
    if (is === undefined) {
      out.push(written[at] ?? "");
      at += 1;
      continue;
    }
    if (found[is] !== undefined) return undefined;
    if (name === undefined) found.number = number?.value ?? 0;
    else if (name.is === "room") found.room = name.room;
    else if (name.is === "thing") found.thing = name.thing;
    else if (name.is === "kind") found.kind = name.kind;
    else found.color = name.color;
    out.push(`<${is}>`);
    at += name?.words.length ?? number?.size ?? 1;
  }
  // "The ceiling light", of one that is called "Ceiling".
  const cut = out.join(" ");
  const isIts = found.thing !== undefined && found.kind?.kind === found.thing.kind && cut.includes("<thing> <kind>");
  if (isIts) delete found.kind;
  return { ...found, text: isIts ? cut.replace("<thing> <kind>", "<thing>") : cut };
}
