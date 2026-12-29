import type { Locator, Page } from "../../../scripts/docs/browser.mjs";

/** What the walks of Settings' pages share: a row by its name, what it opens, and the group under a heading. */

const exactly = (words: string): RegExp => new RegExp(`^${words.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

/** The row called `name`, on the page or in one `within` it. */
export const settingRow = (page: Page, name: string, within: Page | Locator = page): Locator =>
  within.locator(".setting-row", { has: page.locator(".setting-name", { hasText: exactly(name) }) }).first();

/** The group of rows under the heading `title`. */
export const settingGroup = (page: Page, title: string): Locator => page.getByRole("region", { name: title, exact: true });

/** Presses the button of the row called `name` that says `words`. */
export async function pressRow(page: Page, name: string, words: string): Promise<void> {
  await settingRow(page, name)
    .getByRole("button", { name: new RegExp(`^${exactly(words).source.slice(1, -1)}`) })
    .first()
    .click();
}
