import { Suspense, useRef, useState, type ComponentProps } from "react";

import type { TaskListRow } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import { Avatar } from "../../ui/Avatar.js";
import { Button } from "../../ui/Button.js";
import { Icon } from "../../ui/Icon.js";
import { lazyModule } from "../../ui/lazy-module.js";
import { ViewBoundary } from "../../ui/ViewBoundary.js";
import { namesOf, useAtHome, type AtHome } from "../shell/AtHome.js";
import { isShareable, isShared, othersIn, withEveryone } from "./shared-chat.js";

const sharePanel = lazyModule(() => import("./SharePanel.js").then((module) => module.SharePanel));

/**
 * The chat header's *Share*: who else is in the chat, for its own person to change, and for anyone they added to see
 * and leave. Shown on a chat that can be shared, while somebody else at home signs in to this Tavi.
 */
export function ShareChat({
  row,
  onChanged,
  onLeft,
}: {
  /** The chat on screen, as the chat list holds it. */
  readonly row: TaskListRow;
  readonly onChanged: () => void;
  readonly onLeft: () => void;
}) {
  const t = useT();
  const home = useAtHome();
  const toggle = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  if (home === undefined || !(isShared(row) || (isShareable(row, home.me) && home.others.length > 0))) return null;
  const shared = isShared(row);
  return (
    <>
      <Button
        ref={toggle}
        size="sm"
        className="share-chat"
        aria-haspopup="dialog"
        aria-expanded={open}
        {...(shared ? { "aria-label": t("share.buttonShared"), title: t("share.buttonShared") } : {})}
        onClick={() => {
          if (!open) home.reload();
          setOpen(!open);
        }}
      >
        <Icon name="users" size="sm" />
        {shared ? <PeopleInitials row={row} home={home} /> : t("share.button")}
      </Button>
      {open ? (
        <ChatPeople
          row={row}
          home={home}
          anchor={toggle}
          onChanged={onChanged}
          onLeft={onLeft}
          onClose={(refocus) => {
            setOpen(false);
            if (refocus) toggle.current?.focus();
          }}
        />
      ) : null}
    </>
  );
}

/** Who is in a chat, beside the button that asked. */
export const ChatPeople = (props: ComponentProps<typeof sharePanel.Route>) => (
  <ViewBoundary resetKey="share" what="panel" onRetry={sharePanel.retry}>
    <Suspense fallback={null}>
      <sharePanel.Route {...props} />
    </Suspense>
  </ViewBoundary>
);

/** How many initials a chat shows before it counts the rest. */
const INITIALS = 3;

/** The initials of everybody in a shared chat but the reader, or a house for everyone at home; said in words, too. */
function PeopleInitials({ row, home }: { readonly row: TaskListRow; readonly home: AtHome }) {
  const t = useT();
  if (withEveryone(row))
    return (
      <span className="people-initials" role="img" aria-label={t("share.everyone")} title={t("share.everyone")}>
        <Icon name="house" size="sm" />
      </span>
    );
  const others = othersIn(row, home.me);
  const said = namesOf(others, home);
  const rest = others.length - INITIALS;
  return (
    <span className="people-initials" role="img" aria-label={said} title={said}>
      {others.slice(0, INITIALS).map((principal) => (
        <Avatar key={principal} name={home.nameOf(principal)} />
      ))}
      {rest > 0 ? <span className="meta-sm">+{rest}</span> : null}
    </span>
  );
}
