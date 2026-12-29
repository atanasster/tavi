import { useState } from "react";

import type { AppActivityRow } from "@tavi/contracts";

import { AppLink } from "../shell/AppLink.js";
import { useT } from "../../lib/i18n.js";
import type { UiKey } from "../../locales/en.js";
import { whenLocalWithYear } from "../../lib/time.js";
import { LoadError } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, LinkRow } from "../../ui/SettingRow.js";
import { taskPath } from "../shell/route.js";
import { appActions } from "./apps-api.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { useTimeZone, useWorkspace } from "../shell/Workspace.js";

/**
 * An app's Recent activity: what its
 * tools changed or sent, and what you were asked about them, newest first,
 * each opening its chat. Reads are not recorded, and the page says so.
 */

const STATE_WORDS: Readonly<Record<string, UiKey>> = {
  accepted: "apps.activity.accepted",
  pending: "apps.activity.pending",
  rejected: "apps.activity.rejected",
  uncertain: "apps.activity.uncertain",
  granted: "apps.activity.granted",
  denied: "apps.activity.denied",
  expired: "apps.activity.expired",
  cancelled: "apps.activity.cancelled",
  // A read-only tool's call, whatever came of it: one a hook refused, or that failed, is listed too.
  called: "apps.activity.called",
};

export function RecentActivity({
  appId,
  onOpenTask,
}: {
  readonly appId: string;
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const timeZone = useTimeZone();
  const { data, error, reload } = useLoaded(() => appActions.activity(client, workspaceId, appId));
  const [more, setMore] = useState<{ readonly rows: readonly AppActivityRow[]; readonly cursor: string | undefined }>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const first = data?.activity;
  const rows = [...(first?.rows ?? []), ...(more?.rows ?? [])];
  const cursor = more === undefined ? first?.cursor : more.cursor;
  const showMore = async (): Promise<void> => {
    if (cursor === undefined) return;
    setBusy(true);
    setFailure(undefined);
    const page = await appActions.activity(client, workspaceId, appId, cursor);
    setBusy(false);
    if (!page.ok) {
      setFailure(page.message);
      return;
    }
    setMore({ rows: [...(more?.rows ?? []), ...page.value.activity.rows], cursor: page.value.activity.cursor });
  };
  if (first === undefined && error === undefined) return null;
  return (
    <SettingGroup title={t("apps.detail.activity")} about={t("apps.activity.about")}>
      {error === undefined ? null : <LoadError error={error} reload={reload} />}
      {first !== undefined && rows.length === 0 ? <p>{t("apps.activity.empty")}</p> : null}
      {rows.map((row) => {
        // A state this page has no words for is said as the owner wrote it.
        const known = STATE_WORDS[row.state];
        return (
          <LinkRow
            key={`${row.kind}:${row.id}`}
            label={row.title}
            help={<time dateTime={row.at}>{whenLocalWithYear(row.at, timeZone)}</time>}
            value={known === undefined ? row.state : t(known)}
            link={(className, children) => (
              <AppLink
                className={className}
                href={taskPath(row.taskId)}
                onFollow={onOpenTask === undefined ? undefined : () => onOpenTask(row.taskId)}
              >
                {children}
              </AppLink>
            )}
          />
        );
      })}
      {cursor === undefined ? null : (
        <ActionRow
          label={t("apps.activity.older")}
          error={failure}
          busy={busy}
          deeds={[{ label: t("apps.activity.showMore"), onPress: () => void showMore() }]}
        />
      )}
    </SettingGroup>
  );
}
