import {
  DEVICES_CALL_TOOL_ID,
  evaluateGate,
  untrustedLabel,
  type CallAssessment,
  type DeviceManifest,
  type DevicePermit,
  type DeviceRecord,
  type GateEvaluationInput,
  type InvocationContext,
  type Permit,
  type PersistenceRepositories,
  type ToolRule,
} from "@tavi/contracts";
import { ToolRegistry } from "@tavi/runtime";
import { describe, expect, it } from "vitest";

import { letOperateAlways, registerDeviceCallTool, ruleIdOf } from "../../../src/features/device/call-tool.js";
import type { DeviceCallEnd } from "../../../src/features/device/calls.js";
import { actsLine, type DeviceReach, type ReachedDevice } from "../../../src/features/device/reach.js";

/** `devices.call`: which devices take what, whether a person is asked, and what the model is told came of it. */

const manifest = (capabilities: object) => ({ manifest: 1, device: { model: "m" }, capabilities }) as unknown as DeviceManifest;
const SPEAKS = manifest({
  speaks: { rateHz: 16_000, duplex: "half" },
  shows: { text: { lines: 5, columns: 21 }, catalog: ["card.message"] },
});
const device = (id: string, can: readonly Permit[], approved: DeviceManifest): ReachedDevice =>
  ({
    device: { id, handle: id, name: id.toUpperCase(), area: null, parts: [], manifests: [] } as unknown as DeviceRecord,
    last: [],
    approved: new Map([[null, approved]]),
    health: [],
    connected: true,
    can,
  }) as unknown as ReachedDevice;

function home(can: readonly Permit[] = ["see"], itself?: string) {
  const state = { devices: [device("front-hall", can, SPEAKS), device("crate", ["see", "operate"], manifest({}))] };
  let end: DeviceCallEnd = { how: "ended", outcome: "done" };
  const did: unknown[] = [];
  const keys: string[] = [];
  const reach = {
    asker: async (context: InvocationContext) => ({ ...context, ...(itself === undefined ? {} : { forDeviceId: itself }) }),
    devices: async () => state.devices,
    listed: () => ({ devices: state.devices, ...(itself === undefined ? {} : { itself }) }),
  } as unknown as DeviceReach;
  const tools = new ToolRegistry();
  registerDeviceCallTool(tools, {
    reach,
    calls: {
      say: async ({ deviceId, text, key }) => (did.push(["say", deviceId, text]), keys.push(key), end),
      show: async ({ deviceId, text, key }) => (did.push(["show", deviceId, text]), keys.push(key), end),
    },
  });
  const context = { workspaceId: "default", principalId: "operator", runId: "chat" } as InvocationContext;
  const tool = tools.get(DEVICES_CALL_TOOL_ID);
  const assess = (input: unknown) => tool?.assess?.(input, context) as CallAssessment;
  /** Runs it as a call a person was asked about, or as one that was let. */
  const call = async (input: unknown, asked: object = {}) =>
    await tool?.handler({ input, context, signal: new AbortController().signal, ...asked } as never);
  const offered = async (more: object = {}) =>
    (await tools.listOffered({ workspaceId: "default", principalId: "operator", ...more })).length;
  return { state, did, keys, sink: tool?.sink, assess, call, offered, reach, context, ends: (how: DeviceCallEnd) => void (end = how) };
}
const say = (text = "Dinner is ready", more: object = {}) => ({ device: "front-hall", tool: "say", input: { text }, ...more });
const show = (text: string) => say(text, { tool: "show" });

describe("having a device do something", () => {
  it("is offered where another device takes something, and told by name", async () => {
    const { offered, state } = home();
    expect(await offered()).toBe(1);
    expect(await offered({ forDeviceId: "front-hall" })).toBe(0);
    expect(actsLine(state.devices, undefined)).toBe("front-hall: say, show");
    expect(actsLine(state.devices, "front-hall")).toBeUndefined();
  });

  it("asks a person until they let it, and shows them the device and the words", () => {
    const asks = home().assess(say());
    expect(asks).toMatchObject({
      effect: "external",
      subjects: ["front-hall"],
      ruleAliases: ["dev.front_hall.say"],
      display: { destination: "FRONT-HALL", detail: "Dinner is ready" },
    });
    expect(asks).not.toHaveProperty("hardDeny");
    expect(home(["see", "operate"]).assess(say())).not.toHaveProperty("effect");
    expect(ruleIdOf("front-hall", "show")).toBe("dev.front_hall.show");
  });

  it("asks nobody about a call that can only fail, and says why", async () => {
    const { assess, call, did } = home();
    const cases: readonly (readonly [unknown, string])[] = [
      [say("Hi", { device: "attic" }), 'no device "attic" can be reached from this chat; these can: front-hall'],
      [say("Hi", { tool: "dance" }), 'front-hall has no "dance"; it has: say, show'],
      [say("Hi", { device: "crate" }), "it can do nothing"],
      [say("x".repeat(501)), "at most 500 characters"],
      [show("x".repeat(41)), "at most 40 characters"],
      [say(""), "say takes"],
      [{ device: "front-hall", tool: "say" }, "say takes"],
    ];
    for (const [input, why] of cases) {
      expect(assess(input).hardDeny, why).toContain(why);
      await expect(call(input, { effectKey: "k" }), why).rejects.toThrow(why);
    }
    expect(home(["see"], "front-hall").assess(say()).hardDeny).toContain("this chat is that device's own");
    expect(did).toEqual([]);
  });

  it("does it once it was let or approved, and says what came of it", async () => {
    const { call, did, ends } = home(["see", "operate"]);
    expect(await call(say())).toMatchObject({ device: "front-hall", tool: "say", outcome: "done" });
    expect(await call(show(" Dinner\nis ready "))).toMatchObject({ tool: "show", outcome: "done" });
    expect(did).toEqual([
      ["say", "front-hall", "Dinner is ready"],
      ["show", "front-hall", "Dinner is ready"],
    ]);
    ends({ how: "ended", outcome: "interrupted", reason: "person" });
    expect(await call(say())).toMatchObject({ outcome: "interrupted" });
    ends({ how: "unknown" });
    expect(await call(say())).toMatchObject({ outcome: "unknown" });
    ends({ how: "ended", outcome: "failed", reason: "fault" });
    expect(await call(say())).toMatchObject({ outcome: "failed", note: expect.stringContaining("fault") as string });
    for (const [end, why] of [
      [{ how: "away" }, "is not connected now"],
      [{ how: "refused", refused: "not_ready" }, "cannot speak now"],
      [{ how: "refused", refused: "busy" }, "(busy)"],
      [{ how: "ended", outcome: "expired" }, "no quiet moment"],
      [{ how: "ended", outcome: "expired", reason: "unreachable" }, "lost its speaker"],
      [{ how: "long" }, "too long"],
    ] as const satisfies readonly (readonly [DeviceCallEnd, string])[]) {
      ends(end);
      await expect(call(say()), why).rejects.toThrow(why);
    }
  });

  it("goes by one key when the same call is run again, and by others for all else", async () => {
    const { call, keys } = home(["see", "operate"]);
    await call(say(), { callId: "c1" });
    await call(say(), { callId: "c1" });
    await call(say("Lunch"), { callId: "c1" });
    await call(show("Dinner is ready"), { callId: "c1" });
    await call(say(), { callId: "c2" });
    expect(keys[1]).toBe(keys[0]);
    expect(new Set(keys).size).toBe(4);
  });

  it("asks even where it was let once a chat has read something from outside, or a rule for that one thing says so", () => {
    const let_ = home(["see", "operate"]);
    expect(let_.sink).toBe("message");
    const verdict = (input: unknown, more: Partial<GateEvaluationInput> = {}) =>
      evaluateGate({
        toolId: DEVICES_CALL_TOOL_ID,
        effect: "read-only",
        assessment: let_.assess(input),
        sink: let_.sink,
        rules: [],
        sessionGrants: [],
        gatedEffects: new Set(["external"]),
        tainted: false,
        ...more,
      });
    const rule = (decision: "ask" | "deny"): ToolRule => ({
      ruleId: "r1",
      workspaceId: "default",
      toolPattern: "dev.front_hall.say",
      decision,
      source: "operator",
      createdBy: "operator",
      createdVia: "cli",
      createdAt: "2026-12-26T09:00:00.000Z",
    });
    expect(verdict(say()).decision).toBe("allow");
    expect(verdict(say(), { tainted: true, label: untrustedLabel("web") })).toMatchObject({
      decision: "ask",
      gateReason: "tainted-message",
    });
    for (const action of ["ask", "deny"] as const) {
      expect(verdict(say(), { rules: [rule(action)] }).decision).toBe(action);
      expect(verdict(show("Dinner"), { rules: [rule(action)] }).decision).toBe("allow");
    }
  });

  it("is not done on a permit that was taken back, nor at another device than the one approved", async () => {
    const { state, assess, call, did } = home(["see", "operate"]);
    const { bindingHash } = assess(say());
    state.devices = [device("front-hall", ["see"], SPEAKS)];
    await expect(call(say())).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    const approved = { effectKey: "k", expectedBindingHash: bindingHash };
    expect(await call(say(), approved)).toMatchObject({ outcome: "done" });
    const other = device("other", ["see"], SPEAKS);
    state.devices = [{ ...other, device: { ...other.device, handle: "front-hall" } }];
    await expect(call(say(), approved)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(did).toHaveLength(1);
  });
});

describe("what a person always allows of a device", () => {
  const settlement = (context: InvocationContext, bindingHash: string | undefined, more: object) =>
    ({
      invocation: context,
      decisions: [
        {
          callId: "c1",
          toolName: DEVICES_CALL_TOOL_ID,
          approved: true,
          scope: "always",
          decidedBy: "operator",
          bindingHash,
          ...more,
        },
      ],
    }) as never;
  async function letBy(itself: string | undefined, more: object = {}) {
    const { reach, context, assess } = home(["see", "read"], itself);
    const kept: DevicePermit[] = [];
    const permits = { set: async (one: DevicePermit) => (kept.push(one), one) } as unknown as PersistenceRepositories["permits"];
    await letOperateAlways({ reach, permits }, settlement(context, assess(say()).bindingHash, more), "2026-12-26T09:00:00.000Z");
    return kept;
  }

  it("is a permit of theirs, or of the device whose chat asked, for that one device", async () => {
    const can = ["see", "read", "operate"];
    expect(await letBy(undefined)).toEqual([{ holder: { kind: "person", id: "operator" }, device: "front-hall", can }]);
    expect(await letBy("crate")).toEqual([{ holder: { kind: "device", id: "crate" }, device: "front-hall", can }]);
  });

  it("is nothing where they said yes once, no, or yes to something else, or to a device that is no longer called so", async () => {
    for (const more of [
      { scope: "once" },
      { approved: false },
      { toolName: "chats.send" },
      { bindingHash: "of-another-device" },
      { bindingHash: undefined },
    ])
      expect(await letBy(undefined, more)).toEqual([]);
  });
});
