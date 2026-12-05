import type { ModHookInput, ModHookResult, ModNext } from "@tavi/contracts";
import { coreEnglish } from "@tavi/contracts/locales/core";
import { coreIn } from "@tavi/contracts/locales/core-server";

/**
 * `tavi.guard`'s check while it is turned on but its package (the `guard` pack's) is not installed. A person who
 * turned the guard on asked to be asked before a command that deletes or overwrites; without the guard's code nobody
 * can tell which those are, so every `sandbox.run` it would have read is asked about, or refused where nobody can
 * answer, saying why and how to add it or turn it off. Never looser than the gate beneath it.
 */
export async function guardMissingCheck(e: ModHookInput<"tool.check">, next: ModNext<"tool.check">): Promise<ModHookResult<"tool.check">> {
  const verdict = await next(e);
  if (verdict.decision === "deny") return verdict;
  // A refusal is the model's to read, in English; an ask's reason is the person's, in the workspace's language.
  if (!e.envelope.attended) return { decision: "deny", reason: coreEnglish("plugins.guard.notInstalled") };
  const locale = e.envelope.locale;
  return {
    decision: "ask",
    reason: (locale === undefined || locale === "en" ? coreEnglish : coreIn(locale))("plugins.guard.notInstalled"),
  };
}
