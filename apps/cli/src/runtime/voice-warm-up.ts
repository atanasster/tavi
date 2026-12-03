import type { InvocationContext, ModelPort, ModelTarget } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";

/**
 * A device owner's one call at start (`serve --profile device`): the model server loads its model, and its prompt
 * cache holds the system prompt a spoken turn begins with, so the first thing said after a boot does not wait for
 * either. It runs at background priority (`warm-up`), so a turn that starts first takes the model from it, and its
 * one-token answer is dropped.
 */
export interface VoiceWarmUpDependencies {
  readonly models: Pick<ModelPort, "stream">;
  /** The model a Home chat runs on now; undefined while none is set up. */
  readonly target: () => Promise<ModelTarget | undefined>;
  /** The system prompt a Home chat runs under: the workspace's own, else the voice preset. */
  readonly systemPrompt: () => Promise<string>;
  readonly workspaceId: string;
  readonly principalId: string;
  readonly now: () => string;
  readonly newId: () => string;
  readonly onDiagnostic?: (message: string, fields?: Record<string, unknown>) => void;
}

/** Makes the warm-up call; what it says is never used, and a failure is only reported. */
export async function warmVoicePrompt(deps: VoiceWarmUpDependencies, signal: AbortSignal): Promise<"warmed" | "skipped" | "failed"> {
  try {
    const target = await deps.target();
    if (target === undefined || signal.aborted) return "skipped";
    const system = await deps.systemPrompt();
    const attemptId = `warm-up-${deps.newId()}`;
    const at = deps.now();
    const context: InvocationContext = {
      workspaceId: deps.workspaceId,
      principalId: deps.principalId,
      runId: attemptId,
      caller: "voice-warm-up",
    };
    const outcome = await deps.models.stream(
      {
        connectionId: target.connectionId,
        model: target.model,
        runId: attemptId,
        attemptId,
        attemptNumber: 1,
        maxOutputTokens: 1,
        messages: [
          { id: `${attemptId}-system`, role: "system", text: system, createdAt: at },
          { id: `${attemptId}-user`, role: "user", text: "Hello.", createdAt: at },
        ],
        tools: [],
      },
      {
        // No deadline of its own: the connection's first-byte and idle timeouts bound it once it is sent.
        signal,
        onEvent: () => {},
        context,
        site: "warm-up",
      },
    );
    if (outcome.status === "completed") return "warmed";
    if (signal.aborted) return "skipped";
    deps.onDiagnostic?.("the voice warm-up call did not complete", { status: outcome.status });
    return "failed";
  } catch (error) {
    if (signal.aborted) return "skipped";
    deps.onDiagnostic?.("the voice warm-up call failed", { error: errorMessage(error) });
    return "failed";
  }
}
