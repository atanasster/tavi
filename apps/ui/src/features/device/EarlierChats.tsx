import { useT } from "../../lib/i18n.js";
import { Failure, LoadMore, Pending } from "../../ui/Parts.js";
import { when } from "../../lib/time.js";
import { rowTitle } from "../center/model.js";
import { useChatPages } from "../sessions/use-chat-pages.js";
import { AppLink } from "../shell/AppLink.js";
import { taskPath } from "../shell/route.js";
import { useTimeZone } from "../shell/Workspace.js";

/** The other chats of a device: a new one begins after it was left alone for a while. */
export function EarlierChats({
  id,
  shown,
  onOpen,
}: {
  readonly id: string;
  /** The chat this stands beside. */
  readonly shown: string;
  readonly onOpen: (taskId: string) => void;
}) {
  const t = useT();
  const timeZone = useTimeZone();
  const { rows, error, busy, more } = useChatPages({ of: { kind: "device", id }, archived: "any" }, shown);
  const others = rows?.filter(({ taskId }) => taskId !== shown);
  return (
    <>
      {error === undefined ? null : <Failure alert={false}>{error}</Failure>}
      {others === undefined ? (
        error === undefined ? (
          <Pending label={t("sessions.loading")} />
        ) : null
      ) : others.length === 0 ? (
        <p className="muted">{t("device.earlier.none")}</p>
      ) : (
        <ul className="device-chats">
          {others.map((row) => (
            <li key={row.taskId}>
              <AppLink href={taskPath(row.taskId)} onFollow={() => onOpen(row.taskId)}>
                {rowTitle(row)}
              </AppLink>{" "}
              <span className="muted">{when(row.updatedAt, timeZone)}</span>
            </li>
          ))}
        </ul>
      )}
      {more === undefined ? null : <LoadMore busy={busy} onLoad={more} label={t("sessions.loadOlder")} />}
    </>
  );
}
