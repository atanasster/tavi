/** The longest a row is waited for: one that Undo brings back may be drawn only once the owner has answered. */
const ROW_BACK_MS = 2_000;

/**
 * Focus the More button of the row `rowKey`, once it is drawn: where an action that took the row away, or opened a form,
 * began. Given up when the person has gone on to something else meanwhile. Two lists may have the row: the one in
 * `within` is meant, and the other only where that one has it no more.
 */
export function focusRowMenu(rowKey: string, within: Element | null = null): void {
  const from = document.activeElement;
  const until = performance.now() + ROW_BACK_MS;
  const look = (): void => {
    const isWaiting = performance.now() < until;
    const rows = [...document.querySelectorAll<HTMLElement>("[data-row-key]")].filter((row) => row.dataset["rowKey"] === rowKey);
    const row = within === null ? rows[0] : (rows.find((one) => within.contains(one)) ?? (isWaiting ? undefined : rows[0]));
    const button = row?.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    if (button !== null && button !== undefined) {
      button.focus();
      return;
    }
    const now = document.activeElement;
    const isMovedOn = now !== from && now !== document.body && now?.id !== "main";
    if (!isMovedOn && isWaiting) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
