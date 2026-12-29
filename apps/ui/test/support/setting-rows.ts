import { clickSettled } from "./dom.js";

/** Rows and groups of a settings page, by what each is called. */

export function groupOf(view: ParentNode, title: string): HTMLElement {
  const group = [...view.querySelectorAll<HTMLElement>(".setting-group")].find((one) => one.querySelector("h2")?.textContent === title);
  if (group === undefined) throw new Error(`no group is called ${title}`);
  return group;
}

export function rowIn(scope: ParentNode, name: string): HTMLElement {
  const row = [...scope.querySelectorAll<HTMLElement>(".setting-row")].find(
    (one) => one.querySelector(".setting-name")?.firstChild?.textContent === name,
  );
  if (row === undefined) throw new Error(`no row is called ${name}`);
  return row;
}

/** What the rows are called, as they stand. */
export const rowNames = (scope: ParentNode): (string | null | undefined)[] =>
  [...scope.querySelectorAll(".setting-row .setting-name")].map((name) => name.firstChild?.textContent);

/** The switch of the row called `name`. */
export function switchOf(scope: ParentNode, name: string): HTMLElement {
  const found = rowIn(scope, name).querySelector<HTMLElement>('[role="switch"]');
  if (found === null) throw new Error(`${name} has no switch`);
  return found;
}

/** Whether the row called `name` is on. */
export const isOn = (scope: ParentNode, name: string): boolean => switchOf(scope, name).getAttribute("aria-checked") === "true";

/** What the choice of the row called `name` is made in. */
export const choiceOf = (scope: ParentNode, name: string): Element | null => rowIn(scope, name).querySelector('[role="combobox"]');

/** Chooses `item` in the menu of the row called `name`. */
export async function choose(scope: ParentNode, name: string, item: string): Promise<void> {
  const row = rowIn(scope, name);
  await clickSettled(row.querySelector('button[aria-haspopup="menu"]'));
  await clickSettled([...row.querySelectorAll('[role="menuitem"]')].find((entry) => entry.textContent === item));
}
