import type { SidebarSection as Section } from "@tavi/contracts";
import { useId, type ReactNode } from "react";

import { useT } from "../../lib/i18n.js";
import type { UiKey } from "../../locales/en.js";
import { Button } from "../../ui/Button.js";
import { Icon } from "../../ui/Icon.js";
import { AppLink } from "../shell/AppLink.js";
import { chatsPath, type ChatsView } from "../shell/route.js";
import { shownCount, type Listed, type RoomView, type SectionView } from "./sidebar-layout.js";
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

/** What folds a list, and says whether it is: its name and how many it has. */
function Fold({ folded, onFold, children }: { readonly folded: boolean; readonly onFold: () => void; readonly children: ReactNode }) {
  return (
    <Button variant="bare" className="group-fold" aria-expanded={!folded} onClick={onFold}>
      <Icon name="chevron-down" size="sm" />
      {children}
    </Button>
  );
}

/** Devices under the rooms they stand in, each of which folds where its view says so. */
export function Rooms({
  rooms,
  frame,
  onFold,
}: {
  readonly rooms: readonly RoomView[];
  readonly frame: RowFrame;
  readonly onFold: (room: string) => void;
}) {
  const t = useT();
  const id = useId();
  return rooms.map(({ room, folded, items, total }, at) => {
    const named = `${id}-${String(at)}`;
    const name = <span id={named}>{room ?? t("sessions.noRoom")}</span>;
    return (
      <div key={room ?? ""}>
        <h4 className="group-room">
          {folded === undefined || room === undefined ? (
            name
          ) : (
            <Fold folded={folded} onFold={() => onFold(room)}>
              {name} <span className="session-count">{total}</span>
            </Fold>
          )}
        </h4>
        {items.length === 0 ? null : <Rows items={items} frame={frame} labelledBy={named} />}
      </div>
    );
  });
}

/** One section: its name and how many it has, which folds it, its first rows, and the way to the rest. */
export function SidebarSection({
  view: { section, folded, items, rooms, total },
  frame,
  onFold,
  onFoldRoom,
  onAll,
}: {
  readonly view: SectionView;
  readonly frame: RowFrame;
  /** Undefined while the list is narrowed, when nothing is folded. */
  readonly onFold: (() => void) | undefined;
  readonly onFoldRoom: (room: string) => void;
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
          <Fold folded={folded} onFold={onFold}>
            {words}
          </Fold>
        )}
      </h3>
      {rooms !== undefined ? (
        <Rooms rooms={rooms} frame={frame} onFold={onFoldRoom} />
      ) : items.length === 0 ? null : (
        <Rows items={items} frame={frame} labelledBy={id} />
      )}
      {!folded && total > shownCount(items) ? (
        <AppLink className="sessions-more" href={chatsPath(section)} onFollow={onAll}>
          {t("sessions.seeAll", { count: total })}
        </AppLink>
      ) : null}
    </section>
  );
}
