// @vitest-environment jsdom
import { act, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MENU_HOLD_MS } from "../../src/hooks/use-menu-request.js";
import { Menu, type MenuItems } from "../../src/ui/Menu.js";
import { click, mount, unmountAll } from "../support/dom.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const phone = (matches: boolean): void => {
  vi.stubGlobal("matchMedia", (media: string) => ({ media, matches, addEventListener() {}, removeEventListener() {} }));
};
beforeEach(() => phone(false));
afterEach(() => {
  unmountAll();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Row({ items, onOpen = () => undefined }: { readonly items: MenuItems; readonly onOpen?: () => void }) {
  const row = useRef<HTMLDivElement>(null);
  return (
    <div ref={row} id="row">
      <a
        href="/trip"
        onClick={(event) => {
          event.preventDefault();
          onOpen();
        }}
      >
        Trip
      </a>
      <Menu label="More for Trip" items={items} area={row}>
        ⋯
      </Menu>
    </div>
  );
}

const menu = () => document.querySelector<HTMLElement>('[role="menu"]');
const entries = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const press = async (key: string, init: KeyboardEventInit = {}) =>
  await act(
    async () => void document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })),
  );
const pointer = async (type: string, element: Element, at: { readonly x: number; readonly y: number }) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y });
  Object.defineProperty(event, "pointerType", { value: "touch" });
  await act(async () => void element.dispatchEvent(event));
};

async function shown(extra: { readonly onOpen?: () => void } = {}) {
  const pin = vi.fn();
  const rename = vi.fn();
  const remove = vi.fn();
  const page = await mount(
    <Row
      items={[
        [
          { label: "Pin", letter: "p", icon: "pin", onSelect: pin },
          { label: "Rename", letter: "r", onSelect: rename },
        ],
        [],
        [{ label: "Delete…", danger: true, onSelect: remove }],
      ]}
      {...extra}
    />,
  );
  const button = page.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
  const row = page.querySelector("#row")!;
  return { page, pin, rename, remove, button, row };
}

describe("a menu", () => {
  it("is drawn at the page's end, outside the list that would cut it off, in groups", async () => {
    const { page, button } = await shown();
    await click(button);
    expect(page.contains(menu())).toBe(false);
    expect(button.getAttribute("aria-controls")).toBe(menu()?.id);
    expect([...menu()!.querySelectorAll('[role="group"]')].map((group) => group.children.length)).toEqual([2, 1]);
    expect(document.activeElement).toBe(entries()[0]);
  });

  it("is worked by the keyboard alone, and gives focus back to its button", async () => {
    const { button, rename } = await shown();
    button.focus();
    await press("ArrowDown");
    await press("ArrowUp");
    expect(document.activeElement?.textContent).toBe("Delete…");
    await press("Home");
    await press("ArrowDown");
    expect(document.activeElement).toBe(entries()[1]);
    await click(document.activeElement);
    expect(rename).toHaveBeenCalledOnce();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(button);
    await click(button);
    await press("Escape");
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(button);
    await click(button);
    await press("Tab");
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("chooses an item by its letter, on a layout with no Latin letters too, and leaves the browser its chords", async () => {
    const { button, pin, rename } = await shown();
    await click(button);
    await press("p", { metaKey: true });
    expect(menu()).not.toBeNull();
    await press("P");
    expect(pin).toHaveBeenCalledOnce();
    await click(button);
    await press("р", { code: "KeyR" });
    expect(rename).toHaveBeenCalledOnce();
    // Another layout's P sits elsewhere: the letter it types is the one that counts.
    await click(button);
    await press("l", { code: "KeyP" });
    expect(pin).toHaveBeenCalledOnce();
  });

  it("opens where one right-clicks, and closes on a press outside", async () => {
    const { row, button } = await shown();
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 60 });
    await act(async () => void row.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(menu()?.style.left).toBe("40px");
    await act(async () => void document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })));
    expect(menu()).toBeNull();
    expect(document.activeElement).not.toBe(button);
  });

  it("opens under a finger held still, without following the link it was held on", async () => {
    vi.useFakeTimers();
    const onOpen = vi.fn();
    const { page } = await shown({ onOpen });
    const link = page.querySelector("a")!;
    await pointer("pointerdown", link, { x: 10, y: 10 });
    await pointer("pointermove", link, { x: 10, y: 60 });
    await act(async () => void vi.advanceTimersByTime(MENU_HOLD_MS));
    expect(menu()).toBeNull();
    await pointer("pointerdown", link, { x: 10, y: 10 });
    await act(async () => void vi.advanceTimersByTime(MENU_HOLD_MS));
    expect(menu()).not.toBeNull();
    await pointer("pointerup", link, { x: 10, y: 10 });
    await click(link);
    expect(onOpen).not.toHaveBeenCalled();
    await pointer("pointerdown", link, { x: 10, y: 10 });
    await pointer("pointerup", link, { x: 10, y: 10 });
    await click(link);
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("is a sheet on a phone, closed by a press beside it", async () => {
    phone(true);
    const { button } = await shown();
    await click(button);
    expect(menu()?.classList.contains("row-menu-sheet")).toBe(true);
    const backdrop = document.querySelector(".row-menu-backdrop")!;
    await act(async () => void backdrop.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })));
    expect(menu()).not.toBeNull();
    await click(backdrop);
    expect(menu()).toBeNull();
  });
});
