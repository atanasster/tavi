import { useEffect, useRef } from "react";

import { listedChat } from "../chat/shared-chat.js";
import type { CanvasState, CanvasStore } from "../chat/store/types.js";

/** What is said in the chat on screen is read as it comes; once each, so that it can be marked unread while it is open. */
export function useMarkedRead(store: CanvasStore, state: CanvasState, taskId: string | undefined): void {
  const read = useRef<string>(undefined);
  const row = listedChat(state, taskId);
  useEffect(() => {
    if (row?.place === undefined) return;
    const said = `${row.taskId}|${row.updatedAt}`;
    const isRead = read.current === said;
    read.current = said;
    if (isRead || row.unread !== true) return;
    void store.mark([row.place], { read: true, upTo: row.updatedAt });
  }, [store, row]);
}
