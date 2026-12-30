import { CHAT_ICON_COLORS, CHAT_ICON_NAMES, type ChatIcon } from "@tavi/contracts";
import { useRef, useState, type ReactNode } from "react";

import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Icon } from "../../ui/Icon.js";
import { Popover } from "../../ui/Popover.js";
import { CHAT_ICON_COLOR_KEYS, CHAT_ICON_NAME_KEYS, CHAT_ICON_PICTURES, ChosenIcon } from "./ChosenIcon.js";

/** The colour a picture is chosen in before one is. */
const FIRST_COLOR = CHAT_ICON_COLORS[0];

/**
 * A chat's icon, chosen behind a button that shows it: a picture and a colour, each taking effect as it is pressed, or
 * none, which leaves the chat the icon of its kind (`own`).
 */
export function IconPicker({
  icon,
  own,
  round = false,
  onPick,
}: {
  readonly icon: ChatIcon | undefined;
  /** The icon of the chat's kind, shown while it has none of its own. */
  readonly own: ReactNode;
  /** The chat is with people: its icon is a circle, as in the list. */
  readonly round?: boolean;
  readonly onPick: (icon: ChatIcon | null) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  /** A colour pressed before any picture: the next picture has it. */
  const [color, setColor] = useState(icon?.color ?? FIRST_COLOR);
  const button = useRef<HTMLButtonElement>(null);
  const inked = icon?.color ?? color;
  return (
    <>
      <Button
        ref={button}
        variant="bare"
        className="icon-picker-button"
        aria-label={
          icon === undefined ? t("chatPanel.icon.choose") : t("chatPanel.icon.change", { name: t(CHAT_ICON_NAME_KEYS[icon.name]) })
        }
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((now) => !now)}
      >
        {icon === undefined ? own : <ChosenIcon icon={icon} round={round} />}
      </Button>
      {open ? (
        <Popover
          label={t("chatPanel.icon.choose")}
          className="icon-picker surface-popover"
          anchor={button}
          anchoring={{ placement: "bottom", align: "start" }}
          initialFocus="[aria-pressed='true'], button"
          onClose={(by) => {
            setOpen(false);
            if (by === "escape") button.current?.focus();
          }}
        >
          <div className="icon-picker-names" role="group" aria-label={t("chatPanel.icon.pictures")}>
            {CHAT_ICON_NAMES.map((name) => (
              <Button
                key={name}
                variant="bare"
                className={`icon-picker-name chosen-icon-${inked}`}
                aria-label={t(CHAT_ICON_NAME_KEYS[name])}
                aria-pressed={icon?.name === name}
                title={t(CHAT_ICON_NAME_KEYS[name])}
                onClick={() => onPick({ name, color: inked })}
              >
                <Icon name={CHAT_ICON_PICTURES[name]} />
              </Button>
            ))}
          </div>
          <div className="icon-picker-colors" role="group" aria-label={t("chatPanel.icon.colors")}>
            {CHAT_ICON_COLORS.map((value) => (
              <Button
                key={value}
                variant="bare"
                className={`icon-picker-color chosen-icon-${value}`}
                aria-label={t(CHAT_ICON_COLOR_KEYS[value])}
                aria-pressed={inked === value}
                title={t(CHAT_ICON_COLOR_KEYS[value])}
                onClick={() => {
                  setColor(value);
                  if (icon !== undefined) onPick({ ...icon, color: value });
                }}
              >
                {inked === value ? <Icon name="check" size="sm" /> : null}
              </Button>
            ))}
          </div>
          {icon === undefined ? null : (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                onPick(null);
                // This button goes with the icon, and the focus would go with it.
                setOpen(false);
                button.current?.focus();
              }}
            >
              {t("chatPanel.icon.none")}
            </Button>
          )}
        </Popover>
      ) : null}
    </>
  );
}
