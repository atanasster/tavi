import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

import { usePhone } from "../hooks/page.js";
import { useAnchoredPosition, type Anchor, type Anchoring } from "../hooks/use-anchored-position.js";
import { useDismiss } from "../hooks/use-dismiss.js";
import { useMenuRequest, type MenuPoint } from "../hooks/use-menu-request.js";
import { Button } from "./Button.js";
import { Icon, type IconName } from "./Icon.js";

/** One entry of a menu. */
export interface MenuItem {
  readonly label: string;
  /** What choosing it means, in a few words under it. */
  readonly detail?: string;
  readonly onSelect: () => void;
  /** It deletes or archives: drawn in the danger colour. */
  readonly danger?: boolean;
  readonly icon?: IconName;
  /** The key that chooses it while the menu is open: a Latin letter, shown at its right. */
  readonly letter?: string;
}

/** A menu's entries, or groups of them with a line between. */
export type MenuItems = readonly MenuItem[] | readonly (readonly MenuItem[])[];

const isGrouped = (items: MenuItems): items is readonly (readonly MenuItem[])[] => Array.isArray(items[0]);
const groupsOf = (items: MenuItems): readonly (readonly MenuItem[])[] =>
  (isGrouped(items) ? items : [items]).filter((group) => group.length > 0);

/** Whether a press is an item's letter: by the physical key where the layout types no Latin letters. */
const isLetter = ({ key, code }: KeyboardEvent, letter: string | undefined): boolean =>
  letter !== undefined && (key.toLowerCase() === letter.toLowerCase() || (!/^[a-z]$/i.test(key) && code === `Key${letter.toUpperCase()}`));

// Moved up where it fits on neither side: every entry of it stays in reach.
const BY_BUTTON: Anchoring = { placement: "bottom", align: "end", clampBelow: true };
const AT_POINT: Anchoring = { placement: "bottom", align: "start", clampBelow: true };

/**
 * A small menu behind a button: opened by a click, Enter, Space or the
 * down arrow, its first item focused; the arrows, Home and End move through
 * it, and an item's letter chooses it; Escape closes it and returns focus to
 * the button, as choosing an item does (before the item acts, so a dialog it
 * opens returns focus there too); Tab, a press outside or the page moving
 * under it closes it.
 *
 * `area` is what it is the menu of (a row): a right click there opens it at
 * the pointer, and a finger held there at the finger. On a phone it is a sheet
 * at the page's foot.
 */
export function Menu({
  label,
  items,
  disabled = false,
  className,
  area,
  buttonRef,
  children,
}: {
  /** The menu's name, and its button's: "More actions for <name>". */
  readonly label: string;
  readonly items: MenuItems;
  readonly disabled?: boolean;
  /** The button's own class. */
  readonly className?: string | undefined;
  readonly area?: RefObject<HTMLElement | null> | undefined;
  /** Its button, for whoever opens something else beside it. */
  readonly buttonRef?: RefObject<HTMLButtonElement | null> | undefined;
  /** What the button shows. */
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState<"button" | MenuPoint>();
  const own = useRef<HTMLButtonElement>(null);
  const button = buttonRef ?? own;
  const menuId = useId();
  useMenuRequest(area, disabled ? undefined : setOpen);
  const close = (refocus: boolean): void => {
    setOpen(undefined);
    if (refocus) button.current?.focus();
  };
  return (
    <span className="row-menu">
      <Button
        ref={button}
        size="sm"
        variant="ghost"
        className={className}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open !== undefined}
        aria-controls={open === undefined ? undefined : menuId}
        disabled={disabled}
        onClick={() => setOpen((was) => (was === undefined ? "button" : undefined))}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          setOpen("button");
        }}
      >
        {children}
      </Button>
      {open === undefined ? null : (
        <MenuList
          id={menuId}
          label={label}
          groups={groupsOf(items)}
          button={button}
          at={open === "button" ? undefined : open}
          close={close}
        />
      )}
    </span>
  );
}

function MenuList({
  id,
  label,
  groups,
  button,
  at,
  close,
}: {
  readonly id: string;
  readonly label: string;
  readonly groups: readonly (readonly MenuItem[])[];
  readonly button: RefObject<HTMLButtonElement | null>;
  /** Where the pointer asked for it; undefined beside its button. */
  readonly at: MenuPoint | undefined;
  readonly close: (refocus: boolean) => void;
}) {
  const sheet = usePhone();
  const list = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const point = useMemo((): RefObject<Anchor> | undefined => {
    if (at === undefined) return undefined;
    const spot = new DOMRect(at.x, at.y, 0, 0);
    return { current: { getBoundingClientRect: () => spot } };
  }, [at]);
  const { position, ready: placed } = useAnchoredPosition(!sheet, point ?? button, list, at === undefined ? BY_BUTTON : AT_POINT, [at]);
  const ready = sheet || placed;
  // A sheet's backdrop closes it by a whole press, so that the press does not end on what is behind it.
  useDismiss(true, (by) => close(by === "escape"), {
    inside: [list, button, backdrop],
    capture: true,
    scroll: !sheet,
    resize: !sheet,
  });
  const entries = (): HTMLButtonElement[] => [...(list.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
  useEffect(() => {
    if (ready) entries()[0]?.focus({ preventScroll: true });
  }, [ready, at]);

  const choose = (item: MenuItem): void => {
    close(true);
    item.onSelect();
  };
  const move = (event: KeyboardEvent<HTMLDivElement>): void => {
    const all = entries();
    const focused = document.activeElement instanceof HTMLButtonElement ? all.indexOf(document.activeElement) : -1;
    const go = (index: number): void => {
      event.preventDefault();
      all[(index + all.length) % all.length]?.focus();
    };
    if (event.key === "ArrowDown") go(focused + 1);
    else if (event.key === "ArrowUp") go(focused - 1);
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(all.length - 1);
    // It is drawn at the page's end: Tab goes on from its button, as if it sat there.
    else if (event.key === "Tab") close(true);
    else if (!event.metaKey && !event.ctrlKey && !event.altKey) {
      const meant = groups.flat().find((item) => isLetter(event, item.letter));
      if (meant === undefined) return;
      event.preventDefault();
      choose(meant);
    }
  };

  const menu = (
    <div
      id={id}
      ref={list}
      role="menu"
      aria-label={label}
      className={sheet ? "row-menu-list row-menu-sheet surface-popover" : "row-menu-list surface-popover"}
      data-ready={ready ? "" : undefined}
      style={sheet ? undefined : { left: `${position.left}px`, top: `${position.top}px` }}
      onKeyDown={move}
    >
      {groups.map((group) => (
        <div key={group[0]?.label} role="group" className="row-menu-group">
          {group.map((item) => (
            <Button
              key={item.label}
              variant="bare"
              role="menuitem"
              tabIndex={-1}
              className={item.danger === true ? "row-menu-item row-menu-danger" : "row-menu-item"}
              aria-label={item.detail === undefined ? undefined : item.label}
              aria-description={item.detail}
              aria-keyshortcuts={item.letter?.toUpperCase()}
              onClick={() => choose(item)}
            >
              {item.icon === undefined ? null : <Icon name={item.icon} size="sm" />}
              {item.detail === undefined ? (
                item.label
              ) : (
                <span className="row-menu-words">
                  {item.label}
                  <span className="meta-sm">{item.detail}</span>
                </span>
              )}
              {item.letter === undefined ? null : (
                <span className="row-menu-letter" aria-hidden="true">
                  {item.letter.toUpperCase()}
                </span>
              )}
            </Button>
          ))}
        </div>
      ))}
    </div>
  );
  return createPortal(
    sheet ? (
      <>
        <div ref={backdrop} className="row-menu-backdrop" aria-hidden="true" onClick={() => close(true)} />
        {menu}
      </>
    ) : (
      menu
    ),
    // Inside a dialog it stays in it: everything outside one is out of reach.
    button.current?.closest("dialog, [aria-modal='true']") ?? document.body,
  );
}
