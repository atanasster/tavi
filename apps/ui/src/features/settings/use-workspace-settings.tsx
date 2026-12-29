import { useRef, type ReactNode } from "react";

import type { WorkspaceSettingsAnswer } from "@tavi/contracts";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { ask, type Outcome } from "../../lib/ipc.js";
import { LoadState, PageNote } from "../../ui/Parts.js";
import { useWorkspace } from "../shell/Workspace.js";
import type { SettingSectionProps } from "./types.js";
import { workspaceSettingsActions } from "./workspace-api.js";

/**
 * The workspace's settings, for a page made of sections that each save one of them: what a section takes once they are
 * read (`section`), the line that says they are being read, why they could not be, or how the last change went
 * (`state`), and whether a built-in plugin is turned off (`off`), whose settings change nothing then.
 */
export function useWorkspaceSettings(): {
  readonly section: SettingSectionProps | undefined;
  readonly state: ReactNode;
  readonly off: (pluginId: string) => boolean;
  readonly reload: () => void;
  /** Puts what a save answered in place of what was read. */
  readonly replace: (answer: WorkspaceSettingsAnswer) => void;
} {
  const { client, workspaceId } = useWorkspace();
  const { data, error, loading, reload, replace } = useLoaded<WorkspaceSettingsAnswer>(() =>
    workspaceSettingsActions.load(client, workspaceId),
  );
  const { busy, note, tone, run } = useAction(reload);
  return {
    section: data === undefined ? undefined : { answer: data, busy, run },
    state: (
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
    ),
    off: (pluginId) => data?.disabledPlugins?.includes(pluginId) === true,
    reload,
    replace,
  };
}

/** The workspace's settings as a page holds them, for rows that each save one. */
export interface HeldSettings {
  readonly answer: WorkspaceSettingsAnswer;
  readonly reload: () => void;
  readonly replace: (answer: WorkspaceSettingsAnswer) => void;
}

/** Changes the settings that it is given, against their revision, and answers with them as they are then. */
export type WriteSettings = (current: WorkspaceSettingsAnswer) => Promise<Outcome<WorkspaceSettingsAnswer>>;

/** Changes something kept beside the settings, against their revision, which it moves; it answers with something else than them. */
export type ChangeBeside = <T>(change: (revision: number) => Promise<Outcome<T>>) => Promise<Outcome<T>>;

/**
 * Changes the workspace's settings, one change after another: each goes out against what the last one left, which the
 * page may not have drawn yet. Refused, another change may have come first, so all of it is read again. After a change
 * `beside` them they are read again too, before the next one goes.
 */
export function useWriteSettings({ answer, reload, replace }: HeldSettings): {
  readonly write: (write: WriteSettings) => Promise<Outcome<WorkspaceSettingsAnswer>>;
  readonly beside: ChangeBeside;
} {
  const { client, workspaceId } = useWorkspace();
  const latest = useRef(answer);
  latest.current = answer;
  const last = useRef<Promise<unknown>>(Promise.resolve());
  const hold = (now: WorkspaceSettingsAnswer): void => {
    latest.current = now;
    replace(now);
  };
  return {
    write: (write) => {
      const written = last.current.then(async () => {
        const saved = await write(latest.current);
        if (saved.ok) hold(saved.value);
        else if (saved.code !== "APPROVAL_REQUIRED") reload();
        return saved;
      });
      last.current = written.catch(() => undefined);
      return written;
    },
    beside: (change) => {
      const changed = last.current.then(() => change(latest.current.revision));
      // Only the next change waits for the settings to be read, not whoever made this one.
      last.current = changed
        .then(async (saved) => {
          if (!saved.ok && saved.code === "APPROVAL_REQUIRED") return;
          const now = await workspaceSettingsActions.load(client, workspaceId);
          if (now.ok) hold(now.value);
          else reload();
        })
        .catch(() => undefined);
      return changed;
    },
  };
}

/** Saves one setting of the workspace, by its key: `undefined` clears it, back to its default. */
export function useSaveSetting(held: HeldSettings): (key: string, value: string | undefined) => Promise<Outcome<WorkspaceSettingsAnswer>> {
  const { client, workspaceId } = useWorkspace();
  const { write } = useWriteSettings(held);
  return (key, value) =>
    write((current) =>
      ask<WorkspaceSettingsAnswer>(client, "workspace-settings", {
        ...(value === undefined ? { action: "unset" } : { action: "set", value }),
        workspaceId,
        key,
        expectedRevision: current.revision,
      }),
    );
}
