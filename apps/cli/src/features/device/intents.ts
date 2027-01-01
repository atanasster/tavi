import {
  controlsItemOf,
  localDateTime,
  type DeviceEffect,
  type Shown,
  type TranscriptRepositoryPort,
  type TranscriptTurn,
} from "@tavi/contracts";
import { INTL_LOCALE, type Locale } from "@tavi/contracts/i18n";
import type { CoreKey } from "@tavi/contracts/locales/core";
import { coreIn } from "@tavi/contracts/locales/core-server";

/**
 * Fast intents: the few things a person says to a device often enough, and simply enough, that waiting for a small
 * model to answer them would be the slowest part of the reply. "Stop", "what time is it", "set a timer for five
 * minutes", "louder" and "say that again" are matched here, deterministically and per language, before a spoken
 * turn is admitted; a match is answered at once with no model call. Anything else — a longer sentence that only
 * starts like one of these included — is not a match and goes to the model as usual.
 *
 * A match is a whole utterance: a wake word before it ("Tavi, …") and "please" around it are allowed, nothing
 * else. What the device does about one (cancel the turn, flush its speech, stop a motion, change its volume, start
 * a timer) are its `effects`; the words it says are `text`.
 */

/** A matched utterance. */
export type FastIntent =
  | { readonly kind: "stop" }
  /** "I wasn't talking to you": a stop that also says the request it stops was not the person's (`voice-learning.ts`). */
  | { readonly kind: "notYou" }
  | { readonly kind: "time" }
  | { readonly kind: "date" }
  | { readonly kind: "timer.set"; readonly seconds: number }
  | { readonly kind: "timer.cancel" }
  | { readonly kind: "volume"; readonly step: 1 | -1 }
  | { readonly kind: "repeat" };

/** What the device does about an intent, besides saying its answer (`DeviceEffect`). */
type FastIntentEffect = DeviceEffect;

export interface FastIntentAnswer {
  readonly intent: FastIntent;
  /** The words to say; empty for "stop", which says nothing. */
  readonly text: string;
  readonly effects: readonly FastIntentEffect[];
}

/** The longest timer a fast intent sets: a day. A longer one is a reminder, which the model sets. */
export const FAST_INTENT_TIMER_MAX_SECONDS = 24 * 60 * 60;

/** Number words a person says, per language: what a fast intent and a command read amounts from. */
export const NUMBER_WORDS: Readonly<Record<Locale, Readonly<Record<string, number>>>> = {
  en: {
    a: 1,
    an: 1,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    eleven: 11,
    twelve: 12,
    fifteen: 15,
    twenty: 20,
    "twenty five": 25,
    thirty: 30,
    forty: 40,
    "forty five": 45,
    fifty: 50,
    sixty: 60,
    ninety: 90,
  },
  bg: {
    един: 1,
    една: 1,
    едно: 1,
    два: 2,
    две: 2,
    три: 3,
    четири: 4,
    пет: 5,
    шест: 6,
    седем: 7,
    осем: 8,
    девет: 9,
    десет: 10,
    единадесет: 11,
    единайсет: 11,
    дванадесет: 12,
    дванайсет: 12,
    петнадесет: 15,
    петнайсет: 15,
    двадесет: 20,
    двайсет: 20,
    "двадесет и пет": 25,
    "двайсет и пет": 25,
    тридесет: 30,
    трийсет: 30,
    четиридесет: 40,
    четирийсет: 40,
    "четиридесет и пет": 45,
    "четирийсет и пет": 45,
    петдесет: 50,
    шестдесет: 60,
    деветдесет: 90,
  },
};

interface LocalePatterns {
  /** Spoken before an intent and dropped: a wake word, "ok", "please". */
  readonly lead: RegExp;
  readonly trail: RegExp;
  readonly stop: RegExp;
  readonly notYou: RegExp;
  readonly time: RegExp;
  readonly date: RegExp;
  /** `(?<amount>…)` and `(?<unit>…)`, or `(?<half>…)` for half an hour. */
  readonly timerSet: RegExp;
  readonly timerCancel: RegExp;
  readonly volumeUp: RegExp;
  readonly volumeDown: RegExp;
  readonly repeat: RegExp;
  readonly unitSeconds: (unit: string) => number | undefined;
}

const EN_AMOUNT = "(?<amount>\\d{1,4}|[a-z]+(?: [a-z]+)?)";
const BG_AMOUNT = "(?<amount>\\d{1,4}|[а-я]+(?: и [а-я]+)?)";

const PATTERNS: Readonly<Record<Locale, LocalePatterns>> = {
  en: {
    lead: /^(?:(?:hey|ok|okay)\s+)?(?:tavi\s+)?(?:please\s+)?/u,
    trail: /\s+(?:please|now|thanks|thank you)$/u,
    stop: /^(?:stop|stop it|stop that|stop talking|cancel|cancel that|never mind|nevermind|be quiet|quiet|hush|enough|that's enough|that is enough|shut up)$/u,
    notYou:
      /^(?:not you|not to you|i wasn't talking to you|i was not talking to you|i'm not talking to you|i am not talking to you|that wasn't for you|that was not for you|that wasn't me|that was not me|wasn't talking to you)$/u,
    time: /^(?:what time is it|what is the time|what's the time|tell me the time)$/u,
    date: /^(?:what is the date|what's the date|what is today's date|what's today's date|what day is it|what day is today|what is today|what's today)$/u,
    timerSet: new RegExp(
      `^(?:(?:(?:set|start)\\s+(?:a\\s+|the\\s+)?timer\\s+for\\s+|timer\\s+for\\s+)(?<half>half an hour)|(?:set|start)\\s+(?:a\\s+|the\\s+)?timer\\s+(?:for\\s+)?${EN_AMOUNT}\\s+(?<unit>seconds?|secs?|minutes?|mins?|hours?)|timer\\s+(?:for\\s+)?${EN_AMOUNT.replace("amount", "amount2")}\\s+(?<unit2>seconds?|secs?|minutes?|mins?|hours?))$`,
      "u",
    ),
    timerCancel: /^(?:cancel|stop|clear|delete|turn off)\s+(?:the\s+|my\s+)?timer$/u,
    volumeUp: /^(?:louder|volume up|turn it up|turn up the volume|turn the volume up|speak up|be louder)$/u,
    volumeDown: /^(?:quieter|softer|volume down|turn it down|turn down the volume|turn the volume down|be quieter)$/u,
    repeat: /^(?:repeat|repeat that|repeat it|say that again|say it again|come again|pardon|what did you say)$/u,
    unitSeconds: (unit) => (unit.startsWith("h") ? 3600 : unit.startsWith("m") ? 60 : unit.startsWith("s") ? 1 : undefined),
  },
  bg: {
    lead: /^(?:(?:хей|ей)\s+)?(?:тави\s+)?(?:моля\s+)?/u,
    trail: /\s+(?:моля|веднага|благодаря)$/u,
    stop: /^(?:стоп|спри|спрете|спри се|спри да говориш|откажи|отказ|остави|няма значение|тихо|млъкни|стига|достатъчно)$/u,
    notYou:
      /^(?:не ти|не на теб|не говорех на теб|не говоря на теб|не говорех на тебе|не беше за теб|това не беше за теб|не бях аз|това не бях аз)$/u,
    time: /^(?:колко е часът|колко е часа|колко часа е|кажи ми колко е часът|кажи часа)$/u,
    date: /^(?:коя дата сме|коя дата е днес|каква е датата|какъв ден сме|какъв ден е днес|кой ден сме|кой ден е днес)$/u,
    timerSet: new RegExp(
      `^(?:(?:(?:пусни|нагласи|сложи|включи)\\s+таймер\\s+за\\s+|таймер\\s+за\\s+)(?<half>половин час)|(?:пусни|нагласи|сложи|включи)\\s+таймер\\s+(?:за\\s+)?${BG_AMOUNT}\\s+(?<unit>секунди|секунда|минути|минута|часа|час)|таймер\\s+(?:за\\s+)?${BG_AMOUNT.replace("amount", "amount2")}\\s+(?<unit2>секунди|секунда|минути|минута|часа|час))$`,
      "u",
    ),
    timerCancel: /^(?:спри|откажи|изключи|махни|изтрий)\s+таймера$/u,
    volumeUp: /^(?:по-силно|по силно|по-високо|по високо|усили|усили звука|увеличи звука|звукът нагоре|звука нагоре)$/u,
    volumeDown: /^(?:по-тихо|по тихо|по-ниско|по ниско|намали|намали звука|звукът надолу|звука надолу)$/u,
    repeat: /^(?:повтори|повтори това|кажи пак|кажи отново|какво каза)$/u,
    unitSeconds: (unit) => (unit.startsWith("ч") ? 3600 : unit.startsWith("м") ? 60 : unit.startsWith("с") ? 1 : undefined),
  },
};

/** An utterance as the patterns read it: lower case, no punctuation, one space between words, curly quotes straight. */
export function plainWords(text: string, locale: Locale): string {
  const patterns = PATTERNS[locale];
  let words = text
    .toLocaleLowerCase(INTL_LOCALE[locale])
    .replace(/[‘’]/gu, "'")
    .replace(/[.,!?;:"«»„“”()…]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  words = words.replace(patterns.lead, "").replace(patterns.trail, "").trim();
  return words;
}

function amountOf(raw: string, locale: Locale): number | undefined {
  if (/^\d+$/u.test(raw)) return Number(raw);
  return NUMBER_WORDS[locale][raw];
}

/**
 * `text`'s fast intent in `locale`, if it is one as a whole; undefined for anything else, which goes to the model.
 * Over 80 characters is never one: a fast intent is a few words.
 */
export function matchFastIntent(text: string, locale: Locale): FastIntent | undefined {
  if (text.length > 80) return undefined;
  const words = plainWords(text, locale);
  if (words.length === 0) return undefined;
  const patterns = PATTERNS[locale];
  // A timer first: "stop the timer" is not "stop".
  if (patterns.timerCancel.test(words)) return { kind: "timer.cancel" };
  const timer = patterns.timerSet.exec(words);
  if (timer !== null) {
    const groups = timer.groups ?? {};
    if (groups["half"] !== undefined) return { kind: "timer.set", seconds: 30 * 60 };
    const amount = amountOf(groups["amount"] ?? groups["amount2"] ?? "", locale);
    const unit = patterns.unitSeconds(groups["unit"] ?? groups["unit2"] ?? "");
    if (amount === undefined || unit === undefined || amount <= 0) return undefined;
    const seconds = amount * unit;
    return seconds <= FAST_INTENT_TIMER_MAX_SECONDS ? { kind: "timer.set", seconds } : undefined;
  }
  if (patterns.volumeUp.test(words)) return { kind: "volume", step: 1 };
  if (patterns.volumeDown.test(words)) return { kind: "volume", step: -1 };
  if (patterns.notYou.test(words)) return { kind: "notYou" };
  if (patterns.stop.test(words)) return { kind: "stop" };
  if (patterns.time.test(words)) return { kind: "time" };
  if (patterns.date.test(words)) return { kind: "date" };
  if (patterns.repeat.test(words)) return { kind: "repeat" };
  return undefined;
}

/** `seconds` as spoken: "1 hour and 30 minutes", "45 seconds". */
export function spokenDuration(seconds: number, locale: Locale): string {
  const t = coreIn(locale);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  const parts = [
    ...(hours > 0 ? [t("intent.duration.hours", { count: hours })] : []),
    ...(minutes > 0 ? [t("intent.duration.minutes", { count: minutes })] : []),
    ...(rest > 0 ? [t("intent.duration.seconds", { count: rest })] : []),
  ];
  // "1 hour, 1 minute and 1 second": commas, then the language's "and" before the last.
  const last = parts.at(-1) ?? "";
  return parts.length < 2 ? last : t("intent.duration.and", { first: parts.slice(0, -1).join(", "), second: last });
}

export interface FastIntentContext {
  readonly locale: Locale;
  /** Now, and the zone the person lives in: the time and date are said there. */
  readonly now: Date;
  readonly timeZone: string;
  /** What the device said last in this chat, for "say that again". */
  readonly lastReply?: string;
}

/** What to say and do for `intent`. */
export function answerFastIntent(intent: FastIntent, context: FastIntentContext): FastIntentAnswer {
  const t = coreIn(context.locale);
  switch (intent.kind) {
    case "stop":
    case "notYou":
      return { intent, text: "", effects: [{ kind: "interrupt" }] };
    case "time": {
      // Numbers only from `Intl`: the words come from the catalogue, never from ICU, whose names and clock suffixes
      // differ between versions.
      const { hour, minute } = localDateTime(context.now, context.timeZone);
      // English says a twelve-hour clock; Bulgarian a 24-hour one, as its `intent.clock` has no meridiem.
      const twelveHour = t("intent.am").length > 0;
      const time = t("intent.clock", {
        hour: String(twelveHour ? ((hour + 11) % 12) + 1 : hour),
        minute: String(minute).padStart(2, "0"),
        meridiem: t(hour < 12 ? "intent.am" : "intent.pm"),
      }).trim();
      return { intent, text: t("intent.time", { time }), effects: [] };
    }
    case "date": {
      const { weekday, day, month } = localDateTime(context.now, context.timeZone);
      const date = t("intent.spokenDate", {
        weekday: t(`date.weekday.${weekday}` as CoreKey),
        day: String(day),
        month: t(`date.month.${month}` as CoreKey),
      });
      return { intent, text: t("intent.date", { date }), effects: [] };
    }
    case "timer.set":
      return {
        intent,
        text: t("intent.timerSet", { duration: spokenDuration(intent.seconds, context.locale) }),
        effects: [{ kind: "timer.set", seconds: intent.seconds }],
      };
    case "timer.cancel":
      return { intent, text: t("intent.timerCancelled"), effects: [{ kind: "timer.cancel" }] };
    case "volume":
      return {
        intent,
        text: t(intent.step > 0 ? "intent.volumeUp" : "intent.volumeDown"),
        effects: [{ kind: "volume", step: intent.step }],
      };
    case "repeat":
      return { intent, text: context.lastReply ?? t("intent.nothingToRepeat"), effects: [] };
  }
}

/**
 * Saves an answered intent in the chat's transcript as a turn of its own, `purpose: "intent"`, so the chat's history
 * shows what was said and answered though no model ran, and what of the home that was about. A "stop" with nothing to say is not saved: it is a control,
 * not an exchange. Idempotent by `admissionId`.
 */
export async function recordFastIntentTurn(
  transcripts: Pick<TranscriptRepositoryPort, "append">,
  input: {
    readonly taskId: string;
    readonly admissionId: string;
    /** The person's words as heard. */
    readonly prompt: string;
    /** What was said back: a fast intent's answer, or a command's. */
    readonly answer: Pick<FastIntentAnswer, "text">;
    readonly createdAt: string;
    readonly first?: boolean;
    /** What of the home the answer was about: no tool ran to say so, and a page shows it beside the answer all the same. */
    readonly shows?: readonly Shown[];
  },
): Promise<number | undefined> {
  if (input.answer.text.length === 0) return undefined;
  const controls = controlsItemOf(input.shows ?? []);
  const turn: TranscriptTurn = {
    admissionKind: input.first === true ? "start" : "reply",
    prompt: input.prompt,
    // No call says what was done: what the answer was about stands over its words, as under a call it would.
    items: [...(controls === undefined ? [] : [controls]), { kind: "text", text: input.answer.text }],
    outcome: { status: "completed", finalText: input.answer.text },
    purpose: "intent",
  };
  return await transcripts.append({ taskId: input.taskId, admissionId: input.admissionId, turn, createdAt: input.createdAt });
}
