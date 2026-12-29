import {
  DEFAULT_WORKSPACE_ID,
  HOUSEHOLD_PRINCIPAL_ID,
  isHousehold,
  LEFT_REMINDERS_MAX,
  type HardwareShown,
  type PersistencePort,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { deviceSetOn } from "./notices.js";

export interface LeftRemindersDependencies {
  readonly repositories: Pick<PersistencePort["repositories"], "reminders" | "tasks">;
  readonly holderOf: (deviceId: string) => string | undefined;
  readonly now: () => string;
}

/**
 * A person's reminders that were set at a device which is the household's by now. It says them no more, for they are theirs;
 * their app still does. They may give them to the household, and then it does again.
 */
export function leftReminders({ repositories: { reminders, tasks }, holderOf, now }: LeftRemindersDependencies) {
  const left = async (deviceId: string, principalId: string): Promise<NonNullable<HardwareShown["left"]>> => {
    if (isHousehold(principalId) || !isHousehold(holderOf(deviceId))) return [];
    const found: { readonly reminderId: string; readonly text: string; readonly prompt?: string }[] = [];
    let cursor: string | undefined;
    do {
      const page = await reminders.list({
        workspaceId: DEFAULT_WORKSPACE_ID,
        principalId,
        // A paused one reminds nobody now: it is offered once it goes on.
        statuses: ["active"],
        limit: LEFT_REMINDERS_MAX,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const reminder of page.reminders)
        if ((await deviceSetOn(tasks, reminder)) === deviceId)
          found.push({ reminderId: reminder.reminderId, text: reminder.text, ...definedOnly({ prompt: reminder.prompt }) });
      cursor = page.nextCursor;
    } while (cursor !== undefined && found.length < LEFT_REMINDERS_MAX);
    return found.slice(0, LEFT_REMINDERS_MAX);
  };
  return {
    left,
    /** Gives those of `asked` that are still there to give: one that was cancelled meanwhile is nobody's to be reminded of. */
    give: async (deviceId: string, principalId: string, asked: readonly string[]): Promise<void> => {
      for (const { reminderId } of await left(deviceId, principalId))
        if (asked.includes(reminderId)) await reminders.give({ reminderId, from: principalId, to: HOUSEHOLD_PRINCIPAL_ID, now: now() });
    },
  };
}
export type LeftReminders = ReturnType<typeof leftReminders>;
