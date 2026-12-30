import type { SidebarSection as Section } from "@tavi/contracts";
import { useId } from "react";

import { useT } from "../../lib/i18n.js";
import type { UiKey } from "../../locales/en.js";
import { Button } from "../../ui/Button.js";
import { Icon } from "../../ui/Icon.js";
import { AppLink } from "../shell/AppLink.js";
import { chatsPath, type ChatsView } from "../shell/route.js";
import { byRoom, shownCount, type Listed, type SectionView } from "./sidebar-layout.js";
import { SidebarRow, type RowFrame } from "./SidebarRow.js";

export const SECTION_NAMES = {
  mine: "sessions.section.mine",
  people: "sessions.section.people",
  shared: "sessions.section.shared",
  devices: "sessions.section.devices",
  automatic: "sessions.section.automatic",
} as const satisfies Record<Section, UiKey>;

/** What each page of the chats list is called. */
export const CHATS_TITLES: Readonly<Record<ChatsView, UiKey>> = { ...SECTION_NAMES, archived: "sessions.view.archived" };

/** Rows one after another, as one list. */
export function Rows({
  items,
  frame,
  labelledBy,
}: {
  readonly items: readonly Listed[];
  readonly frame: RowFrame;
  /** The id of what names the list. */
  readonly labelledBy?: string | undefined;
}) {
  return (
    <ul className="session-list" aria-labelledby={labelledBy}>
      {items.map((item) => (
        <SidebarRow key={item.key} item={item} frame={frame} />
      ))}
    </ul>
  );
}

/** Devices under the rooms they stand in. */
export function Rooms({ items, frame }: { readonly items: readonly Listed[]; readonly frame: RowFrame }) {
  const t = useT();
  const id = useId();
  return byRoom(items).map(({ room, items: inRoom }, at) => (
    <div key={room ?? ""}>
      <h4 id={`${id}-${String(at)}`} className="group-room">
        {room ?? t("sessions.noRoom")}
      </h4>
      <Rows items={inRoom} frame={frame} labelledBy={`${id}-${String(at)}`} />
    </div>
  ));
}

/** One section: its name and how many it has, which folds it, its first rows, and the way to the rest. */
export function SidebarSection({
  view: { section, folded, items, total },
  rooms,
  frame,
  onFold,
  onAll,
}: {
  readonly view: SectionView;
  /** Whether its rows stand under the rooms they are in. */
  readonly rooms: boolean;
  readonly frame: RowFrame;
  /** Undefined while the list is narrowed, when nothing is folded. */
  readonly onFold: (() => void) | undefined;
  readonly onAll: () => void;
}) {
  const t = useT();
  const id = useId();
  const words = (
    <>
      <span id={id}>{t(SECTION_NAMES[section])}</span> <span className="session-count">{total}</span>
    </>
  );
  return (
    <section className="group">
      <h3>
        {onFold === undefined ? (
          words
        ) : (
          <Button variant="bare" className="group-fold" aria-expanded={!folded} onClick={onFold}>
            <Icon name="chevron-down" size="sm" />
            {words}
          </Button>
        )}
      </h3>
      {rooms ? <Rooms items={items} frame={frame} /> : items.length === 0 ? null : <Rows items={items} frame={frame} labelledBy={id} />}
      {!folded && total > shownCount(items) ? (
        <AppLink className="sessions-more" href={chatsPath(section)} onFollow={onAll}>
          {t("sessions.seeAll", { count: total })}
        </AppLink>
      ) : null}
    </section>
  );
}
