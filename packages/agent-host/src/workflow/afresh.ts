import { AsyncLocalStorageProviderSingleton } from "@langchain/core/singletons";
import { Overwrite } from "@langchain/langgraph";
import { trustedLabel } from "@tavi/contracts";

import type { CompiledWorkflowGraph } from "./graph.js";
import { pendingInterruptOf } from "./interrupts.js";
import type { WorkflowScope } from "./scope.js";
import type { TurnSupport } from "./turns.js";

/**
 * Has a chat go on as a new one would, in the same chat: the model reads nothing of what came before, so nothing of it
 * steers the chat, and what the chat had read from outside is let go of with it. This is no fold: a fold carries a
 * summary over, and so keeps the context label. The saved turns are not touched.
 *
 * It is one checkpoint, written over the last, so a crash leaves the one or the other. The counts of steps and tool
 * calls go on: a call's effect is kept under its step (`roundEffectKey`), and an earlier one must never answer for a new.
 */
export function createBeginAfresh(
  scope: Pick<WorkflowScope, "options" | "inFlight"> & Pick<TurnSupport, "serialize"> & { readonly compiled: CompiledWorkflowGraph },
) {
  const { compiled, inFlight, options, serialize } = scope;
  return async ({ taskId, after }: { readonly taskId: string; readonly after: string }): Promise<boolean> => {
    // Something runs there, or waits to: the chat is in use, and whoever asks may be what that waits for.
    if (inFlight.has(taskId)) return false;
    return await serialize(taskId, async () => {
      const task = await options.tasks.get(taskId);
      const latest = await options.tasks.latestAdmission(taskId);
      // Judged by a turn that is no longer the last, or that has not ended.
      if (task === undefined || latest?.admissionId !== after || latest.result === null || latest.result.status === "waiting") return false;
      const config = { configurable: { thread_id: task.threadId } };
      // As a graph's run (`invokeGraph`): begun from a tool of another chat's turn, it takes none of that turn's configuration.
      return await AsyncLocalStorageProviderSingleton.runWithConfig(
        {},
        async () => {
          const state = await compiled.getState(config);
          const held = state.values as { readonly conversation?: readonly unknown[] } | undefined;
          if (held?.conversation === undefined || pendingInterruptOf(state) !== undefined) return false;
          await options.onBeginAfresh?.(taskId, latest.updatedAt);
          await compiled.updateState(
            config,
            {
              conversation: new Overwrite([]),
              contextLabel: new Overwrite(trustedLabel("public")),
              turnReadLabel: trustedLabel("public"),
              knownUrls: new Overwrite([]),
              modelUrls: new Overwrite([]),
              typedPages: new Overwrite([]),
              signedInBrowserApproved: new Overwrite(false),
              turnSteers: [],
              firstCalls: [],
              settling: null,
              pendingToolCalls: [],
              toolDisclosureRequired: false,
              discoveredToolIds: [],
              routedToolIds: [],
              denials: {},
              approvals: {},
              gateVerdicts: {},
            },
            // The last node: nothing is left to run after it.
            "finalize",
          );
          return true;
        },
        true,
      );
    });
  };
}
