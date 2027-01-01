import type { TranscriptEntry } from "@tavi/client/browser";

/**
 * What a running turn is doing, as its own stream says (UI-23): `waiting` for the model's first word —
 * a busy local server can hold a turn for minutes before it answers — `writing` once its text streams,
 * and `working` while a tool runs. A model call has no event of its own, so a turn with nothing yet, or
 * whose last entry is a finished tool, a failover's boundary or a message sent into it, is waiting for the model.
 */
export type WorkingPhase = "waiting" | "writing" | "working";

export function workingPhase(transcript: readonly TranscriptEntry[]): WorkingPhase {
  // What the turn showed of the home stays last while it runs, and says nothing of what the turn does now.
  const last = transcript.findLast((entry) => entry.kind !== "controls");
  if (last?.kind === "text" && last.discarded !== true && last.text !== "") return "writing";
  if (last?.kind === "tool" && last.status === "running") return "working";
  return "waiting";
}
