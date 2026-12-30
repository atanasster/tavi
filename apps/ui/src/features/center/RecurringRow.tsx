import type { ReactNode } from "react";

import { useT } from "../../lib/i18n.js";
import type { UiKey } from "../../locales/en.js";
import { Menu, type MenuItem } from "../../ui/Menu.js";
import { RowAction } from "../../ui/RowAction.js";
import { Switch } from "../../ui/Switch.js";
import { AppLink } from "../shell/AppLink.js";

/** What a row in Recurring is. */
export type RecurringKind = "reminder" | "routine" | "schedule" | "heartbeat";

const KIND_WORDS: Readonly<Record<RecurringKind, UiKey>> = {
  reminder: "center.recurringRow.kind.reminder",
  routine: "center.recurringRow.kind.routine",
  schedule: "center.recurringRow.kind.schedule",
  heartbeat: "center.recurringRow.kind.heartbeat",
};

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

/**
 * One row of Recurring, the same for every kind: its kind and name (a link to
 * its page), its badge, when it runs and next runs, how it last went; then
 * Run now where the kind has one, the Pause/Resume switch, and More. Visible
 * labels stay short; the name is in each control's accessible name.
 */
export function RecurringRow({
  kind,
  rowKey,
  name,
  href,
  onOpen,
  badge,
  titleExtra,
  when,
  last,
  lastClassName,
  linkClassName,
  extra,
  runNow,
  toggle,
  menu,
  busy,
}: {
  readonly kind: RecurringKind;
  /** The row's key in the list (`kind:id`): Undo finds the row by it. */
  readonly rowKey: string;
  readonly name: string;
  readonly href: string;
  readonly onOpen: () => void;
  /** Its state or last outcome, beside the name. */
  readonly badge?: ReactNode;
  /** What else the title line says: the person it is for. */
  readonly titleExtra?: ReactNode;
  /** Its cadence and next run. */
  readonly when: ReactNode;
  /** How it last went. */
  readonly last: ReactNode;
  /** A class the last line adds to its own. */
  readonly lastClassName?: string;
  /** A class the name's link adds to its own. */
  readonly linkClassName?: string;
  /** Anything under the last line, such as the chat it was asked in. */
  readonly extra?: ReactNode;
  /** Run now: absent where the kind cannot be run by hand. */
  readonly runNow?: { readonly onRun: () => void; readonly disabled?: boolean; readonly title?: string | undefined } | undefined;
  readonly toggle: {
    readonly on: boolean;
    readonly label: string;
    readonly disabled: boolean;
    readonly warning?: string | undefined;
    /** Why it is disabled, when that is not obvious. */
    readonly hint?: string | undefined;
    readonly onToggle: () => void;
  };
  readonly menu: readonly MenuItem[];
  /** An action is on its way: nothing else starts. */
  readonly busy: boolean;
}) {
  const t = useT();
  return (
    <li className={`schedule-recurring schedule-recurring-${kind}`} data-row-key={rowKey}>
      <div className="schedule-recurring-main">
        <span className="schedule-recurring-title">
          <span className={`schedule-kind eyebrow schedule-kind-${kind}`}>{t(KIND_WORDS[kind])}</span>
          <AppLink
            className={linkClassName === undefined ? "item-title button-link" : `item-title ${linkClassName} button-link`}
            href={href}
            onFollow={onOpen}
          >
            {name}
          </AppLink>
          {badge}
          {titleExtra}
        </span>
        <span className="item-meta meta-sm">{when}</span>
        <span className={lastClassName === undefined ? "item-meta meta-sm" : `item-meta meta-sm ${lastClassName}`}>{last}</span>
        {extra}
      </div>
      <div className="schedule-recurring-controls">
        {runNow === undefined ? null : (
          <RowAction
            aria-label={t("center.recurringRow.runNowFor", { name })}
            title={runNow.title}
            disabled={busy || runNow.disabled === true}
            onClick={runNow.onRun}
          >
            {t("center.recurringRow.runNow")}
          </RowAction>
        )}
        <Switch
          on={toggle.on}
          label={toggle.label}
          warning={toggle.warning}
          hint={toggle.hint}
          disabled={busy || toggle.disabled}
          onToggle={toggle.onToggle}
        />
        {menu.length === 0 ? null : (
          <Menu label={t("center.recurringRow.moreFor", { name })} items={menu} disabled={busy}>
            {t("center.recurringRow.more")}
          </Menu>
        )}
      </div>
    </li>
  );
}
