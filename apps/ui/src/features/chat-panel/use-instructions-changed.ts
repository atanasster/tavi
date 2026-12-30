import { useEffect, useState } from "react";

import type { Route } from "../shell/route.js";
import { markSeen, seenRevision } from "./seen.js";

/**
 * "Changed since you last looked": the
 * Setup tab and its Instructions section are marked while the chat's revision is past the one the
 * reader last looked at. The first read of a chat only notes where it
 * stands; looking at the instructions catches up.
 */
export function useInstructionsChanged(
  chatTaskId: string | undefined,
  revision: number | undefined,
  route: Route,
  /** Whether the reader has the chat's instructions in front of them: the panel is open, and they are drawn in it. */
  looking: boolean,
): boolean {
  /** What the reader last looked at, and for which chat: another chat's is never compared. */
  const [lookedAt, setLookedAt] = useState<{ readonly taskId: string; readonly revision: number | undefined }>();
  useEffect(() => {
    if (chatTaskId === undefined || revision === undefined) return;
    const seen = seenRevision(chatTaskId);
    if (seen === undefined || (route === "chat" && looking)) markSeen(chatTaskId, revision);
    setLookedAt({ taskId: chatTaskId, revision: seenRevision(chatTaskId) });
  }, [chatTaskId, revision, route, looking]);
  const lastLooked = lookedAt?.taskId === chatTaskId ? lookedAt?.revision : undefined;
  const instructionsChanged = revision !== undefined && lastLooked !== undefined && revision > lastLooked;
  return instructionsChanged;
}
