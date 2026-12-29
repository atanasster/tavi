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

/**
 * Saves one setting of the workspace, by its key: `undefined` clears it, back to its default. A change right after
 * another goes out before the page is drawn again, so the revision is the one that the last save answered. Refused,
 * another change may have come first, so all of it is read again.
 */
export function useSaveSetting({
  answer,
  reload,
  replace,
}: HeldSettings): (key: string, value: string | undefined) => Promise<Outcome<WorkspaceSettingsAnswer>> {
  const { client, workspaceId } = useWorkspace();
  const revision = useRef(answer.revision);
  revision.current = answer.revision;
  return async (key, value) => {
    const saved = await ask<WorkspaceSettingsAnswer>(client, "workspace-settings", {
      ...(value === undefined ? { action: "unset" } : { action: "set", value }),
      workspaceId,
      key,
      expectedRevision: revision.current,
    });
    if (saved.ok) {
      revision.current = saved.value.revision;
      replace(saved.value);
    } else reload();
    return saved;
  };
}
