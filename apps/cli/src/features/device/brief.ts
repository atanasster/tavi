import {
  type DEVICE_BRIEF_PICTURES,
  DEVICE_BRIEF_TIMEOUT_MS,
  type DeviceBrief,
  DeviceBriefSchema,
  type DeviceBriefResult,
  type DeviceFigures,
  type InvocationContext,
  localDateTime,
  type ModelPort,
  type ModelRequest,
  type ScreenGrid,
} from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";

import { type FigureChoice, figureChoices, figuresOf } from "./answer-figures.js";
import { cutToLength } from "./display-fit.js";
import { namedNumbers, type NamedNumber, plainDashes } from "./spoken-numbers.js";

/**
 * A spoken reply's short form for a device's small screen (`device brief`): what of it is worth keeping in view. It is
 * made by a small model call of its own once the reply is written, continuing the call that wrote it, so the voice
 * starts no later, nothing has to be taken out of the reply, and a local server reads almost nothing twice.
 *
 * Code decides what it can (a yes or no, the weather's picture, that small talk has nothing to show) and checks what
 * comes back: a figure or a listed thing that neither the reply nor this turn's tools gave is never shown. Nothing here
 * is logged: the words are the person's.
 */

type Picture = (typeof DEVICE_BRIEF_PICTURES)[number];
type Kind = DeviceBrief["kind"] | "none";

/** What a brief is made from: this turn's question and reply, and what its tools returned. */
export interface BriefSource {
  readonly question: string;
  readonly reply: string;
  /** What the turn's tools returned, as text; empty when it used none. */
  readonly tools: string;
}

/** What code settled of a brief: the kinds left for the model to pick from, and what it knows already. */
interface BriefPlan {
  readonly kinds: readonly Kind[];
  readonly yes?: boolean;
  readonly picture?: Picture;
  /** How many things the reply lists at the least: a small model stops after the first one if it may. */
  readonly things?: number;
  /** It lists more than the screen holds. */
  readonly more?: boolean;
}

const YES = /^(yes|yeah|yep|да)(?![\p{L}])/iu;
const NO = /^(no|nope|не|няма)(?![\p{L}])/iu;
const ASKS_YES_NO =
  /^(is|are|am|was|were|do|does|did|will|would|can|could|should|shall|has|have|had|дали|има|имам)(?![\p{L}])|(?<![\p{L}])ли(?![\p{L}])/iu;
const ASKS =
  /\?\s*$|^(what|who|when|where|why|how|which|whose|кой|коя|кое|кои|какво|какъв|каква|какви|колко|кога|къде|защо|как)(?![\p{L}])/iu;
const DEGREES = /°|degree|градус/iu;
const WEATHER = /snow|rain|umbrella|sunny|cloud|снег|сняг|дъжд|чадър|слънч|облач/iu;
const NIGHT = /tonight|night|нощ|довечера/iu;
const PICTURES: readonly (readonly [Picture, RegExp])[] = [
  ["storm", /thunder|storm|гръм|буря/iu],
  ["snow", /snow|сняг|снег/iu],
  ["rain", /rain|shower|дъжд|превал/iu],
  ["fog", /\bfog|\bmist|мъгл/iu],
  ["cloud", /cloud|overcast|облач/iu],
  ["sun", /\bsun|clear|слънч|слънце|ясн/iu],
];
const SCORE = /score|\bwon\b|\bwin\b|\blost\b|match|\bgame\b|мач|завърш|спечел|загуб|резултат/iu;
const LISTS = /\blist\b|have on|my (day|calendar|schedule)|списък|какво имам|график/iu;
/** Things named one after another, the last after an "and": "milk, eggs and bread". */
const ENUMERATED = /[^,;.!?]{2,80},\s[^,;.!?]{2,80},?\s(and|и|а)\s/iu;
/** A question whose answer is several things, by its form: "what do I need", not "what is the tallest". */
const ASKS_WHICH_THINGS =
  /^(what (do|does|did|are|goes|should|else|\p{L}{3,}s)|what['’]s (on|in)|which \p{L}+s|which are|какви|кои|какво (е|има|имам|ми|трябва|да))(?![\p{L}])/iu;
const WON = /(?<![\p{L}])(win|won|beat|спечел\p{L}*|поб[ие]\p{L}*)(?![\p{L}])/iu;
const LOST = /(?<![\p{L}])(lost|lose|загуб\p{L}*)(?![\p{L}])/iu;
/** A question about Tavi itself, and an answer that speaks of itself: there is nothing in it to keep. */
const ASKS_YOU = /(?<![\p{L}])(you|your|ти|теб|тебе|си)(?![\p{L}])/iu;
const OF_ITSELF = /^(i|i['’](m|ve|d|ll)|аз|нямам|имам|не съм|съм)(?![\p{L}])/iu;
/** A tool's text past this is a page, whose words say too many things to take a picture of the weather from. */
const SHORT_TOOL_TEXT = 2_000;

function pictureOf(text: string, night: boolean): Picture | undefined {
  const found = PICTURES.find(([, pattern]) => pattern.test(text))?.[0];
  return found === "sun" && night ? "moon" : found;
}

/** How long each part of a brief may be: as the protocol has it, and shorter where the screen holds less. */
export interface BriefLengths {
  readonly title: number;
  readonly value: number;
  readonly note: number;
  readonly words: number;
  readonly item: number;
  readonly items: number;
  /** Whether a list has a line for its title. */
  readonly listTitle: boolean;
  readonly choice: number;
  readonly choices: number;
  readonly change: number;
}
const LENGTHS: BriefLengths = {
  title: 16,
  value: 12,
  note: 24,
  words: 40,
  item: 22,
  items: 6,
  listTitle: true,
  choice: 12,
  choices: 3,
  change: 8,
};
/** The fewest things there are in a list or a choice. */
const LEAST_THINGS = 2;
/** A title, a figure, a note or a listed thing is one line, and a few words are two; a list's title takes one where there are three. */
export function briefLengths(grid: ScreenGrid | undefined): BriefLengths {
  if (grid === undefined) return LENGTHS;
  const line = (most: number): number => Math.min(most, grid.columns);
  return {
    title: line(LENGTHS.title),
    value: line(LENGTHS.value),
    note: line(LENGTHS.note),
    words: Math.min(LENGTHS.words, grid.columns * Math.min(2, grid.lines)),
    item: line(LENGTHS.item),
    items: Math.min(LENGTHS.items, grid.lines > LEAST_THINGS ? grid.lines - 1 : grid.lines),
    listTitle: grid.lines > LEAST_THINGS,
    choice: line(LENGTHS.choice),
    choices: Math.min(LENGTHS.choices, grid.lines),
    change: line(LENGTHS.change),
  };
}

/** A reply that lists things, and how many: a comma stands between each two. */
function listOf(said: string, most: number): BriefPlan {
  if (most < LEAST_THINGS) return { kinds: ["none"] };
  const parts = said.split(/[,;\n]\s*(?=\S)/u);
  // "indigo and violet": one more, or the "and" of a time said in words, so it is not counted on.
  const last = /\S\s(and|и)\s/iu.test(parts.at(-1) ?? "") ? 1 : 0;
  return { kinds: ["list"], things: parts.length, more: parts.length + last > most };
}

/** What code can tell of the brief by itself. */
export function planBrief({ question, reply, tools }: BriefSource, { items: most, choices }: BriefLengths = LENGTHS): BriefPlan {
  const said = reply.trim();
  const asked = question.trim();
  const thanks = /^(да|yes)[,\s]+(знам|i know)/iu.test(said);
  // "Yes, they lost" to "did they win": the reply crosses itself, so no big "yes" is made of it.
  const crossed = YES.test(said) && WON.test(asked) && LOST.test(said);
  if (!thanks && !crossed && ASKS_YES_NO.test(asked) && (YES.test(said) || NO.test(said))) return { kinds: ["yesno"], yes: YES.test(said) };
  if (said.endsWith("?") && /(?<![\p{L}])(or|или)(?![\p{L}])/iu.test(said)) return { kinds: [choices < LEAST_THINGS ? "none" : "choice"] };
  // It asks back: the question is the voice's, and nothing is answered yet.
  if (said.endsWith("?")) return { kinds: ["none"] };
  if (DEGREES.test(said) || WEATHER.test(said)) {
    const night = NIGHT.test(`${asked} ${said}`);
    const picture = pictureOf(said, night) ?? (tools.length <= SHORT_TOOL_TEXT ? pictureOf(tools, night) : undefined);
    if (DEGREES.test(said) && picture !== undefined) return { kinds: ["weather"], picture };
  }
  const ofItself = tools === "" && ASKS_YOU.test(asked) && OF_ITSELF.test(said) && namedNumbers(said).length === 0;
  if (thanks || ofItself || (tools === "" && !ASKS.test(asked) && !ASKS_YES_NO.test(asked) && namedNumbers(said).length === 0))
    return { kinds: ["none"] };
  const times = said.match(/(?<!\d)\d{1,2}:\d\d(?!\d)/gu)?.length ?? 0;
  if (((times >= 2 && !ASKS_YES_NO.test(asked)) || LISTS.test(asked)) && (said.match(/[,;\n]/gu)?.length ?? 0) >= 2)
    return listOf(said, most);
  const moved = /%|percent|процент/iu.test(said) || (tools.length <= SHORT_TOOL_TEXT && tools.includes("%"));
  if (!moved && ASKS_WHICH_THINGS.test(asked) && ENUMERATED.test(said) && !SCORE.test(`${asked} ${said}`)) return listOf(said, most);
  const several = most >= LEAST_THINGS && /[,;\n]\s|\s(and|и)\s/iu.test(said);
  return { kinds: ["none", ...(several ? (["list"] as const) : []), ...(moved ? (["change"] as const) : []), "number", "words"] };
}

/** One character more than is shown: what fills the screen is told from what the form stopped. */
const text = (most: number) => ({ type: "string", maxLength: most + 1 });
const items = (most: number, from: number, to: number) => ({
  type: "array",
  items: { ...text(most), minLength: 1 },
  minItems: from,
  maxItems: to,
});
/** Each kind's fields as the model fills them; code adds a yes or no, a picture and which way a price went. */
const fieldsOf = (most: BriefLengths, things: number): Readonly<Record<Kind, Readonly<Record<string, unknown>>>> => ({
  none: {},
  number: { title: text(most.title), value: text(most.value), note: text(most.note) },
  change: { title: text(most.title), value: text(most.value), change: text(most.change) },
  weather: { value: text(6), note: text(most.note) },
  yesno: { note: text(most.note) },
  words: { text: text(most.words) },
  list: { ...(most.listTitle ? { title: text(most.title) } : {}), items: items(most.item, Math.min(things, most.items), most.items) },
  choice: { items: items(most.choice, LEAST_THINGS, LENGTHS.choices) },
});
const MEANINGS: Readonly<Record<Kind, string>> = {
  none: "greetings, thanks, jokes, small talk.",
  number: "one figure, time, date, score or length that was asked for; title is its name.",
  change: "a price that rose or fell; title is its name, value is the price now, change is the percent with its sign.",
  weather: "value is the temperature that was asked about, note is at most three words.",
  yesno: "the voice says yes or no; note is the reason or the time, at most three words.",
  words: "the answer is a name or a few words.",
  list: "the two or more things your reply names, all of them, in its own words and nothing added: each is the thing's short name, after its time if it has one.",
  choice: "the things the person is asked to choose between.",
};

/** The numbers of a table that a tool returned, for a screen that draws them: which column, and never a figure. */
const FIGURE_MEANINGS: Readonly<Record<DeviceFigures["kind"], string>> = {
  bars: "your reply is about how much of one thing there was over several days, and a tool returned the days: column is the figures it is about, title is what they are of, unit is theirs.",
  parts:
    "your reply is about what one whole is made of or spent on, and a tool returned its parts: column is their figures, title is the whole, unit is theirs. Never for things that are only compared.",
};
const figureKinds = (choices: readonly FigureChoice[]): readonly DeviceFigures["kind"][] => [
  ...new Set(choices.map(({ draws }) => draws.kind)),
];
const figureForms = (choices: readonly FigureChoice[]): readonly Record<string, unknown>[] =>
  figureKinds(choices).map((kind) => ({
    type: "object",
    properties: {
      kind: { const: kind },
      column: { enum: choices.filter(({ draws }) => draws.kind === kind).map(({ column }) => column) },
      title: text(24),
      unit: text(8),
    },
    required: ["kind", "column", "title", "unit"],
    additionalProperties: false,
  }));

/** The JSON form the model's answer is held to. */
export function briefForm(
  kinds: readonly Kind[],
  things = 2,
  most: BriefLengths = LENGTHS,
  choices: readonly FigureChoice[] = [],
): Record<string, unknown> {
  const fields = fieldsOf(most, things);
  const forms = [
    ...figureForms(choices),
    ...kinds.map((kind) => ({
      type: "object",
      properties: {
        kind: { const: kind },
        ...fields[kind],
      },
      required: ["kind", ...Object.keys(fields[kind])],
      additionalProperties: false,
    })),
  ];
  return forms.length === 1 ? (forms[0] ?? {}) : { anyOf: forms };
}

const isBulgarian = (words: string): boolean => (words.match(/[а-я]/giu)?.length ?? 0) > (words.match(/[a-z]/giu)?.length ?? 0);

/** What the model is asked, after the reply it wrote. */
function briefPrompt(kinds: readonly Kind[], reply: string, choices: readonly FigureChoice[]): string {
  const figures = figureKinds(choices);
  return [
    `Now fill in the small screen that stands beside the voice. It shows the one thing from your reply worth keeping in view. Do not think it over. ${kinds.length + figures.length > 1 ? "Pick the first kind that fits:" : "Fill in this:"}`,
    ...figures.map((kind) => `${kind}: ${FIGURE_MEANINGS[kind]}`),
    ...kinds.map((kind) => `${kind}: ${MEANINGS[kind]}`),
    `Write figures in digits with their unit or currency sign. Use only figures from your reply or from what a tool returned; leave a note or title empty rather than guess. Write in ${isBulgarian(reply) ? "Bulgarian" : "English"}.`,
  ].join("\n");
}

/** What a brief's figures and words are looked for in. */
interface Evidence {
  readonly numbers: readonly NamedNumber[];
  readonly words: ReadonlySet<string>;
  /** The reply itself says no to something, in any form of it ("won't"), so a short "no" is its own. */
  readonly denies?: boolean;
}
const wordsOf = (said: string): string[] => said.toLowerCase().match(/\p{L}+/gu) ?? [];
const evidenceOf = (said: string): Evidence => ({ numbers: namedNumbers(said), words: new Set(wordsOf(said)) });

/** Whether every figure in `said` is one the evidence holds: by value, to the unit, and on the same side of zero. */
function figuresHold(said: string, { numbers }: Evidence): boolean {
  const plain = plainDashes(said);
  const clock = /\d:\d\d/u.test(plain);
  // Digits only: a word such as "one" in a note is held to its words instead.
  const figures = [...plain.matchAll(/\d+(?:[ ,.]\d{3}(?!\d))*(?:[.,]\d+)?/gu)].map((match) => ({
    readings: namedNumbers(match[0]).map(({ size }) => size),
    below: /(^|[^\d\s])\s*-\s?$/u.test(plain.slice(0, match.index)),
    afterColon: plain[match.index - 1] === ":",
  }));
  return figures.every(({ readings, below, afterColon }) =>
    readings.some(
      (size) =>
        (clock && afterColon && size === 0) ||
        numbers.some(
          (one) =>
            one.below === below &&
            (Math.abs(one.size - size) < 1e-6 ||
              (Number.isInteger(size) && (Math.round(one.size) === size || Math.trunc(one.size) === size)) ||
              // "quarter past five" in the evening, on a 24-hour clock.
              (clock && size >= 13 && size < 24 && one.size === size - 12)),
        ),
    ),
  );
}

const NEGATIONS = new Set(["no", "not", "non", "without", "не", "няма", "без"]);
const denies = (reply: string): boolean =>
  /n['’]t(?![\p{L}])|(?<![\p{L}])cannot/iu.test(reply) || wordsOf(reply).some((word) => NEGATIONS.has(word));
/** Whether `word` is one the evidence holds, in some form of it ("кухня" for "кухнята"). */
function wordHolds(word: string, { words, denies }: Evidence): boolean {
  // A page's own "no" is no answer: only the reply's lets one be shown.
  if (NEGATIONS.has(word) && denies !== undefined) return denies;
  if (words.has(word)) return true;
  if (NEGATIONS.has(word) || !/^[\p{Script=Latin}\p{Script=Cyrillic}]+$/u.test(word)) return false;
  if (word.length <= 2) return true;
  const most = Math.max(3, Math.ceil(word.length * 0.6));
  return [...words].some((one) => one.startsWith(word.slice(0, most)));
}
const wordsHold = (said: string, evidence: Evidence): boolean => wordsOf(said).every((word) => wordHolds(word, evidence));

/** `said` as a screen can show it; undefined when nothing is left, or the model's own muttering got in. */
function shown(said: unknown): string | undefined {
  if (typeof said !== "string" || /[[\]{}<>|\\]/u.test(said)) return undefined;
  const clean = said
    .replace(/[*_`"“”„]/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/[.,;:]+$/u, "");
  return clean === "" ? undefined : clean;
}
/** `said` in at most `most` characters, cut at a word. A figure is never cut: undefined when one is all there is room for. */
function whole(said: string, most: number): string | undefined {
  if (said.length <= most) return said;
  const words = said.slice(0, most).split(" ").slice(0, -1);
  // "10 000" is one figure.
  while (/^\d/u.test(said.split(" ")[words.length] ?? "") && /\d$/u.test(words.at(-1) ?? "")) words.pop();
  if (words.length > 0) return `${words.join(" ").replace(/[\s.,;:-]+$/u, "")}…`;
  const [first = ""] = said.split(" ");
  return /\d/u.test(first) ? undefined : cutToLength(first, most);
}

const CURRENCIES: readonly (readonly [string, RegExp])[] = [
  ["$", /\$|\busd\b|dollar|долар/iu],
  ["€", /€|\beur\b|euro|евро/iu],
  ["£", /£|\bgbp\b|pound|паунд/iu],
];
/** A price with its sign before it, as the evidence's currency has it, and no cents on a price of five figures. */
function money(value: string, said: string): string {
  const bare = /^[$€£]?\s*(\d[\d ,.]*?)\s*(?:[$€£]|usd|eur|gbp)?$/iu.exec(value)?.[1];
  const sign = CURRENCIES.find(([, pattern]) => pattern.test(value))?.[0] ?? CURRENCIES.find(([, pattern]) => pattern.test(said))?.[0];
  if (bare === undefined || sign === undefined) return value;
  const short = bare.replaceAll(" ", ",").replace(/^(\d{2,3},\d{3})[.,]\d{1,2}$/u, "$1");
  return `${sign}${short}`;
}

/** Both sides of the score the reply gives, when the model's figure is one of them ("118" of "112 to 118"). */
function scoreOf(value: string, { question, reply }: BriefSource): string {
  if (!SCORE.test(`${question} ${reply}`) || !/^\d{1,3}$/u.test(value)) return value;
  const both = /\b(\d{1,3})\s*(?:to|на|-|:)\s*(\d{1,3})\b/iu.exec(plainDashes(reply));
  return both !== null && (both[1] === value || both[2] === value) ? `${both[1] ?? ""}-${both[2] ?? ""}` : value;
}

/**
 * The model's `answer` as a brief, with what code settled put in and everything ungrounded left out: undefined when it
 * is no JSON, there is nothing to show, or what the brief is for does not hold.
 */
export function checkedBrief(answer: string, plan: BriefPlan, source: BriefSource, most: BriefLengths = LENGTHS): DeviceBrief | undefined {
  let given: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(answer);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    given = parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const kind = plan.kinds.find((one) => one === given["kind"]);
  if (kind === undefined || kind === "none") return undefined;
  const said = `${source.question}\n${source.reply}\n${source.tools}`;
  const evidence = { ...evidenceOf(said), denies: denies(source.reply) };
  const figure = (value: unknown): string | undefined => {
    const clean = shown(value);
    return clean !== undefined && /\d/u.test(clean) && figuresHold(clean, evidence) ? clean : undefined;
  };
  const title = (() => {
    const clean = shown(given["title"]);
    // A title may name what the reply did not ("Boiling time"); it says nothing false, but it holds no figure of its own.
    const plain =
      clean !== undefined && figuresHold(clean, evidence) && /^[\p{Script=Latin}\p{Script=Cyrillic}\p{N}\p{P}\p{Zs}]+$/u.test(clean);
    return plain ? definedOnly({ title: whole(clean, most.title) }) : {};
  })();
  const note: { readonly note?: string } = (() => {
    const clean = shown(given["note"]);
    return clean !== undefined && clean.length <= most.note && figuresHold(clean, evidence) && wordsHold(clean, evidence)
      ? { note: clean }
      : {};
  })();
  const brief = ((): unknown => {
    switch (kind) {
      case "number": {
        const value = figure(given["value"]);
        if (value === undefined) return undefined;
        const full = scoreOf(value, source);
        return { kind, ...title, value: full, ...(repeats(note.note, value) ? {} : note) };
      }
      case "change": {
        const value = figure(given["value"]);
        const change = shown(given["change"]);
        const size = change === undefined ? undefined : /\d+(?:[.,]\d+)?/u.exec(change)?.[0];
        if (value === undefined) return undefined;
        const priced = money(value, said);
        const held =
          size === undefined
            ? undefined
            : evidence.numbers.filter((one) => namedNumbers(size).some((n) => Math.abs(n.size - one.size) < 1e-6));
        // No move it can stand behind, or none that fits: the price alone.
        if (change === undefined || size === undefined || held === undefined || held.length === 0 || size.length >= most.change)
          return { kind: "number", ...title, value: priced };
        return { kind, ...title, value: priced, change: `${size}%`, up: rose(change, held, source.reply) };
      }
      case "weather": {
        const value = figure(given["value"]);
        const degrees = value === undefined ? undefined : /-?\s?\d{1,3}/u.exec(plainDashes(value))?.[0].replace(" ", "");
        return degrees === undefined ? undefined : { kind, value: `${degrees}°`, picture: plan.picture, ...note };
      }
      case "yesno":
        return { kind, yes: plan.yes, ...note };
      case "words": {
        const words = shown(given["text"]);
        return words === undefined || !wordsHold(words, evidence) || !figuresHold(words, evidence)
          ? undefined
          : { kind, text: whole(words, most.words) };
      }
      case "list":
      case "choice": {
        const longest = kind === "list" ? most.item : most.choice;
        const all = Array.isArray(given["items"]) ? given["items"] : [];
        const held = all.flatMap((item) => {
          const clean = shown(item);
          if (clean === undefined || !figuresHold(clean, evidence)) return [];
          // One stray word is dropped and the item kept; an item that is mostly the model's own is not.
          const words = clean.split(" ");
          const kept = words.filter((word) => wordsHold(word, evidence));
          return kept.length === 0 || kept.length * 2 < words.length || !/[\p{L}\p{N}]/u.test(kept.join(""))
            ? []
            : (whole(kept.join(" "), longest) ?? []);
        });
        const once = [...new Set(held)];
        // A list with a thing missing would mislead: every item holds, or there is none.
        if (once.length < 2 || once.length < all.length) return undefined;
        if (kind === "choice" && once.length > most.choices) return undefined;
        // More was said than the screen holds: the last row says that there is more.
        if (kind === "list" && (plan.more === true || once.length > most.items)) once.splice(most.items - 1, once.length, "…");
        return { kind, ...(kind === "list" && most.listTitle ? title : {}), items: once };
      }
    }
  })();
  const checked = DeviceBriefSchema.safeParse(brief);
  if (!checked.success) return undefined;
  // A figure is never cut: one that is longer than the screen is none.
  return "value" in checked.data && checked.data.value.length > most.value ? undefined : checked.data;
}

/** The column of figures that the model's `answer` picked, with its title: undefined when it picked none. */
export function checkedFigures(answer: string, choices: readonly FigureChoice[], source: BriefSource): DeviceFigures | undefined {
  let given: Record<string, unknown>;
  try {
    given = (JSON.parse(answer) ?? {}) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const choice = choices.find(({ column, draws }) => column === given["column"] && draws.kind === given["kind"]);
  if (choice === undefined) return undefined;
  const said = `${source.question}\n${source.reply}\n${source.tools}`;
  const evidence = evidenceOf(said);
  const title = shown(given["title"]);
  const unit = shown(given["unit"]);
  return figuresOf(
    choice,
    title !== undefined && figuresHold(title, evidence) && /^[\p{Script=Latin}\p{Script=Cyrillic}\p{N}\p{P}\p{Zs}]+$/u.test(title)
      ? title
      : undefined,
    // A sign alone, as a currency's is, has no word that could be looked for.
    unit !== undefined && !/\d/u.test(unit) && (wordsOf(unit).length === 0 ? said.includes(unit) : wordsHold(unit, evidence))
      ? unit
      : undefined,
  );
}

/** Whether `note` only says `value`'s figures over again ("Arsenal won 3 to 1" under "3-1"). */
function repeats(note: string | undefined, value: string): boolean {
  const figures = value.match(/\d+/gu) ?? [];
  return note !== undefined && (note === value || (/\d/u.test(note) && figures.every((figure) => note.includes(figure))));
}

/** Which way a price went: as the evidence writes the figure, else as the reply says it, else as the model signed it. */
function rose(change: string, held: readonly NamedNumber[], reply: string): boolean {
  if (held.some(({ below }) => below)) return false;
  if (/\bdown\b|fell|fallen|drop|\blost\b|lower|спад|надолу|пада|намал/iu.test(reply)) return false;
  return !plainDashes(change).trim().startsWith("-");
}

/** The tools whose results are anyone's to see: what any other returned may be the person's own. */
const PUBLIC_TOOLS: ReadonlySet<string> = new Set(["web_search", "web_fetch"]);
/** Whether numbers a tool returned are the person's own, as whatever a tool of theirs returned is. */
const isPrivateFigures = (toolNames: readonly string[]): boolean => toolNames.some((name) => !PUBLIC_TOOLS.has(name));
const mainWords = (brief: DeviceBrief): string =>
  "value" in brief ? brief.value : "text" in brief ? brief.text : "items" in brief ? brief.items.join(" ") : "";

/** Whether `brief` shows something of the person's own: from a tool that reads it, or from what is remembered of them. */
export function isPrivateBrief(brief: DeviceBrief, toolNames: readonly string[], remembered: string, source: BriefSource): boolean {
  if (isPrivateFigures(toolNames)) return true;
  if (remembered === "") return false;
  const open = evidenceOf(`${source.question}\n${source.tools}`);
  const own = evidenceOf(remembered);
  const main = mainWords(brief);
  const named = wordsOf(main).filter((word) => word.length >= 4);
  return (
    (/\d/u.test(main) && figuresHold(main, own) && !figuresHold(main, open)) ||
    named.some((word) => own.words.has(word) && !open.words.has(word))
  );
}

/** The call that wrote a spoken reply, and the reply. */
interface SpokenReply {
  readonly request: ModelRequest;
  readonly context: InvocationContext;
  readonly text: string;
}
/** The chats whose last spoken reply is kept, in memory only: more than the devices one owner serves at a time. */
const SPOKEN_REPLIES_MAX = 16;
const CHAT_SITES: ReadonlySet<string | undefined> = new Set(["chat-step1", "chat-stepN", "final-step"]);

/** The last spoken reply of each chat and the brief being made of it, by the chat's task. */
export interface SpokenBriefs {
  /** `models`, with each spoken reply kept as it completes; a chat's next call ends the brief of the one before. */
  recording<Port extends Pick<ModelPort, "stream">>(models: Port): Port;
  /** The short form of the reply `taskId`'s last turn ended with, or its numbers with `figures`: none when it has nothing to show, or is over. */
  make(taskId: string, asked?: { readonly figures?: true | undefined }): Promise<DeviceBriefResult>;
  /** Ends the brief being made for `taskId`: the person is speaking. */
  stop(taskId: string): void;
}

export function createSpokenBriefs(deps: {
  readonly now: () => string;
  readonly newId: () => string;
  /** The owner is shutting down. */
  readonly signal: AbortSignal;
  readonly warn?: (message: string, fields?: Record<string, unknown>) => void;
  /** The time zone that a workspace's days are of; absent, UTC. */
  readonly zoneOf?: (workspaceId: string) => Promise<string>;
}): SpokenBriefs {
  const last = new Map<string, SpokenReply>();
  const making = new Map<string, AbortController>();
  let port: Pick<ModelPort, "stream"> | undefined;
  const stop = (taskId: string): void => {
    making.get(taskId)?.abort();
    making.delete(taskId);
  };
  return {
    stop,
    recording: (models) => {
      port = models;
      return {
        ...models,
        stream: async (request, options) => {
          const { context, site } = options;
          const spoken = request.spoken === true && context !== undefined && CHAT_SITES.has(site) ? context : undefined;
          if (spoken !== undefined) {
            stop(spoken.runId);
            last.delete(spoken.runId);
          }
          const outcome = await models.stream(request, options);
          if (spoken !== undefined && outcome.status === "completed" && outcome.toolCalls.length === 0) {
            last.set(spoken.runId, { request, context: spoken, text: outcome.text });
            const [oldest] = last.keys();
            if (last.size > SPOKEN_REPLIES_MAX && oldest !== undefined) last.delete(oldest);
          }
          return outcome;
        },
      };
    },
    make: async (taskId, { figures } = {}) => {
      const reply = last.get(taskId);
      if (reply === undefined || port === undefined) return {};
      stop(taskId);
      const ended = new AbortController();
      making.set(taskId, ended);
      try {
        return await makeBrief(
          { ...deps, models: port },
          reply,
          figures === true,
          AbortSignal.any([ended.signal, deps.signal, AbortSignal.timeout(DEVICE_BRIEF_TIMEOUT_MS)]),
        );
      } catch (error) {
        // The screen goes without; the reply itself was said.
        deps.warn?.("a spoken reply's short form could not be made", { taskId, error: errorMessage(error) });
        return {};
      } finally {
        if (making.get(taskId) === ended) making.delete(taskId);
      }
    },
  };
}

/** What the turn that ended in `reply` was asked, read and remembered. */
function sourceOf({ request, text: reply }: SpokenReply): {
  readonly source: BriefSource;
  readonly outputs: readonly unknown[];
  readonly toolNames: readonly string[];
  readonly remembered: string;
} {
  const from = request.messages.findLastIndex((message) => message.role === "user");
  const turn = request.messages.slice(Math.max(from, 0));
  const results = turn.flatMap((message) => message.toolResults ?? []);
  return {
    source: {
      question: turn[0]?.text ?? "",
      reply,
      tools: results.map((result) => (typeof result.output === "string" ? result.output : JSON.stringify(result.output ?? ""))).join("\n"),
    },
    outputs: results.filter(({ isError }) => !isError).map(({ output }) => output),
    toolNames: turn.flatMap((message) => (message.toolCalls ?? []).map(({ name }) => name)),
    remembered: turn[0]?.contextText ?? "",
  };
}

/** Room for a reasoning model's few words before the form; the form itself takes some forty. */
const BRIEF_MAX_OUTPUT_TOKENS = 300;
/** Far above any turn's own attempt numbers, like the summaries'. */
const BRIEF_ATTEMPT_NUMBER = 1_000_002;

/**
 * The short form of `reply`, by one call on the model and connection that wrote it, so what stayed on the person's own
 * machine still does. Nothing to show, a call that failed or was ended by `signal`: no brief.
 */
async function makeBrief(
  deps: {
    readonly models: Pick<ModelPort, "stream">;
    readonly now: () => string;
    readonly newId: () => string;
    readonly zoneOf?: (workspaceId: string) => Promise<string>;
  },
  reply: SpokenReply,
  withFigures: boolean,
  signal: AbortSignal,
): Promise<DeviceBriefResult> {
  const { source, outputs, toolNames, remembered } = sourceOf(reply);
  const most = briefLengths(reply.context.turnDevice?.screen);
  const plan = planBrief(source, most);
  if (plan.kinds.every((kind) => kind === "none")) return {};
  // A yes or a no is the answer, whatever a table says beside it.
  let choices: readonly FigureChoice[] = [];
  if (withFigures && outputs.length > 0 && !plan.kinds.includes("yesno") && !plan.kinds.includes("choice")) {
    const zone = (await deps.zoneOf?.(reply.context.workspaceId)) ?? "UTC";
    choices = figureChoices(outputs, localDateTime(new Date(deps.now()), zone), zone);
  }
  const attemptId = `brief-${deps.newId()}`;
  const at = deps.now();
  const { step: _step, ...request } = reply.request;
  const outcome = await deps.models.stream(
    {
      ...request,
      attemptId,
      attemptNumber: BRIEF_ATTEMPT_NUMBER,
      purpose: "summary",
      maxOutputTokens: BRIEF_MAX_OUTPUT_TOKENS,
      toolChoice: "none",
      answerForm: { name: "screen", schema: briefForm(plan.kinds, plan.things, most, choices) },
      messages: [
        ...request.messages,
        { id: `${attemptId}-assistant`, role: "assistant", text: reply.text, createdAt: at },
        { id: `${attemptId}-user`, role: "user", text: briefPrompt(plan.kinds, reply.text, choices), createdAt: at },
      ],
    },
    { signal, onEvent: () => {}, context: reply.context, site: "brief" },
  );
  if (outcome.status !== "completed" || signal.aborted) return {};
  const figures = checkedFigures(outcome.text, choices, source);
  if (figures !== undefined) return isPrivateFigures(toolNames) ? { figures, private: true } : { figures };
  const brief = checkedBrief(outcome.text, plan, source, most);
  if (brief === undefined) return {};
  return isPrivateBrief(brief, toolNames, remembered, source) ? { brief, private: true } : { brief };
}
