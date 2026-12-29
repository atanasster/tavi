import { useLoaded } from "../../hooks/use-loaded.js";
import { useOpenError } from "../../hooks/use-action.js";
import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Empty } from "../../ui/Empty.js";
import { Failure, Pending } from "../../ui/Parts.js";
import { listEveryChatNote } from "../chat-panel/api.js";
import { useWorkspace } from "../shell/Workspace.js";
import { recordTitle } from "./memory-model.js";
import { useChatTitle } from "./ReminderRows.js";

/**
 * Every chat's notes in one list: notes the
 * reader keeps for one chat each, which the page that lists memory by scope
 * does not show. Each opens its chat's panel, where it is edited.
 */
export function ChatNotesAcrossChats({ onOpen }: { readonly onOpen: (taskId: string) => Promise<void> }) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { data, error } = useLoaded(() => listEveryChatNote(client, workspaceId));
  const { openError: failure, open } = useOpenError();
  const notes = data?.records ?? [];
  return (
    <section className="chat-notes" aria-labelledby="chat-notes-title">
      <h2 id="chat-notes-title">{t("center.notes.title")}</h2>
      <p className="settings-description">{t("center.notes.description")}</p>
      {data === undefined ? (
        <Pending error={error} />
      ) : notes.length === 0 ? (
        <Empty>{t("center.notes.empty")}</Empty>
      ) : (
        <ul className="chat-notes-list list-reset">
          {notes.map((record) => {
            const taskId = record.target.slice("chat:".length);
            return (
              <li key={record.recordId}>
                <span className="chat-note">
                  {recordTitle(record)}
                  {record.status === "proposed" ? <span className="muted">{t("center.notes.proposed")}</span> : null}
                </span>
                <Button variant="ghost" size="sm" onClick={() => open(t("center.notes.chat", { task: taskId }), () => onOpen(taskId))}>
                  <ChatName taskId={taskId} /> →
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {data?.more === true ? <Empty>{t("center.notes.more")}</Empty> : null}
      <Failure message={failure} />
    </section>
  );
}

/** A chat's name, read once per page (`chatTitle`); the id until it answers. */
function ChatName({ taskId }: { readonly taskId: string }) {
  const { client } = useWorkspace();
  return <>{useChatTitle(client, taskId) ?? taskId}</>;
}
