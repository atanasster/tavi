import type { ApprovalRoundSettlement } from "@tavi/agent-host/workflow";
import {
  DEVICES_SET_TOOL_ID,
  isSetFromAfar,
  permitsWhole,
  SETTINGS_AT_ONCE,
  stricterLevel,
  TaviError,
  zodIssues,
  type CallAssessment,
  type CatalogueEntry,
  type InvocationContext,
  type PersistenceRepositories,
  type SettingLevel,
  type SettingValue,
  type TaviErrorCode,
} from "@tavi/contracts";
import { clip, definedOnly } from "@tavi/contracts/util";
import { sha256Hex } from "@tavi/node-kit";
import type { ToolRegistry } from "@tavi/runtime";
import { z } from "zod";

import { cardWords } from "../approvals/card-words.js";
import type { CallRate } from "./call-rate.js";
import { ruleIdOf } from "./call-tool.js";
import { isTold, mayBeSet, takesOfSetting, takesValue, type SettingShape } from "./declared-settings.js";
import { findReached, holderOfAsker, type DeviceReach, type ReachedDevice } from "./reach.js";
import type { DeviceSettings, SettingChange, SettingEnd, StandingSetting } from "./settings.js";
import { shownOfSet } from "./shown.js";

/**
 * `devices.set`: a chat changes settings of one of the home's devices, up to eight together, all of them or none. What
 * is a preference it changes with nobody asked once a person let it `configure` the device; how the device behaves, a
 * person decides each time, and no chat that read something from outside; what keeps somebody safe or unseen is changed
 * at the device alone. A rule for `dev.<handle>.set.<setting>` refuses or asks of one setting of one device.
 */

const SetSchema = z.strictObject({
  device: z.string().trim().min(1).max(80).describe('The device, by its handle, or by its name: "hall"'),
  board: z.string().trim().min(1).max(64).optional().describe("One of its boards alone. Left out: each that has the setting"),
  values: z
    .record(z.string().max(64), z.union([z.number(), z.boolean(), z.string().max(64)]))
    .describe('The settings, each with the value it is to have: {"volume": 40}'),
});

const refused = (code: TaviErrorCode, message: string): TaviError => new TaviError(code, message, { details: { refused: true } });

interface Change extends SettingChange {
  readonly one: StandingSetting;
}
type Asked =
  | { readonly kind: "changes"; readonly target: ReachedDevice; readonly changes: readonly Change[]; readonly level: SettingLevel }
  | { readonly kind: "wrong"; readonly target?: ReachedDevice; readonly why: string };

/** The settings of a device that a chat may be told of. */
export const toldSettings = ({ settings = [] }: Pick<ReachedDevice, "settings">): readonly StandingSetting[] => settings.filter(isTold);
/** Those that it may change, though a person may be asked first. */
export const settable = (reached: Pick<ReachedDevice, "settings">): readonly StandingSetting[] => (reached.settings ?? []).filter(mayBeSet);

/** What each takes, for a model: `volume (a whole number, 0 to 100)`. */
const listOf = (settings: readonly StandingSetting[]): string =>
  settings.map(({ setting }) => `${setting.id} (${takesOfSetting(setting)})`).join(", ");

/** A value as a small model may write it: `"40"` for a number, `"true"` for a switch. */
function valueOf(setting: SettingShape, value: SettingValue): SettingValue {
  if (typeof value !== "string" || setting.type === "string") return value;
  if (setting.type === "boolean") return value === "true" ? true : value === "false" ? false : value;
  return value.trim() === "" || !Number.isFinite(Number(value)) ? value : Number(value);
}

/** What `input` asks of one of `devices`, or why it cannot be. */
function askedOf(devices: readonly ReachedDevice[], input: unknown): Asked {
  const parsed = SetSchema.safeParse(input);
  if (!parsed.success) return { kind: "wrong", why: zodIssues(parsed.error, "input").join("; ") };
  const { device, board, values } = parsed.data;
  const target = findReached(devices, device);
  if (target === undefined) {
    const others = devices.filter((one) => settable(one).length > 0).map((one) => one.device.handle);
    return {
      kind: "wrong",
      why: `no device ${JSON.stringify(device)} can be reached from this chat${others.length === 0 ? "" : `; these have settings: ${others.join(", ")}`}`,
    };
  }
  const { handle } = target.device;
  const wrong = (why: string): Asked => ({ kind: "wrong", target, why });
  const names = Object.keys(values);
  if (names.length === 0) return wrong("values names no setting");
  const has = settable(target);
  const hasThese = has.length === 0 ? "it has none that a chat may change" : `it has: ${listOf(has)}`;
  const changes: Change[] = [];
  for (const [id, given] of Object.entries(values)) {
    const its = toldSettings(target).filter((one) => one.setting.id === id && (board === undefined || one.board === board));
    if (its.length === 0)
      return wrong(`${handle} has no setting ${JSON.stringify(id)}${board === undefined ? "" : ` on that board`}; ${hasThese}`);
    for (const one of its) {
      if (!isSetFromAfar(one.level)) return wrong(`${id} of ${handle} is changed at the device itself, by a person: no chat changes it`);
      if (one.held) return wrong(`${id} of ${handle} is another thing in its new firmware, which a person has to approve first`);
      const value = valueOf(one.setting, given);
      if (!takesValue(one.setting, value))
        return wrong(`${id} of ${handle} takes ${takesOfSetting(one.setting)}, not ${JSON.stringify(given)}`);
      changes.push({ one, board: one.board, id, value });
    }
  }
  if (changes.length > SETTINGS_AT_ONCE)
    return wrong(`that is ${String(changes.length)} settings: at most ${String(SETTINGS_AT_ONCE)} are changed together`);
  return { kind: "changes", target, changes, level: changes.map(({ one }) => one.level).reduce(stricterLevel) };
}

/** What a person approves the call for: a device added later under the same name is another. */
const boundTo = ({ device }: ReachedDevice): string => sha256Hex(JSON.stringify([device.id, "set"]));
/** Whether nobody is asked first. */
const nobodyIsAsked = ({ target, level }: Extract<Asked, { readonly kind: "changes" }>): boolean =>
  level === "preference" && target.can.includes("configure");

const REFUSED = {
  read_only: "it is not to be changed",
  out_of_range: "it does not take that value",
  not_now: "it does not change it now",
  level: "it is changed at the device alone",
  unknown: "its program does not know that setting",
} as const;

/** What the model is told became of one value. */
function toldOf(wanted: SettingValue, end: SettingEnd): Readonly<Record<string, unknown>> {
  if (end.how === "later") return { wanted, status: "waiting", note: "It is not connected: it has the value once it is." };
  if (end.how === "unanswered")
    return { wanted, status: "waiting", note: "It has not said yet that it took it; it is told again as it connects." };
  const { value, status, reason } = end;
  switch (status) {
    case "applied":
      return { inForce: value, status };
    case "clamped":
      return { inForce: value, status, note: "It took the nearest that it allows." };
    case "pending":
      return { inForce: value, wanted, status, note: "It changes once the device has started again." };
    case "refused":
      return { inForce: value, status, note: `It was not changed: ${reason === undefined ? "the device refused it" : REFUSED[reason]}.` };
    case "local":
      return { inForce: value, status, note: "Somebody changed it at the device just now, and that holds." };
  }
}

export interface DeviceSetToolDependencies {
  readonly reach: DeviceReach;
  readonly settings: Pick<DeviceSettings, "want">;
  readonly rate: CallRate;
  /** The catalogue as whoever's turn it is has it: what a change shows of the device beside the answer. */
  readonly entries: (context: InvocationContext) => Promise<readonly CatalogueEntry[]>;
}

export function registerDeviceSetTool(registry: ToolRegistry, { reach, settings, rate, entries }: DeviceSetToolDependencies): void {
  /** What a person is shown of the call, and whether they are asked. */
  const assess = (input: unknown, context: InvocationContext): CallAssessment => {
    const t = cardWords(context);
    const turn = reach.listed(context);
    const { device, values } = (input ?? {}) as { readonly device?: unknown; readonly values?: unknown };
    const asked = turn === undefined ? undefined : askedOf(turn.devices, input);
    const target = asked?.target;
    const name = target?.device.name ?? clip(typeof device === "string" ? device : "?", 80);
    const given = Object.entries((values ?? {}) as object);
    const base: CallAssessment = {
      ...(target === undefined
        ? {}
        : {
            ruleAliases: given.slice(0, SETTINGS_AT_ONCE).map(([id]) => ruleIdOf(target.device.handle, `set.${id}`)),
            bindingHash: boundTo(target),
          }),
      display: {
        title: t("approval.card.deviceSet", { device: name }),
        destination: name,
        detail: clip(given.map(([id, value]) => `${id}: ${String(value)}`).join("\n"), 2_000),
      },
      subjects: [target?.device.handle ?? name],
      risk: "medium",
      reasons: [t("approval.reason.deviceSets")],
      // What somebody else wrote is not to choose how a device is set with nobody asked.
      askWhenTainted: true,
    };
    // It can only fail, so nobody is asked about it.
    if (asked?.kind === "wrong") return { ...base, hardDeny: clip(`${DEVICES_SET_TOOL_ID} refused: ${asked.why}`, 500) };
    if (asked !== undefined && nobodyIsAsked(asked)) return base;
    // Where it is not known what the call is of, it is judged as the strictest that a chat may change.
    if (asked?.level === "preference") return { ...base, effect: "external" };
    return {
      ...base,
      effect: "external",
      attendedOnly: true,
      refuseWhenTainted: `${DEVICES_SET_TOOL_ID} refused: this chat read something from outside, so it may not change how a device behaves. A person may, in Tavi's settings or in another chat`,
    };
  };

  registry.register({
    id: DEVICES_SET_TOOL_ID,
    sink: "none",
    version: "1.0.0",
    description:
      'Change settings of one of the home\'s devices, which it then keeps: how loud it is, how bright, whatever else it has. For "quieter in the kitchen", "make the hall screen dimmer". values gives each setting the value it is to have, as {"volume": 40}: what is in force now is read with devices.read, and which there are and what each takes with reach.list. A setting that corrects a reading (`corrects` in devices.describe) is added to it: when they say the reading shows 3 too much, set what is in force less 3, and 3 more for too little. All are changed, or none. The result says what is in force: give the person that figure. To have a device say, show or do something, use devices.call.',
    effect: "read-only",
    requiredPermissions: ["tools.invoke"],
    inputSchema: SetSchema,
    timeoutMs: 15_000,
    offered: async (context) => (await reach.devices(context)).some((one) => settable(one).length > 0),
    assess,
    handler: async ({ input, context, callId, effectKey, approvedBy, expectedBindingHash }) => {
      const asked = askedOf(await reach.devices(await reach.asker(context)), input);
      if (asked.kind === "wrong") throw refused("INVALID_INPUT", `${DEVICES_SET_TOOL_ID}: ${asked.why}`);
      const { target, changes } = asked;
      const { handle } = target.device;
      // Of a call that nobody was asked about it was thought that it was let: what was taken back since holds.
      if (effectKey === undefined && !nobodyIsAsked(asked))
        throw refused("NOT_AUTHORIZED", `this chat may not change that of ${handle} without being allowed to: call it again to ask`);
      if (expectedBindingHash !== undefined && expectedBindingHash !== boundTo(target))
        throw refused("CONFLICT", `${handle} is another device since this was approved: call it again to ask`);
      const key = JSON.stringify([context.runId, context.turnStartedAt, callId, input]);
      rate({ deviceId: target.device.id, key, asked: approvedBy !== undefined });
      // Read before anything is changed: a change that was made is not to end as unknown because this could not be read.
      const theirs = await entries(context);
      const ends = await settings.want(target.device, changes);
      return {
        // Each as it is now: one that was refused, or that the device has not taken yet, is no failure.
        ...shownOfSet(theirs, target.device.id, changes),
        device: handle,
        settings: changes.map(({ id, board, value, one }, at) => {
          const end = ends[at] ?? { how: "unanswered" };
          return {
            setting: id,
            ...(board === null || changes.filter((other) => other.id === id).length < 2 ? {} : { board }),
            ...toldOf(value, end),
            ...(one.setting.type === "integer" || one.setting.type === "number" ? definedOnly({ unit: one.setting.unit }) : {}),
          };
        }),
      };
    },
  });
}

/** Whether "always" said of `toolId` in a card is a permit of whoever's chat asked, and no rule for every device. */
export const alwaysIsConfigure = (toolId: string): boolean => toolId === DEVICES_SET_TOOL_ID;

/** Lets whoever's chat a settled round is of change the preferences of the devices its person always allows it, from now on. */
export async function letConfigureAlways(
  { reach, permits }: { readonly reach: DeviceReach; readonly permits: PersistenceRepositories["permits"] },
  { invocation, decisions }: Pick<ApprovalRoundSettlement, "invocation" | "decisions">,
  now: string,
): Promise<void> {
  const always = decisions.filter(({ approved, scope, toolName }) => approved && scope === "always" && alwaysIsConfigure(toolName));
  if (always.length === 0) return;
  const asker = await reach.asker(invocation);
  const holder = holderOfAsker(asker);
  if (holder === undefined) return;
  const devices = await reach.devices(asker);
  for (const { bindingHash } of always) {
    const target = devices.find((one) => boundTo(one) === bindingHash);
    if (target === undefined) continue;
    await permits.set({ holder, device: target.device.id, can: [...permitsWhole([...target.can, "configure"])] }, now);
  }
}
