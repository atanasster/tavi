import {
  DEVICES_CALL_TOOL_ID,
  DEVICES_SET_TOOL_ID,
  evaluateGate,
  untrustedLabel,
  type CallAssessment,
  type DevicePermit,
  type DeviceRecord,
  type GateEvaluationInput,
  type InvocationContext,
  type Permit,
  type PersistenceRepositories,
  type SettingLevel,
  type ToolRule,
} from "@tavi/contracts";
import { ToolRegistry } from "@tavi/runtime";
import { describe, expect, it } from "vitest";

import { createCallRate, DEVICE_CALLS_BURST } from "../../../src/features/device/call-rate.js";
import type { SettingShape } from "../../../src/features/device/declared-settings.js";
import type { DeviceReach, ReachedDevice } from "../../../src/features/device/reach.js";
import type { SettingChange, SettingEnd, StandingSetting } from "../../../src/features/device/settings.js";
import { letConfigureAlways, registerDeviceSetTool } from "../../../src/features/device/set-tool.js";

/** `devices.set`: which settings a chat may change, whether a person is asked, and what the model is told came of it. */

const AT = "2026-12-26T09:00:00.000Z";
const setting = (one: SettingShape, level: SettingLevel = "preference", more: Partial<StandingSetting> = {}) =>
  ({ board: null, setting: one, leastLevel: level, level, held: false, record: undefined, ...more }) as StandingSetting;
const volume = { id: "volume", type: "integer", min: 0, max: 100, default: 60, unit: "%" } as const;
const ALL = [
  setting(volume),
  setting({ id: "colour", type: "string", values: ["warm", "cold"], default: "warm" }),
  setting({ id: "greets", type: "boolean", default: true }, "behaviour"),
  setting({ id: "max_speed", type: "number", min: 0, max: 1, default: 0.2 }, "safety"),
  setting({ id: "camera_on", type: "boolean", default: false }, "private"),
];
const device = (id: string, can: readonly Permit[], settings: readonly StandingSetting[] = ALL): ReachedDevice =>
  ({
    device: { id, handle: id, name: id.toUpperCase(), parts: [], manifests: [] } as unknown as DeviceRecord,
    ...{ last: [], approved: new Map(), health: [], connected: true, can, settings },
  }) as unknown as ReachedDevice;

function home(can: readonly Permit[] = ["see"], settings: readonly StandingSetting[] = ALL) {
  const state = { devices: [device("front-hall", can, settings), device("crate", ["see", "configure"], [])] };
  const ends: SettingEnd[] = [];
  const wanted: (readonly SettingChange[])[] = [];
  const reach = {
    asker: async (context: InvocationContext) => context,
    devices: async () => state.devices,
    listed: () => ({ devices: state.devices }),
  } as unknown as DeviceReach;
  const tools = new ToolRegistry();
  registerDeviceSetTool(tools, {
    reach,
    rate: createCallRate(() => 0),
    entries: async () => [],
    settings: {
      want: async (_device, changes) => {
        wanted.push(changes.map(({ board, id, value }) => ({ board, id, value })));
        return changes.map(({ value }, at) => ends[at] ?? { how: "said", value, status: "applied" });
      },
    },
  });
  const tool = tools.get(DEVICES_SET_TOOL_ID);
  const context = { workspaceId: "default", principalId: "operator", runId: "chat" } as InvocationContext;
  const assess = (input: unknown) => tool?.assess?.(input, context) as CallAssessment;
  return {
    ...{ state, ends, wanted, reach, context, assess },
    call: async (input: unknown, asked: object = {}) =>
      await tool?.handler({ input, context, signal: new AbortController().signal, ...asked } as never),
    offered: async () => (await tools.listOffered({ workspaceId: "default", principalId: "operator" })).length,
    verdict: (input: unknown, more: Partial<GateEvaluationInput> = {}) =>
      evaluateGate({
        ...{ toolId: DEVICES_SET_TOOL_ID, effect: "read-only", assessment: assess(input), sink: tool?.sink },
        ...{ rules: [], sessionGrants: [], gatedEffects: new Set(["external"] as const), tainted: false, ...more },
      }),
  };
}
const set = (values: object, more: object = {}) => ({ device: "front-hall", values, ...more });
const TAINTED = { tainted: true, label: untrustedLabel("web") } as const;
const rule = (toolPattern: string, decision: ToolRule["decision"]): ToolRule => ({
  ...{ ruleId: toolPattern, workspaceId: "default", toolPattern, decision, source: "operator" },
  ...{ createdBy: "operator", createdVia: "cli", createdAt: AT },
});

describe("changing a device's settings from a chat", () => {
  it("is refused once it was too often, but for what a person let", async () => {
    const { call, wanted } = home(["see", "configure"]);
    const quieter = { device: "front-hall", values: { volume: 20 } };
    for (let n = 0; n < DEVICE_CALLS_BURST; n += 1) await call(quieter, { callId: String(n) });
    await expect(call(quieter, { callId: "more" })).rejects.toMatchObject({
      code: "UNAVAILABLE",
      message: expect.stringContaining("too often"),
    });
    await call(quieter, { callId: "yes", effectKey: "asked", approvedBy: "operator" });
    expect(wanted).toHaveLength(DEVICE_CALLS_BURST + 1);
  });

  it("is offered where a device has one that a chat may change", async () => {
    const { offered, state } = home();
    expect(await offered()).toBe(1);
    state.devices = [device("front-hall", ["see"], ALL.slice(3))];
    expect(await offered()).toBe(0);
  });

  it("asks of a preference until a person lets it, and then only where the chat read something from outside", () => {
    const asks = home().assess(set({ volume: 40, colour: "cold" }));
    expect(asks).toMatchObject({
      effect: "external",
      subjects: ["front-hall"],
      ruleAliases: ["dev.front_hall.set.volume", "dev.front_hall.set.colour"],
      display: { title: "Change settings of “FRONT-HALL”", destination: "FRONT-HALL", detail: "volume: 40\ncolour: cold" },
    });
    expect(asks).not.toHaveProperty("attendedOnly");
    expect(home().verdict(set({ volume: 40 })).decision).toBe("ask");
    const let_ = home(["see", "configure"]);
    expect(let_.verdict(set({ volume: 40 })).decision).toBe("allow");
    expect(let_.verdict(set({ volume: 40 }), TAINTED).decision).toBe("ask");
    // To have it say something is another thing to let.
    expect(home(["see", "operate"]).verdict(set({ volume: 40 })).decision).toBe("ask");
  });

  it("asks of how a device behaves each time, whatever was let, and never for a chat that read something from outside", () => {
    const { verdict, assess } = home(["see", "configure"]);
    const both = set({ volume: 40, greets: false });
    expect(assess(both)).toMatchObject({ effect: "external", attendedOnly: true });
    expect(verdict(both).decision).toBe("ask");
    expect(verdict(both, { rules: [rule(DEVICES_SET_TOOL_ID, "allow")] }).decision).toBe("ask");
    expect(verdict(both, TAINTED)).toMatchObject({
      decision: "deny",
      reason: expect.stringContaining("read something from outside") as string,
    });
    // Where the person has it only watched, it is asked about as ever.
    expect(verdict(both, { ...TAINTED, taintMode: "observe" }).decision).toBe("ask");
  });

  it("never changes what keeps somebody safe or unseen, whoever says yes", async () => {
    const { verdict, call, wanted } = home(["see", "configure"]);
    for (const values of [{ max_speed: 1 }, { camera_on: true }, { volume: 40, max_speed: 1 }]) {
      expect(verdict(set(values), { rules: [rule(DEVICES_SET_TOOL_ID, "allow")] })).toMatchObject({
        decision: "deny",
        reason: expect.stringContaining("changed at the device itself") as string,
      });
      await expect(call(set(values), { effectKey: "k" })).rejects.toThrow("changed at the device itself");
    }
    expect(wanted).toEqual([]);
  });

  it("asks nobody about what can only fail, says why, and then changes none of them", async () => {
    const { assess, call, wanted } = home(
      ["see", "configure"],
      [...ALL, setting({ ...volume, id: "bright" }, "preference", { held: true })],
    );
    const cases: readonly (readonly [unknown, string])[] = [
      [set({ volume: 40 }, { device: "attic" }), 'no device "attic" can be reached from this chat; these have settings: front-hall'],
      [
        set({ bass: 1 }),
        'front-hall has no setting "bass"; it has: volume (a whole number, 0 to 100 %), colour (one of warm, cold), greets',
      ],
      [set({ volume: 140 }), "volume of front-hall takes a whole number, 0 to 100 %, not 140"],
      [set({ volume: 40, colour: "red" }), "colour of front-hall takes one of warm, cold"],
      [set({ bright: 4 }), "another thing in its new firmware"],
      [set({}), "values names no setting"],
      [set({ volume: 40 }, { device: "crate" }), "it has none that a chat may change"],
      [{ device: "front-hall", volume: 40 }, "values"],
    ];
    for (const [input, why] of cases) {
      expect(assess(input).hardDeny, why).toContain(why);
      await expect(call(input, { effectKey: "k" }), why).rejects.toThrow(why);
    }
    expect(wanted).toEqual([]);
  });

  it("changes them together, on every board that has them or on one, and says what is in force", async () => {
    const boards = ["ear", "shelf"].map((board) => setting(volume, "preference", { board }));
    const { call, wanted, ends } = home(["see", "configure"], boards);
    // A small model writes a number as a word.
    expect(await call(set({ volume: "40" }))).toEqual({
      device: "front-hall",
      settings: ["ear", "shelf"].map((board) => ({ setting: "volume", board, inForce: 40, status: "applied", unit: "%" })),
    });
    expect(wanted).toEqual([["ear", "shelf"].map((board) => ({ board, id: "volume", value: 40 }))]);
    const one = async (end: SettingEnd) => {
      ends.splice(0, ends.length, end);
      const { settings } = (await call(set({ volume: 90 }, { board: "ear" }))) as { settings: readonly object[] };
      expect(settings).toHaveLength(1);
      return settings[0];
    };
    expect(await one({ how: "later" })).toMatchObject({ wanted: 90, status: "waiting", note: expect.stringContaining("not connected") });
    expect(await one({ how: "unanswered" })).toMatchObject({ wanted: 90, status: "waiting" });
    expect(await one({ how: "said", value: 80, status: "clamped" })).toMatchObject({ inForce: 80, status: "clamped" });
    expect(await one({ how: "said", value: 60, status: "pending" })).toMatchObject({ inForce: 60, wanted: 90, status: "pending" });
    expect(await one({ how: "said", value: 60, status: "refused", reason: "not_now" })).toMatchObject({
      inForce: 60,
      note: "It was not changed: it does not change it now.",
    });
    expect(await one({ how: "said", value: 20, status: "local" })).toMatchObject({ inForce: 20, status: "local" });
  });

  it("is refused or asked about by a rule for one setting of one device", () => {
    const { verdict } = home(["see", "configure"]);
    const rules = [rule("dev.front_hall.set.volume", "deny")];
    expect(verdict(set({ volume: 40, colour: "cold" }), { rules }).decision).toBe("deny");
    expect(verdict(set({ colour: "cold" }), { rules }).decision).toBe("allow");
  });

  it("is not done on a permit that was taken back, nor at another device than the one approved", async () => {
    const { state, assess, call, wanted } = home(["see", "configure"]);
    const { bindingHash } = assess(set({ volume: 40 }));
    state.devices = [device("front-hall", ["see"])];
    await expect(call(set({ volume: 40 }))).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    const approved = { effectKey: "k", expectedBindingHash: bindingHash };
    await call(set({ volume: 40 }), approved);
    const other = device("other", ["see"]);
    state.devices = [{ ...other, device: { ...other.device, handle: "front-hall" } }];
    await expect(call(set({ volume: 40 }), approved)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(wanted).toHaveLength(1);
  });

  it("is let for that one device by whoever always allows it, and makes no rule for them all", async () => {
    const { reach, context, assess } = home(["see", "read"]);
    const permits: DevicePermit[] = [];
    const kept = {
      set: async (permit: DevicePermit) => void permits.push(permit),
    } as unknown as PersistenceRepositories["permits"];
    const { bindingHash } = assess(set({ volume: 40 }));
    const decided = (more: object) =>
      ({
        invocation: context,
        decisions: [{ approved: true, scope: "always", toolName: DEVICES_SET_TOOL_ID, bindingHash, ...more }],
      }) as never;
    for (const more of [{ approved: false }, { scope: "once" }, { toolName: DEVICES_CALL_TOOL_ID }, { bindingHash: "another" }])
      await letConfigureAlways({ reach, permits: kept }, decided(more), AT);
    expect(permits).toEqual([]);
    await letConfigureAlways({ reach, permits: kept }, decided({}), AT);
    expect(permits).toEqual([{ holder: { kind: "person", id: "operator" }, device: "front-hall", can: ["see", "read", "configure"] }]);
  });
});
