import type { ReactNode } from "react";

import { useT } from "../../lib/i18n.js";
import { LinkRow } from "../../ui/SettingRow.js";
import { AppLink } from "../shell/AppLink.js";
import { settingsPath, type SettingsView } from "../shell/route.js";

/** Opens a page of Settings in place: `find` names the setting there to point out. */
export type OpenSettings = (view: SettingsView, sub?: string, find?: string) => void;

/** The way back up from a page under another. */
export function SettingsUp({
  to: [view, sub],
  label,
  onOpen,
}: {
  readonly to: readonly [view: SettingsView, sub?: string];
  readonly label: ReactNode;
  readonly onOpen: OpenSettings;
}) {
  const t = useT();
  return (
    <nav className="settings-up" aria-label={t("settings.page.up")}>
      <AppLink className="back-link" href={settingsPath(view, sub)} onFollow={() => onOpen(view, sub)}>
        <span aria-hidden="true">←</span> {label}
      </AppLink>
    </nav>
  );
}

/** A row that opens another page of Settings. */
export function SettingsLink({
  to: [view, sub],
  onOpen,
  ...row
}: {
  readonly to: readonly [view: SettingsView, sub?: string];
  readonly onOpen: OpenSettings;
  readonly icon?: ReactNode;
  readonly label: string;
  readonly help?: ReactNode;
  readonly value?: ReactNode;
}) {
  return (
    <LinkRow
      {...row}
      link={(className, children) => (
        <AppLink className={className} href={settingsPath(view, sub)} onFollow={() => onOpen(view, sub)}>
          {children}
        </AppLink>
      )}
    />
  );
}
