import { useT } from "../../lib/i18n.js";
import { Notice, PageHead, Pending, Summary } from "../../ui/Parts.js";
import type { CanvasState } from "../chat/store/types.js";
import { AppLink } from "../shell/AppLink.js";
import { settingsPath, taskPath } from "../shell/route.js";
import { useAdmin } from "../shell/Workspace.js";
import { readingText } from "./row-note.js";
import { deviceItems } from "./sidebar-layout.js";

/** A device with no chat to open: one that nobody talks to, or that belongs to the household and is read by admins alone. */
export function DevicePage({
  deviceId,
  state: { directory },
  onOpenChat,
  onSettings,
}: {
  readonly deviceId: string;
  readonly state: CanvasState;
  readonly onOpenChat: (taskId: string) => void;
  /** Opens its page in Settings, which is an admin's. */
  readonly onSettings: () => void;
}) {
  const t = useT();
  const admin = useAdmin();
  const device = directory?.sidebar?.devices.find((one) => one.id === deviceId);
  const spoken =
    directory?.sidebar === undefined
      ? undefined
      : deviceItems(directory.sidebar, directory.rows).find((one) => one.device.id === deviceId)?.row;
  if (directory?.sidebar === undefined) return <Pending label={t("sessions.loading")} />;
  if (device === undefined) return <Notice>{t("sessions.device.gone")}</Notice>;
  return (
    <section className="chats-page" aria-labelledby="device-title">
      <PageHead className="center-head" id="device-title" title={device.name} />
      {spoken === undefined ? (
        <p className="muted">{t(device.closed === true ? "sessions.device.closed" : "sessions.device.quiet")}</p>
      ) : (
        <p>
          <AppLink href={taskPath(spoken.taskId)} onFollow={() => onOpenChat(spoken.taskId)}>
            {t("sessions.device.openChat")}
          </AppLink>
        </p>
      )}
      <Summary
        items={[
          device.room !== undefined && [t("sessions.device.room"), device.room],
          [t("sessions.device.state"), t(device.connected ? "sessions.device.connected" : "sessions.device.notConnected")],
          device.batteryLow === true && [t("sessions.device.battery"), t("sessions.note.batteryLow")],
          device.reading !== undefined && [t("sessions.device.reading"), readingText(device.reading)],
        ]}
      />
      {admin ? (
        <p>
          <AppLink href={settingsPath("hardware", device.id)} onFollow={onSettings}>
            {t("sessions.device.settings")}
          </AppLink>
        </p>
      ) : null}
    </section>
  );
}
