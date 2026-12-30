import { type SidebarChange, type SidebarPlace, type TaskListFilters, TaskListResultSchema, type TaskListRow } from "@tavi/contracts";
import { useEffect, useRef, useState } from "react";

import { loadPatiently, read } from "../../lib/ipc.js";
import { appendPage, refreshFirstPage, useOlderPage, type Paged } from "../../lib/paging.js";
import { isAmong, markedRow } from "../chat/store/sessions.js";
import { useWorkspace } from "../shell/Workspace.js";

const keyOf = (row: TaskListRow): string => row.taskId;

/**
 * The chats `filters` finds, a page at a time: a search, or all of one section. Read again as `moved` changes, which the
 * sidebar's own list does every few seconds, without losing the older pages. Undefined `filters` ask nothing.
 */
export function useChatPages(filters: TaskListFilters | undefined, moved: unknown) {
  const { client, workspaceId } = useWorkspace();
  const key = filters === undefined ? undefined : JSON.stringify(filters);
  /** What the pages are in the order of. */
  const dateOf = (row: TaskListRow): string => (filters?.order === "created" ? row.createdAt : row.updatedAt);
  const [held, setHeld] = useState<{ readonly key: string; readonly pages: Paged<TaskListRow> }>();
  const [error, setError] = useState<string>();
  /** Which list is wanted: an answer for one before it is dropped. */
  const wanted = useRef(0);
  const asked = useRef<string>(undefined);
  const { busy, load } = useOlderPage(wanted);
  /** The marks being saved: a page read meanwhile may not have them yet. */
  const saving = useRef(new Set<(row: TaskListRow) => TaskListRow>());
  const [again, setAgain] = useState(0);
  const page = async (cursor?: string) => {
    const answer = await read(
      client,
      "tasks",
      { ...filters, action: "list", workspaceId, ...(cursor === undefined ? {} : { cursor }) },
      TaskListResultSchema,
    );
    if (!answer.ok) return answer;
    const items = answer.value.rows.map((row) => [...saving.current].reduce((now, marked) => marked(now), row));
    return { ok: true as const, value: { items, nextCursor: answer.value.nextCursor } };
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
  }, [client, workspaceId, key, moved, again]);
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
    /**
     * Shows a mark on the rows held at once; the older pages are not read again for it. Once `kept` says that not all of
     * it was, the list is read from its start.
     */
    marked: async (places: readonly SidebarPlace[], what: SidebarChange, kept: Promise<number>): Promise<number> => {
      const marked = (row: TaskListRow): TaskListRow => (isAmong(places, row.place) ? markedRow(row, what) : row);
      saving.current.add(marked);
      change((rows) => rows.map(marked));
      const count = await kept;
      saving.current.delete(marked);
      if (count < places.length) {
        setHeld(undefined);
        setAgain((times) => times + 1);
      }
      return count;
    },
    without: (taskId: string) => change((rows) => rows.filter((row) => row.taskId !== taskId)),
  };
}
