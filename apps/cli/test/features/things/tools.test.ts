import { careOf, evaluateGate, type Home, type HomeThing, type InvocationContext, type ToolRule } from "@tavi/contracts";
import { ToolRegistry } from "@tavi/runtime";
import { fakePlug, fakeThings } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { THINGS_SET_TOOL_ID } from "../../../src/features/things/ids.js";
import { createHomeThings, THING_UNDO_MS } from "../../../src/features/things/owner.js";
import { registerThingsTools } from "../../../src/features/things/tools.js";

/** `home.set` as the gate judges it and as it runs once a person decided. */

const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const ID = (n: number): string => `fake:home/${String(n)}`;
const plug = (n: number, more: Partial<HomeThing> = {}): HomeThing => ({
  ...{ id: ID(n), kind: "plug", room: "Kitchen", name: `plug ${String(n)}`, has: [{ part: "1", is: "onOff" }] },
  ...more,
});
const context = { workspaceId: "default", principalId: "operator", runId: "chat" } as InvocationContext;
const OFFER = { workspaceId: "default", principalId: "operator", taskId: "chat" };

async function kitchen(plugs: readonly HomeThing[]) {
  const clock = { nowMs: 1_000 };
  const things = createHomeThings({ monotonicMs: () => clock.nowMs, warn: () => undefined });
  const fake = fakeThings(
    "fake:home",
    plugs.map(({ id }) => fakePlug(id)),
  );
  stops.push(things.attach(fake.provider));
  await vi.waitFor(() => expect(plugs.every(({ id }) => things.state(id) === "there")).toBe(true));
  const tools = new ToolRegistry();
  const home: { now: Home } = { now: { rooms: [{ id: "r1", name: "Kitchen" }], things: [...plugs] } };
  registerThingsTools(tools, {
    things,
    asker: async () => ({ home: home.now, isShared: false, tellsPower: true }),
    deviceOf: async () => undefined,
  });
  const tool = tools.get(THINGS_SET_TOOL_ID);
  const offers = async (more: object = {}) => (await tools.listOffered({ ...OFFER, ...more } as never)).map(({ id }) => id);
  await offers();
  return {
    ...{ clock, fake, home, offers, tool },
    assess: (input: unknown) => {
      const assessment = tool?.assess?.(input, context);
      if (assessment === undefined) throw new Error("it is not judged");
      return assessment;
    },
    run: async (input: unknown, more: object = {}) => await tool?.handler({ input, context, ...more } as never),
  };
}
type Judged = Parameters<typeof evaluateGate>[0];
const judge = (assessment: Judged["assessment"], more: Partial<Judged> = {}) =>
  evaluateGate({
    ...{
      toolId: THINGS_SET_TOOL_ID,
      effect: "read-only",
      rules: [],
      sessionGrants: [],
      gatedEffects: new Set(["external"]),
      tainted: false,
    },
    ...(assessment === undefined ? {} : { assessment }),
    sink: "none",
    ...more,
  });
const OFF = { room: "Kitchen", kind: "plug", trait: "onOff", value: false } as const;

describe("home.set", () => {
  it("shows all that a yes would switch, what is asked about first, and is refused for any that a rule forbids", async () => {
    const { assess } = await kitchen([plug(1, { name: "TV", holds: "screen" }), plug(2, { name: "kettle" })]);
    const assessment = assess(OFF);
    expect(assessment.display).toMatchObject({ destination: "kettle, TV", detail: "kettle: off\nTV: off" });
    // "Always" is of the one that was asked about.
    expect(assessment.subjects).toEqual([ID(2)]);
    expect(judge(assessment).decision).toBe("ask");
    const rule = { ruleId: "no-tv", toolPattern: THINGS_SET_TOOL_ID, decision: "deny", argMatcher: ID(1), source: "operator" };
    expect(judge(assessment, { rules: [rule as unknown as ToolRule] }).decision).toBe("deny");
  });

  it("is asked about where something from outside was read, even of what nobody is asked about", async () => {
    const { assess } = await kitchen([plug(1, { holds: "lamp" })]);
    expect(careOf(plug(1, { holds: "lamp" }), "onOff", false)).toBe("free");
    expect(judge(assess(OFF)).decision).toBe("allow");
    expect(judge(assess(OFF), { tainted: true }).decision).toBe("ask");
  });

  it("does what a person approved of more plugs than a rule could name, and nothing that nobody was asked about", async () => {
    const plugs = Array.from({ length: 33 }, (_, index) => plug(index + 1));
    const { assess, fake, run } = await kitchen(plugs);
    const approvedContentHash = assess(OFF).contentHash;
    await expect(run(OFF)).rejects.toThrow("only a person decides that");
    await expect(run(OFF, { operatorApproved: true })).rejects.toThrow("only a person decides that");
    expect(fake.sent).toEqual([]);
    await run(OFF, { operatorApproved: true, approvedBy: "operator", approvedContentHash });
    expect(fake.sent.map(({ to }) => to.length)).toEqual([33]);
  });

  it("undoes what a person took their time to approve, and says so where nothing of it is left", async () => {
    const { assess, clock, fake, home, run } = await kitchen([plug(1, { name: "radiator", holds: "heater" })]);
    await run(OFF);
    const approvedContentHash = assess({ undo: true }).contentHash;
    clock.nowMs += THING_UNDO_MS + 1;
    expect(assess({ undo: true }).hardDeny).toContain("nothing to undo");
    await run({ undo: true }, { approvedBy: "operator", approvedContentHash });
    expect(fake.sent.map(({ value }) => value)).toEqual([false, true]);
    await run(OFF);
    home.now = { ...home.now, things: [plug(9)] };
    await expect(run({ undo: true }, { approvedBy: "operator" })).rejects.toThrow("nothing to undo");
  });

  it("is a change: the calls of one step run in their order, and twice is twice", async () => {
    const { tool } = await kitchen([plug(1)]);
    expect(tool?.annotations).toMatchObject({ readOnly: false, idempotent: false });
  });

  it("is offered to nobody in a group", async () => {
    const { offers } = await kitchen([plug(1)]);
    expect(await offers()).toContain(THINGS_SET_TOOL_ID);
    expect(await offers({ memoryReach: "chat-only" })).toEqual([]);
    expect(await offers({ principalId: undefined })).toEqual([]);
  });
});
