import {
  DEVICE_RULE_EVENTS,
  DeviceRuleAskedSchema,
  DeviceRuleSchema,
  type MANIFEST_SUGGESTED_ACTS,
  devicesOfRule,
  isHousehold,
  keyedError,
  manifestBodies,
  type DeviceManifest,
  type DeviceRecord,
  type DeviceRule,
  type DeviceRuleAction,
  type DeviceRuleAsked,
  type DeviceRuleEnd,
  type DeviceRuleOffers,
  type DeviceRuleRepositoryPort,
  type DeviceRuleTest,
  type ShownDeviceRule,
} from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";

import type { NamedChat } from "../chats/names.js";
import { ACTS } from "./call-tool.js";
import type { DeviceCallEnd, DeviceCalls } from "./calls.js";
import { answersThere, reportedBy, turnDeviceOf } from "./declared.js";
import { inputOf } from "./declared-tools.js";
import { doesFor, stopsOf } from "./does.js";
import type { WatchedDevice } from "./last-heard.js";
import { movesAtAll, type Movement, type Movers } from "./movers.js";
import { confirmButtons } from "./manifest-text.js";
import { isOfKind } from "./peers.js";
import { readable, readDevice, somebodyIsAt, STATES_READ } from "./reach.js";
import { RULE_KEY } from "./device-chats.js";
import type { DeviceRegistry } from "./registry.js";

/**
 * What the devices served by name set off by themselves (`DeviceRule`). It is done here, on the server, so that one
 * device acts on another through nothing but what a person said of both; nobody is asked again, and nobody waits for it.
 */

/** What is older than this when it comes is over: only a stop is still sent. */
const STALE_MS = 10_000;
/** How often one rule runs: two devices whose rules set each other off come to rest. */
const RUNS_MAX = 30;
const RUNS_WINDOW_MS = 10 * 60_000;
/** How many events of a device are known again when they are sent twice. */
const EVENTS_KEPT = 64;

/** Something that happened at a device, once it was let in: declared, and within its rate. */
export interface HappenedThere {
  readonly eventId: string;
  readonly kind: string;
  readonly data?: Readonly<Record<string, unknown>> | undefined;
  readonly ageMs?: number | undefined;
  /** Only a stop is sent: the device is muted, or its sensors are paused, or it says more than is listened to. */
  readonly stopsOnly?: boolean;
}

export interface DeviceRulesDependencies {
  readonly registry: Pick<DeviceRegistry, "list" | "get" | "manifests">;
  readonly rules: Pick<DeviceRuleRepositoryPort, "list" | "add" | "remove">;
  /** A device as it is known now. */
  readonly look: (deviceId: string) => Promise<WatchedDevice | undefined>;
  readonly workspaceId: () => string;
  /** Whose chats a rule may name: whoever set Tavi up. */
  readonly mainPerson: () => string;
  /** Whom a device answers as (`holder.ts`): what a rule tells one begins a turn as them. */
  readonly holderOf: (deviceId: string) => string | undefined;
  readonly calls: Pick<DeviceCalls, "say" | "show" | "call" | "stop">;
  /** Moves something in place, once somebody is known to be there or it was said there. */
  readonly move: Movers["move"];
  /** Ends what the device says, and the turn of its own chat. */
  readonly hush: (deviceId: string) => Promise<void>;
  /** Says it to the device's own chat, whose answer is said there. `key` names the one time it is for. */
  readonly ask: (deviceId: string, words: string, key: string) => Promise<void>;
  /** Leaves it, from the device's own chat, in a chat, or in the chat of another device. */
  readonly tell: (
    deviceId: string,
    to: Extract<DeviceRuleAction, { readonly do: "tell" }>["to"],
    words: string,
    key: string,
  ) => Promise<void>;
  /** The chats that the home's main person can name. */
  readonly chats: () => Promise<readonly NamedChat[]>;
  readonly newId: () => string;
  readonly now: () => string;
  readonly monotonicMs: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly log: (message: string, fields: Record<string, unknown>) => void;
}

export interface DeviceRules {
  /** Sets off what waits for it. It answers at once, and nothing it does fails for whoever told of it. */
  readonly happened: (deviceId: string, event: HappenedThere) => void;
  /** The rules of a device, as the person `by` is shown them. */
  readonly shown: (deviceId: string, by: string | undefined) => Promise<readonly ShownDeviceRule[]>;
  /** What a rule of a device can be made of, by the person `by`. */
  readonly offers: (device: DeviceRecord, by: string | undefined) => Promise<DeviceRuleOffers>;
  /** Makes a rule for the person `by`, or says why it could never act. */
  readonly add: (device: DeviceRecord, asked: DeviceRuleAsked, by: string | undefined) => Promise<void>;
  readonly remove: (deviceId: string, id: string) => Promise<boolean>;
  /**
   * Stops a device, whoever asks: what it was asked to do is taken back, what it says is ended but for `hush: false`, and
   * each board that declares a `stop` is told to.
   */
  readonly stop: (deviceId: string, key: string, options?: { readonly hush?: boolean }) => Promise<DeviceStopped>;
  /** Only what moves of it: somebody lifted it, or talked over it. One that moves nothing goes on. */
  readonly stopMoving: (deviceId: string, key: string) => Promise<void>;
}

/** What came of a stop: whatever can say that it stopped did, it was told to and did not say that it did, or nothing of it was there to be told. */
export type DeviceStopped = "confirmed" | "told" | "nothing";

/** What `input` a call of a rule is given, or why it cannot be made. */
type Callable =
  | { readonly how: "words"; readonly act: "say" | "show"; readonly text: string }
  | {
      readonly how: "own";
      readonly call: Pick<Parameters<DeviceCalls["call"]>[0], "board" | "tool" | "input" | "maxMs" | "moves">;
      readonly movement?: Movement | undefined;
    }
  | { readonly how: "not"; readonly why: "noTool" | "badInput" };

function callable(target: WatchedDevice, { tool, input = {} }: Extract<DeviceRuleAction, { readonly do: "call" }>): Callable {
  const { acts, tools } = doesFor(target, undefined);
  const own = tools.find((one) => one.tool.name === tool);
  if (own !== undefined) {
    // One that only answers does nothing here: nobody would have the answer.
    if (own.tool.exec.class === "read") return { how: "not", why: "noTool" };
    const taken = inputOf(own).safeParse(input);
    return taken.success
      ? {
          how: "own",
          call: { board: own.board, tool, input: taken.data, maxMs: own.maxMs, moves: own.movement && { stopMs: own.stopMs } },
          movement: own.movement,
        }
      : { how: "not", why: "badInput" };
  }
  if ((tool !== "say" && tool !== "show") || !acts.includes(tool)) return { how: "not", why: "noTool" };
  const taken = ACTS[tool].safeParse(input);
  return taken.success ? { how: "words", act: tool, text: taken.data.text } : { how: "not", why: "badInput" };
}

/** How long a device has to say that it stopped. */
const STOP_MS = 5_000;
/** How often, and how long after, a board that is busy is told to stop again: what it does was only just taken back. */
const STOP_TRIES = 5;
const STOP_AGAIN_MS = 200;

/** Whether what is remembered of a device says yes. What is not known now says no, whichever way it is asked. */
export function testHolds(watched: WatchedDevice, test: DeviceRuleTest): boolean {
  if ("somebody" in test) return somebodyIsAt(watched) === test.somebody;
  const read = readDevice({ ...watched, can: ["read"] }, test.reading) as
    | { readonly readings: readonly Record<string, unknown>[]; readonly battery?: readonly Record<string, unknown>[] }
    | undefined;
  const figures = [...(read?.readings ?? []), ...(read?.battery ?? []).map((one) => ({ ...one, value: one["pct"] }))].flatMap(
    ({ status, value }: Record<string, unknown>) => (status === "ok" && typeof value === "number" ? [value] : []),
  );
  return figures.some((figure) => ("above" in test ? figure > test.above : figure < test.below));
}

/** Whether a device measures `reading` at all, by its id or its quantity, whatever it last said. */
function measures(watched: WatchedDevice, reading: string): boolean {
  const read = readDevice({ ...watched, can: ["read"] }, reading) as
    | { readonly readings?: readonly unknown[]; readonly battery?: readonly unknown[] }
    | undefined;
  return (read?.readings ?? []).length + (read?.battery ?? []).length > 0;
}

/** Whether what happened is what the rule waits for. */
function isWhen(when: DeviceRule["when"], { kind, data }: HappenedThere): boolean {
  if (kind !== when.kind) return false;
  if (when.kind === "button.pressed") return data?.["button"] === when.button;
  if (when.kind === "motion.tilt") return data?.["upright"] === false;
  return when.kind !== "range.cliff" || data?.["edge"] === true;
}

const EVENT_KINDS = DEVICE_RULE_EVENTS.filter((kind) => kind !== "button.pressed");
const isKind = (kind: string): boolean => (DEVICE_RULE_EVENTS as readonly string[]).includes(kind);

const wasDone = (end: DeviceCallEnd): boolean => end.how === "ended" && end.outcome === "done";

export function deviceRules(deps: DeviceRulesDependencies): DeviceRules {
  const { registry, rules, calls } = deps;
  const states = new Map<string, { running: boolean; readonly runs: number[]; last?: ShownDeviceRule["last"] }>();
  const events = new Map<string, Set<string>>();

  /** How often each device was stopped by a rule. */
  const stops = new Map<string, number>();
  const stopsOfDevice = (deviceId: string): number => stops.get(deviceId) ?? 0;

  const isAgain = (deviceId: string, eventId: string): boolean => {
    const seen = events.get(deviceId) ?? new Set();
    events.set(deviceId, seen);
    if (seen.has(eventId)) return true;
    seen.add(eventId);
    if (seen.size > EVENTS_KEPT) seen.delete(seen.values().next().value ?? "");
    return false;
  };

  /** Calls the `stop` of each board that declares one. */
  const stopBoards = async (deviceId: string, key: string): Promise<DeviceStopped> => {
    const device = registry.get(deviceId);
    if (device === undefined) return "nothing";
    const stopBoard = async (board: string | null): Promise<DeviceCallEnd> => {
      const again = { deviceId, board, tool: "stop", input: {}, maxMs: STOP_MS, key: `${key}:${board ?? ""}` };
      let end = await calls.call(again);
      for (let tried = 1; tried < STOP_TRIES && end.how === "refused" && end.refused === "busy"; tried += 1) {
        await deps.sleep(STOP_AGAIN_MS);
        end = await calls.call(again);
      }
      return end;
    };
    const target = await deps.look(deviceId);
    const ends = await Promise.all(stopsOf(target?.approved ?? new Map(), device).map(stopBoard));
    if (ends.length > 0) return ends.every(wasDone) ? "confirmed" : ends.every(({ how }) => how === "away") ? "nothing" : "told";
    if (target?.connected !== true) return "nothing";
    // What says or shows something has ended that. What moves, and declares no stop, says nothing of having stopped.
    return [...target.approved.values()].some(movesAtAll) ? "told" : "confirmed";
  };
  /** Everything at once, and nothing waits for another: a voice that will not end must not keep a wheel turning. */
  const stop: DeviceRules["stop"] = async (deviceId, key, { hush = true } = {}) => {
    if (registry.get(deviceId) === undefined) return "nothing";
    stops.set(deviceId, stopsOfDevice(deviceId) + 1);
    calls.stop(deviceId);
    const [stopped] = await Promise.all([stopBoards(deviceId, key), hush ? deps.hush(deviceId) : undefined]);
    return stopped;
  };

  /** `stopped`: how often what it acts on had been stopped as it was set off; what was stopped since does nothing more. */
  const act = async (
    rule: DeviceRule & { readonly does: Exclude<DeviceRuleAction, { readonly do: "stop" }> },
    key: string,
    stopped: number,
  ): Promise<DeviceRuleEnd> => {
    const { does } = rule;
    switch (does.do) {
      case "ask":
        await deps.ask(rule.device, does.words, key);
        return "done";
      case "tell":
        await deps.tell(rule.device, does.to, does.words, key);
        return "done";
      case "call": {
        const target = await deps.look(does.device);
        const what = target === undefined ? undefined : callable(target, does);
        if (what === undefined || what.how === "not" || stopsOfDevice(does.device) !== stopped) return "could-not";
        const to = { deviceId: does.device, key };
        if (what.how === "own") {
          const { movement } = what;
          const calling = async (signal?: AbortSignal) => await calls.call({ ...to, ...what.call, ...definedOnly({ signal }) });
          if (movement === undefined || target === undefined) return wasDone(await calling()) ? "done" : "could-not";
          // It may well be in another room than what set it off.
          const turn = { id: key, startedMs: Date.parse(deps.now()) };
          const end = await deps.move({ target, movement, knows: true, turn, key }, calling);
          return end.how !== "held" && wasDone(end) ? "done" : "could-not";
        }
        const { act: saysOrShows, text } = what;
        const end =
          saysOrShows === "say" ? await calls.say({ ...to, workspaceId: deps.workspaceId(), text }) : await calls.show({ ...to, text });
        return wasDone(end) ? "done" : "could-not";
      }
    }
  };

  const run = async (rule: DeviceRule, event: HappenedThere): Promise<DeviceRuleEnd | undefined> => {
    const state = states.get(rule.id) ?? { running: false, runs: [] };
    states.set(rule.id, state);
    const key = `${RULE_KEY}${rule.id}:${event.eventId}`;
    const { does } = rule;
    // Whatever else was going on, and however late it came.
    if (does.do === "stop") return (await stop(does.device, key)) === "confirmed" ? "done" : "could-not";
    if (event.stopsOnly === true || (event.ageMs ?? 0) > STALE_MS) return undefined;
    const nowMs = deps.monotonicMs();
    while (state.runs[0] !== undefined && nowMs - state.runs[0] >= RUNS_WINDOW_MS) state.runs.shift();
    if (state.running || state.runs.length >= RUNS_MAX) return "too-often";
    state.running = true;
    const stopped = does.do === "call" ? stopsOfDevice(does.device) : 0;
    try {
      // Another manifest may have come into force since it was made.
      if ((await whyNot(rule)) !== undefined) return "could-not";
      if (rule.while !== undefined) {
        const watched = await deps.look(rule.while.device);
        if (watched === undefined || !testHolds(watched, rule.while)) return "not-now";
      }
      state.runs.push(nowMs);
      return await act({ ...rule, does }, key, stopped);
    } finally {
      state.running = false;
    }
  };

  const setOff = async (rule: DeviceRule, event: HappenedThere): Promise<void> => {
    let end: DeviceRuleEnd | undefined;
    try {
      end = await run(rule, event);
    } catch (error) {
      end = "could-not";
      deps.log("what a device's rule does could not be done", { device: rule.device, rule: rule.id, reason: errorMessage(error) });
    }
    const state = states.get(rule.id);
    if (end !== undefined && state !== undefined) state.last = { at: deps.now(), end };
  };

  /** Nobody attends what a rule asks: it is asked only of a device that says or shows its answer to whoever is there. */
  const converses = async (deviceId: string): Promise<boolean> => answersThere(await turnDeviceOf(registry, deviceId));

  /** Whether a rule may tell a device something: the household's, or the main admin's own. */
  const mayBeTold = (deviceId: string): boolean => {
    const theirs = deps.holderOf(deviceId);
    return isHousehold(theirs) || theirs === deps.mainPerson();
  };

  /** Why the rule could not act as things are approved now. */
  const whyNot = async (rule: DeviceRule): Promise<Parameters<typeof keyedError> | undefined> => {
    const own = await deps.look(rule.device);
    if (own === undefined) return ["NOT_FOUND", "error.hardware.unknown", { id: rule.device }];
    const { when, does } = rule;
    const { handle } = own.device;
    const manifests = [...own.approved.values()];
    const data = when.kind === "button.pressed" ? { button: when.button } : {};
    if (!manifests.some((manifest) => reportedBy(manifest, when.kind, data)))
      return when.kind === "button.pressed"
        ? ["CONFLICT", "error.rules.noButton", { id: handle, button: when.button }]
        : ["CONFLICT", "error.rules.noEvent", { id: handle, event: when.kind }];
    // Its press answers a question: it must not do something else beside.
    if (
      when.kind === "button.pressed" &&
      manifests.some((manifest) => manifestBodies(manifest).some(({ capabilities }) => confirmButtons(capabilities).includes(when.button)))
    )
      return ["CONFLICT", "error.rules.approves", { button: when.button }];
    if (does.do === "ask" && when.kind === "button.pressed")
      return ["CONFLICT", "error.rules.buttonAsks", { id: handle, button: when.button }];
    if (does.do === "stop" && rule.while !== undefined) return ["INVALID_INPUT", "error.rules.stopHasNoTest"];
    if (rule.while !== undefined) {
      const looked = await deps.look(rule.while.device);
      if (looked === undefined) return ["NOT_FOUND", "error.hardware.unknown", { id: rule.while.device }];
      const other = looked.device.handle;
      if ("somebody" in rule.while) {
        if (!readable({ ...looked, can: ["presence"] }).includes("presence")) return ["CONFLICT", "error.rules.noPresence", { id: other }];
      } else if (!measures(looked, rule.while.reading))
        return ["CONFLICT", "error.rules.noReading", { id: other, reading: rule.while.reading }];
    }
    if (does.do === "ask" && !(await converses(rule.device))) return ["CONFLICT", "error.rules.noChat", { id: handle }];
    if (does.do === "tell" && does.to.kind === "device") {
      const to = registry.get(does.to.id);
      if (to === undefined) return ["NOT_FOUND", "error.hardware.unknown", { id: does.to.id }];
      if (to.id === rule.device) return ["CONFLICT", "error.chats.itself"];
      if (!mayBeTold(to.id)) return ["CONFLICT", "error.chats.anothersDevice", { name: to.handle }];
      if (!(await converses(to.id))) return ["CONFLICT", "error.rules.noChat", { id: to.handle }];
    }
    if (does.do === "tell" && does.to.kind === "chat") {
      const { id } = does.to;
      if (!(await deps.chats()).some(({ task }) => task.taskId === id)) return ["NOT_FOUND", "error.chats.nobodyCalled", { name: id }];
    }
    if (does.do === "call") {
      const target = await deps.look(does.device);
      if (target === undefined) return ["NOT_FOUND", "error.hardware.unknown", { id: does.device }];
      const what = callable(target, does);
      if (what.how === "not") return ["CONFLICT", `error.rules.${what.why}`, { id: target.device.handle, tool: does.tool }];
    }
    return undefined;
  };

  /** The buttons of its boards whose press answers nothing. */
  const buttonsOf = (manifests: readonly DeviceManifest[]): readonly string[] => {
    const inputs = manifests.flatMap((manifest) => manifestBodies(manifest).flatMap(({ capabilities }) => capabilities?.inputs ?? []));
    const approving = new Set(inputs.flatMap(({ id, approves }) => (approves === true ? [id] : [])));
    return [...new Set(inputs.flatMap(({ id, kind }) => (kind === "switch" || approving.has(id) ? [] : [id])))];
  };

  /** What the makers of its boards suggest, of what it can set off: with the devices that would do. */
  const suggestedBy = async (
    device: DeviceRecord,
    manifests: readonly DeviceManifest[],
    others: readonly WatchedDevice[],
    by: string | undefined,
  ): Promise<DeviceRuleOffers["suggested"]> => {
    const buttons = buttonsOf(manifests);
    const canDo = async (watched: WatchedDevice, act: (typeof MANIFEST_SUGGESTED_ACTS)[number]): Promise<boolean> =>
      act === "stop" ||
      (act === "tell"
        ? by === deps.mainPerson() && mayBeTold(watched.device.id) && (await converses(watched.device.id))
        : act !== "ask" && doesFor(watched, undefined).acts.includes(act));
    const all = manifests.flatMap((manifest) =>
      (manifest.suggests ?? []).map(async ({ on, do: act, to }): Promise<DeviceRuleOffers["suggested"]> => {
        const kind = manifestBodies(manifest)
          .flatMap(({ events = [] }) => events)
          .find(({ id }) => id === on)?.kind;
        // Another board's button of that name is not the one it means.
        const when =
          buttons.includes(on) && buttonsOf([manifest]).includes(on)
            ? ({ kind: "button.pressed", button: on } as const)
            : EVENT_KINDS.flatMap((one) => (one === kind ? [{ kind: one }] : []))[0];
        // What a button asks is said beside it.
        if (when === undefined || (act === "ask" && (when.kind === "button.pressed" || !(await converses(device.id))))) return [];
        const fits = await Promise.all(others.map(async (one) => (to === undefined || isOfKind(one, to)) && (await canDo(one, act))));
        const devices = others.filter((_one, at) => fits[at]).map((one) => one.device.id);
        return [{ when, do: act, ...definedOnly({ to }), devices: act === "ask" ? [] : devices }];
      }),
    );
    // Two boards of one model suggest the same.
    return [...new Map((await Promise.all(all)).flat().map((one) => [JSON.stringify(one), one])).values()];
  };

  /** What a rule that was said is: whom each name in it means. */
  const resolved = async (device: DeviceRecord, { when, does, while: test }: DeviceRuleAsked): Promise<DeviceRule> => {
    const called = (name: string) => registry.list().find(({ id, handle }) => id === name || handle === name);
    const idOf = (name: string): string => {
      const found = called(name);
      if (found === undefined) throw keyedError("NOT_FOUND", "error.hardware.unknown", { id: name });
      return found.id;
    };
    // A chat may have a device's id for a name, and never a handle.
    const endOf = async (name: string) => {
      const chats = await deps.chats();
      const chat = chats.find(({ handle }) => handle === name) ?? chats.find(({ task }) => task.taskId === name);
      const other = registry.list().find(({ handle }) => handle === name) ?? (chat === undefined ? called(name) : undefined);
      if (other !== undefined) return { kind: "device", id: other.id } as const;
      if (chat === undefined) throw keyedError("NOT_FOUND", "error.chats.nobodyCalled", { name });
      return { kind: "chat", id: chat.task.taskId } as const;
    };
    return DeviceRuleSchema.parse({
      id: deps.newId(),
      device: device.id,
      when,
      does:
        does.do === "tell"
          ? { ...does, to: await endOf(does.to) }
          : does.do === "call" || does.do === "stop"
            ? { ...does, device: idOf(does.device) }
            : does,
      ...definedOnly({ while: test === undefined ? undefined : { ...test, device: idOf(test.device) } }),
    });
  };

  return {
    happened: (deviceId, event) => {
      if (!isKind(event.kind) || isAgain(deviceId, event.eventId)) return;
      void rules
        .list(deviceId)
        .then(
          async (all) => await Promise.all(all.filter(({ when }) => isWhen(when, event)).map(async (rule) => await setOff(rule, event))),
        )
        .catch((error: unknown) => deps.log("a device's rules could not be read", { device: deviceId, reason: errorMessage(error) }));
    },
    shown: async (deviceId, by) => {
      const all = await rules.list(deviceId);
      if (all.length === 0) return [];
      const chats = await deps.chats();
      return await Promise.all(
        all.map(async (rule): Promise<ShownDeviceRule> => {
          const { does } = rule;
          const names = devicesOfRule(rule).flatMap((id) => {
            const name = registry.get(id)?.name;
            return name === undefined ? [] : [[id, name] as const];
          });
          const chat = does.do === "tell" && does.to.kind === "chat" ? does.to.id : undefined;
          const called = chats.find(({ task }) => task.taskId === chat)?.handle;
          // Which chats the main person has, and what is left there, is nobody else's to know.
          const isPrivate = chat !== undefined && by !== deps.mainPerson();
          return {
            ...rule,
            ...(isPrivate ? { does: { do: "tell-private" } } : {}),
            names: Object.fromEntries([
              ...names,
              ...(chat === undefined || called === undefined || isPrivate ? [] : [[chat, called] as const]),
            ]),
            inForce: (await whyNot(rule)) === undefined,
            ...definedOnly({ last: states.get(rule.id)?.last }),
          };
        }),
      );
    },
    offers: async (device, by) => {
      const manifests = [...((await deps.look(device.id))?.approved.values() ?? [])];
      const all = (await Promise.all(registry.list().map(async ({ id }) => await deps.look(id)))).filter((one) => one !== undefined);
      const others = await Promise.all(
        all.map(async (watched): Promise<DeviceRuleOffers["devices"]> => {
          const { id, name } = watched.device;
          const { acts, tools } = doesFor(watched, undefined);
          const simple = tools.filter(
            ({ tool: { exec, inputSchema } }) => exec.class !== "read" && (inputSchema.required ?? []).length === 0,
          );
          const reads = readable({ ...watched, can: ["read", "presence"] });
          return [
            {
              id,
              name,
              does: [...acts.filter((one) => one !== "look"), ...simple.map(({ tool }) => tool.name)],
              readings: reads.filter((one) => !STATES_READ.includes(one)),
              senses: reads.includes("presence"),
              answers: by === deps.mainPerson() && id !== device.id && mayBeTold(id) && (await converses(id)),
            },
          ];
        }),
      );
      return {
        when: [
          ...buttonsOf(manifests).map((button) => ({ kind: "button.pressed" as const, button })),
          ...EVENT_KINDS.flatMap((kind) => (manifests.some((manifest) => reportedBy(manifest, kind, {})) ? [{ kind }] : [])),
        ],
        suggested: await suggestedBy(
          device,
          manifests,
          all.filter((one) => one.device.id !== device.id),
          by,
        ),
        asks: await converses(device.id),
        devices: others.flat(),
        chats: by === deps.mainPerson() ? (await deps.chats()).map(({ handle, task }) => ({ id: task.taskId, handle })) : [],
      };
    },
    add: async (device, asked, by) => {
      // What it tells may be a chat of the main admin's: nobody else has one written to.
      if (asked.does.do === "tell" && by !== deps.mainPerson()) throw keyedError("CONFLICT", "error.rules.notYoursToTell");
      const rule = await resolved(device, DeviceRuleAskedSchema.parse(asked));
      const why = await whyNot(rule);
      if (why !== undefined) throw keyedError(...why);
      await rules.add(rule, deps.now());
    },
    remove: async (deviceId, id) => {
      const gone = await rules.remove(deviceId, id);
      if (gone) states.delete(id);
      return gone;
    },
    stop,
    stopMoving: async (deviceId, key) => {
      // Counted at once: what the same event sets off is counted from here.
      stops.set(deviceId, stopsOfDevice(deviceId) + 1);
      const target = await deps.look(deviceId);
      if (target === undefined || ![...target.approved.values()].some(movesAtAll)) return;
      await stopBoards(deviceId, key);
    },
  };
}
