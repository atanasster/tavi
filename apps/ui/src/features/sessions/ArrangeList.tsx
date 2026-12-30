import { sectionOrder, type SidebarLayout, type SidebarSection } from "@tavi/contracts";
import { useRef } from "react";

import { useT } from "../../lib/i18n.js";
import { IconButton } from "../../ui/IconButton.js";
import { Modal } from "../../ui/Modal.js";
import { Switch } from "../../ui/Switch.js";
import { SwitchField } from "../../ui/SwitchField.js";
import { withHidden, withMove } from "./sidebar-layout.js";
import { SECTION_NAMES } from "./SidebarSection.js";

/** Which sections the sidebar shows and in what order, and whether devices stand by room. Kept at once, for this person on every screen. */
export function ArrangeList({
  layout,
  onChange,
  onClose,
}: {
  readonly layout: SidebarLayout;
  readonly onChange: (layout: SidebarLayout) => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const list = useRef<HTMLUListElement>(null);
  const order = sectionOrder(layout);
  const move = (section: SidebarSection, by: -1 | 1): void => {
    onChange(withMove(layout, section, by));
    // The row moves under the keyboard: focus goes with it.
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLElement>(`[data-section="${section}"] .arrange-${by < 0 ? "up" : "down"}`)?.focus(),
    );
  };
  return (
    <Modal title={t("sessions.arrange.title")} onClose={onClose}>
      <ul ref={list} className="arrange-list">
        {order.map((section, at) => {
          const name = t(SECTION_NAMES[section]);
          return (
            <li key={section} data-section={section}>
              <span>{name}</span>
              <IconButton
                icon="chevron-up"
                size="sm"
                className="arrange-up"
                label={t("sessions.arrange.up", { name })}
                disabled={at === 0}
                onClick={() => move(section, -1)}
              />
              <IconButton
                icon="chevron-down"
                size="sm"
                className="arrange-down"
                label={t("sessions.arrange.down", { name })}
                disabled={at === order.length - 1}
                onClick={() => move(section, 1)}
              />
              <Switch
                on={layout.hidden?.includes(section) !== true}
                label={t("sessions.arrange.show", { name })}
                disabled={false}
                onToggle={() => onChange(withHidden(layout, section))}
              />
            </li>
          );
        })}
      </ul>
      <SwitchField
        label={t("sessions.arrange.byRoom")}
        on={layout.byRoom !== false}
        onToggle={() => onChange({ ...layout, byRoom: layout.byRoom === false })}
      />
      <p className="field-hint">{t("sessions.arrange.kept")}</p>
    </Modal>
  );
}
