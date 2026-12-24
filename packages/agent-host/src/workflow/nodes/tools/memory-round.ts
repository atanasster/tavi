import type { WorkflowMessage } from "@tavi/contracts";

const LOOKUPS: ReadonlySet<string> = new Set(["memory.search", "memory.get", "memory.list"]);

/** A proposal refused for how it was written, which the model can write again. */
const refusedAsWritten = (result: WorkflowMessage): boolean =>
  result.toolName === "memory.propose" && (result.output as { readonly error?: unknown } | null | undefined)?.error === "INVALID_INPUT";

/**
 * Whether the turn's last calls did nothing yet but read memory, or propose one that was refused as written. A spoken
 * turn that ends there says "I will remember" of something it did not save. Any other call among them has done
 * something to answer for, so the turn ends as it would.
 */
export function memoryRoundUnfinished(conversation: readonly WorkflowMessage[]): boolean {
  const results = conversation
    .slice(conversation.findLastIndex((message) => message.role === "assistant") + 1)
    .filter((message) => message.role === "tool");
  return results.length > 0 && results.every((result) => LOOKUPS.has(result.toolName ?? "") || refusedAsWritten(result));
}
