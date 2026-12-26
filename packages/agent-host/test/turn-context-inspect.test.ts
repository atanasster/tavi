import { InspectEventSchema, type TurnDevice } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { defaultEstimateTokens, type ContextManifest } from "../src/context/context.js";
import { composeSystemPromptLayers, renderDeviceLayer } from "../src/prompts/system-prompt.js";
import type { ModelCall } from "../src/workflow/nodes/model/context.js";
import { inspectTurnContext, turnContextEvent, type WorkflowInspect } from "../src/workflow/nodes/model/inspect.js";

const CANARY = "canary-turn-context-41b";
const at = "2026-12-06T10:00:00.000Z";

const manifest: ContextManifest = {
  principalId: "operator",
  workspaceId: "default",
  runId: "task-1",
  instructions: `Be brief. ${CANARY}`,
  skills: [{ skillId: "s1", version: "1", name: `skill ${CANARY}` }],
  preferences: [
    { key: "tone", value: `dry ${CANARY}`, source: "personal_workspace", conflict: false, revisionId: "rev-pref" },
    { key: "scratch", value: CANARY, source: "run_local", conflict: false, revisionId: "rev-scratch" },
    { key: "override", value: CANARY, source: "run", conflict: false },
  ],
  preferencesTruncated: true,
  preferencesOmitted: 2,
  profile: [{ recordId: "rec-me", revisionId: "rev-me", kind: "fact", title: CANARY, snippet: CANARY, recordedAt: at }],
  skillsTruncated: false,
  skillsOmitted: 0,
  memoryUnavailable: false,
  evidence: [
    { recordId: "rec-shown", revisionId: "rev-1", kind: "fact", title: CANARY, snippet: CANARY, recordedAt: at, conflict: true },
    { recordId: "rec-run-local", revisionId: "rev-2", kind: "fact", title: CANARY, snippet: CANARY, recordedAt: at, superseded: true },
  ],
  evidenceReducedReason: "hybrid recall matched by words only",
  evidenceTruncated: false,
  mailbox: [],
  mailboxTruncated: false,
  tokenEstimate: 90,
  sectionTokens: { instructions: 5, skills: 10, recommendedSkills: 0, preferences: 20, profile: 15, evidence: 30, mailbox: 0, frame: 10 },
};

/** The parts of a model call `turnContextEvent` reads. */
function call(): ModelCall {
  return {
    step: {
      current: { runId: "task-1", invocation: { workspaceId: "default" } },
      turnStepsSoFar: 1,
      layout: "v2",
      scope: { supersededObservationStride: undefined },
      conversationForThisCall: [
        { id: "m1", role: "user", text: `hello ${CANARY}`, createdAt: at },
        { id: "m2", role: "assistant", text: "hi there", createdAt: at },
      ],
    },
    memoryTurnedOff: false,
    systemPromptResult: { manifest },
    descriptors: [{ id: "memory.search", name: "memory_search", description: CANARY, inputJsonSchema: {} }],
    contextBudget: 4000,
  } as unknown as ModelCall;
}

const inspect: WorkflowInspect = {
  port: { active: () => true, emit: () => undefined },
  // The run-local record's revision and the scratch preference's are a chat's own memory.
  shown: async (_workspaceId, revisionIds) => new Set(revisionIds.filter((id) => id !== "rev-2" && id !== "rev-scratch")),
};

describe("turn.context", () => {
  it("counts each section as the manifest does, and never carries its text", async () => {
    const event = InspectEventSchema.parse(await turnContextEvent(call(), "attempt-1", inspect));
    expect(JSON.stringify(event)).not.toContain(CANARY);
    if (event.kind !== "turn.context") throw new Error("not a turn.context");
    const byName = Object.fromEntries(event.sections.map((section) => [section.name, section]));
    for (const name of ["instructions", "skills", "recommendedSkills", "preferences", "profile", "evidence", "mailbox"] as const)
      expect(byName[name]?.tokens).toBe(manifest.sectionTokens[name]);
    expect(byName["preferences"]).toMatchObject({ count: 3, truncated: true, omitted: 2 });
    expect(byName["skills"]).toMatchObject({ count: 1, truncated: false });
    expect(byName["evidence"]).toMatchObject({ count: 2 });
    expect(byName["tools"]).toMatchObject({ count: 1 });
    expect(byName["history"]).toMatchObject({ count: 2 });
    expect(event.tokenEstimate).toBe(event.sections.reduce((sum, section) => sum + section.tokens, 0) + manifest.sectionTokens.frame);
    expect(event).toMatchObject({
      workspaceId: "default",
      taskId: "task-1",
      runId: "task-1",
      attemptId: "attempt-1",
      step: 2,
      budgetTokens: 4000,
    });
    expect(event.tools).toEqual([{ id: "memory.search", tokens: expect.any(Number), deferred: false }]);
    expect(event.reducedReason).toBe("hybrid recall matched by words only");
  });

  it("counts what a device's own chat is told of the device apart from the other instructions", async () => {
    const device: TurnDevice = {
      id: "hall",
      name: `Hall ${CANARY}`,
      channel: "speech",
      hears: true,
      speaks: true,
      shows: false,
      sees: false,
      whole: true,
      about: { by: "maker", text: `A small speaker. ${CANARY}` },
    };
    const its = defaultEstimateTokens(renderDeviceLayer(device));
    const of = call();
    Object.assign(of.step.current.invocation, { turnDevice: device });
    const base = "Be brief, and say what you found.";
    const composed = composeSystemPromptLayers({
      base: { text: base, source: "explicit", templateVersion: null, revision: null },
      device,
    }).text;
    const instructions = defaultEstimateTokens(composed);
    of.systemPromptResult = { manifest: { ...manifest, sectionTokens: { ...manifest.sectionTokens, instructions } } } as never;
    const event = InspectEventSchema.parse(await turnContextEvent(of, "attempt-1", inspect));
    expect(JSON.stringify(event)).not.toContain(CANARY);
    if (event.kind !== "turn.context") throw new Error("not a turn.context");
    expect(event.sections.slice(0, 2)).toMatchObject([
      { name: "instructions", tokens: instructions - its },
      { name: "device", tokens: its, count: 1 },
    ]);
    // No other chat is told of a device; and it is counted once, in what was there before.
    Object.assign(of.step.current.invocation, { turnDevice: undefined });
    const other = InspectEventSchema.parse(await turnContextEvent(of, "attempt-1", inspect));
    expect(other).toMatchObject({ tokenEstimate: event.tokenEstimate });
    expect(other.kind === "turn.context" && other.sections.some(({ name }) => name === "device")).toBe(false);
  });

  it("lists the records the operator sees, and counts a chat's own memory as hidden", async () => {
    const event = await turnContextEvent(call(), "attempt-1", inspect);
    expect(event.evidence.map((entry) => entry.recordId).sort()).toEqual(["rec-me", "rec-shown"]);
    expect(event.evidence.find((entry) => entry.recordId === "rec-shown")).toMatchObject({ conflict: true, superseded: false });
    expect(event.preferences).toEqual([
      { key: "tone", source: "personal_workspace", conflict: false, revisionId: "rev-pref" },
      { key: "override", source: "run", conflict: false },
    ]);
    expect(JSON.stringify(event)).not.toContain("rec-run-local");
    expect(JSON.stringify(event)).not.toContain("rev-scratch");
    expect(event.hidden).toBe(2);
  });

  it("lists a record of a kind the feed does not name as hidden, not the event lost", async () => {
    const odd = call();
    const withOdd = {
      ...manifest,
      evidence: [...manifest.evidence, { ...manifest.evidence[0]!, recordId: "rec-odd", revisionId: "rev-odd", kind: "opinion" }],
    };
    (odd as unknown as { systemPromptResult: { manifest: ContextManifest } }).systemPromptResult = { manifest: withOdd };
    const event = InspectEventSchema.parse(await turnContextEvent(odd, "attempt-1", inspect));
    if (event.kind !== "turn.context") throw new Error("not a turn.context");
    expect(event.evidence.map((entry) => entry.recordId)).not.toContain("rec-odd");
    expect(event.hidden).toBe(3);
  });

  it("builds nothing while nobody watches, and reports a failure instead of failing the call", async () => {
    const built: unknown[] = [];
    const errors: unknown[] = [];
    const quiet = call();
    (quiet.step as unknown as { scope: object }).scope = {
      supersededObservationStride: undefined,
      options: {
        inspect: {
          port: { active: () => false, emit: (event: unknown) => built.push(event) },
          shown: async () => {
            built.push("read");
            return new Set<string>();
          },
        },
      },
    };
    inspectTurnContext(quiet, "attempt-1");
    const failing = call();
    (failing.step as unknown as { scope: object }).scope = {
      supersededObservationStride: undefined,
      options: {
        inspect: {
          port: { active: () => true, emit: (event: unknown) => built.push(event) },
          shown: async () => {
            throw new Error("memory is gone");
          },
          onError: (error: unknown) => errors.push(error),
        },
      },
    };
    expect(() => inspectTurnContext(failing, "attempt-1")).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));
    expect(built).toEqual([]);
    expect((errors[0] as Error).message).toBe("memory is gone");
  });
});

describe("turn.context's lists", () => {
  it("counts what is past a list's cap as hidden, so listed and hidden add up to all", async () => {
    const many = call();
    const evidence = Array.from({ length: 70 }, (_, index) => ({
      ...manifest.evidence[0]!,
      recordId: `rec-${index}`,
      revisionId: `rev-${index}x`,
    }));
    const preferences = Array.from({ length: 66 }, (_, index) => ({ key: `k${index}`, value: "v", source: "run", conflict: false }));
    (many as unknown as { systemPromptResult: { manifest: ContextManifest } }).systemPromptResult = {
      manifest: { ...manifest, evidence, preferences, profile: [] },
    };
    const event = InspectEventSchema.parse(await turnContextEvent(many, "attempt-1", inspect));
    if (event.kind !== "turn.context") throw new Error("not a turn.context");
    expect(event.evidence).toHaveLength(64);
    expect(event.preferences).toHaveLength(64);
    expect(event.hidden).toBe(6 + 2);
  });
});
