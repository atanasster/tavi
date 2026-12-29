import { useT } from "../../lib/i18n.js";
import { Notice, PageHead } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { LinkRow } from "../../ui/SettingRow.js";
import { MemorySettingsCard } from "../center/MemorySettingsCard.js";
import { AppLink } from "../shell/AppLink.js";
import { centerPath } from "../shell/route.js";
import { useAdmin } from "../shell/Workspace.js";
import type { OpenSettings } from "./SettingsLink.js";

/** Settings → Memory: what Tavi may remember, and the way to what it does remember, in the Center. */
export function MemorySettings({
  offered,
  connected,
  onOpen,
  onMemory,
}: {
  /** The owner has a memory. */
  readonly offered: boolean;
  /** It answers, so what it has is known. */
  readonly connected: boolean;
  readonly onOpen: OpenSettings;
  /** Opens the records in the Center. */
  readonly onMemory: () => void;
}) {
  const t = useT();
  const admin = useAdmin();
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.memory.title")} description={t("settings.memory.description")} />
      {!offered ? (
        <Notice>{t(connected ? "settings.memory.none" : "shell.page.waiting")}</Notice>
      ) : (
        <>
          <SettingGroup title={t("settings.memory.kept")}>
            <LinkRow
              label={t("settings.memory.open")}
              help={t("settings.memory.openHint")}
              link={(className, children) => (
                <AppLink className={className} href={centerPath("identity")} onFollow={onMemory}>
                  {children}
                </AppLink>
              )}
            />
          </SettingGroup>
          {admin ? <MemorySettingsCard onModels={() => onOpen("models")} /> : null}
        </>
      )}
    </section>
  );
}
