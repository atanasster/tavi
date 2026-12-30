import type { TaskListRow } from "@tavi/contracts";
import { useEffect, useId, useRef, useState } from "react";

import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Modal } from "../../ui/Modal.js";
import { rowTitle } from "../center/model.js";
import { deleteChat } from "../chat-panel/api.js";
import { isShared } from "../chat/shared-chat.js";
import { useWorkspace } from "../shell/Workspace.js";

interface Going {
  /** How many are over with, deleted or refused. */
  readonly done: number;
  readonly deleted: number;
  /** Why each that was refused is still there. */
  readonly refused: readonly { readonly taskId: string; readonly title: string; readonly why: string }[];
  /** Who has yet to remove what the chats taught. */
  readonly waits: ReadonlySet<string>;
  readonly over: boolean;
}

/**
 * Deletes several chats for good, one after another, for each is stopped first: asked once, then how far it is, and in the
 * end which were refused and why. Stopped halfway, what is deleted is deleted and the rest stays.
 */
export function DeleteChats({
  rows,
  staying,
  onDeleted,
  onClose,
}: {
  /** Those that go. */
  readonly rows: readonly TaskListRow[];
  /** How many were ticked beside them, and are not the reader's to delete. */
  readonly staying: number;
  readonly onDeleted: (taskId: string) => void;
  /** With how many are gone. */
  readonly onClose: (deleted: number) => void;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const messageId = useId();
  /** As they were when it began: a chat that is gone leaves the list, and this goes on. */
  const [asked] = useState(rows);
  const [withMemory, setWithMemory] = useState(true);
  const [going, setGoing] = useState<Going>();
  const [stops, setStops] = useState(false);
  const stopped = useRef(false);
  useEffect(
    () => () => {
      stopped.current = true;
    },
    [],
  );
  const count = asked.length;
  const last = useRef<HTMLButtonElement>(null);
  const isOver = going?.over;
  // Each part takes the button before it away: the keyboard is on the one in its place.
  useEffect(() => {
    if (isOver !== undefined) last.current?.focus();
  }, [isOver]);
  const run = async (): Promise<void> => {
    stopped.current = false;
    let now: Going = { done: 0, deleted: 0, refused: [], waits: new Set(), over: false };
    setGoing(now);
    for (const row of asked) {
      if (stopped.current) break;
      const { taskId } = row;
      const answer = await deleteChat(client, workspaceId, taskId, !withMemory);
      // One deleted elsewhere meanwhile is what was asked for.
      const isGone = answer.ok || answer.code === "NOT_FOUND";
      now = {
        ...now,
        done: now.done + 1,
        deleted: now.deleted + (isGone ? 1 : 0),
        refused: isGone || answer.ok ? now.refused : [...now.refused, { taskId, title: rowTitle(row), why: answer.message }],
        waits: new Set([...now.waits, ...(answer.ok ? (answer.value.memoryWaitsFor ?? []) : [])]),
      };
      setGoing(now);
      if (isGone) onDeleted(taskId);
    }
    if (now.refused.length === 0 && now.waits.size === 0) onClose(now.deleted);
    else setGoing({ ...now, over: true });
  };
  const title = t("sessions.deleteMany.title", { count });
  /** In the dialog from the start, and its first part: what comes into it is read out, how far it is and then how it ended. */
  const status = (
    <div role="status">
      {going === undefined ? null : going.over ? (
        <>
          <span className="visually-hidden">{t("sessions.deleteMany.done", { count: going.deleted })}</span>
          {going.waits.size === 0 ? null : (
            <p>{t("sessions.deleteMany.waits", { count: going.waits.size, providers: [...going.waits].join(", ") })}</p>
          )}
          {going.refused.length === 0 ? null : <p>{t("sessions.deleteMany.refused", { count: going.refused.length })}</p>}
        </>
      ) : (
        <p>{stops ? t("sessions.deleteMany.stopping") : t("sessions.deleteMany.progress", { done: going.done, count })}</p>
      )}
    </div>
  );
  if (going === undefined)
    return (
      <Modal title={title} describedBy={messageId} onClose={() => onClose(0)}>
        {status}
        <p id={messageId}>
          {t("sessions.deleteMany.goes")}
          {asked.some(isShared) ? ` ${t("sessions.deleteMany.shared")}` : ""} {t("sessions.delete.stays")}
        </p>
        {staying === 0 ? null : <p>{t("sessions.deleteMany.staying", { count: staying })}</p>}
        <label>
          <input type="checkbox" checked={withMemory} onChange={(event) => setWithMemory(event.target.checked)} />{" "}
          {t("sessions.deleteMany.alsoForget")}
        </label>
        <div className="actions">
          <Button variant="ghost" onClick={() => onClose(0)}>
            {t("ui.confirm.cancel")}
          </Button>
          <Button variant="destructive" onClick={() => void run()}>
            {t("sessions.deleteMany.action", { count })}
          </Button>
        </div>
      </Modal>
    );
  const { done, deleted, refused, over } = going;
  return (
    <Modal title={over ? t("sessions.deleteMany.done", { count: deleted }) : title} busy={!over} onClose={() => onClose(deleted)}>
      {status}
      {over ? null : (
        <progress className="delete-progress" max={count} value={done} aria-label={t("sessions.deleteMany.progress", { done, count })} />
      )}
      {refused.length === 0 ? null : (
        <ul>
          {refused.map(({ taskId, title: name, why }) => (
            <li key={taskId}>
              {name}: {why}
            </li>
          ))}
        </ul>
      )}
      <div className="actions">
        {over ? (
          <Button ref={last} onClick={() => onClose(deleted)}>
            {t("sessions.delete.close")}
          </Button>
        ) : (
          <Button
            ref={last}
            variant="ghost"
            busy={stops}
            onClick={() => {
              stopped.current = true;
              setStops(true);
            }}
          >
            {t("sessions.deleteMany.stop")}
          </Button>
        )}
      </div>
    </Modal>
  );
}
