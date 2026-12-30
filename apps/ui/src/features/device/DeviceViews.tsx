import type { DeviceFacts } from "@tavi/contracts";
import { useState, type ReactNode } from "react";

import { useT } from "../../lib/i18n.js";
import { LoadState } from "../../ui/Parts.js";
import { Tabs } from "../../ui/Tabs.js";
import { DeviceProperties, DeviceWaits } from "./DeviceProperties.js";
import { useDeviceFacts } from "./use-device-facts.js";

export type DeviceView = "settings" | "properties";
/** Which view of which device the reader asked for: of any other, the one that fits it is shown. */
export interface DeviceViewed {
  readonly id: string;
  readonly view: DeviceView;
}

/** What is most asked of a device: of one that people talk to how it is set, of a sensor or a button how it is. */
const fitting = ({ boards, waits = [], can: { hears, speaks, shows } }: DeviceFacts): DeviceView => {
  const isUnknown = waits.length > 0 && boards.every(({ made }) => made === undefined);
  return !isUnknown && (hears !== undefined || speaks !== undefined || shows !== undefined) ? "settings" : "properties";
};

/** A device, beside its chat or on its page: what is set of it (`settings`), and what it is, can do and is like now. */
export function DeviceViews({
  id,
  viewed,
  onView,
  settings,
  onLook,
}: {
  readonly id: string;
  readonly viewed: DeviceViewed | undefined;
  readonly onView: (viewed: DeviceViewed) => void;
  /** Absent for whoever has nothing to set of it. */
  readonly settings?: ((device: { readonly reload: () => void }) => ReactNode) | undefined;
  /** Opens what waits for an admin to look at; absent for anybody else. */
  readonly onLook?: (() => void) | undefined;
}) {
  const t = useT();
  const { facts, error, loading, isAway, reload } = useDeviceFacts(id);
  const [first, setFirst] = useState<DeviceView>();
  const asked = viewed?.id === id ? viewed.view : undefined;
  // Not read, what can be set is still there to set.
  const fits = facts === undefined ? (error === undefined ? undefined : "settings") : fitting(facts);
  // The view it opened on stays: a later answer would take a form away from under whoever fills it in.
  if (first === undefined && fits !== undefined) setFirst(fits);
  const view = settings === undefined ? "properties" : (asked ?? first ?? fits);
  return (
    <div className="device-views">
      {settings === undefined || view === undefined ? null : (
        <Tabs
          label={t("device.views")}
          className="device-view"
          items={[
            { value: "settings", label: t("device.view.settings") },
            { value: "properties", label: t("device.view.properties") },
          ]}
          current={view}
          onPick={(picked) => onView({ id, view: picked })}
        />
      )}
      {facts === undefined ? null : <DeviceWaits facts={facts} onLook={onLook} />}
      {view === "settings" ? (
        settings?.({ reload })
      ) : (
        <>
          <LoadState error={error} reload={reload} loading={loading} />
          {facts === undefined ? null : <DeviceProperties facts={facts} isAway={isAway} />}
        </>
      )}
    </div>
  );
}
