import type { TaskListRow } from "@tavi/contracts";
import { useRef, useState } from "react";

import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { ChatPeople } from "../chat/ShareChat.js";
import { isShareable, isShared, othersIn } from "../chat/shared-chat.js";
import { namesOf, useAtHome, type AtHome } from "../shell/AtHome.js";
import { useChannelNames } from "../shell/ChannelNames.js";
import { useAdmin } from "../shell/Workspace.js";

/** Whether a chat has people to say: one others are in or can be added to, and one in a chat app. */
export const hasPeople = (row: TaskListRow, home: AtHome | undefined): boolean =>
  inChatApp(row) || (home !== undefined && (isShared(row) || (isShareable(row, home.me) && home.others.length > 0)));

const inChatApp = (row: TaskListRow): boolean => row.place?.kind === "conversation" && row.channel !== undefined;

/** Who is in a chat, in the panel's Setup: at home, with the way to change it, or in its chat app, which says who may write. */
export function People({
  row,
  onChanged,
  onLeft,
  onApp,
}: {
  readonly row: TaskListRow;
  readonly onChanged: () => void;
  readonly onLeft: () => void;
  /** Opens a chat app in Settings. */
  readonly onApp: (appId: string) => void;
}) {
  const t = useT();
  const home = useAtHome();
  const admin = useAdmin();
  const channels = useChannelNames();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  if (inChatApp(row)) {
    const kind = row.channel?.kind ?? "";
    const app = channels.label(kind) ?? kind;
    return (
      <>
        <p className="muted">{t(admin ? "chatPanel.people.app" : "chatPanel.people.appOfAdmin", { app })}</p>
        {admin ? (
          <Button size="sm" onClick={() => onApp(kind)}>
            {t("chatPanel.people.openApp", { app })}
          </Button>
        ) : null}
      </>
    );
  }
  if (home === undefined) return null;
  const shared = isShared(row);
  return (
    <>
      <p>{shared ? namesOf(othersIn(row, home.me), home) : t("share.onlyYou")}</p>
      <Button
        ref={button}
        size="sm"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (!open) home.reload();
          setOpen(!open);
        }}
      >
        {t(shared ? "sessions.people" : "sessions.share")}
      </Button>
      {open ? (
        <ChatPeople
          row={row}
          home={home}
          anchor={button}
          onChanged={onChanged}
          onLeft={onLeft}
          onClose={(refocus) => {
            setOpen(false);
            if (refocus) button.current?.focus();
          }}
        />
      ) : null}
    </>
  );
}
