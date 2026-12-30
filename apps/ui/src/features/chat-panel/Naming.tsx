import { TASK_TITLE_MAX, type ChatIcon as Chosen } from "@tavi/contracts";
import { useRef, useState, type ReactNode, type RefObject } from "react";

import { useResetOnChange } from "../../hooks/use-reset-on-change.js";
import { useT } from "../../lib/i18n.js";
import { FieldParts } from "../../ui/Field.js";
import { Failure } from "../../ui/Parts.js";
import { NewChatIcon } from "../chat-icon/ChatIcon.js";
import { ChosenIcon } from "../chat-icon/ChosenIcon.js";
import { IconPicker } from "../chat-icon/IconPicker.js";
import type { NewChat } from "../chat/new-chat.js";

/** A chat's icon and its name, side by side. */
function NamingFields({
  icon,
  own = <NewChatIcon />,
  round = false,
  title,
  field,
  error,
  onIcon,
  onTitle,
  onLeave,
  onEscape,
}: {
  readonly icon: Chosen | undefined;
  /** The icon of the chat's kind. */
  readonly own?: ReactNode;
  readonly round?: boolean;
  readonly title: string;
  readonly field?: RefObject<HTMLInputElement | null> | undefined;
  readonly error?: string | undefined;
  readonly onIcon: (icon: Chosen | null) => void;
  readonly onTitle: (title: string) => void;
  readonly onLeave?: (() => void) | undefined;
  readonly onEscape?: (() => void) | undefined;
}) {
  const t = useT();
  return (
    <div className="chat-naming">
      <IconPicker icon={icon} own={own} round={round} onPick={onIcon} />
      <div className="field">
        <FieldParts label={t("chatPanel.naming.name")} hint={t("chatPanel.naming.hint")} hintClassName="meta-sm" error={error}>
          <input
            ref={field}
            type="text"
            value={title}
            maxLength={TASK_TITLE_MAX}
            autoComplete="off"
            onChange={(event) => onTitle(event.target.value)}
            onBlur={onLeave}
            onKeyDown={(event) => {
              if (event.key === "Enter" && onLeave !== undefined && !event.nativeEvent.isComposing) {
                event.preventDefault();
                onLeave();
              } else if (event.key === "Escape" && onEscape !== undefined) {
                // Handled here: it does not stop the turn as well.
                event.preventDefault();
                event.stopPropagation();
                onEscape();
              }
            }}
          />
        </FieldParts>
      </div>
    </div>
  );
}

/** The icon and name of a chat not started yet, which its first message carries. */
export const NewNaming = ({
  chat,
  field,
  onChange,
}: {
  readonly chat: NewChat;
  readonly field?: RefObject<HTMLInputElement | null>;
  readonly onChange: (chat: NewChat) => void;
}) => (
  <NamingFields
    icon={chat.icon}
    title={chat.title}
    field={field}
    onIcon={(icon) => onChange({ ...chat, icon: icon ?? undefined })}
    onTitle={(title) => onChange({ ...chat, title })}
  />
);

const isSameIcon = (one: Chosen | undefined, other: Chosen | undefined): boolean =>
  one?.name === other?.name && one?.color === other?.color;

/**
 * A chat's icon and name, at the top of its panel's Setup: the name is saved as its field is left, or by Enter, and an
 * empty one gives the chat its own title back; Escape leaves it as it was.
 */
export function Naming({
  icon,
  own,
  round = false,
  title,
  renamed = false,
  onIcon,
  onRename,
}: {
  readonly icon: Chosen | undefined;
  readonly own: ReactNode;
  /** The chat is with people. */
  readonly round?: boolean;
  readonly title: string;
  /** The title is one that its person gave it: an emptied field takes that away. */
  readonly renamed?: boolean;
  /** Each answers why it was refused, or nothing when it was saved. */
  readonly onIcon: (icon: Chosen | null) => Promise<string | undefined>;
  readonly onRename: (title: string | null) => Promise<string | undefined>;
}) {
  const [typed, setTyped] = useState<string>();
  const [refused, setRefused] = useState<string>();
  const [iconRefused, setIconRefused] = useState<string>();
  /** The name last sent. It is shown as it was typed until it is read back, so the old one is not seen in between. */
  const [sent, setSent] = useState<string>();
  const saving = useRef(false);
  /** What was typed last, and whether the field was left while a name was being saved. */
  const latest = useRef<string>(undefined);
  const left = useRef(false);
  // What was typed since stays: a chat's own title may come while its person is naming it.
  useResetOnChange([title, renamed], () => setTyped((now) => (now?.trim() === sent ? undefined : now)));
  const send = async (name: string): Promise<void> => {
    saving.current = true;
    setSent(name);
    const answer = await onRename(name === "" ? null : name);
    saving.current = false;
    setRefused(answer);
    if (!left.current) return;
    left.current = false;
    const now = latest.current?.trim();
    if (now !== undefined && now !== name) await send(now);
  };
  const save = (): void => {
    const name = typed?.trim();
    if (name === undefined) return;
    if (saving.current) left.current = true;
    else if (name === title || (name === "" && !renamed)) setTyped(undefined);
    else void send(name);
  };
  const type = (text: string | undefined): void => {
    latest.current = text;
    setTyped(text);
  };
  /** The icon pressed last, shown and built on until it is read back. */
  const [picked, setPicked] = useState<{ readonly icon: Chosen | undefined; readonly saved: boolean }>();
  const picks = useRef(0);
  useResetOnChange([icon?.name, icon?.color], () =>
    setPicked((now) => (now === undefined || now.saved || isSameIcon(now.icon, icon) ? undefined : now)),
  );
  const shown = picked === undefined ? icon : picked.icon;
  const pick = async (next: Chosen | null): Promise<void> => {
    if (isSameIcon(next ?? undefined, shown)) return;
    const its = ++picks.current;
    setPicked({ icon: next ?? undefined, saved: false });
    const answer = await onIcon(next);
    if (its !== picks.current) return;
    setIconRefused(answer);
    setPicked((now) => (answer !== undefined || now === undefined ? undefined : { ...now, saved: true }));
  };
  return (
    <>
      <NamingFields
        icon={shown}
        own={own}
        round={round}
        title={typed ?? title}
        error={refused}
        onIcon={(next) => void pick(next)}
        onTitle={type}
        onLeave={save}
        onEscape={() => {
          type(undefined);
          setRefused(undefined);
        }}
      />
      <Failure message={iconRefused} />
    </>
  );
}

/** The same of a chat somebody else shared: theirs to change. */
export const TheirNaming = ({
  icon,
  own,
  title,
}: {
  readonly icon: Chosen | undefined;
  readonly own: ReactNode;
  readonly title: string;
}) => (
  <p className="chat-naming">
    {icon === undefined ? own : <ChosenIcon icon={icon} round />}
    <span className="truncate">{title}</span>
  </p>
);
