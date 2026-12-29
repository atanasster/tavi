import type { ReminderView, RemindersListAnswer, TodosListAnswer } from "@tavi/contracts";
import { useState } from "react";

import { useLoaded } from "../../hooks/use-loaded.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { dayTime, todayIn } from "../../lib/time.js";
import { Failure, LoadError } from "../../ui/Parts.js";
import { RowAction } from "../../ui/RowAction.js";
import { HouseholdWorkspace, useHouseholds, useWorkspace } from "../shell/Workspace.js";
import { whenText } from "./reminder-model.js";
import { listReminders, listTodos, setTodoStatus, transitionReminder } from "./reminders-api.js";
import { dueText } from "./Todos.js";
import type { UndoDelete } from "./UndoDelete.js";

/** When it is said next, or how often. */
const whenLine = ({ when, nextFireAt }: ReminderView, timeZone: string): string =>
  when.kind === "repeat" || nextFireAt === null
    ? whenText(when, timeZone)
    : translateNow("center.reminderRows.once", { at: dayTime(nextFireAt, timeZone, todayIn(timeZone)) });

/**
 * What the household's devices remind everybody of, beside the reader's own: whoever is in the room hears it anyway. Anybody
 * ticks a to-do off; an admin takes a reminder away.
 */
export function HouseholdReminders(props: { readonly revision: number; readonly undoDelete: UndoDelete }) {
  return (
    <HouseholdWorkspace>
      <Listed {...props} />
    </HouseholdWorkspace>
  );
}

function Listed({ revision, undoDelete }: { readonly revision: number; readonly undoDelete: UndoDelete }) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { mayChange } = useHouseholds();
  const reminders = useLoaded<RemindersListAnswer>(() => listReminders(client, workspaceId), [revision]);
  const todos = useLoaded<TodosListAnswer>(() => listTodos(client, workspaceId), [revision]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const tick = async (todoId: string): Promise<void> => {
    setBusy(true);
    const done = await setTodoStatus(client, workspaceId, todoId, "done");
    setBusy(false);
    setFailed(done.ok ? undefined : done.message);
    todos.reload();
  };
  const listed = (reminders.data?.reminders ?? []).filter(({ reminderId }) => !undoDelete.hidden.has(`reminder:${reminderId}`));
  const open = todos.data?.todos ?? [];
  const isRead = reminders.data !== undefined && todos.data !== undefined;
  const zone = reminders.data?.timezone ?? todos.data?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <section className="center-todos" aria-labelledby="center-household-title">
      <div className="center-subhead">
        <h2 id="center-household-title">{t("center.household.reminders")}</h2> <span>{t("center.household.remindersHint")}</span>
      </div>
      {reminders.error ? <LoadError error={reminders.error} reload={reminders.reload} /> : null}
      {todos.error ? <LoadError error={todos.error} reload={todos.reload} /> : null}
      {isRead && listed.length === 0 && open.length === 0 ? <p className="meta-sm">{t("center.household.remindersNone")}</p> : null}
      {listed.length === 0 ? null : (
        <ul className="schedule-recurring-list card-flat list-reset">
          {listed.map((reminder) => (
            <li key={reminder.reminderId} className="schedule-recurring">
              <div className="schedule-recurring-main">
                <span className="item-title">{reminder.text}</span>
                <span className="item-meta meta-sm">{whenLine(reminder, zone)}</span>
              </div>
              {mayChange ? (
                <RowAction
                  tone="danger"
                  aria-label={t("center.household.removeLabel", { text: reminder.text })}
                  onClick={() =>
                    undoDelete.hold(`reminder:${reminder.reminderId}`, reminder.text, () =>
                      transitionReminder(client, workspaceId, reminder.reminderId, "cancel"),
                    )
                  }
                >
                  {t("center.household.remove")}
                </RowAction>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {open.length === 0 ? null : (
        <ul className="schedule-recurring-list card-flat list-reset" aria-label={t("center.household.todos")}>
          {open.map((todo) => {
            const due = dueText(todo, zone);
            return (
              <li key={todo.todoId} className="center-todo">
                <label>
                  <input type="checkbox" checked={false} disabled={busy} onChange={() => void tick(todo.todoId)} /> <span>{todo.text}</span>
                </label>
                {due === undefined ? null : <span className="meta-sm"> · {due}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {failed === undefined ? null : <Failure message={failed} />}
    </section>
  );
}
