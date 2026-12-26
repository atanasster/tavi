import type { ApprovalRoundSettlement } from "@tavi/agent-host/workflow";
import {
  DEVICE_SAY_MAX,
  DEVICE_SHOW_MAX,
  DEVICES_CALL_TOOL_ID,
  permitsWhole,
  shownText,
  TaviError,
  zodIssues,
  type CallAssessment,
  type InvocationContext,
  type PermitHolder,
  type PersistenceRepositories,
  type TaviErrorCode,
} from "@tavi/contracts";
import { clip } from "@tavi/contracts/util";
import { sha256Hex } from "@tavi/node-kit";
import type { ToolRegistry } from "@tavi/runtime";
import { z } from "zod";

import { cardWords } from "../approvals/card-words.js";
import { DEVICE_SAY_WAIT_MS, type DeviceCallEnd, type DeviceCalls } from "./calls.js";
import { actsOf, type DeviceAct } from "./declared.js";
import { findReached, type DeviceReach, type ReachedDevice } from "./reach.js";

/**
 * `devices.call`: a chat has one of the home's devices do something, by the device's name. A person is asked each time,
 * until they let the chat's person or device `operate` it. A rule for `dev.<handle>.<tool>` refuses or asks of one act of
 * one device alone.
 */

const CallSchema = z.strictObject({
  device: z.string().trim().min(1).max(80).describe('The device, by its handle, or by its name: "hall"'),
  tool: z.string().trim().min(1).max(64).describe('What it is to do: "say" or "show"'),
  input: z
    .record(z.string().max(64), z.union([z.string().max(4_000), z.number(), z.boolean()]))
    .optional()
    .describe('What that takes: {"text": "Dinner is ready"}'),
});

const wordsOf = z.string().trim().min(1);
/** What each act takes. */
const ACTS = {
  say: z.strictObject({ text: wordsOf.max(DEVICE_SAY_MAX) }),
  // A screen has no place for a line break.
  show: z.strictObject({ text: wordsOf.transform((text) => text.replace(/\s+/gu, " ")).pipe(shownText(DEVICE_SHOW_MAX)) }),
} as const satisfies Record<DeviceAct, z.ZodType>;
/** The same, as a model is told of it. */
export const ACT_TAKES: Readonly<Record<DeviceAct, string>> = {
  say: `{text}: the words to say aloud, at most ${String(DEVICE_SAY_MAX)} characters`,
  show: `{text}: a few words for its screen, at most ${String(DEVICE_SHOW_MAX)} characters`,
};

/** What the rules may call one act of a device: a handle holds no underscore, so no two of them are one. */
export const ruleIdOf = (handle: string, act: string): string => `dev.${handle.replaceAll("-", "_")}.${act}`;

/** Nothing was done: the call is over, and not one whose end nobody knows. */
const refused = (code: TaviErrorCode, message: string): TaviError => new TaviError(code, message, { details: { refused: true } });

/** An act of a device as it was called, or why it cannot be. */
type Called =
  | { readonly target: ReachedDevice; readonly act: DeviceAct; readonly text: string }
  | { readonly target?: ReachedDevice; readonly why: string };

/** What `input` asks of one of `devices`, by the chat of `itself` where it is a device's own. */
function calledOn(devices: readonly ReachedDevice[], itself: string | undefined, input: unknown): Called {
  const parsed = CallSchema.safeParse(input);
  if (!parsed.success) return { why: zodIssues(parsed.error, "input").join("; ") };
  const { device, tool } = parsed.data;
  const target = findReached(devices, device);
  if (target === undefined) {
    const others = devices.filter((one) => actsOf(one.device, one.approved).length > 0).map((one) => one.device.handle);
    return {
      why: `no device ${JSON.stringify(device)} can be reached from this chat${others.length === 0 ? "" : `; these can: ${others.join(", ")}`}`,
    };
  }
  if (target.device.id === itself)
    return { target, why: "this chat is that device's own: it says and shows what you answer, so answer in words" };
  const { handle } = target.device;
  const acts = actsOf(target.device, target.approved);
  const act = acts.find((one) => one === tool);
  if (act === undefined)
    return {
      target,
      why: `${handle} has no ${JSON.stringify(tool)}; ${acts.length === 0 ? "it can do nothing" : `it has: ${acts.join(", ")}`}`,
    };
  const taken = ACTS[act].safeParse(parsed.data.input ?? {});
  if (!taken.success) return { target, why: `${act} takes ${ACT_TAKES[act]}: ${zodIssues(taken.error, "input").join("; ")}` };
  return { target, act, text: taken.data.text };
}

/** Which device a person approves the call for: one added later under the same name is another. */
const boundTo = ({ device }: ReachedDevice): string => sha256Hex(device.id);

/** What the model is told became of it; what was certainly not done is an error. */
function told(handle: string, act: DeviceAct, end: DeviceCallEnd): Record<string, unknown> {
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

export interface DeviceCallToolDependencies {
  readonly reach: DeviceReach;
  readonly calls: Pick<DeviceCalls, "say" | "show">;
}

const mayOperate = ({ can }: ReachedDevice): boolean => can.includes("operate");

export function registerDeviceCallTool(registry: ToolRegistry, { reach, calls }: DeviceCallToolDependencies): void {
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
    const text = (takes as { readonly text?: unknown } | undefined)?.text;
    const says = act === "say";
    const base: CallAssessment = {
      ...(target === undefined ? {} : { bindingHash: boundTo(target), ruleAliases: [ruleIdOf(target.device.handle, act)] }),
      display: {
        title: t(says ? "approval.card.deviceSay" : "approval.card.deviceShow", { device: name }),
        destination: name,
        detail: clip(typeof text === "string" ? text : "", 2_000),
      },
      subjects: [target?.device.handle ?? name],
      risk: "medium",
      reasons: [t(says ? "approval.reason.deviceSays" : "approval.reason.deviceShows")],
    };
    // It can only fail, so nobody is asked about it.
    if (called !== undefined && "why" in called) return { ...base, hardDeny: clip(`${DEVICES_CALL_TOOL_ID} refused: ${called.why}`, 500) };
    return target !== undefined && mayOperate(target) ? base : { ...base, effect: "external" };
  };

  registry.register({
    id: DEVICES_CALL_TOOL_ID,
    // Whoever is in that room hears or reads it, as whoever is sent a message does.
    sink: "message",
    version: "1.0.0",
    description:
      'Have one of the home\'s devices do something where it stands: "say" {text} aloud in that room, or "show" {text} on its screen. For "tell them in the kitchen", "announce it", "put it on the hall display". The result says what came of it. To message a person on their phone, use messaging.send_to; for what a device measures, devices.read.',
    effect: "read-only",
    requiredPermissions: ["tools.invoke"],
    inputSchema: CallSchema,
    timeoutMs: DEVICE_SAY_WAIT_MS + 5_000,
    offered: async (context) =>
      (await reach.devices(context)).some((one) => one.device.id !== context.forDeviceId && actsOf(one.device, one.approved).length > 0),
    assess,
    handler: async ({ input, context, callId, effectKey, expectedBindingHash, signal }) => {
      const asker = await reach.asker(context);
      const called = calledOn(await reach.devices(asker), asker.forDeviceId, input);
      if ("why" in called) throw refused("INVALID_INPUT", `${DEVICES_CALL_TOOL_ID}: ${called.why}`);
      const { target, act, text } = called;
      const { id, handle } = target.device;
      // A call that was asked about is in the ledger. Of any other it was thought that it was let: what was taken back since holds.
      if (effectKey === undefined && !mayOperate(target))
        throw refused("NOT_AUTHORIZED", `this chat may not use ${handle} any more without being allowed to: call it again to ask`);
      if (expectedBindingHash !== undefined && expectedBindingHash !== boundTo(target))
        throw refused("CONFLICT", `${handle} is another device since this was approved: call it again to ask`);
      // The same call run again does nothing again. A model may give two calls of a turn one id.
      const key = sha256Hex(JSON.stringify([context.runId, context.turnStartedAt, callId, id, act, text]));
      const call = { deviceId: id, text, key, signal };
      const end = act === "say" ? await calls.say({ ...call, workspaceId: context.workspaceId }) : await calls.show(call);
      return told(handle, act, end);
    },
  });
}

/** Whether "always" said of `toolId` in a card is a permit of whoever's chat asked, and no rule for every device. */
export const alwaysIsOperate = (toolId: string): boolean => toolId === DEVICES_CALL_TOOL_ID;

/** Lets whoever's chat a settled round is of operate, from now on, the devices its person always allows it. */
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
    const target = devices.find((one) => boundTo(one) === bindingHash);
    if (target === undefined) continue;
    await permits.set({ holder, device: target.device.id, can: [...permitsWhole([...target.can, "operate"])] }, now);
  }
}
