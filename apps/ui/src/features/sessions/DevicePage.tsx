import { useT } from "../../lib/i18n.js";
import { Notice, PageHead, Pending } from "../../ui/Parts.js";
import type { CanvasState } from "../chat/store/types.js";
import { DeviceSetup, OwnDeviceSetup } from "../device/DeviceSetup.js";
import { DeviceViews, type DeviceViewed } from "../device/DeviceViews.js";
import type { OpenSettings } from "../settings/SettingsLink.js";
import { AppLink } from "../shell/AppLink.js";
import { settingsPath, taskPath } from "../shell/route.js";
import { useAdmin } from "../shell/Workspace.js";
import { deviceItems } from "./sidebar-layout.js";

/**
 * A device with no chat to open: one that nobody talks to, as a box of buttons, or that belongs to the household and is
 * read by admins alone. What it is, can do and is like now is in its place.
 */
export function DevicePage({
  deviceId,
  state: { directory },
  viewed,
  onView,
  onOpenChat,
  onOpenSettings,
  onChanged,
}: {
  readonly deviceId: string;
  readonly state: CanvasState;
  readonly viewed: DeviceViewed | undefined;
  readonly onView: (viewed: DeviceViewed) => void;
  readonly onOpenChat: (taskId: string) => void;
  readonly onOpenSettings: OpenSettings;
  /** The device is called, stands or belongs otherwise now. */
  readonly onChanged: () => void;
}) {
  const t = useT();
  const admin = useAdmin();
  const { sidebar, rows = [] } = directory ?? {};
  if (sidebar === undefined) return <Pending label={t("sessions.loading")} />;
  const item = deviceItems(sidebar, rows).find(({ device }) => device.id === deviceId);
  if (item === undefined) return <Notice>{t("sessions.device.gone")}</Notice>;
  const { device, row } = item;
  const toSettings = (): void => onOpenSettings("hardware", device.id);
  return (
    <section className="chats-page" aria-labelledby="device-title">
      <PageHead className="center-head" id="device-title" title={device.name} description={device.room} />
      {row !== undefined ? (
        <p>
          <AppLink href={taskPath(row.taskId)} onFollow={() => onOpenChat(row.taskId)}>
            {t("sessions.device.openChat")}
          </AppLink>
        </p>
      ) : device.closed === true || device.talks === true ? (
        <p className="muted">{t(device.closed === true ? "sessions.device.closed" : "sessions.device.quiet")}</p>
      ) : null}
      <DeviceViews
        key={device.id}
        id={device.id}
        viewed={viewed}
        onView={onView}
        {...(admin
          ? {
              onLook: toSettings,
              settings: ({ reload }) => (
                <DeviceSetup
                  id={device.id}
                  onOpenSettings={onOpenSettings}
                  onChanged={() => {
                    reload();
                    onChanged();
                  }}
                />
              ),
            }
          : device.mine === true
            ? { settings: () => <OwnDeviceSetup id={device.id} name={device.name} onChanged={onChanged} /> }
            : {})}
      />
      {admin ? (
        <p>
          <AppLink href={settingsPath("hardware", device.id)} onFollow={toSettings}>
            {t("sessions.device.settings")}
          </AppLink>
        </p>
      ) : null}
    </section>
  );
}
