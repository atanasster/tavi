import type { TaskListRow } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import { Avatar } from "../../ui/Avatar.js";
import { Icon, type IconName } from "../../ui/Icon.js";
import { othersIn, withEveryone } from "../chat/shared-chat.js";
import { namesOf, useAtHome } from "../shell/AtHome.js";
import { usePerson } from "../shell/Workspace.js";
import { ChosenIcon } from "./ChosenIcon.js";

/**
 * A chat's picture: the one its person gave it, else one that says what kind of chat it is. Either way it is a square
 * for a chat with Tavi and a circle for people, and what its kind says in words is said. A chat's title is beside it.
 */
export function ChatIcon({ row, title, chosen = true }: ChatIconProps) {
  const t = useT();
  const me = usePerson();
  const home = useAtHome();
  const icon = chosen ? row.icon : undefined;
  if (row.section === "people")
    return icon === undefined ? (
      <span className="session-icon session-icon-people">
        <Avatar name={title} />
      </span>
    ) : (
      <ChosenIcon icon={icon} round />
    );
  if (row.section === "shared") {
    const everyone = withEveryone(row);
    const others = othersIn(row, me);
    const said = everyone ? t("share.everyone") : home === undefined ? t("sessions.section.shared") : namesOf(others, home);
    const first = others[0];
    if (icon !== undefined)
      return (
        <ChosenIcon icon={icon} round>
          <span className="visually-hidden">{said}</span>
        </ChosenIcon>
      );
    return (
      <span className="session-icon session-icon-people" role="img" aria-label={said} title={said}>
        {everyone || home === undefined || first === undefined ? <Icon name="users" size="sm" /> : <Avatar name={home.nameOf(first)} />}
      </span>
    );
  }
  const unremembered = row.memoryMode === "private" ? <span className="visually-hidden">{t("sessions.private")}</span> : null;
  if (icon !== undefined) return <ChosenIcon icon={icon}>{unremembered}</ChosenIcon>;
  return (
    <span className={`session-icon session-icon-${row.section === "home" ? "home" : row.section === "automatic" ? "automatic" : "chat"}`}>
      <Icon name={kindIcon(row)} size="sm" />
      {unremembered}
    </span>
  );
}

interface ChatIconProps {
  readonly row: TaskListRow;
  readonly title: string;
  /** False draws the one of its kind, whatever its person chose. */
  readonly chosen?: boolean;
}

/** The picture of a chat before it is listed. */
export const NewChatIcon = () => (
  <span className="session-icon session-icon-chat">
    <Icon name="message" size="sm" />
  </span>
);

const kindIcon = (row: TaskListRow): IconName =>
  row.section === "home" ? "house" : row.section === "automatic" ? "calendar" : row.memoryMode === "private" ? "ghost" : "message";
