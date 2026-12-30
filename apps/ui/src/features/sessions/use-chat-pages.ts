import { type SidebarChange, type SidebarPlace, type TaskListFilters, TaskListResultSchema, type TaskListRow } from "@tavi/contracts";
import { useEffect, useRef, useState } from "react";

import { loadPatiently, read } from "../../lib/ipc.js";
import { appendPage, refreshFirstPage, useOlderPage, type Paged } from "../../lib/paging.js";
import { isAmong, markedRow } from "../chat/store/sessions.js";
import { useWorkspace } from "../shell/Workspace.js";

const keyOf = (row: TaskListRow): string => row.taskId;
const dateOf = (row: TaskListRow): string => row.updatedAt;

/**
 * The chats `filters` finds, a page at a time: a search, or all of one section. Read again as `moved` changes, which the
 * sidebar's own list does every few seconds, without losing the older pages. Undefined `filters` ask nothing.
 */
export function useChatPages(filters: TaskListFilters | undefined, moved: unknown) {
  const { client, workspaceId } = useWorkspace();
  const key = filters === undefined ? undefined : JSON.stringify(filters);
  const [held, setHeld] = useState<{ readonly key: string; readonly pages: Paged<TaskListRow> }>();
  const [error, setError] = useState<string>();
  /** Which list is wanted: an answer for one before it is dropped. */
  const wanted = useRef(0);
  const asked = useRef<string>(undefined);
  const { busy, load } = useOlderPage(wanted);
  const page = async (cursor?: string) => {
    const answer = await read(
      client,
      "tasks",
      { ...filters, action: "list", workspaceId, ...(cursor === undefined ? {} : { cursor }) },
      TaskListResultSchema,
    );
    return answer.ok ? { ok: true as const, value: { items: answer.value.rows, nextCursor: answer.value.nextCursor } } : answer;
  };
  useEffect(() => {
    if (asked.current !== key) wanted.current += 1;
    asked.current = key;
    if (key === undefined) return undefined;
    let current = true;
    void loadPatiently(() => page()).then((answer) => {
      if (!current) return;
      setError(answer.ok ? undefined : answer.message);
      if (answer.ok)
        setHeld((before) => ({
          key,
          pages: refreshFirstPage(before?.key === key ? before.pages : undefined, answer.value, keyOf, dateOf),
        }));
    });
    return () => {
      current = false;
    };
    // The filters are read through their key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, workspaceId, key, moved]);
  const pages = held?.key === key ? held?.pages : undefined;
  const change = (to: (rows: readonly TaskListRow[]) => readonly TaskListRow[]): void =>
    setHeld((before) => (before === undefined ? before : { ...before, pages: { ...before.pages, items: to(before.pages.items) } }));
  return {
    /** Undefined until the first page is here. */
    rows: pages?.items,
    error,
    busy,
    more:
      pages?.nextCursor === undefined
        ? undefined
        : () =>
            load(
              pages.nextCursor,
              page,
              (next) =>
                setHeld((before) =>
                  before === undefined || before.key !== key ? before : { ...before, pages: appendPage(before.pages, next, keyOf) },
                ),
              setError,
            ),
    /** Shows a mark on the rows held at once; the older pages are not read again for it. */
    marked: (places: readonly SidebarPlace[], what: SidebarChange) =>
      change((rows) => rows.map((row) => (isAmong(places, row.place) ? markedRow(row, what) : row))),
    without: (taskId: string) => change((rows) => rows.filter((row) => row.taskId !== taskId)),
  };
}
