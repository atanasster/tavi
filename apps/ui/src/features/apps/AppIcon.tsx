import { PLUGIN_UI_PATH_PREFIX, type AppCategory } from "@tavi/contracts";
import { useState } from "react";

import { Icon, type IconName } from "../../ui/Icon.js";

/** What stands for an app that brings no picture of its own: what kind of thing it is. */
const CATEGORY_ICONS: Readonly<Record<AppCategory, IconName>> = {
  calendar: "calendar",
  email: "mail",
  chat: "message",
  notes: "book-open",
  tasks: "list-checks",
  files: "folder",
  home: "house",
  dev: "code",
  business: "briefcase",
  search: "search",
  other: "plug",
};

/**
 * An app's icon: the one its author's `apps` block names, from the bridge's `/plugin-ui/` route, else a drawn one for
 * its kind. Nothing else is ever loaded, and an icon that fails shows the drawn one.
 */
export function AppIcon({ category, icon }: { readonly category: AppCategory; readonly icon?: string | undefined }) {
  // The icon that failed to load, so a new one (another version's) is tried again.
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const served = icon !== undefined && icon.startsWith(PLUGIN_UI_PATH_PREFIX) && failed !== icon;
  return (
    <span className="apps-icon" aria-hidden="true">
      {served ? <img src={icon} alt="" width={20} height={20} onError={() => setFailed(icon)} /> : <Icon name={CATEGORY_ICONS[category]} />}
    </span>
  );
}
