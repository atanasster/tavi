import type { ReactNode } from "react";

import { LinkRow } from "../../ui/SettingRow.js";
import { AppLink } from "../shell/AppLink.js";
import { settingsPath, type SettingsView } from "../shell/route.js";

/** Opens a page of Settings in place: `find` names the setting there to point out. */
export type OpenSettings = (view: SettingsView, sub?: string, find?: string) => void;

/** A row that opens another page of Settings. */
export function SettingsLink({
  to: [view, sub],
  onOpen,
  ...row
}: {
  readonly to: readonly [view: SettingsView, sub?: string];
  readonly onOpen: OpenSettings;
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
