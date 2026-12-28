import { useEffect, useRef, useState } from "react";

import type { TaskListRow } from "@tavi/contracts";

import { say } from "../../hooks/use-announce.js";
import { translateNow } from "../../lib/i18n.js";
import { rowTitle } from "../center/model.js";
import type { CanvasStore } from "../chat/store/types.js";

/**
 * Deleting a chat for good, from the list or the open chat's panel: the one asked about, and what follows once it is
 * gone. The page leaves it when it is the open one (`leave`).
 */
export function useChatDeletion(store: CanvasStore, currentTaskId: string | undefined, leave: (taskId: string) => void) {
  const [asked, setAsked] = useState<TaskListRow>();
  /** The last one deleted here: the list drops its own marks of it. */
  const [deleted, setDeleted] = useState<string>();
  /** The title of the one just deleted, until it is said: the next may be called the same. */
  const unsaid = useRef<string>(undefined);
  useEffect(() => {
    if (deleted === undefined || asked !== undefined) return;
    if (unsaid.current !== undefined) say(translateNow("sessions.delete.done", { title: unsaid.current }));
    unsaid.current = undefined;
    // The button that asked went with its chat: the keyboard goes on from the page's main part, not from its very start.
    if (document.activeElement === document.body) document.getElementById("main")?.focus();
  }, [deleted, asked]);
  return {
    asked,
    ask: setAsked,
    close: () => setAsked(undefined),
    deleted,
    onDeleted: (taskId: string): void => {
      setDeleted(taskId);
      if (asked !== undefined) unsaid.current = rowTitle(asked);
      if (taskId === currentTaskId) leave(taskId);
      else store.forget(taskId);
      void store.loadSessions(undefined, false, true);
    },
  };
}
