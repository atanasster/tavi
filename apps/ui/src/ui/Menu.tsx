import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { Button } from "./Button.js";

/** One entry of a menu. */
export interface MenuItem {
  readonly label: string;
  readonly onSelect: () => void;
  /** It deletes or archives: drawn in the danger colour. */
  readonly danger?: boolean;
}

/**
 * A small menu behind a button: opened by a click, Enter, Space or the
 * down arrow, its first item focused; the arrows, Home and End move through
 * it; Escape closes it and returns focus to the button, as choosing an item
 * does (before the item acts, so a dialog it opens returns focus there too);
 * Tab or a press outside closes it.
 */
export function Menu({
  label,
  items,
  disabled = false,
  className,
  children,
}: {
  /** The menu's name, and its button's: "More actions for <name>". */
  readonly label: string;
  readonly items: readonly MenuItem[];
  readonly disabled?: boolean;
  /** The button's own class. */
  readonly className?: string | undefined;
  /** What the button shows. */
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const entries = (): HTMLButtonElement[] => [...(list.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];

  useEffect(() => {
    if (!open) return;
    entries()[0]?.focus();
    const away = (event: PointerEvent): void => {
      if (!(event.target instanceof Node) || !wrapper.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  const close = (): void => {
    setOpen(false);
    button.current?.focus();
  };
  const move = (event: KeyboardEvent<HTMLDivElement>): void => {
    const all = entries();
    const at = document.activeElement instanceof HTMLButtonElement ? all.indexOf(document.activeElement) : -1;
    const go = (index: number): void => {
      event.preventDefault();
      all[(index + all.length) % all.length]?.focus();
    };
    if (event.key === "ArrowDown") go(at + 1);
    else if (event.key === "ArrowUp") go(at - 1);
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(all.length - 1);
    else if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Tab") setOpen(false);
  };

  return (
    <span className="row-menu" ref={wrapper}>
      <Button
        ref={button}
        size="sm"
        variant="ghost"
        className={className}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => setOpen((was) => !was)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        {children}
      </Button>
      {open ? (
        <div id={menuId} ref={list} role="menu" aria-label={label} className="row-menu-list surface-popover" onKeyDown={move}>
          {items.map((item) => (
            <Button
              key={item.label}
              variant="bare"
              role="menuitem"
              tabIndex={-1}
              className={item.danger === true ? "row-menu-item row-menu-danger" : "row-menu-item"}
              onClick={() => {
                close();
                item.onSelect();
              }}
            >
              {item.label}
            </Button>
          ))}
        </div>
      ) : null}
    </span>
  );
}
