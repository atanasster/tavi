import type { FirstCall, FirstCallAnswer, Home, HomeThing, SetTrait } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { definedOnly } from "@tavi/contracts/util";

import { homeClassOf, MAX_COMMAND_CHARS } from "../device/commands.js";
import { THINGS_SET_TOOL_ID, THINGS_TOOL_ID } from "./ids.js";
import { thingsOf } from "./meant.js";
import { cutNames, plainCommand, type CutSentence } from "./names.js";

/**
 * A plain sentence about the home's lights and plugs ("turn the kitchen light off", "what is on in the hall?"), read with
 * no large model: boards, typed chats and channels all ask here. What does not read cleanly is nothing, and goes to the
 * model: a wrong command is worse than a slow answer.
 */

/**
 * The languages a sentence is acted on in. Bulgarian waits for somebody who speaks it to have read its set
 * (`evals/device-commands/home.bg.json`).
 */
const HOME_COMMANDS_IN: ReadonlySet<Locale> = new Set(["en"]);

export interface HomeAsked {
  /** What `home.set` or `home.things` is called with, and what its result is answered with. */
  readonly call: FirstCall;
  /** The room or the thing was named, and so is the same whoever heard it. */
  readonly saidWhere: boolean;
  readonly locale: Locale;
}
export interface HomeAsking {
  readonly home: Home;
  /** The room of whoever asks, where they are in one. A typed chat is in none. */
  readonly here?: string | undefined;
  /** Whether there is something that whoever asks may undo. */
  readonly canUndo: () => boolean;
}

const HERE: ReadonlySet<string> = new Set(["here", "тук"]);
const ALL: ReadonlySet<string> = new Set(["all", "всички", "всичките"]);
/** The whole home, of a question. */
const WHOLE: ReadonlySet<string> = new Set(["home", "house", "вкъщи", "дома", "къщата"]);
const WE: ReadonlySet<string> = new Set([...WHOLE, "we", "харчим", "ползваме", "се"]);
const ON: ReadonlySet<string> = new Set(["on", "включен", "включена", "включено", "включени", "свети", "светят"]);
/** What a number that is a level comes after, or before. */
const TO: ReadonlySet<string> = new Set(["to", "на", "до"]);
/** A number up to it, with no "percent", may be an hour. */
const HOURS = 24;
/** Whoever wants to see it wants its page, which a line said aloud is not. */
const SHOW: ReadonlySet<string> = new Set(["show", "покажи", "покажете"]);
const PERCENT: ReadonlySet<string> = new Set(["percent", "процента", "процент"]);
/** By so much, and not to so much: "dim them 20 percent". */
const BY: ReadonlySet<string> = new Set(
  "up down dim brighten lower dimmer brighter намали намалиш усили усилиш увеличи увеличиш приглуши приглушиш надолу нагоре".split(" "),
);
/** The words that say what a sentence wants: with none of them it only sounds alike ("put the lamp in the kitchen"). */
const SAYS: Readonly<Record<string, readonly string[]>> = {
  "home.on": "on включи включиш включете пусни пуснеш светни светнеш запали запалиш".split(" "),
  "home.off": "off kill изключи изключиш изключете загаси загасиш изгаси изгасиш угаси угасиш спри спреш".split(" "),
  "home.brighter": "brighter brighten up светла светло светли ярка ярко ярки силно силна усили усилиш увеличи увеличиш".split(" "),
  "home.dimmer": "dim dimmer darker down lower less тъмна тъмно тъмни слабо слаба слаби намали намалиш приглуши приглушиш".split(" "),
  "home.level": ["<number>"],
  "home.color": ["<color>"],
  "home.what": "what what's which кои кое какво".split(" "),
  "home.is": "on off свети светят включена включен включени включено изключена изключен изключени".split(" "),
  "home.power": "power electricity watts ток вата електричество".split(" "),
  "home.undo": "undo back reverse revert върни върнеш отмени отмениш".split(" "),
};
const ONE_OF_SOME: ReadonlySet<string> = new Set(["a", "an", "една", "един"]);
/** So much brighter or dimmer, in percent, where nobody said how much. */
const STEP = 20;

const isLamp = ({ name = "" }: HomeThing): boolean => /(?<!\p{L})(?:lamp|ламп)/iu.test(name);

/** The room whose lights or whose one plug are meant by their kind; undefined where it is not plain which. */
function roomOf(home: Home, { kind, room }: CutSentence, here: string | undefined): string | undefined {
  const place = room?.name ?? here;
  if (place === undefined || kind === undefined) return undefined;
  const inRoom = thingsOf(home).filter((one) => one.room === place);
  const those = inRoom.filter((one) => one.kind === kind.kind);
  // "The plug" is one only where its room was said, and has one.
  if (those.length === 0 || (kind.kind !== "light" && (room === undefined || those.length > 1))) return undefined;
  // One of another room that is called just so may be meant, where no room was said.
  const called = (kind.called ?? []).filter((one) => room === undefined || one.room === place);
  if (called.length > 0 && !(those.length === 1 && called.some((one) => one === those[0]))) return undefined;
  if (kind.isNarrow) {
    // "The lamp", in a room that has a ceiling light too, or a lamp on a plug.
    const lamps = inRoom.filter((one) => (one.kind === "light" ? isLamp(one) : one.holds === "lamp"));
    if (lamps.some((one) => one.kind !== "light") || (lamps.length > 0 && lamps.length < those.length)) return undefined;
  }
  return place;
}

interface Meant {
  readonly tool: FirstCall["tool"];
  readonly input: FirstCall["input"];
  readonly as: FirstCallAnswer;
  readonly saidWhere: boolean;
}

function readAs(cls: string, cut: CutSentence, { home, here, canUndo }: HomeAsking): Meant | undefined {
  const words = cut.text.split(" ");
  const { room, thing, kind, number, color } = cut;
  const at = (mark: string): number => words.indexOf(mark);
  if (!words.some((word) => SAYS[cls]?.includes(word) === true)) return undefined;
  // "Brighter lights" are others than these.
  if (/^(?:(?:a|an|the|some) )?(?:brighter|dimmer) </.test(cut.text)) return undefined;
  // A switch on the wall: "switch" is only what is done where a sentence begins with it.
  if (words.lastIndexOf("switch") > 0) return undefined;
  if (cls === "home.undo")
    return cut.text.includes("<") || cut.text === "back" || !canUndo()
      ? undefined
      : { tool: THINGS_SET_TOOL_ID, input: { undo: true }, as: "done", saidWhere: true };
  if (thing !== undefined && ((room !== undefined && thing.room !== room.name) || kind !== undefined)) return undefined;
  if (words.some((word) => HERE.has(word)) && (here === undefined || room !== undefined)) return undefined;
  // "All the lights", of no room, is the whole home.
  if (words.some((word) => ALL.has(word)) && room === undefined && !words.some((word) => HERE.has(word))) return undefined;
  if (words.some((word, i) => ONE_OF_SOME.has(word) && /^<(?:kind|thing|room)>$/.test(words[i + 1] ?? ""))) return undefined;
  // "Put the lamp on the balcony" is where it is to stand.
  if (/<(?:kind|thing)> on (?:the )?<room>/.test(cut.text)) return undefined;
  const saidWhere = room !== undefined || thing !== undefined;
  const isHere = words.some((word) => HERE.has(word));

  if (cls === "home.what" || cls === "home.is" || cls === "home.power") {
    // Whether they are on is asked of one room, or of one thing; which are, of the whole home too.
    if (cls === "home.what" && !words.some((word) => ON.has(word))) return undefined;
    if (cls === "home.power" && words.some((word) => SHOW.has(word))) return undefined;
    if (cls === "home.power" && thing === undefined && room === undefined && !words.some((word) => WE.has(word))) return undefined;
    if (cls === "home.what" && kind === undefined && room === undefined && !isHere && !words.some((word) => WHOLE.has(word)))
      return undefined;
    const place = cls === "home.is" && thing === undefined ? roomOf(home, cut, here) : (room?.name ?? (isHere ? here : undefined));
    if (cls === "home.is" && ((thing ?? place) === undefined || !(/^(?:is|are|did)$/.test(words[0] ?? "") || words.includes("ли"))))
      return undefined;
    const input = definedOnly({
      room: thing === undefined ? place : undefined,
      kind: kind?.kind,
      things: thing === undefined ? undefined : [thing.name],
    });
    return {
      tool: THINGS_TOOL_ID,
      input,
      as: cls === "home.power" ? "power" : "on",
      saidWhere: saidWhere || (cls !== "home.is" && !isHere),
    };
  }

  const place = thing === undefined ? roomOf(home, cut, here) : undefined;
  if (thing === undefined && place === undefined) return undefined;
  // Left out, it is the room of whoever asks.
  const where = thing === undefined ? definedOnly({ room: place, kind: kind?.kind }) : { thing: thing.name };
  const set = (trait: SetTrait, value: unknown): Meant | undefined =>
    // "Turn the TV down" is its sound.
    thing !== undefined && thing.kind !== "light" && !thing.has.some(({ is }) => is === trait)
      ? undefined
      : { tool: THINGS_SET_TOOL_ID, input: { ...where, trait, value }, as: "done", saidWhere };
  switch (cls) {
    case "home.on":
      return set("onOff", true);
    case "home.off":
      return set("onOff", false);
    case "home.brighter":
      return set("level", `+${String(STEP)}`);
    case "home.dimmer":
      return set("level", `-${String(STEP)}`);
    case "home.level": {
      const [before = "", after = ""] = [words[at("<number>") - 1], words[at("<number>") + 1]];
      const isPercent = PERCENT.has(after);
      const isTo = isPercent ? TO.has(before) || !words.some((word) => BY.has(word)) : TO.has(before) && (number ?? 0) > HOURS;
      return number === undefined || number < 1 || number > 100 || !isTo ? undefined : set("level", number);
    }
    case "home.color":
      // "The red lamp" is one of the lamps, and not what it is to be.
      return color === undefined || at("<color>") < Math.max(at("<kind>"), at("<thing>")) ? undefined : set(color.trait, color.value);
    default:
      return undefined;
  }
}

/** A question that is a request. */
const ASKS_FOR_IT = /\b(?:can|could|will|would) (?:you|we|i)\b|(?<!\p{L})(?:може ли|можеш ли|можете ли|би ли|бихте ли|ще)(?!\p{L})/iu;

/** What `text` asks of the home's things, in the first of `locales` that it reads in; undefined for anything else. */
export async function homeAsked(
  text: string,
  locales: readonly Locale[],
  asking: HomeAsking,
  actsIn: ReadonlySet<Locale> = HOME_COMMANDS_IN,
): Promise<HomeAsked | undefined> {
  if (text.length > MAX_COMMAND_CHARS || thingsOf(asking.home).length === 0) return undefined;
  // "Kitchen lights on?" asks how they are, unless it asks somebody to do it.
  const isQuestion = /\?\s*$/u.test(text) && !ASKS_FOR_IT.test(text);
  for (const locale of new Set(locales)) {
    if (!actsIn.has(locale)) continue;
    const cut = cutNames(plainCommand(text, locale), asking.home);
    const cls = cut === undefined ? undefined : await homeClassOf(text, cut.text, locale);
    const asked = cut === undefined || cls === undefined ? undefined : readAs(cls, cut, asking);
    if (asked === undefined || (isQuestion && asked.tool === THINGS_SET_TOOL_ID)) continue;
    const { tool, input, as, saidWhere } = asked;
    return { call: { tool, input, settles: { as, lang: locale } }, saidWhere, locale };
  }
  return undefined;
}
