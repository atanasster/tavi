import { useId, useRef, useState } from "react";

import { ChatPeopleAnswerSchema, EVERYONE_AT_HOME, type TaskListRow } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import { read } from "../../lib/ipc.js";
import { Avatar } from "../../ui/Avatar.js";
import { Button } from "../../ui/Button.js";
import { Icon } from "../../ui/Icon.js";
import { Failure } from "../../ui/Parts.js";
import { Popover } from "../../ui/Popover.js";
import { namesOf, useAtHome, type AtHome } from "../shell/AtHome.js";
import { useWorkspace } from "../shell/Workspace.js";
import { isShareable, isShared, othersIn, withEveryone } from "./shared-chat.js";

/** What the owner is asked about who is in a chat. */
type Ask = { readonly action: "share"; readonly with: string[] } | { readonly action: "unshare"; readonly from?: string[] };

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
        <SharePanel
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

/** How many initials a chat shows before it counts the rest. */
const INITIALS = 3;

/** The initials of everybody in a shared chat but the reader, or a house for everyone at home; said in words, too. */
export function PeopleInitials({ row, home }: { readonly row: TaskListRow; readonly home: AtHome }) {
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

function SharePanel({
  row,
  home,
  anchor,
  onChanged,
  onLeft,
  onClose,
}: {
  readonly row: TaskListRow;
  readonly home: AtHome;
  readonly anchor: React.RefObject<HTMLButtonElement | null>;
  readonly onChanged: () => void;
  readonly onLeft: () => void;
  readonly onClose: (refocus: boolean) => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const titleId = useId();
  const changeId = useId();
  const mine = row.principalId === home.me;
  const members = row.members ?? [];
  /** Who is ticked, once that is not who is in the chat. */
  const [picked, setPicked] = useState<readonly string[]>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const ticked = picked ?? members;
  const everyone = ticked.includes(EVERYONE_AT_HOME);
  const added = ticked.filter((principal) => !members.includes(principal));
  const removed = members.filter((principal) => !ticked.includes(principal));
  const flip = (principal: string): void =>
    setPicked(ticked.includes(principal) ? ticked.filter((one) => one !== principal) : [...ticked, principal]);

  /** Each request in turn; the first one refused ends it, said here. What went through before it stands. */
  const send = async (asks: readonly (Ask | { readonly action: "leave" })[]): Promise<boolean> => {
    setBusy(true);
    setFailure(undefined);
    let refused: string | undefined;
    for (const ask of asks) {
      const answer = await read(client, "tasks", { ...ask, taskId: row.taskId }, ChatPeopleAnswerSchema);
      if (answer.ok) continue;
      refused = answer.message;
      break;
    }
    setBusy(false);
    setFailure(refused);
    onChanged();
    return refused === undefined;
  };
  const save = async (): Promise<void> => {
    // Added first: a chat that goes from everyone to a few is never nobody's in between.
    const done = await send([
      ...(added.length === 0 ? [] : [{ action: "share" as const, with: [...added] }]),
      ...(removed.length === 0 ? [] : [{ action: "unshare" as const, from: [...removed] }]),
    ]);
    if (done) onClose(true);
  };
  const leave = async (): Promise<void> => {
    if (await send([{ action: "leave" }])) onLeft();
  };
  // Somebody who may be ticked: everyone with an account, and one still in the chat without it.
  const people = [...new Set([...home.others.map(({ principalId }) => principalId), ...members])].filter(
    (principal) => principal !== EVERYONE_AT_HOME && principal !== home.me,
  );
  const inIt = othersIn(row, home.me).filter((principal) => principal !== EVERYONE_AT_HOME);
  return (
    <Popover
      className="share-panel"
      labelledBy={titleId}
      anchor={anchor}
      anchoring={{ placement: "bottom", align: "end" }}
      deps={[mine, people.length, added.length, removed.length, failure]}
      initialFocus="input, button"
      onClose={(by) => onClose(by === "escape")}
    >
      <h2 id={titleId}>{t(mine ? "share.title" : "share.titleShared")}</h2>
      <p className="muted">{t(mine ? "share.intro" : "share.introShared")}</p>
      {mine ? (
        <ul className="share-people list-reset">
          <PersonTick
            icon={<Icon name="house" size="sm" />}
            name={t("share.everyone")}
            on={everyone}
            disabled={busy}
            onFlip={() => flip(EVERYONE_AT_HOME)}
          />
          {people.map((principal) => (
            <PersonTick
              key={principal}
              icon={<Avatar name={home.nameOf(principal)} />}
              name={home.nameOf(principal)}
              on={everyone || ticked.includes(principal)}
              // With everyone at home in it, nobody is left to add, and one alone cannot be taken out.
              disabled={busy || everyone}
              onFlip={() => flip(principal)}
            />
          ))}
        </ul>
      ) : (
        <ul className="share-people list-reset">
          {withEveryone(row) ? (
            <li className="share-person">
              <Icon name="house" size="sm" />
              <span>{t("share.everyone")}</span>
            </li>
          ) : null}
          {inIt.map((principal) => (
            <li key={principal} className="share-person">
              <Avatar name={home.nameOf(principal)} />
              <span>{home.nameOf(principal)}</span>
              {principal === row.principalId ? <span className="meta-sm">{t("share.owner")}</span> : null}
            </li>
          ))}
        </ul>
      )}
      <p className="share-memory">{t("share.memory")}</p>
      {added.length > 0 || removed.length > 0 ? (
        <div className="share-change">
          <div id={changeId}>
            {added.length === 0 ? null : (
              <p>
                {everyone && !members.includes(EVERYONE_AT_HOME)
                  ? t("share.add.everyone")
                  : t("share.add.people", { people: namesOf(added, home) })}
              </p>
            )}
            {removed.length === 0 ? null : (
              <p>
                {removed.includes(EVERYONE_AT_HOME)
                  ? t("share.remove.everyone")
                  : t("share.remove.people", { people: namesOf(removed, home) })}
              </p>
            )}
          </div>
          <div className="actions">
            <Button variant="primary" size="sm" disabled={busy} aria-describedby={changeId} onClick={() => void save()}>
              {t(added.length > 0 ? "share.add.confirm" : "share.remove.confirm")}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setPicked(undefined)}>
              {t("share.cancel")}
            </Button>
          </div>
        </div>
      ) : mine && members.length > 0 ? (
        <Button
          variant="danger-ghost"
          size="sm"
          disabled={busy}
          onClick={() => void send([{ action: "unshare" }]).then((done) => (done ? onClose(true) : undefined))}
        >
          {t("share.stop")}
        </Button>
      ) : !mine && members.includes(home.me) ? (
        <Button variant="danger-ghost" size="sm" disabled={busy} onClick={() => void leave()}>
          {t("share.leave")}
        </Button>
      ) : null}
      {failure === undefined ? null : <Failure>{failure}</Failure>}
    </Popover>
  );
}

function PersonTick({
  icon,
  name,
  on,
  disabled,
  onFlip,
}: {
  readonly icon: React.ReactNode;
  readonly name: string;
  readonly on: boolean;
  readonly disabled: boolean;
  readonly onFlip: () => void;
}) {
  return (
    <li>
      <label className="share-person">
        {icon}
        <span>{name}</span>
        <input type="checkbox" checked={on} disabled={disabled} onChange={onFlip} />
      </label>
    </li>
  );
}
