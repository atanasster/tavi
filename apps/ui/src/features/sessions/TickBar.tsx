import type { SidebarChange, SidebarPlace, TaskListRow } from "@tavi/contracts";
import { useEffect, useRef, useState } from "react";

import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { DeleteChats } from "./DeleteChats.js";
import { rowActs } from "./row-acts.js";
import { placeOf, rowKeyOf, useRowReader } from "./RowMenu.js";
import type { Listed } from "./sidebar-layout.js";
import type { RowActions } from "./SidebarRow.js";
import type { RowUndo } from "./use-row-deeds.js";

/** The places of `items`, whose marks they are; a row on no list has none. */
const placesOf = (items: readonly Listed[]): readonly SidebarPlace[] => items.map(placeOf).filter((place) => place !== undefined);
const marksOf = (item: Listed) => (item.kind === "device" ? item.device : item.row);

/** What is done with the rows ticked on a section's own page: marks on all of them at once, and deleting those that may be. */
export function TickBar({
  items,
  ticked,
  actions: { mark, deeds },
  onTick,
  onDeleted,
  onDone,
}: {
  /** Every row there is to tick. */
  readonly items: readonly Listed[];
  readonly ticked: readonly Listed[];
  readonly actions: RowActions;
  readonly onTick: (items: readonly Listed[]) => void;
  readonly onDeleted: (taskId: string) => void;
  /** Back to the list as it was. */
  readonly onDone: () => void;
}) {
  const t = useT();
  const reader = useRowReader();
  const [deleting, setDeleting] = useState<{ readonly rows: readonly TaskListRow[]; readonly staying: number }>();
  const count = ticked.length;
  const places = placesOf(ticked);
  const chats = ticked.filter(({ kind }) => kind === "chat");
  // A device's chat is unread only while its last turn failed: any other has nothing to mark.
  const readable = placesOf(chats.filter(({ row }) => row?.deviceId === undefined || row.unread === true));
  const gone = chats.flatMap((item) => (item.row !== undefined && rowActs(item, reader).flat().includes("delete") ? [item.row] : []));
  const isAway = (item: Listed): boolean => marksOf(item).archived === true;
  const away = ticked.filter(isAway);
  const bar = useRef<HTMLDivElement>(null);
  // What was pressed is gone or has nothing to do once it is done: the keyboard goes on from the bar, here and below.
  const isAsking = deleting !== undefined;
  useEffect(() => {
    if (!isAsking) bar.current?.focus();
  }, [isAsking]);
  const untick = (): void => {
    onTick([]);
    bar.current?.focus();
  };
  /** Marks them; `back` undoes it for as many as were kept, where not all were. */
  const markAll = async (which: readonly SidebarPlace[], change: SidebarChange, back?: (kept: number) => RowUndo): Promise<void> => {
    const kept = await mark(which, change);
    if (kept > 0 && kept < which.length) deeds.say(t("sessions.many.partly", { count: kept }), back?.(kept));
  };
  const set = (change: SidebarChange): void => {
    void markAll(readable, change);
    untick();
  };
  const listed = ticked.filter((item) => !isAway(item) && placeOf(item) !== undefined);
  const pinnedAlready = listed.filter((item) => marksOf(item).pinned === true);
  const pin = (pinned: boolean): void => {
    const which = placesOf(pinned ? listed.filter((item) => marksOf(item).pinned !== true) : pinnedAlready);
    void markAll(which, { pinned });
    untick();
    deeds.say(t(pinned ? "sessions.many.pinned" : "sessions.many.unpinned", { count: which.length }));
  };
  const archive = (archived: boolean): void => {
    const moved = ticked.filter((item) => isAway(item) !== archived && placeOf(item) !== undefined);
    const which = placesOf(moved);
    const back = (kept: number): RowUndo => ({
      undo: () => {
        const pinned = placesOf(moved.slice(0, kept).filter((item) => marksOf(item).pinned === true));
        void markAll(which.slice(0, kept), { archived: !archived });
        if (archived && pinned.length > 0) void markAll(pinned, { pinned: true });
      },
      rowKey: moved[0] === undefined ? "" : rowKeyOf(moved[0]),
      within: document.getElementById("main"),
    });
    void markAll(which, { archived }, back);
    untick();
    deeds.say(t(archived ? "sessions.many.archived" : "sessions.many.back", { count: which.length }), back(which.length));
  };
  return (
    <div ref={bar} className="tick-bar" role="group" tabIndex={-1} aria-label={t("sessions.many.label")}>
      <span role="status">{t("sessions.many.count", { count })}</span>
      <Button size="sm" variant="ghost" onClick={() => onTick(count === items.length ? [] : items)}>
        {t(count === items.length && count > 0 ? "sessions.many.none" : "sessions.many.all")}
      </Button>
      {listed.length > pinnedAlready.length || count === 0 ? (
        <Button size="sm" disabled={count === 0} onClick={() => pin(true)}>
          {t("sessions.pin")}
        </Button>
      ) : null}
      {pinnedAlready.length === 0 ? null : (
        <Button size="sm" onClick={() => pin(false)}>
          {t("sessions.unpin")}
        </Button>
      )}
      {count > away.length || count === 0 ? (
        <Button size="sm" disabled={places.length === 0} onClick={() => archive(true)}>
          {t("sessions.archive")}
        </Button>
      ) : null}
      {away.length === 0 ? null : (
        <Button size="sm" onClick={() => archive(false)}>
          {t("sessions.unarchive")}
        </Button>
      )}
      <Button size="sm" disabled={readable.length === 0} onClick={() => set({ read: true })}>
        {t("sessions.markRead")}
      </Button>
      <Button size="sm" disabled={readable.length === 0} onClick={() => set({ read: false })}>
        {t("sessions.markUnread")}
      </Button>
      <Button
        size="sm"
        variant="destructive"
        disabled={gone.length === 0}
        onClick={() => setDeleting({ rows: gone, staying: count - gone.length })}
      >
        {t("sessions.many.delete")}
      </Button>
      <Button size="sm" variant="ghost" onClick={onDone}>
        {t("sessions.many.done")}
      </Button>
      {deleting === undefined ? null : (
        <DeleteChats
          {...deleting}
          onDeleted={onDeleted}
          onClose={(deleted) => {
            setDeleting(undefined);
            if (deleted === 0) return;
            onTick([]);
            deeds.say(t("sessions.deleteMany.done", { count: deleted }));
          }}
        />
      )}
    </div>
  );
}
