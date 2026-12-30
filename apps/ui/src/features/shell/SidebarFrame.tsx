import type { CSSProperties, ReactNode } from "react";

import { IconButton } from "../../ui/IconButton.js";
import { usePhone } from "../../hooks/page.js";
import { type PanelBounds, loadWidth, saveWidth, useResizablePanel } from "../../hooks/resizable.js";
import { DEFAULT_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH, SIDEBAR_RESERVE_WIDTH } from "../../lib/layout.js";
import { translateCore, useT } from "../../lib/i18n.js";
import type { UiKey } from "../../locales/en.js";
import type { CanvasCoreKey } from "@tavi/contracts/locales/core-canvas-en";
import { NewMenu, type NewChats } from "./NewMenu.js";

export const SIDEBAR_WIDTH_KEY = "tavi.sidebar.width";

const SIDEBAR_BOUNDS: PanelBounds = {
  side: "left",
  key: SIDEBAR_WIDTH_KEY,
  min: MIN_SIDEBAR_WIDTH,
  max: MAX_SIDEBAR_WIDTH,
  initial: DEFAULT_SIDEBAR_WIDTH,
  reserve: SIDEBAR_RESERVE_WIDTH,
};

/** Which panel the frame holds: the chats, the Command Center's sections, or Settings' views. */
export type SidebarPanel = "chats" | "center" | "settings";

/**
 * Each panel's words, whole: its heading, its nav's name, and its hide and show controls. A heading that names a
 * place messages name too (the Command Center) is a `core` word, `{ core }`.
 */
const PANEL_WORDS: Readonly<
  Record<
    SidebarPanel,
    { readonly title: UiKey | { readonly core: CanvasCoreKey }; readonly label: UiKey; readonly hide: UiKey; readonly show: UiKey }
  >
> = {
  chats: {
    title: "shell.sidebar.chats.title",
    label: "shell.sidebar.chats.label",
    hide: "shell.sidebar.chats.hide",
    show: "shell.sidebar.chats.show",
  },
  center: {
    title: { core: "nav.route.commandCenter" },
    label: "shell.sidebar.center.label",
    hide: "shell.sidebar.center.hide",
    show: "shell.sidebar.center.show",
  },
  settings: {
    title: "shell.sidebar.settings.title",
    label: "shell.sidebar.settings.label",
    hide: "shell.sidebar.settings.hide",
    show: "shell.sidebar.settings.show",
  },
};

export function loadSidebarWidth(storage?: Pick<Storage, "getItem">): number {
  return loadWidth(SIDEBAR_BOUNDS, storage);
}

export function saveSidebarWidth(width: number, storage?: Pick<Storage, "setItem">): void {
  saveWidth(SIDEBAR_WIDTH_KEY, width, storage);
}

/**
 * The sessions panel's frame: its heading, its own collapse control, and the
 * scrolling body. The Command Center puts its section nav in the same frame
 * (`panel` names it), so the column keeps its width key. The control lives here rather than in the header because
 * it acts on this panel — a reader closes what they are looking at — and the
 * `Cmd+Shift+S` chord is the browser's to overrule, so the panel is
 * never without a button.
 */
export function SidebarFrame({
  panel = "chats",
  className,
  begin,
  onCollapse,
  covered,
  initialWidth,
  onWidthChange,
  children,
}: {
  /** The panel held: its heading, its nav's name and what its collapse control says. */
  readonly panel?: SidebarPanel;
  readonly className?: string | undefined;
  /** The ways to begin a new chat, which the chats' panel has. */
  readonly begin?: NewChats | undefined;
  readonly onCollapse?: (() => void) | undefined;
  /** Something has the page over it: it is out of reach. */
  readonly covered?: boolean | undefined;
  readonly initialWidth?: number | undefined;
  readonly onWidthChange?: ((width: number) => void) | undefined;
  readonly children: ReactNode;
}) {
  const t = useT();
  const words = PANEL_WORDS[panel];
  const { width, dragging, separator } = useResizablePanel(SIDEBAR_BOUNDS, { initialWidth, onWidthChange });
  const phone = usePhone();
  // On a phone the chats are the page.
  const Title = panel === "settings" ? "p" : panel === "chats" && phone ? "h1" : "h2";

  return (
    <nav
      className={className === undefined ? "side-panel sidebar" : `side-panel sidebar ${className}`}
      style={{ "--sidebar-width": `${width}px` } as CSSProperties}
      aria-label={t(words.label)}
      inert={covered}
    >
      <div className="sidebar-head">
        {/* No heading over Settings' pages: the first one read there is the page's own. */}
        <Title className="sidebar-title">{typeof words.title === "string" ? t(words.title) : translateCore(words.title.core)}</Title>
        <div className="sidebar-head-actions">
          {begin === undefined ? null : <NewMenu begin={begin} />}
          {onCollapse === undefined ? null : (
            <IconButton
              icon="panel-close"
              size="sm"
              className="sidebar-toggle button-sm button-xs"
              label={t(words.hide)}
              tooltip={`${t(words.hide)} (Cmd+Shift+S)`}
              aria-expanded={true}
              onClick={onCollapse}
            />
          )}
        </div>
      </div>
      <div className="sidebar-body">{children}</div>
      <div
        className={`panel-resizer sidebar-resizer${dragging ? " active" : ""}`}
        role="separator"
        aria-orientation="vertical"
        aria-label={t("shell.sidebar.resize")}
        aria-valuenow={width}
        aria-valuemin={MIN_SIDEBAR_WIDTH}
        aria-valuemax={MAX_SIDEBAR_WIDTH}
        tabIndex={0}
        {...separator}
      />
    </nav>
  );
}

/** The panel, collapsed: a rail that keeps the way back one click away. */
export function SidebarRail({
  panel = "chats",
  onExpand,
  begin,
}: {
  readonly panel?: SidebarPanel;
  readonly onExpand: () => void;
  readonly begin?: NewChats | undefined;
}) {
  const t = useT();
  const words = PANEL_WORDS[panel];
  return (
    <aside className="panel-rail sidebar-rail">
      <IconButton
        icon="panel-open"
        className="sidebar-toggle button-sm"
        label={t(words.show)}
        tooltip={`${t(words.show)} (Cmd+Shift+S)`}
        aria-expanded={false}
        onClick={onExpand}
      />
      {begin === undefined ? null : <NewMenu begin={begin} rail />}
    </aside>
  );
}
