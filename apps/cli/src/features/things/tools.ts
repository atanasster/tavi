import {
  isMeter,
  TaviError,
  zodIssues,
  type CallAssessment,
  type CatalogueEntry,
  type Home,
  type InvocationContext,
  type TaviErrorCode,
  type ThingsPower,
  type ToolOfferContext,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import type { ToolRegistry } from "@tavi/runtime";

import { cardWords } from "../approvals/card-words.js";
import { drawsDayUnderAnswer, readsUnderAnswer, toldUnderAnswer } from "../catalogue/under-answer.js";
import { namesAsked } from "../device/home-ask.js";
import {
  askedOf,
  assessChange,
  careOfAll,
  changedBy,
  meantBy,
  PowerSchema,
  refusal,
  SetSchema,
  shownAs,
  ThingsSchema,
  namedThings,
  toldEnds,
  toldPower,
  toldThings,
  type ThingsAsker,
  type ThingsAsking,
} from "./asking.js";
import { FIRST_CALL_ID, THINGS_POWER_TOOL_ID, THINGS_SET_TOOL_ID, THINGS_TOOL_ID } from "./ids.js";
import { roomCalled, thingsOf } from "./meant.js";
import type { HomeThings } from "./owner.js";
import { askedOfChange, shownThings } from "./shown.js";

/**
 * `home.things`, `home.set` and `home.power`: a chat reads and changes the lights, plugs and switches of a home, whoever made
 * them, and says what they draw. How careful each change is is decided here for every call, and not by what a prompt says.
 */

export interface ThingsToolDependencies {
  readonly things: HomeThings;
  /** Who asks; undefined for one that is told nothing of the home's things. */
  readonly asker: (of: ThingsAsking) => Promise<ThingsAsker | undefined>;
  /** Hears of each change that is told: by the model's call, or by one that a plain sentence made (`quick.ts`). */
  readonly onSet?: (by: "model" | "sentence") => void;
  readonly deviceOf: (context: InvocationContext) => Promise<string | undefined>;
  /** The catalogue as whoever's turn it is has it: what a result may show of the home beside the answer. */
  readonly entries: (context: InvocationContext) => Promise<readonly CatalogueEntry[]>;
  /** What the home draws and drew. */
  readonly power: (home: Home) => Promise<ThingsPower>;
  /** Opens the page of what the home draws, or a room of it, on the screen of the device whose own chat asks, and says which it opened. */
  readonly opensPower?: (context: InvocationContext, room: string | undefined) => Promise<string | undefined>;
  /** And that of the lights of the room that the device stands in. */
  readonly opensLights?: (context: InvocationContext) => Promise<string | undefined>;
}

/** So many chats are remembered between the step they are offered the tools in and its calls. */
const ASKERS_MAX = 256;
const refused = (code: TaviErrorCode, message: string): TaviError => new TaviError(code, message, { details: { refused: true } });

/** Whose change it is: another person's, or another chat's, is not theirs to undo. */
const byOf = ({ chatTaskId, runId, principalId }: InvocationContext): string => changedBy(principalId, chatTaskId ?? runId);

export function registerThingsTools(
  registry: ToolRegistry,
  { things, asker, onSet, deviceOf, entries, power, opensPower, opensLights }: ThingsToolDependencies,
): void {
  /** Who asked last in each chat, for the calls of that step to be judged by. */
  const askers = new Map<string, ThingsAsker>();
  // Never in a group: what is on says who is in.
  const askerIn = async ({
    workspaceId,
    principalId,
    taskId: chat,
    deviceId,
    forDeviceId,
    memoryReach,
  }: ToolOfferContext): Promise<ThingsAsker | undefined> => {
    if (memoryReach === "chat-only" || principalId === undefined || chat === undefined) return undefined;
    const one = await asker({ workspaceId, principalId, deviceId: forDeviceId ?? deviceId });
    askers.delete(chat);
    if (one === undefined || thingsOf(one.home).length === 0) return undefined;
    askers.set(chat, one);
    for (const oldest of askers.keys()) {
      if (askers.size <= ASKERS_MAX) break;
      askers.delete(oldest);
    }
    return one;
  };
  const offered = async (context: ToolOfferContext): Promise<boolean> => (await askerIn(context)) !== undefined;

  const assess = (input: unknown, context: InvocationContext): CallAssessment => {
    const one = askers.get(context.runId);
    return assessChange(cardWords(context), one, one === undefined ? undefined : meantBy(things, one, byOf(context), input));
  };
  const askerNow = async (context: InvocationContext): Promise<ThingsAsker> => {
    const { workspaceId, principalId } = context;
    const one = await asker({ workspaceId, principalId, deviceId: await deviceOf(context) });
    if (one === undefined) throw refused("UNAVAILABLE", "the home's things cannot be read now");
    return one;
  };

  registry.register({
    id: THINGS_TOOL_ID,
    sink: "none",
    version: "1.0.0",
    description:
      'The lights, plugs, switches and meters of the person\'s home, by room: which are on, how bright, and what each draws now. With kind light and no room, or for this device\'s own room, it also opens the page of that room\'s lights on its screen. Use it for "what is on?", "show me the lights", "is the heater on?", and for the names home.set takes. How the home is changes between two questions: things are switched, renamed, added and taken out. So call it anew for every question about how the home is now, also when this chat has answered one like it before, and never answer that from earlier in the chat. One call tells of all that it is asked of: with nothing named, every light, plug, switch and meter of the home, unless its result says that there are more. Call it once for a question about several things, and not once for each: name them all in things, or the room or the kind that they share.',
    effect: "read-only",
    live: true,
    requiredPermissions: ["tools.invoke"],
    inputSchema: ThingsSchema,
    offered,
    handler: async ({ input, context }) => {
      const parsed = ThingsSchema.safeParse(input);
      if (!parsed.success) throw refused("INVALID_INPUT", `${THINGS_TOOL_ID}: ${zodIssues(parsed.error, "input").join("; ")}`);
      const asking = namesAsked(parsed.data);
      const one = await askerNow(context);
      const said = toldThings(things, one, asking);
      if ("wrong" in said) throw refused("NOT_FOUND", said.wrong);
      const { told, of } = said;
      const { room, kind = "light" } = asking;
      const isNamed = namedThings(asking).length > 0;
      const place = room === undefined ? undefined : roomCalled(one.home, room);
      // Whoever says no room is shown the lights beside them, though they are told of all.
      const isHere =
        room === undefined
          ? asking.kind === "light" && one.here !== undefined
          : place !== undefined && !("wrong" in place) && place.name === one.here;
      const onScreenNow = isHere && kind === "light" && !isNamed ? await opensLights?.(context) : undefined;
      const asked = of.map(({ id }) => ({ id }));
      const shown = shownThings(await entries(context), asked, one);
      return {
        ...told,
        ...definedOnly({ onScreenNow }),
        ...toldUnderAnswer(shown, readsUnderAnswer(context, await deviceOf(context)), drawsDayUnderAnswer(context)),
      };
    },
  });

  registry.register({
    id: THINGS_POWER_TOOL_ID,
    sink: "none",
    version: "1.0.0",
    description:
      'What the person\'s home draws, by its meters: watts now, and the kWh of today and of each of the last seven days, for the whole home, a room or one thing, and what is usual by this time of day. Of the home or a room it also opens the page or the chart on this device\'s screen. Use it for "how much power do we use?", "what did the washing machine use this week?", "what draws the most?", "show me the living room\'s power". What it draws now is read at each call: call it anew for a question about now, and never answer that from earlier in the chat.',
    effect: "read-only",
    live: true,
    requiredPermissions: ["tools.invoke"],
    inputSchema: PowerSchema,
    offered: async (context) => {
      const one = await askerIn(context);
      return one !== undefined && one.tellsPower && one.home.things.some(isMeter);
    },
    handler: async ({ input, context, signal }) => {
      const parsed = PowerSchema.safeParse(input);
      if (!parsed.success) throw refused("INVALID_INPUT", `${THINGS_POWER_TOOL_ID}: ${zodIssues(parsed.error, "input").join("; ")}`);
      const { home, tellsPower } = await askerNow(context);
      if (!tellsPower) throw refused("NOT_AUTHORIZED", "what the home draws says when somebody is in, and is not told here");
      const asking = namesAsked(parsed.data);
      const said = toldPower(home, await power(home), asking, cardWords(context)("things.power.rest"));
      if ("wrong" in said) throw refused("NOT_FOUND", said.wrong);
      const { told, of } = said;
      const { room } = told;
      const isPage = asking.thing === undefined;
      // It was read for a while: its page is not opened for somebody who did not wait.
      if (signal.aborted) throw refused("CANCELLED", `${THINGS_POWER_TOOL_ID} was cancelled`);
      const onScreenNow = isPage ? await opensPower?.(context, typeof room === "string" ? room : undefined) : undefined;
      // What each draws, and no switch of it, also for whoever is not shown what it draws: the answer told of the day and
      // the week, so its day is drawn where that is kept.
      const drawn = of.map(({ id }) => ({ id, capability: "power" }));
      const shown = shownThings(await entries(context), drawn, { tellsPower, isDay: true, onlyNamed: true });
      return {
        ...told,
        ...definedOnly({ onScreenNow }),
        ...toldUnderAnswer(shown, readsUnderAnswer(context, await deviceOf(context)), drawsDayUnderAnswer(context)),
      };
    },
  });

  registry.register({
    id: THINGS_SET_TOOL_ID,
    sink: "none",
    version: "1.0.0",
    description:
      'Switch the lights, plugs and switches of the person\'s home, dim them, or change their colour, and undo that. For "turn the living room lights off", "a bit brighter", "make the lamp red". A room alone means all its lights, told together. The result says which did it and which did not answer: say so in a word, and do not call again for one that did not answer, nor read the home again to check what it says was done. Where one of several things that were asked for is refused or is not in the home, do the rest and tell the person which was not done. Tell them what was done to what, in their words, and name no tool: that says nothing to them. A device of Tavi\'s own is changed with devices.set.',
    effect: "read-only",
    // Asked twice, "brighter" is brighter twice, and of two calls the later is to win.
    annotations: { readOnly: false, idempotent: false },
    requiredPermissions: ["tools.invoke"],
    inputSchema: SetSchema,
    timeoutMs: 15_000,
    offered,
    assess,
    handler: async ({ input, context, approvedBy, approvedContentHash, operatorApproved, assessedSubjects = [], callId }) => {
      const one = await askerNow(context);
      const meant = meantBy(things, one, byOf(context), input, approvedBy !== undefined);
      if ("wrong" in meant) throw refused("INVALID_INPUT", `${THINGS_SET_TOOL_ID}: ${meant.wrong}`);
      const care = careOfAll(meant);
      const no = refusal(one, meant);
      if (no !== undefined) throw refused("NOT_AUTHORIZED", `${THINGS_SET_TOOL_ID}: ${no}`);
      // What is plugged in, or what is there, may be another thing since the gate judged the call.
      const isLet =
        care === "free" ||
        approvedBy !== undefined ||
        (care === "once" && operatorApproved === true && askedOf(meant).every(({ id }) => assessedSubjects.includes(id)));
      if (!isLet)
        throw refused(
          "NOT_AUTHORIZED",
          `${THINGS_SET_TOOL_ID}: only a person decides that, and nobody was asked: call it once more to ask, and if it is refused again, say that it is theirs to switch`,
        );
      if (approvedBy !== undefined && approvedContentHash !== shownAs(meant))
        throw refused("CONFLICT", `${THINGS_SET_TOOL_ID}: that is other things since this was approved: call it again to ask`);
      // Read before anything is changed: a change that was made is not to end as unknown because this could not be read.
      const theirs = await entries(context);
      const isUndo = (input as { readonly undo?: unknown }).undo === true;
      if (isUndo) things.undone(byOf(context));
      onSet?.(callId?.startsWith(FIRST_CALL_ID) === true ? "sentence" : "model");
      const ends = await things.set(meant.changes, isUndo ? undefined : byOf(context));
      return { ...toldEnds(one.home, meant, ends), ...shownThings(theirs, askedOfChange(meant), one) };
    },
  });
}
