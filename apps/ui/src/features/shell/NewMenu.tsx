import { useT } from "../../lib/i18n.js";
import { Icon } from "../../ui/Icon.js";
import { Menu, type MenuItem } from "../../ui/Menu.js";

/** The ways to begin something new, each only where it can be begun. */
export interface NewChats {
  /** A chat of its own, with nothing of the one on screen. */
  readonly own: () => void;
  /** One with a name, an icon and a purpose first; absent on an owner that keeps none. */
  readonly withPurpose?: (() => void) | undefined;
  /** One whose memory is off for good. */
  readonly unremembered: () => void;
  /** One that carries on from the chat on screen; absent with none there. */
  readonly side?: (() => void) | undefined;
  /** Where a board is let into the house; for an admin. */
  readonly device?: (() => void) | undefined;
}

/** The one button above the chats that begins a new one, of whatever kind. On the folded sidebar's rail it is its plus alone. */
export function NewMenu({ begin, rail = false }: { readonly begin: NewChats; readonly rail?: boolean }) {
  const t = useT();
  const { own, withPurpose, unremembered, side, device } = begin;
  const items: readonly (readonly MenuItem[])[] = [
    [
      { label: t("shell.new.chat"), detail: t("shell.new.chatDetail"), icon: "message", letter: "n", onSelect: own },
      ...(withPurpose === undefined
        ? []
        : [{ label: t("shell.new.purpose"), icon: "lightbulb", letter: "p", onSelect: withPurpose } as const]),
      { label: t("shell.new.private"), detail: t("shell.new.privateDetail"), icon: "ghost", letter: "r", onSelect: unremembered },
      ...(side === undefined
        ? []
        : [{ label: t("shell.new.side"), detail: t("shell.new.sideDetail"), icon: "square-pen", letter: "s", onSelect: side } as const]),
    ],
    device === undefined ? [] : [{ label: t("shell.new.device"), icon: "cpu", letter: "d", onSelect: device }],
  ];
  return (
    <Menu label={t("shell.new.label")} className={rail ? "new-chats" : "new-chats button-xs"} items={items}>
      <Icon name="plus" size="sm" />
      {rail ? null : t("shell.new.label")}
    </Menu>
  );
}
