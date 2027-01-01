import { evaluateGate, TOOL_SHOWS_KEY, type CatalogueEntry, type FirstCall, type Shown, type ToolRule } from "@tavi/contracts";
import { coreIn, loadCoreLocales } from "@tavi/contracts/locales/core-server";
import { DEFAULT_LOCALE, type Locale } from "@tavi/contracts/i18n";
import { errorMessage } from "@tavi/contracts/util";
import { serialLock, type SerialLock } from "@tavi/node-kit";

import {
  assessChange,
  careOfAll,
  changedBy,
  meantBy,
  refusal,
  toldEnds,
  toldThings,
  type ThingsAsker,
  type ThingsAsking,
} from "./asking.js";
import { THINGS_SET_TOOL_ID } from "./ids.js";
import type { ThingsMeant } from "./meant.js";
import type { HomeThings, ThingEnd } from "./owner.js";
import { lightSwitched } from "./on-screens.js";
import { settledWords } from "./settled.js";
import { askedOfChange, shownThings, type ShownOf } from "./shown.js";
import { homeAsked, type HomeAsked } from "./spoken.js";

/**
 * The home's lights and plugs, changed or told of with no large model where a sentence plainly says what is wanted
 * (`spoken.ts`). In a chat it is the turn's first call, judged and written down as a model's is. At a board it is done at
 * once, before any turn, and only where nobody has to be asked: what may not be is a turn that begins with the call.
 */

/** So long after a change is told, and not taken by then, the board has already answered. */
const WAIT_MS = 400;

/** What a board is answered with. */
interface QuickAnswer {
  /** Said aloud; empty where a tone says it. */
  readonly text: string;
  readonly isDone: boolean;
  readonly locale: Locale;
  /** The line that the board's chat keeps, once it is known how it ended. */
  readonly line: Promise<string>;
  /** What is said after the tone, where a thing did not do it after all. */
  readonly late: Promise<string | undefined>;
  /** What a page shows beside the line, as a tool's result would have said: known later, and the answer does not wait for it. */
  readonly shows: Promise<readonly Shown[]>;
}
export type Quick = { readonly answer: QuickAnswer } | { readonly firstCall: FirstCall };

export interface QuickAsk extends ThingsAsking {
  readonly text: string;
  /** The languages it may be in, the likeliest first. */
  readonly locales: readonly Locale[];
  /** The chat it is said in, where there is one yet: a change is undone from the same one. */
  readonly chat: string | undefined;
}

export interface HomeQuick {
  /** What a turn on these words begins with, in a chat. */
  readonly firstCall: (ask: QuickAsk) => Promise<FirstCall | undefined>;
  /** What a board does about them. `alone`: whether no other board heard them, asked only where it matters. */
  readonly atBoard: (ask: QuickAsk, alone: () => Promise<boolean>) => Promise<Quick | undefined>;
  /** Switches the light that a board's screen shows by that number: false where nobody but a person who is asked could, or it is there no more. */
  readonly atScreen: (ask: ThingsAsking, chat: () => Promise<string | undefined>, light: number, on: boolean) => Promise<boolean>;
}
/** Who stands at the screen: a finger is of whoever the board answers as. */
type ScreenAsk = Omit<QuickAsk, "text" | "locales">;

export interface HomeQuickDependencies {
  readonly things: HomeThings;
  readonly asker: (of: ThingsAsking) => Promise<ThingsAsker | undefined>;
  readonly rules: (of: ScreenAsk) => Promise<readonly ToolRule[]>;
  /** Whether a turn of the board's chat would have that tool at all, with no plugin asked about its calls. */
  readonly isOffered: (of: ScreenAsk, toolId: string) => Promise<boolean>;
  /** What of the home whoever the board answers as has. */
  readonly entries: (of: ThingsAsking) => Promise<readonly CatalogueEntry[]>;
  readonly warn: (message: string, fields: Readonly<Record<string, unknown>>) => void;
  /** Hears of each change that is told with no large model. */
  readonly onSet?: () => void;
  /** The languages acted in, for a test. */
  readonly actsIn?: ReadonlySet<Locale>;
}

/** Whether `rules` let the call be made with nobody asked, as the gate would decide it in a clean chat of the device's. */
const isAllowed = (rules: readonly ToolRule[], toolId: string, assessment?: ReturnType<typeof assessChange>): boolean =>
  evaluateGate({
    ...{ toolId, effect: "read-only", rules, sessionGrants: [], tainted: false, origin: "ipc" },
    gatedEffects: new Set(["mutating", "external"]),
    ...(assessment === undefined ? {} : { assessment }),
  }).decision === "allow";

/** What a board does at once: the change that nobody has to be asked about. */
interface Change {
  readonly ask: ThingsAsking;
  readonly one: ThingsAsker;
  readonly meant: ThingsMeant;
  readonly by: string;
  readonly locale: Locale;
  readonly isUndo: boolean;
}

export function createHomeQuick({ things, asker, rules, isOffered, entries, warn, onSet, actsIn }: HomeQuickDependencies): HomeQuick {
  /** The things a sentence was about as a page shows them. It is worked out beside the answer: a board is not kept waiting for a page. */
  const shownOf = async (ask: ThingsAsking, of: readonly ShownOf[], one: ThingsAsker): Promise<readonly Shown[]> => {
    // It never fails: nobody waits on it while the board is answered, and what was done is done whatever a page shows.
    try {
      return shownThings(await entries(ask), of, one)[TOOL_SHOWS_KEY] ?? [];
    } catch (error) {
      warn("what a sentence was about could not be worked out for a page to show", { error: errorMessage(error) });
      return [];
    }
  };
  const read = async (
    ask: QuickAsk,
  ): Promise<{ readonly one: ThingsAsker; readonly asked: HomeAsked; readonly by: string } | undefined> => {
    const one = await asker(ask);
    if (one === undefined) return undefined;
    const by = changedBy(ask.principalId, ask.chat ?? "");
    const canUndo = (): boolean => ask.chat !== undefined && things.undoing(by) !== undefined;
    const asked = await homeAsked(ask.text, ask.locales, { home: one.home, here: one.here, canUndo }, actsIn);
    if (asked === undefined) return undefined;
    // What the names do not settle after all is the model's to ask about.
    const isPlain =
      asked.call.tool === THINGS_SET_TOOL_ID
        ? !("wrong" in meantBy(things, one, by, asked.call.input))
        : !("wrong" in toldThings(things, one, asked.call.input));
    return isPlain ? { one, asked, by } : undefined;
  };

  const judged = async (ask: QuickAsk, alone: () => Promise<boolean>): Promise<Quick | { readonly change: Change } | undefined> => {
    const found = await read(ask);
    if (found === undefined) return undefined;
    const { one, asked, by } = found;
    const { call, saidWhere, locale } = asked;
    // Each board means its own room: with no word of which, that is nobody's to guess.
    if (!saidWhere && !(await alone())) return undefined;
    if (!(await isOffered(ask, call.tool))) return { firstCall: call };
    await loadCoreLocales([locale]);
    const t = coreIn(locale);
    if (call.tool !== THINGS_SET_TOOL_ID) {
      const said = toldThings(things, one, call.input);
      const text = "wrong" in said ? undefined : settledWords(t, locale, call.settles?.as ?? "on", said.told);
      if ("wrong" in said || text === undefined || !isAllowed(await rules(ask), call.tool)) return { firstCall: call };
      const shows = shownOf(
        ask,
        said.of.map(({ id }) => ({ id })),
        one,
      );
      return { answer: { text, isDone: false, locale, line: Promise.resolve(text), late: Promise.resolve(undefined), shows } };
    }
    const inForce = await rules(ask);
    const meant = meantBy(things, one, by, call.input);
    if ("wrong" in meant) return undefined;
    const care = careOfAll(meant);
    const isWholly = [meant.leftOut, meant.unable, meant.unknown].every(({ length }) => length === 0);
    if (
      // Before its first turn it has no chat for the line to be written in: a turn begins one.
      ask.chat === undefined ||
      care !== "free" ||
      !isWholly ||
      refusal(one, meant) !== undefined ||
      !isAllowed(inForce, call.tool, assessChange(t, one, meant))
    )
      return { firstCall: call };
    return { change: { ask, one, meant, by, locale, isUndo: call.input["undo"] === true } };
  };
  /** What could not be read is the model's, as any other sentence: it may have nothing to do with a light. */
  const elseModel = async <Found>(reads: Promise<Found | undefined>): Promise<Found | undefined> =>
    await reads.catch((error: unknown) => {
      warn("whether a sentence is about the home's lights could not be read, and the model is asked", { error: errorMessage(error) });
      return undefined;
    });

  const atBoard: HomeQuick["atBoard"] = async (ask, alone) => {
    const found = await elseModel(judged(ask, alone));
    if (found === undefined || !("change" in found)) return found;
    const { one, meant, by, locale, isUndo } = found.change;
    const t = coreIn(locale);
    const shows = shownOf(found.change.ask, askedOfChange(meant), one);
    if (isUndo) things.undone(by);
    onSet?.();
    const ending = things.set(meant.changes, isUndo ? undefined : by).then(
      (ends) => {
        // One that was told something else since did what it was told; why one refused is no matter aloud.
        const heard = ends.map((end): ThingEnd => ({ ...end, how: end.how === "done" || end.how === "replaced" ? "done" : "unanswered" }));
        const words = (some: readonly ThingEnd[]): string | undefined => settledWords(t, locale, "done", toldEnds(one.home, meant, some));
        const failed = heard.filter(({ how }) => how === "unanswered");
        return { late: failed.length === 0 ? undefined : words(failed), line: words(heard) ?? t("home.said.failed") };
      },
      (error: unknown) => {
        warn("a light could not be told what somebody said", { error: errorMessage(error) });
        return { late: t("home.said.failed"), line: t("home.said.failed") };
      },
    );
    let timer: NodeJS.Timeout | undefined;
    const soon = await Promise.race([
      ending,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), WAIT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    const line = ending.then((end) => end.line);
    // Known already: it is said in place of the tone.
    if (soon?.late !== undefined)
      return { answer: { text: soon.late, isDone: false, locale, line, late: Promise.resolve(undefined), shows } };
    return { answer: { text: "", isDone: true, locale, line, late: ending.then((end) => end.late), shows } };
  };

  const touched = async (ask: ScreenAsk, light: number, on: boolean): Promise<boolean> => {
    const one = await asker(ask);
    const meant = one?.here === undefined ? undefined : lightSwitched(one.home, one.here, light, on);
    if (one === undefined || meant === undefined || refusal(one, meant) !== undefined) return false;
    if (!(await isOffered(ask, THINGS_SET_TOOL_ID))) return false;
    // Nobody reads the card of it: it is never asked about.
    await loadCoreLocales([DEFAULT_LOCALE]);
    if (!isAllowed(await rules(ask), THINGS_SET_TOOL_ID, assessChange(coreIn(DEFAULT_LOCALE), one, meant))) return false;
    onSet?.();
    // Whether it did it, the light says on the screen.
    things
      .set(meant.changes, changedBy(ask.principalId, ask.chat ?? ""))
      .catch((error: unknown) => warn("a light could not be told what a finger said", { error: errorMessage(error) }));
    return true;
  };
  /** One touch of a screen after another: the last is what the light is told last, however long each takes to be judged. */
  const inTurn = new Map<string | undefined, SerialLock>();
  const atScreen: HomeQuick["atScreen"] = async (ask, chat, light, on) => {
    const turn = inTurn.get(ask.deviceId) ?? serialLock();
    inTurn.set(ask.deviceId, turn);
    return await turn(async () => await touched({ ...ask, chat: await chat() }, light, on));
  };

  const begun = async (ask: QuickAsk): Promise<FirstCall | undefined> => {
    const found = await read(ask);
    if (found === undefined) return undefined;
    const { one, asked, by } = found;
    if (asked.call.tool !== THINGS_SET_TOOL_ID) return asked.call;
    const meant = meantBy(things, one, by, asked.call.input);
    // What is an admin's to do is explained, and that is more than one line.
    return "wrong" in meant || refusal(one, meant) !== undefined ? undefined : asked.call;
  };

  return {
    firstCall: async (ask) => await elseModel(begun(ask)),
    atBoard,
    atScreen,
  };
}
