import {
  RESET_INSTANCE_CONFIRMATION,
  type ResetInstanceResult,
  type WorkspaceSettingsAnswer,
  type TaintMode,
  type InjectionDetectorMode,
  type TasksHome,
  DEFAULT_TASKS_HOME,
  tasksHomeServer,
} from "@tavi/contracts";

import type { Locale } from "@tavi/contracts/i18n";

import { translateNow } from "../../lib/i18n.js";
import { ask, mapOutcome, type Outcome, type SettingsClient } from "../../lib/ipc.js";

/**
 * Reset the instance: the owner answers, then stops, deletes its data
 * directory's state and starts again on the empty directory. Every workspace
 * goes, not only the one this page shows.
 */
export const resetInstance = (client: SettingsClient): Promise<Outcome<ResetInstanceResult>> =>
  ask<ResetInstanceResult>(client, "reset-instance", { confirm: RESET_INSTANCE_CONFIRMATION });

/**
 * The workspace settings document. Each write
 * asserts the revision the page read, so a change made meanwhile from the CLI
 * is a conflict the page reports rather than silently replaces.
 */
export const workspaceSettingsActions = {
  load: (client: SettingsClient, workspaceId: string) =>
    ask<WorkspaceSettingsAnswer>(client, "workspace-settings", { action: "get", workspaceId }),
  /** The language Tavi speaks (`workspace.locale`): the canvas, chats and channels alike. */
  setLanguage: (
    client: SettingsClient,
    workspaceId: string,
    locale: Locale,
    expectedRevision: number,
  ): Promise<Outcome<WorkspaceSettingsAnswer>> =>
    ask<WorkspaceSettingsAnswer>(client, "workspace-settings", {
      action: "set",
      workspaceId,
      key: "locale",
      value: locale,
      expectedRevision,
    }),
  /** `tasks.home`: Tavi's own to-do list, or a connected MCP server's. Tavi is the default, so choosing it clears the key. */
  async setTasksHome(
    client: SettingsClient,
    workspaceId: string,
    home: TasksHome,
    expectedRevision: number,
  ): Promise<Outcome<string | undefined>> {
    const written = await ask<WorkspaceSettingsAnswer>(
      client,
      "workspace-settings",
      home === DEFAULT_TASKS_HOME
        ? { action: "unset", workspaceId, key: "tasksHome", expectedRevision }
        : { action: "set", workspaceId, key: "tasksHome", value: home, expectedRevision },
    );
    const server = tasksHomeServer(home);
    return mapOutcome(written, () =>
      server === undefined
        ? translateNow("settings.workspace.tasksHomeTavi")
        : translateNow("settings.workspace.tasksHomeServer", { server }),
    );
  },
  /**
   * `security.taint`. The owner refuses a page's change
   * that lowers it: `tavi permissions taint <mode>` does that.
   */
  async setTaint(
    client: SettingsClient,
    workspaceId: string,
    mode: TaintMode,
    expectedRevision: number,
  ): Promise<Outcome<string | undefined>> {
    const written = await ask<WorkspaceSettingsAnswer>(client, "workspace-settings", {
      action: "set",
      workspaceId,
      key: "securityTaint",
      value: mode,
      expectedRevision,
    });
    if (!written.ok) return written;
    const said = translateNow(
      mode === "enforce"
        ? "settings.workspace.taintEnforce"
        : mode === "observe"
          ? "settings.workspace.taintObserve"
          : "settings.workspace.taintOff",
    );
    return {
      ok: true,
      value:
        written.value.taintPolicy === undefined
          ? said
          : `${said} ${translateNow("settings.workspace.taintPolicy", { policy: written.value.taintPolicy })}`,
    };
  },
  /**
   * `security.injectionDetector`: a detector hit only
   * adds a warning to a call's approval, so a page may set it either way.
   */
  async setInjectionDetector(
    client: SettingsClient,
    workspaceId: string,
    mode: InjectionDetectorMode,
    expectedRevision: number,
  ): Promise<Outcome<string | undefined>> {
    const written = await ask<WorkspaceSettingsAnswer>(client, "workspace-settings", {
      action: "set",
      workspaceId,
      key: "securityInjectionDetector",
      value: mode,
      expectedRevision,
    });
    if (!written.ok) return written;
    return {
      ok: true,
      value:
        mode === "off"
          ? translateNow("settings.workspace.injectionOff")
          : mode === "patterns"
            ? translateNow("settings.workspace.injectionPatterns")
            : translateNow("settings.workspace.injectionModel"),
    };
  },
};

/**
 * The zones the picker offers: the platform's list, with `current` added when
 * the platform omits it (an alias such as `Asia/Calcutta` resolves but is not
 * listed), so the saved value is always selectable.
 */
export function timeZoneOptions(current: string): readonly string[] {
  const listed = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return listed.includes(current) ? listed : [current, ...listed];
}
