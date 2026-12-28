import type { Locale } from "@tavi/contracts/i18n";

import { plainWords } from "./intents.js";

/**
 * What a person says to change the pages on a device's screen, read with no model as the fast intents are: a whole utterance and
 * nothing else. One that names a thing is only taken where that is on a page there ("remove Bitcoin", and not "remove milk"), which
 * is for the pages to say; all else goes to the model unchanged.
 */
export type PageCommand =
  /** With no name it is the page that is up. */
  | { readonly do: "remove"; readonly called?: string }
  /** `it`: they named no page, and may mean something else that was spoken of since. */
  | { readonly do: "back"; readonly it?: true }
  /** The page that is there again when nobody is. */
  | { readonly do: "keep"; readonly called?: string }
  /** That is the clock again, as on a device where nobody chose; with a name only where it is that thing's page. */
  | { readonly do: "clock"; readonly called?: string }
  /** What is asked for next goes on a page of its own. */
  | { readonly do: "new" }
  /** The page that is up is called so from now on. */
  | { readonly do: "name"; readonly name: string };

interface PageWords {
  /** The page that is up, or what was just spoken of. */
  readonly removeThis: RegExp;
  readonly back: RegExp;
  readonly itBack: RegExp;
  readonly keepThis: RegExp;
  readonly clock: RegExp;
  readonly fresh: RegExp;
  /** `(?<name>…)`: what the page is to be called; not where a pause cut it off, or none is said. */
  readonly name: RegExp;
  /** `(?<called>…)`: what is on a page. */
  readonly stop: RegExp;
  readonly remove: RegExp;
  readonly keep: RegExp;
  /** What is said around the name of a thing: "the price of", "weather". */
  readonly around: RegExp;
}

const EN_THIS = "(?:this|that|it|this page|that page|the page|this one)";
const EN_THERE = "(?:the|this|my|your) (?:screen|display)";
const BG_THIS = "(?:това|тази страница|тая страница|таз страница|страницата|я|го)";
const BG_THERE = "(?:на|от) (?:екрана|дисплея)";
const BG_REMOVE = "махни|махнете|премахни|премахнете|изтрий|изтрийте";
const BG_KEEP = "дръж|дръжте|задръж|задръжте|запази|запазете|остави|оставете";

const WORDS: Readonly<Record<Locale, PageWords>> = {
  en: {
    removeThis: new RegExp(
      `^(?:(?:remove|delete|close|get rid of) (?:this|that|the) page|(?:remove|take) ${EN_THIS} (?:off|from) ${EN_THERE})$`,
      "u",
    ),
    back: /^(?:(?:put|bring) (?:the page|that page|this page) back|(?:put|bring) back (?:the|that|this) page)$/u,
    itBack: /^(?:put|bring) (?:it|that|this) back$/u,
    keepThis: new RegExp(`^(?:keep|leave) ${EN_THIS}(?: up)? on ${EN_THERE}$`, "u"),
    clock: new RegExp(
      `^(?:(?:keep|leave) the clock(?: up)? on ${EN_THERE}|(?:stop keeping|don't keep|do not keep) ${EN_THIS}(?: up)? on ${EN_THERE})$`,
      "u",
    ),
    fresh: /^(?:(?:(?:add|make|open|create|start) )?(?:an? )?(?:new|another|empty) page|add a page)$/u,
    name: /^(?:(?:call|name) (?:this|the|that) page|rename (?:this|the|that) page(?: to)?) (?!(?:to|back|later|now|again|something|for (?:me|us))$)(?<name>.{1,40})$/u,
    stop: new RegExp(`^(?:stop keeping|don't keep|do not keep) (?<called>.{1,40}?)(?: up)? on ${EN_THERE}$`, "u"),
    // "Take" alone is not to take away.
    remove: new RegExp(
      `^(?:(?:remove|delete|get rid of) (?<called>.{1,40}?)(?: (?:off|from) ${EN_THERE})?|take (?<taken>.{1,40}?) (?:off|from) ${EN_THERE})$`,
      "u",
    ),
    keep: new RegExp(`^(?:keep|leave) (?<called>.{1,40}?)(?: up)? on ${EN_THERE}$`, "u"),
    around: /^(?:the )?(?:(?:price|weather|page) (?:of|for|in|with) )?(?:the )?|(?:'s)?(?: (?:price|weather|page))?$/gu,
  },
  bg: {
    removeThis: new RegExp(
      `^(?:(?:${BG_REMOVE}|затвори|затворете) (?:тази страница|тая страница|таз страница|страницата)|(?:${BG_REMOVE}) ${BG_THIS} ${BG_THERE})$`,
      "u",
    ),
    back: /^(?:върни|върнете) (?:страницата|тази страница)(?: обратно)?$/u,
    itBack: /^(?:(?:върни|върнете) (?:я|го|това|обратно)(?: обратно)?|(?:сложи|сложете) (?:я|го) обратно)$/u,
    keepThis: new RegExp(`^(?:${BG_KEEP}) ${BG_THIS} ${BG_THERE}$`, "u"),
    clock: new RegExp(`^(?:(?:${BG_KEEP}|върни) часовника ${BG_THERE}|не (?:дръж|дръжте)(?: повече)? ${BG_THIS} ${BG_THERE})$`, "u"),
    fresh: /^(?:(?:добави|добавете|направи|направете|отвори|отворете|създай|създайте) )?(?:нова|още една|празна) страница$/u,
    name: /^(?:(?:наречи|наречете|кръсти|кръстете|именувай) (?:тази страница|тая страница|страницата)|(?:преименувай|преименувайте) (?:тази страница|тая страница|страницата)(?: на)?) (?!(?:на|после|сега|обратно|някак|за (?:мен|нас))$)(?<name>.{1,40})$/u,
    stop: new RegExp(`^не (?:дръж|дръжте)(?: повече)? (?<called>.{1,40}?) ${BG_THERE}$`, "u"),
    remove: new RegExp(`^(?:${BG_REMOVE}) (?:${BG_THERE} (?<taken>.{1,40})|(?<called>.{1,40}?)(?: ${BG_THERE})?)$`, "u"),
    keep: new RegExp(`^(?:${BG_KEEP}) (?<called>.{1,40}?) ${BG_THERE}$`, "u"),
    around: /^(?:(?:цената|курса|времето|страницата) (?:на|за|в|във|с|със) )?/gu,
  },
};

/** `text`'s page command in `locale`, if it is one as a whole. */
export function matchPageCommand(text: string, locale: Locale): PageCommand | undefined {
  if (text.length > 80) return undefined;
  const words = plainWords(text, locale);
  const patterns = WORDS[locale];
  if (patterns.removeThis.test(words)) return { do: "remove" };
  if (patterns.back.test(words)) return { do: "back" };
  if (patterns.itBack.test(words)) return { do: "back", it: true };
  if (patterns.clock.test(words)) return { do: "clock" };
  if (patterns.keepThis.test(words)) return { do: "keep" };
  if (patterns.fresh.test(words)) return { do: "new" };
  const name = patterns.name.exec(words)?.groups?.["name"];
  if (name !== undefined) return { do: "name", name: asSaid(name, text) };
  for (const [what, does] of [
    ["stop", "clock"],
    ["keep", "keep"],
    ["remove", "remove"],
  ] as const) {
    const named = patterns[what].exec(words)?.groups;
    const called = named === undefined ? "" : thingIn(named["called"] ?? named["taken"] ?? "", locale);
    if (called !== "") return { do: does, called };
  }
  return undefined;
}

/** A name as it was written, with its large letters: what was heard may have none, and then it begins with one. */
function asSaid(name: string, text: string): string {
  const at = text.toLowerCase().lastIndexOf(name.toLowerCase());
  const said = at < 0 ? name : text.slice(at, at + name.length);
  const [first = ""] = said;
  return first.toUpperCase() + said.slice(first.length);
}

/** The name in "the price of Bitcoin". */
export const thingIn = (said: string, locale: Locale): string => plainWords(said, locale).replace(WORDS[locale].around, "").trim();

/** Whether these are a person's words for a thing of one of these names. A company is called without its ".com". */
export const isCalled = (called: string, names: readonly string[]): boolean => {
  const plain = (name: string): string => plainWords(name.normalize("NFKC").replace(/\.com$/iu, ""), "en");
  return names.some((name) => plain(name) === plain(called));
};
