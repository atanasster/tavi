import { vi } from "vitest";

import type { RowDeeds } from "../../src/features/sessions/use-row-deeds.js";
import { clickSettled } from "./dom.js";

/** The entries of the menu that is open, which is drawn at the page's end. */
export const menuEntries = (): readonly HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];

/** What an entry is called: without the letter that chooses it, and what is said under it. */
export const entryName = (entry: Element): string =>
  entry.getAttribute("aria-label") ??
  [...entry.childNodes]
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .map((node) => node.textContent)
    .join("");

/** Chooses `item` of the menu that is open. */
export const chooseEntry = async (item: string): Promise<void> =>
  await clickSettled(menuEntries().find((entry) => entryName(entry) === item));

/** Opens the menu behind `button` and chooses `item`. */
export async function chooseFrom(button: Element | null | undefined, item: string): Promise<void> {
  await clickSettled(button);
  await chooseEntry(item);
}

/** The button of the menu that begins a new chat, on the open sidebar or its rail. */
export const newMenu = (scope: ParentNode): HTMLElement | null => scope.querySelector<HTMLElement>('.new-chats[aria-label="New"]');

/** The button of the menu of the sidebar's row called `title`. */
export const rowMenu = (scope: ParentNode, title: string): HTMLElement | null =>
  scope.querySelector<HTMLElement>(`[aria-label="More actions for ${title}"]`);

/** What a row's menu does, noted and not done, with `extra`. */
export const rowDeeds = (extra: Partial<RowDeeds> = {}): RowDeeds => ({
  settings: vi.fn(),
  properties: vi.fn(),
  rename: vi.fn(async () => undefined),
  people: vi.fn(),
  leave: vi.fn(),
  remove: vi.fn(),
  fresh: vi.fn(),
  schedule: vi.fn(),
  devicePage: vi.fn(),
  say: vi.fn(),
  ...extra,
});
