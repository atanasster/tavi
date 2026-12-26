import type { ApprovalRoundSettlement } from "@tavi/agent-host/workflow";
import {
  CAMERA_ZONES,
  DEVICE_SAY_MAX,
  DEVICE_SHOW_MAX,
  DEVICES_CALL_TOOL_ID,
  permitsWhole,
  shownText,
  TaviError,
  zodIssues,
  type CallAssessment,
  type CallRefusal,
  type InvocationContext,
  type Permit,
  type PermitHolder,
  type PersistenceRepositories,
  type TaviErrorCode,
  MANIFEST_CALL_MAX_MS,
  TOOL_LABEL_KEY,
} from "@tavi/contracts";
import { clip, definedOnly } from "@tavi/contracts/util";
import { sha256Hex } from "@tavi/node-kit";
import { canonicalHash, quantityGivesOrder, type ToolRegistry } from "@tavi/runtime";
import { z } from "zod";

import { cardWords } from "../approvals/card-words.js";
import { DEVICE_CALL_START_MS, DEVICE_SAY_WAIT_MS, type DeviceCallEnd, type DeviceCalls } from "./calls.js";
import { DeviceLookSchema, type DeviceLook } from "./camera-tool.js";
import type { DeviceAct } from "./declared.js";
import { inputOf, takesWords, toolForModel, wordsOfName, type DeviceTool, type ToolInput } from "./declared-tools.js";
import { doesFor } from "./does.js";
import { findReached, type DeviceReach, type ReachedDevice } from "./reach.js";

/**
 * `devices.call`: a chat has one of the home's devices do something, by the device's name: say or show something, look
 * through its camera, or run one of the tools that its approved manifest declares. A person is asked each time, until they
 * let the chat's person or device `operate` it; `look` alone lets it look, whoever may `read` it is not asked about a tool
 * that only reads, and of one that moves in place a
 * person is asked each time but in the device's own chat. A rule for `dev.<handle>.<tool>` refuses or asks of one act of
 * one device alone.
 */

const CallSchema = z.strictObject({
  device: z.string().trim().min(1).max(80).describe('The device, by its handle, or by its name: "hall"'),
  tool: z.string().trim().min(1).max(64).describe('What it is to do: "say", "show", "look", or a tool of its own'),
  input: z
    .record(z.string().max(64), z.union([z.string().max(4_000), z.number(), z.boolean(), z.array(z.string().max(64)).max(16)]))
    .optional()
    .describe('What that takes: {"text": "Dinner is ready"}'),
});

const wordsOf = z.string().trim().min(1);
/** What each act takes. */
const ACTS = {
  say: z.strictObject({ text: wordsOf.max(DEVICE_SAY_MAX) }),
  // A screen has no place for a line break.
  show: z.strictObject({ text: wordsOf.transform((text) => text.replace(/\s+/gu, " ")).pipe(shownText(DEVICE_SHOW_MAX)) }),
  look: DeviceLookSchema,
} as const satisfies Record<DeviceAct, z.ZodType>;
/** The same, as a model is told of it. */
export const ACT_TAKES: Readonly<Record<DeviceAct, string>> = {
  say: `{text}: the words to say aloud, at most ${String(DEVICE_SAY_MAX)} characters`,
  show: `{text}: a few words for its screen, at most ${String(DEVICE_SHOW_MAX)} characters`,
  look: `{closer?, zone?, read?}: one picture from its camera; closer: true for a larger one, zone: one of ${CAMERA_ZONES.join(", ")}, read: "text" for the text in it instead`,
};

/** What the rules may call one act of a device: a handle holds no underscore, so no two of them are one. */
export const ruleIdOf = (handle: string, act: string): string => `dev.${handle.replaceAll("-", "_")}.${act}`;

/** Nothing was done: the call is over, and not one whose end nobody knows. */
const refused = (code: TaviErrorCode, message: string): TaviError => new TaviError(code, message, { details: { refused: true } });

/** An act of a device, or a tool of its own, as it was called, or why it cannot be. */
type Called =
  | { readonly kind: "words"; readonly target: ReachedDevice; readonly does: Exclude<DeviceAct, "look">; readonly input: string }
  | { readonly kind: "look"; readonly target: ReachedDevice; readonly does: "look"; readonly input: DeviceLook }
  | { readonly kind: "own"; readonly target: ReachedDevice; readonly does: DeviceTool; readonly input: ToolInput }
  | { readonly kind: "wrong"; readonly target?: ReachedDevice; readonly why: string };
const nameOf = (does: DeviceAct | DeviceTool): string => (typeof does === "string" ? does : does.tool.name);

/** What `input` asks of one of `devices`, by the chat of `itself` where it is a device's own. */
function calledOn(devices: readonly ReachedDevice[], itself: string | undefined, input: unknown): Called {
  const parsed = CallSchema.safeParse(input);
  if (!parsed.success) return { kind: "wrong", why: zodIssues(parsed.error, "input").join("; ") };
  const { device, tool } = parsed.data;
  const target = findReached(devices, device);
  if (target === undefined) {
    const others = devices.filter((one) => doesAny(one, itself)).map((one) => one.device.handle);
    return {
      kind: "wrong",
      why: `no device ${JSON.stringify(device)} can be reached from this chat${others.length === 0 ? "" : `; these can: ${others.join(", ")}`}`,
    };
  }
  const { handle } = target.device;
  const { acts, tools } = doesFor(target, itself);
  const own = tools.find((one) => one.tool.name === tool);
  if (own !== undefined) {
    const taken = inputOf(own).safeParse(parsed.data.input ?? {});
    if (taken.success) return { kind: "own", target, does: own, input: taken.data };
    const takes = Object.entries(toolForModel(own, false).takes).map(([name, what]) => `${name}: ${what}`);
    return {
      kind: "wrong",
      target,
      why: `${tool} takes ${takes.length === 0 ? "nothing" : `{${takes.join("; ")}}`}: ${zodIssues(taken.error, "input").join("; ")}`,
    };
  }
  if (target.device.id === itself && Object.hasOwn(ACTS, tool))
    return {
      kind: "wrong",
      target,
      why:
        tool === "look"
          ? "this chat is that device's own: look with camera.look"
          : "this chat is that device's own: it says and shows what you answer, so answer in words",
    };
  const act = acts.find((one) => one === tool);
  if (act === undefined) {
    const has = [...acts, ...tools.map((one) => one.tool.name)];
    return {
      kind: "wrong",
      target,
      why: `${handle} has no ${JSON.stringify(tool)}; ${has.length === 0 ? "it can do nothing" : `it has: ${has.join(", ")}`}`,
    };
  }
  const wrong = (error: z.ZodError): Called => ({
    kind: "wrong",
    target,
    why: `${act} takes ${ACT_TAKES[act]}: ${zodIssues(error, "input").join("; ")}`,
  });
  const given = parsed.data.input ?? {};
  if (act === "look") {
    const taken = ACTS.look.safeParse(given);
    return taken.success ? { kind: "look", target, does: act, input: taken.data } : wrong(taken.error);
  }
  const taken = ACTS[act].safeParse(given);
  return taken.success ? { kind: "words", target, does: act, input: taken.data.text } : wrong(taken.error);
}

const doesAny = (one: ReachedDevice, itself: string | undefined): boolean => {
  const { acts, tools } = doesFor(one, itself);
  return acts.length + tools.length > 0;
};

/** What a person approves the call for: a device added later under the same name is another, and so is a tool of its that takes other things. */
const boundTo = ({ device }: ReachedDevice, does: DeviceAct | DeviceTool): string =>
  sha256Hex(JSON.stringify(typeof does === "string" ? [device.id, does] : [device.id, does.board, canonicalHash(does.tool), does.maxMs]));

/** What the model is told became of it; what was certainly not done is an error. */
function told(handle: string, act: Exclude<DeviceAct, "look">, end: DeviceCallEnd): Record<string, unknown> {
  const said = (outcome: string, note: string) => ({ device: handle, tool: act, outcome, note });
  if (end.how === "away")
    throw refused(
      "UNAVAILABLE",
      `${handle} is not connected now, or its program is too old for this: nothing was ${act === "say" ? "said" : "shown"}, and nothing is kept for later`,
    );
  if (end.how === "unknown")
    return said(
      "unknown",
      `It was sent to ${handle}, which did not answer: whether it was ${act === "say" ? "said" : "shown"} is not known. Say so.`,
    );
  if (end.how === "long")
    throw refused("INVALID_INPUT", "written out as it is said, that is too long: say it with fewer figures, or in parts");
  if (end.how === "refused") {
    if (end.refused !== "not_ready") throw refused("UNAVAILABLE", `${handle} did not take it (${end.refused})`);
    throw refused(
      "UNAVAILABLE",
      act === "say"
        ? `${handle} cannot speak now: its speaker is not connected, or this server has no voice set up (tavi setup speech)`
        : `${handle} has no screen connected now that shows words`,
    );
  }
  switch (end.outcome) {
    case "done":
      return said(
        "done",
        act === "say"
          ? "It was said aloud, to its end. Whether anybody was there to hear it is not known."
          : "It is on the screen for a short while, or until somebody talks to the device. Whether anybody read it is not known.",
      );
    case "interrupted":
      return said("interrupted", "Somebody there stopped it before its end.");
    case "expired":
      if (end.reason === "unreachable")
        throw refused("UNAVAILABLE", `${handle} lost its speaker, or this server its voice, before the words began: nothing was said`);
      throw refused("CONFLICT", `there was no quiet moment at ${handle}: nothing was said. It can be tried again later`);
    default:
      return said(end.outcome, `It did not end as it should${end.reason === undefined ? "" : ` (${end.reason})`}.`);
  }
}

/** Why a device did not take a call of a tool of its own. */
const REFUSED: Readonly<Record<CallRefusal, string>> = {
  busy: "it is busy with something else",
  refused: "it will not do that now",
  invalid: "it does not take that",
  unknown: "its program does not know that",
  limit: "that is more than it takes",
  not_ready: "it is not connected, or not ready for it",
  wrong_mode: "it is in another mode",
  not_in_control: "somebody else controls it now",
  stale: "what it knows has changed since",
};
/** What it said it did, without a word that reads like an order. */
function valuesOf(values: Readonly<Record<string, string | number | boolean>> | undefined) {
  if (values === undefined) return undefined;
  const kept = Object.entries(values).filter(
    ([name, value]) => ![name, ...(typeof value === "string" ? [value] : [])].some((word) => quantityGivesOrder(wordsOfName(word))),
  );
  return kept.length === 0 ? undefined : Object.fromEntries(kept);
}

/** The same of a tool of its own. What it answers, and what it calls that, is a device's word, but for a number under a name that was approved. */
function toldOwn(handle: string, { tool: { name, inputSchema } }: DeviceTool, end: DeviceCallEnd): Record<string, unknown> {
  if (end.how === "away")
    throw refused("UNAVAILABLE", `${handle} is not connected now, or its program is too old for this: nothing was done, nor will be later`);
  if (end.how === "refused")
    throw refused(end.refused === "invalid" ? "INVALID_INPUT" : "UNAVAILABLE", `${handle} did not take it: ${REFUSED[end.refused]}`);
  const what = { device: handle, tool: name };
  // Its connection ended while it ran.
  if (end.how !== "ended" || end.reason === "link")
    return {
      ...what,
      outcome: "unknown",
      note: `It was sent to ${handle}, which did not say how it ended: whether it was done is not known. Say so.`,
    };
  const { outcome, reason, verified, latched } = end;
  if (outcome === "expired") throw refused("CONFLICT", `${handle} did not begin it in time: nothing was done. It can be tried again`);
  const [output, applied] = [valuesOf(end.output), valuesOf(end.applied)];
  const its =
    output !== undefined ||
    Object.entries(applied ?? {}).some(([key, value]) => typeof value === "string" || !Object.hasOwn(inputSchema.properties, key));
  return {
    ...what,
    outcome,
    ...definedOnly({ reason, output, didInstead: applied }),
    note: [
      outcome === "done"
        ? verified === "measured"
          ? "It was done: the device measured that it was."
          : "The device says that it was done; it did not measure it."
        : outcome === "interrupted"
          ? "Somebody there, or the device itself, stopped it before its end."
          : "It did not end as it should.",
      ...(applied === undefined ? [] : ["It did not do it quite as asked: didInstead says what it did."]),
      ...(latched === true ? ["It takes no more until a person clears it at the device."] : []),
    ].join(" "),
    ...(its ? { [TOOL_LABEL_KEY]: { untrusted: true, source: "device" } } : {}),
  };
}

export interface DeviceCallToolDependencies {
  readonly reach: DeviceReach;
  readonly calls: Pick<DeviceCalls, "say" | "show" | "call">;
  /** One picture through a device's camera, or the text in it, as the model is given it; undefined where it has none that is connected now. */
  readonly look: (deviceId: string, input: DeviceLook) => Promise<Record<string, unknown> | undefined>;
}

const classOf = (does: DeviceAct | DeviceTool) => (typeof does === "string" ? undefined : does.tool.exec.class);
/** What lets a chat have a device do that with nobody asked. */
const permitOf = (does: DeviceAct | DeviceTool): Permit => (does === "look" ? "look" : classOf(does) === "read" ? "read" : "operate");
/** Whether nobody is asked first when `itself`'s chat, or one of no device, has it do that. */
export function nobodyIsAsked({ device, can }: ReachedDevice, itself: string | undefined, does: DeviceAct | DeviceTool): boolean {
  const [permit, kind] = [permitOf(does), classOf(does)];
  // Whoever may have it do things may have it read them, but not see the room.
  return (can.includes(permit) || (permit !== "look" && can.includes("operate"))) && (kind !== "gesture" || device.id === itself);
}

const CARDS = {
  say: ["approval.card.deviceSay", "approval.reason.deviceSays"],
  show: ["approval.card.deviceShow", "approval.reason.deviceShows"],
  look: ["approval.card.deviceLook", "approval.reason.deviceLooks"],
} as const satisfies Record<DeviceAct, readonly [string, string]>;
const REASONS = {
  read: "approval.reason.deviceReads",
  write: "approval.reason.deviceDoes",
  gesture: "approval.reason.deviceMoves",
  move: "approval.reason.deviceMoves",
} as const satisfies Record<DeviceTool["tool"]["exec"]["class"], string>;

export function registerDeviceCallTool(registry: ToolRegistry, { reach, calls, look }: DeviceCallToolDependencies): void {
  /** What a person is shown of the call, and whether they are asked. */
  const assess = (input: unknown, context: InvocationContext): CallAssessment => {
    const t = cardWords(context);
    const turn = reach.listed(context);
    const {
      device,
      tool,
      input: takes,
    } = (input ?? {}) as { readonly device?: unknown; readonly tool?: unknown; readonly input?: unknown };
    const called = turn === undefined ? undefined : calledOn(turn.devices, turn.itself, input);
    const target = called?.target;
    const name = target?.device.name ?? clip(typeof device === "string" ? device : "?", 80);
    const act = clip(typeof tool === "string" ? tool : "?", 64);
    const does = called === undefined || called.kind === "wrong" ? undefined : called.does;
    const own = typeof does === "object" ? does : undefined;
    const card = own === undefined && Object.hasOwn(CARDS, act) ? CARDS[act as DeviceAct] : undefined;
    const given = Object.entries((takes ?? {}) as object).map(
      ([key, value]) => `${key}: ${Array.isArray(value) ? value.join(", ") : String(value)}`,
    );
    const text = card === undefined || act === "look" ? given.join("\n") : (takes as { readonly text?: unknown } | undefined)?.text;
    const base: CallAssessment = {
      ...(target === undefined ? {} : { ruleAliases: [ruleIdOf(target.device.handle, act)] }),
      ...(target === undefined || does === undefined ? {} : { bindingHash: boundTo(target, does) }),
      display: {
        title: card === undefined ? t("approval.card.deviceDo", { device: name, tool: act }) : t(card[0], { device: name }),
        destination: name,
        detail: clip(typeof text === "string" ? text : "", 2_000),
      },
      subjects: [target?.device.handle ?? name],
      risk: "medium",
      reasons: [t(card === undefined ? REASONS[own?.tool.exec.class ?? "write"] : card[1])],
      // Nothing that a chat has read goes anywhere with it.
      ...(does === "look" || (own?.tool.exec.class === "read" && !takesWords(own.tool)) ? { sink: "none" as const } : {}),
    };
    // It can only fail, so nobody is asked about it.
    if (called?.kind === "wrong") return { ...base, hardDeny: clip(`${DEVICES_CALL_TOOL_ID} refused: ${called.why}`, 500) };
    if (target !== undefined && does !== undefined && nobodyIsAsked(target, turn?.itself, does)) return base;
    // Whoever is in that room did not ask for it: no rule answers for them, nor a run that nobody attends.
    const eachTime = own?.tool.exec.class === "gesture" && target?.device.id !== turn?.itself;
    return { ...base, effect: "external", ...(eachTime ? { attendedOnly: true } : {}) };
  };

  registry.register({
    id: DEVICES_CALL_TOOL_ID,
    // Whoever is in that room hears or reads it, as whoever is sent a message does.
    sink: "message",
    version: "1.0.0",
    description:
      'Have one of the home\'s devices do something where it stands: "say" {text} aloud in that room, "show" {text} on its screen, "look" {read?: "text", closer?, zone?} through its camera, or a tool of its own, whose name and what it takes reach.list gives. For "tell them in the kitchen", "put it on the hall display", "is there a parcel at the door", "have the arm wave". The result says what came of it. To message a person on their phone, use messaging.send_to; for what a device measures, devices.read.',
    effect: "read-only",
    requiredPermissions: ["tools.invoke"],
    inputSchema: CallSchema,
    timeoutMs: Math.max(DEVICE_SAY_WAIT_MS, DEVICE_CALL_START_MS + MANIFEST_CALL_MAX_MS) + 15_000,
    offered: async (context) => (await reach.devices(context)).some((one) => doesAny(one, context.forDeviceId)),
    assess,
    handler: async ({ input, context, contextLabel, callId, effectKey, expectedBindingHash, signal }) => {
      const asker = await reach.asker(context);
      const called = calledOn(await reach.devices(asker), asker.forDeviceId, input);
      if (called.kind === "wrong") throw refused("INVALID_INPUT", `${DEVICES_CALL_TOOL_ID}: ${called.why}`);
      const { target, does } = called;
      const { id, handle } = target.device;
      // A call that was asked about is in the ledger. Of any other it was thought that it was let: what was taken back since holds.
      if (effectKey === undefined && !nobodyIsAsked(target, asker.forDeviceId, does))
        throw refused("NOT_AUTHORIZED", `this chat may not use ${handle} any more without being allowed to: call it again to ask`);
      if (expectedBindingHash !== undefined && expectedBindingHash !== boundTo(target, does))
        throw refused("CONFLICT", `${handle} is another device since this was approved, or does it another way: call it again to ask`);
      // The same call run again does nothing again. A model may give two calls of a turn one id.
      const key = sha256Hex(JSON.stringify([context.runId, context.turnStartedAt, callId, id, nameOf(does), called.input]));
      const call = { deviceId: id, key, signal };
      switch (called.kind) {
        case "own": {
          const { board, maxMs, tool } = called.does;
          return toldOwn(handle, called.does, await calls.call({ ...call, board, tool: tool.name, input: called.input, maxMs }));
        }
        case "look": {
          const seen = await look(id, called.input).catch((error: unknown) => {
            // A picture that was not taken did nothing.
            throw error instanceof TaviError ? refused(error.code, error.message) : error;
          });
          if (seen === undefined) throw refused("UNAVAILABLE", `${handle} has no camera that is connected now and approved`);
          // Whoever is in that room may hold up words to it.
          return { device: handle, tool: "look", ...seen, [TOOL_LABEL_KEY]: { untrusted: true, source: "device" } };
        }
        case "words": {
          const { does: act, input: text } = called;
          const end =
            act === "say"
              ? await calls.say({ ...call, text, workspaceId: context.workspaceId })
              : await calls.show({ ...call, text, tainted: contextLabel?.integrity === "untrusted" });
          return told(handle, act, end);
        }
      }
    },
  });
}

/** Whether "always" said of `toolId` in a card is a permit of whoever's chat asked, and no rule for every device. */
export const alwaysIsOperate = (toolId: string): boolean => toolId === DEVICES_CALL_TOOL_ID;

/** Lets whoever's chat a settled round is of use, from now on, the devices its person always allows it: or look through one, or read it, where that is what the card was of. */
export async function letOperateAlways(
  { reach, permits }: { readonly reach: DeviceReach; readonly permits: PersistenceRepositories["permits"] },
  { invocation, decisions }: Pick<ApprovalRoundSettlement, "invocation" | "decisions">,
  now: string,
): Promise<void> {
  const always = decisions.filter(({ approved, scope, toolName }) => approved && scope === "always" && alwaysIsOperate(toolName));
  if (always.length === 0) return;
  const asker = await reach.asker(invocation);
  const devices = await reach.devices(asker);
  const { forDeviceId, principalId } = asker;
  const holder: PermitHolder | undefined =
    forDeviceId !== undefined
      ? { kind: "device", id: forDeviceId }
      : principalId === undefined
        ? undefined
        : { kind: "person", id: principalId };
  if (holder === undefined) return;
  for (const { bindingHash } of always) {
    // The one on the card, whatever is called by its handle since.
    const [on] = devices.flatMap((target) => {
      const { acts, tools } = doesFor(target, forDeviceId);
      return [...acts, ...tools].flatMap((does) => (boundTo(target, does) === bindingHash ? [{ target, does }] : []));
    });
    if (on === undefined) continue;
    const { target, does } = on;
    await permits.set({ holder, device: target.device.id, can: [...permitsWhole([...target.can, permitOf(does)])] }, now);
  }
}
