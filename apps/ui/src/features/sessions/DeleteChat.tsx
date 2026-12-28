import { useState } from "react";

import { memoryTaughtPendingProvidersNote } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { translateCore, useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Confirm } from "../../ui/Confirm.js";
import { Modal } from "../../ui/Modal.js";
import { Failure } from "../../ui/Parts.js";
import { deleteChat, loadTaught } from "../chat-panel/api.js";
import { useWorkspace } from "../shell/Workspace.js";

/**
 * Asks before a chat is deleted for good, saying what goes with it. What it taught goes too, unless the box is cleared.
 * One the owner refused stays open and says why, and so does one whose memory a provider has yet to remove.
 */
export function DeleteChat({
  taskId,
  title,
  shared,
  onDeleted,
  onClose,
}: {
  readonly taskId: string;
  readonly title: string;
  /** Others at home are in it, and lose it as well. */
  readonly shared: boolean;
  readonly onDeleted: (taskId: string) => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { data } = useLoaded(() => loadTaught(client, workspaceId, taskId), [taskId]);
  const [withMemory, setWithMemory] = useState(true);
  const [refused, setRefused] = useState<string>();
  /** The chat is gone, but a memory provider still holds what it taught: which. */
  const [waits, setWaits] = useState<string>();
  // Only a count that was read says there is nothing to ask about: until then what goes is still the reader's to choose.
  const none = data !== undefined && data.count === 0 && !data.more;
  if (waits !== undefined)
    return (
      <Modal title={t("sessions.delete.done", { title })} onClose={onClose}>
        <p>{waits}</p>
        <div className="actions">
          <Button onClick={onClose}>{t("sessions.delete.close")}</Button>
        </div>
      </Modal>
    );
  return (
    <Confirm
      title={t("sessions.delete.title", { title })}
      message={
        <>
          {t("sessions.delete.goes")}
          {shared ? ` ${t("sessions.delete.shared")}` : ""} {t("sessions.delete.stays")}
        </>
      }
      action={t("sessions.delete.action")}
      working={t("sessions.delete.working")}
      onConfirm={async () => {
        setRefused(undefined);
        const answer = await deleteChat(client, workspaceId, taskId, !withMemory);
        // One deleted elsewhere meanwhile is what was asked for.
        if (answer.ok || answer.code === "NOT_FOUND") {
          onDeleted(taskId);
          const pending = answer.ok ? memoryTaughtPendingProvidersNote(answer.value.memoryWaitsFor, translateCore) : undefined;
          setWaits(pending);
          return pending === undefined;
        }
        setRefused(answer.message);
        return false;
      }}
      onClose={onClose}
    >
      {none ? null : (
        <label>
          <input type="checkbox" checked={withMemory} onChange={(event) => setWithMemory(event.target.checked)} />{" "}
          {data === undefined || data.count === 0
            ? t("sessions.delete.alsoForget")
            : t(data.count === 1 && !data.more ? "chatPanel.memory.alsoForgetOne" : "chatPanel.memory.alsoForget", {
                taught: `${String(data.count)}${data.more ? "+" : ""}`,
              })}
        </label>
      )}
      {refused === undefined ? null : <Failure>{refused}</Failure>}
    </Confirm>
  );
}
