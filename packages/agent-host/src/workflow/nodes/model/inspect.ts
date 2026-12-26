import { inspectText, MEMORY_KINDS, type InspectEvent, type InspectPort, type TurnDevice } from "@tavi/contracts";

import { defaultEstimateTokens, type ContextManifest } from "../../../context/context.js";
import { EPOCH_MARKER_PATTERN } from "../../epoch.js";
import { renderDeviceLayer } from "../../../prompts/system-prompt.js";
import { type ModelCall, callView } from "./context.js";

/**
 * What the inspector feed is told of each model call's context (`turn.context`): per section, how much it took, how
 * many items, and whether it was cut; the memory records and preferences it named by id; the tools it was offered;
 * and the conversation's size. Never the text of any of them.
 */
export interface WorkflowInspect {
  readonly port: InspectPort;
  /**
   * Of `revisionIds`, those of records the operator's view of memory shows (`operatorSeesMemory`): a record it hides,
   * and a preference it won, is counted in `hidden`, never listed.
   */
  readonly shown: (workspaceId: string, revisionIds: readonly string[]) => Promise<ReadonlySet<string>>;
  readonly onError?: (error: unknown) => void;
}

type TurnContext = Extract<InspectEvent, { kind: "turn.context" }>;
type MemoryKind = (typeof MEMORY_KINDS)[number];

const isMemoryKind = (kind: string): kind is MemoryKind => (MEMORY_KINDS as readonly string[]).includes(kind);
type Section = TurnContext["sections"][number];

/** The sections the manifest counts, as the feed shows them; what a device's own chat is told of it, apart from the rest. */
function manifestSections(manifest: ContextManifest, device: TurnDevice | undefined): Section[] {
  const tokens = manifest.sectionTokens;
  const deviceTokens = device === undefined ? 0 : defaultEstimateTokens(renderDeviceLayer(device));
  return [
    {
      name: "instructions",
      tokens: Math.max(0, tokens.instructions - deviceTokens),
      count: manifest.instructions === "" ? 0 : 1,
      truncated: false,
      omitted: 0,
    },
    ...(device === undefined ? [] : [{ name: "device" as const, tokens: deviceTokens, count: 1, truncated: false, omitted: 0 }]),
    {
      name: "skills",
      tokens: tokens.skills,
      count: manifest.skills.length,
      truncated: manifest.skillsTruncated,
      omitted: manifest.skillsOmitted,
    },
    {
      name: "recommendedSkills",
      tokens: tokens.recommendedSkills,
      count: manifest.recommendedSkills?.length ?? 0,
      truncated: false,
      omitted: 0,
    },
    {
      name: "preferences",
      tokens: tokens.preferences,
      count: manifest.preferences.length,
      truncated: manifest.preferencesTruncated,
      omitted: manifest.preferencesOmitted,
    },
    {
      name: "profile",
      tokens: tokens.profile,
      count: manifest.profile?.length ?? 0,
      truncated: manifest.profileTruncated === true,
      omitted: manifest.profileOmitted ?? 0,
    },
    { name: "evidence", tokens: tokens.evidence, count: manifest.evidence.length, truncated: manifest.evidenceTruncated, omitted: 0 },
    { name: "mailbox", tokens: tokens.mailbox, count: manifest.mailbox.length, truncated: manifest.mailboxTruncated, omitted: 0 },
  ];
}

/** `turn.context` for one call, built from what the call is about to send. */
export async function turnContextEvent(ctx: ModelCall, attemptId: string, inspect: WorkflowInspect): Promise<TurnContext> {
  const { current, turnStepsSoFar } = ctx.step;
  const workspaceId = current.invocation.workspaceId;
  const manifest = ctx.systemPromptResult.manifest;
  const tools = ctx.descriptors.map((descriptor) => ({
    id: descriptor.id,
    tokens: defaultEstimateTokens(JSON.stringify(descriptor)),
    deferred: false,
  }));
  const view = callView(ctx);
  const history = {
    messages: view.length,
    tokens: view.reduce((sum, message) => sum + defaultEstimateTokens(message.text), 0),
    compacted: view.some((message) => message.role === "system" && EPOCH_MARKER_PATTERN.test(message.text)),
  };
  const evidence = [...(manifest?.evidence ?? []), ...(manifest?.profile ?? [])];
  const allPreferences = manifest?.preferences ?? [];
  const revisionIds = [
    ...evidence.map((entry) => entry.revisionId),
    ...allPreferences.flatMap((preference) => (preference.revisionId === undefined ? [] : [preference.revisionId])),
  ];
  const shown = revisionIds.length === 0 ? new Set<string>() : await inspect.shown(workspaceId, [...new Set(revisionIds)]);
  // A record of a kind the feed does not name is counted, not listed: one unknown kind must not lose the event.
  const listed = evidence.filter((entry) => shown.has(entry.revisionId) && isMemoryKind(entry.kind));
  // A run's own override is no record: it is listed by its key. Any other is listed when its record would be.
  const preferences = allPreferences.filter((preference) => preference.revisionId === undefined || shown.has(preference.revisionId));
  // Counted, not listed: hidden by the operator's view, of a kind the feed does not name, or past the list's cap.
  const hidden = evidence.length - Math.min(listed.length, 64) + allPreferences.length - Math.min(preferences.length, 64);
  const sections: Section[] = [
    ...(manifest === undefined ? [] : manifestSections(manifest, current.invocation.turnDevice)),
    { name: "tools", tokens: tools.reduce((sum, tool) => sum + tool.tokens, 0), count: tools.length, truncated: false, omitted: 0 },
    { name: "history", tokens: history.tokens, count: history.messages, truncated: false, omitted: 0 },
  ];
  return {
    kind: "turn.context",
    workspaceId,
    taskId: current.runId,
    runId: current.runId,
    attemptId,
    step: turnStepsSoFar + 1,
    tokenEstimate: sections.reduce((sum, section) => sum + section.tokens, 0) + (manifest?.sectionTokens.frame ?? 0),
    budgetTokens: ctx.contextBudget,
    sections,
    evidence: listed.slice(0, 64).map((entry) => ({
      recordId: entry.recordId,
      revisionId: entry.revisionId,
      kind: entry.kind as MemoryKind,
      conflict: entry.conflict === true,
      superseded: entry.superseded === true,
    })),
    preferences: preferences.slice(0, 64).map((preference) => ({
      key: preference.key.slice(0, 128),
      source: preference.source.slice(0, 64),
      conflict: preference.conflict,
      ...(preference.revisionId === undefined ? {} : { revisionId: preference.revisionId }),
    })),
    tools: tools.slice(0, 128),
    history,
    hidden,
    memoryUnavailable: manifest?.memoryUnavailable === true,
    ...(manifest?.evidenceReducedReason === undefined ? {} : { reducedReason: inspectText(manifest.evidenceReducedReason) }),
  };
}

/** Tells the feed what this call is given, when someone watches; never delays or fails the call. */
export function inspectTurnContext(ctx: ModelCall, attemptId: string): void {
  const inspect = ctx.step.scope.options.inspect;
  if (inspect === undefined || !inspect.port.active("turn.context")) return;
  void turnContextEvent(ctx, attemptId, inspect)
    .then((event) => inspect.port.emit(event))
    .catch((error: unknown) => inspect.onError?.(error));
}
