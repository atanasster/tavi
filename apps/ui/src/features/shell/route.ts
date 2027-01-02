import { SIDEBAR_SECTIONS, type SidebarSection } from "@tavi/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import { formerPanelTab, isChatPanelTab, isPluginPanelTab, type PanelTab, type SetupSection } from "../chat-panel/tabs.js";
import { said, saidCoreEntry } from "./said.js";

/**
 * The page's address: which route the URL names, so a refresh, a
 * bookmark or Back lands where the reader was rather than always on the chat.
 *
 * The grammar is one path per page, the one spelling of each:
 *
 * - `/` — the chat, on the session the page holds (the remembered task);
 * - `/tasks/<taskId>` — the chat, reading that session;
 * - `/tasks/<taskId>/<tab>` — the same, with the chat panel open on that tab;
 * - `/chats/<section>` — one section of the sidebar whole, and `/chats/archived`;
 * - `/devices/<deviceId>` — a device that has no chat for the reader to open;
 * - `/center` and `/center/<section>` — the Command Center, at that section,
 *   Activity when none is named;
 * - `/center/schedule/routines/<routineId>` — one routine's page, in Schedule;
 * - `/center/schedule/routines/<routineId>/runs/<runId>` — one of its runs;
 * - `/center/schedule/reminders/<reminderId>` — one reminder;
 * - `/center/schedule/schedules/<scheduleId>` — one plain schedule;
 * - `/ideas` — the Ideas tab;
 * - `/welcome` and `/welcome/<stepId>` — setup's Welcome, at that step;
 *   `?all=1` walks every step, done ones too;
 * - `/settings` — Settings' overview: what needs the reader, and how things are now;
 * - `/settings/<view>` and `/settings/<view>/<sub>` — a page of Settings, and one under it.
 *
 * Routines merged into Schedule, and the
 * addresses they had redirect, so bookmarks and links in delivered reports
 * keep working: `/routines` and `/settings/schedules` are Schedule, and
 * `/routines/<routineId>[/runs/<runId>]` the same page under it. They parse
 * as the new page, and the address bar is corrected by `replaceState`, as for
 * any spelling that is not the one. So do the addresses of Settings' former pages (`FORMER_SETTINGS`).
 *
 * A path the grammar does not know is the chat, and the address bar is
 * corrected rather than left naming a page that does not exist. Anything
 * narrower than a page — which chat sub-view, whether the sidebar or the
 * inspector is open — stays the page's own state: this is what a reader would
 * send someone, not a transcript of every click.
 *
 * The host is `window`, or a test's fake. Parsing and formatting are pure, so
 * the grammar is asserted without a DOM (`route.test.ts`).
 */

/** The shell's primary routes. */
export type Route = "chat" | "chats" | "device" | "ideas" | "center" | "settings" | "welcome";

/** The route whose tab is lit in the bar: the pages of the chats list are the chat's. */
export const tabOf = (route: Route): Route => (route === "chats" || route === "device" ? "chat" : route);

/** What a page of the chats list holds: a section of the sidebar, or everything archived. */
export type ChatsView = SidebarSection | "archived";
const CHATS_VIEWS: ReadonlySet<string> = new Set([...SIDEBAR_SECTIONS, "archived"]);
const isChatsView = (name: string | undefined): name is ChatsView => name !== undefined && CHATS_VIEWS.has(name);

/**
 * Every route, in the bar's order. `center` is offered only by an owner that
 * advertises the `center` command, and `ideas` only by one that advertises
 * `ideas`; the shell filters them out otherwise.
 */
export const ROUTES: readonly { readonly value: Route; readonly label: string }[] = [
  saidCoreEntry("chat", "nav.route.chat"),
  saidCoreEntry("ideas", "nav.route.ideas"),
  saidCoreEntry("center", "nav.route.center"),
  saidCoreEntry("settings", "nav.route.settings"),
];

/** The pages of Settings; one URL segment each. `overview` is `/settings` itself. */
export type SettingsView =
  | "overview"
  | "account"
  | "memory"
  | "people"
  | "hardware"
  | "access"
  | "models"
  | "instructions"
  | "abilities"
  | "apps"
  | "permissions"
  | "advanced";

export const SETTINGS_VIEWS: readonly { readonly value: SettingsView; readonly label: string }[] = [
  saidCoreEntry("overview", "nav.settings.overview"),
  saidCoreEntry("account", "nav.settings.account"),
  saidCoreEntry("memory", "nav.settings.memory"),
  saidCoreEntry("people", "nav.settings.people"),
  saidCoreEntry("hardware", "nav.settings.hardware"),
  // Offered only while people sign in to this Tavi.
  saidCoreEntry("access", "nav.settings.access"),
  saidCoreEntry("models", "nav.settings.models"),
  saidCoreEntry("instructions", "nav.settings.instructions"),
  saidCoreEntry("abilities", "nav.settings.abilities"),
  saidCoreEntry("apps", "nav.settings.apps"),
  saidCoreEntry("permissions", "nav.settings.permissions"),
  saidCoreEntry("advanced", "nav.settings.advanced"),
];

/** The pages under a page of Settings that this build has a name for; a device, a person and a provider are named by their ids. */
export const SETTINGS_SUBS = {
  abilities: [
    saidCoreEntry("web-search", "nav.abilities.search"),
    saidCoreEntry("browser", "nav.abilities.browser"),
    saidCoreEntry("flights", "nav.abilities.flights"),
    saidCoreEntry("prices", "nav.abilities.prices"),
    saidCoreEntry("video", "nav.abilities.video"),
    // Offered only by an owner that advertises `ideas`.
    saidCoreEntry("ideas", "nav.abilities.ideas"),
  ],
  advanced: [saidCoreEntry("plugins", "nav.advanced.plugins"), saidCoreEntry("keys", "nav.advanced.keys")],
  apps: [saidCoreEntry("discover", "nav.apps.discover"), saidCoreEntry("incoming", "nav.apps.incoming")],
} as const satisfies Partial<Record<SettingsView, readonly { readonly value: string; readonly label: string }[]>>;

/** The pages that have one for each thing on them, named by its id. */
const SETTINGS_BY_ID: ReadonlySet<SettingsView> = new Set(["hardware", "people", "models"]);

/** The pages under a device's own. */
const DEVICE_PARTS = ["screen", "voice", "who", "rules", "settings", "about"] as const;
export type DevicePart = (typeof DEVICE_PARTS)[number];
const isDevicePart = (name: string): name is DevicePart => (DEVICE_PARTS as readonly string[]).includes(name);

/** Which device a page under Home devices is of, and which part of it: `kitchen`, `kitchen/screen`. */
export function deviceOfSub(sub: string | undefined): { readonly id: string; readonly part: DevicePart | undefined } | undefined {
  const [id = "", part = ""] = sub?.split("/") ?? [];
  return id === "" ? undefined : { id, part: isDevicePart(part) ? part : undefined };
}

/** The address of a page under `view`: a part of a device's is a step further, and any other is one step whatever is in it. */
function pathOfSub(view: SettingsView, sub: string): string {
  const { id, part } = (view === "hardware" ? deviceOfSub(sub) : undefined) ?? { id: sub, part: undefined };
  return part === undefined ? encodeURIComponent(sub) : `${encodeURIComponent(id)}/${part}`;
}

/** What a page under `view` is called, where this build has a name for it. */
export const settingsSubLabel = (view: SettingsView, sub: string | undefined): string | undefined =>
  (SETTINGS_SUBS as Partial<Record<SettingsView, readonly { readonly value: string; readonly label: string }[]>>)[view]?.find(
    (entry) => entry.value === sub,
  )?.label;

/** Whether `view` has a page under it by the name of `sub`. */
const hasSub = (view: SettingsView, sub: string): boolean => SETTINGS_BY_ID.has(view) || settingsSubLabel(view, sub) !== undefined;

interface SettingsGroup {
  readonly label: string;
  readonly views: readonly SettingsView[];
}

/** Settings' list, in its groups; the overview stands above them. */
export const SETTINGS_GROUPS: readonly SettingsGroup[] = [
  said("shell.route.settingsGroup.you", { views: ["account", "memory"] }),
  said("shell.route.settingsGroup.home", { views: ["people", "hardware", "access"] }),
  said("shell.route.settingsGroup.tavi", { views: ["models", "instructions", "abilities", "apps"] }),
  said("shell.route.settingsGroup.control", { views: ["permissions", "advanced"] }),
];

/** The Command Center's sections; one URL segment each. */
export type CenterSection = "activity" | "approvals" | "schedule" | "heartbeat" | "identity" | "browser";

export const CENTER_SECTIONS: readonly { readonly value: CenterSection; readonly label: string }[] = [
  saidCoreEntry("activity", "nav.center.activity"),
  saidCoreEntry("approvals", "nav.center.approvals"),
  saidCoreEntry("schedule", "nav.center.schedule"),
  saidCoreEntry("heartbeat", "nav.center.heartbeat"),
  saidCoreEntry("identity", "nav.center.identity"),
  saidCoreEntry("browser", "nav.center.browser"),
];

/** The section a bare `/center` names: what happened, the landing view. */
export const DEFAULT_CENTER_SECTION: CenterSection = "activity";

const CENTER_SECTION_NAMES: ReadonlySet<string> = new Set(CENTER_SECTIONS.map((section) => section.value));

/** The view a bare `/settings` names, and the one a reader who has not opened Settings sees. */
export const DEFAULT_SETTINGS_VIEW: SettingsView = "overview";

/** The settings views with something of a person's own; the rest are the household's, an admin's to open. */
const OWN_SETTINGS_VIEWS: readonly SettingsView[] = ["overview", "account", "memory", "hardware", "permissions"];

/** The settings view shown for the one an address names: a member's own, whatever it names. */
export const settingsViewFor = (view: SettingsView, admin: boolean): SettingsView =>
  admin || OWN_SETTINGS_VIEWS.includes(view) ? view : "account";

const SETTINGS_VIEW_NAMES: ReadonlySet<string> = new Set(SETTINGS_VIEWS.map((view) => view.value));

/** What the URL says the page shows. */
export interface PageRoute {
  readonly route: Route;
  /**
   * The settings view named, or the last one the reader opened. It is carried
   * while they are on another route — the chat's URL does not spell it — so
   * leaving Settings and returning keeps the view rather than resetting it.
   */
  readonly view: SettingsView;
  /** The page under that view: one of `SETTINGS_SUBS`, or the id of a device, a person or a provider. */
  readonly settingsSub?: string | undefined;
  /** The address named a page that Settings has not: the overview stands for it, and says so. */
  readonly settingsUnknown?: true | undefined;
  /** The setting that a search found, by its words, for its page to point out: the page's alone, never in the address. */
  readonly settingsFind?: { readonly name: string } | undefined;
  /** A device is to be added on Home devices, and which time that was asked for: the page's alone, never in the address. */
  readonly addDevice?: number | undefined;
  /** The same of a person on People. */
  readonly addPerson?: number | undefined;
  /** The page of the chats list the URL names. */
  readonly chats?: ChatsView | undefined;
  /** The device the URL names, on a page of its own. */
  readonly deviceId?: string | undefined;
  /** The session the URL names, when it names one. */
  readonly taskId: string | undefined;
  /** The routine the URL names, in the Center's Schedule section. */
  readonly routineId?: string | undefined;
  /** The run of that routine the URL names. */
  readonly runId?: string | undefined;
  /** The reminder the URL names, in the Center's Schedule section. */
  readonly reminderId?: string | undefined;
  /** The plain schedule the URL names, in the Center's Schedule section. */
  readonly scheduleId?: string | undefined;
  /** That routine or schedule was opened to be changed, so its form is open, and which time that was asked for: the page's alone, never in the address. */
  readonly scheduleForm?: number | undefined;
  /** The Command Center section the URL names, on the center route. */
  readonly section?: CenterSection | undefined;
  /** The chat panel's tab the URL names, beside the session it names. */
  readonly panel?: PanelTab | undefined;
  /** Setup's section, when the address named a tab the panel had before (`/tasks/<id>/memory`): never written back. */
  readonly panelSection?: SetupSection | undefined;
  /** The address named a tab the panel had before: it is rewritten to the tab it opened. Never written back. */
  readonly panelFormer?: true | undefined;
  /** The app whose page the URL names. */
  readonly appId?: string | undefined;
  /** Its connect sheet is open over that page. */
  readonly appConnect?: boolean | undefined;
  /** The page under it with the rooms of its channel. */
  readonly appRooms?: boolean | undefined;
  /** The catalog opened at an entry, by its words: the page's alone, never in the address. */
  readonly appsQuery?: string | undefined;
  /** The Welcome step the URL names. */
  readonly stepId?: string | undefined;
  /** Welcome's `?all=1`: every step, done ones included; kept across its steps. */
  readonly welcomeAll?: boolean | undefined;
}

/** The chat, on whatever session the page holds. */
export const CHAT: PageRoute = { route: "chat", view: DEFAULT_SETTINGS_VIEW, taskId: undefined };

/** A path's non-empty segments, each decoded; a malformed escape is kept as it came. */
function segments(pathname: string): readonly string[] {
  return pathname
    .split("/")
    .filter((part) => part !== "")
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
}

/** Where Settings' former pages are now, by the address each had after `/settings/`; `web-search` is what a reader would guess. */
const FORMER_SETTINGS: ReadonlyMap<string, { readonly view: SettingsView; readonly sub?: string }> = new Map([
  ["general", { view: "overview" }],
  ["devices", { view: "account" }],
  ["home-devices", { view: "hardware" }],
  ["household", { view: "people" }],
  ["messaging", { view: "apps" }],
  ["apps/channels", { view: "apps" }],
  ["people/channels", { view: "people" }],
  ["system-prompt", { view: "instructions" }],
  ["search", { view: "abilities", sub: "web-search" }],
  ["web-search", { view: "abilities", sub: "web-search" }],
  ["ideas", { view: "abilities", sub: "ideas" }],
  ["plugins", { view: "advanced", sub: "plugins" }],
  ["credentials", { view: "advanced", sub: "keys" }],
]);

/** A page of Settings, with nothing open of the one the reader came from: what a move to it sets. An app's page is one of Apps by its id. */
export const settingsPage = (view: SettingsView, sub?: string, find?: string) => {
  const appId = view === "apps" && sub !== undefined && settingsSubLabel(view, sub) === undefined ? sub : undefined;
  return {
    route: "settings",
    view,
    settingsSub: appId === undefined ? sub : undefined,
    settingsFind: find === undefined ? undefined : { name: find },
    settingsUnknown: undefined,
    addDevice: undefined,
    addPerson: undefined,
    appId,
    appConnect: undefined,
    appRooms: undefined,
    appsQuery: undefined,
  } as const satisfies Partial<PageRoute>;
};

/**
 * The page a pathname names. Only the shapes above are routes: `/settings/`
 * and `/chat` are the same pages they spell without the slack, and everything
 * else — an old link, a typo, a path this build does not know — is the chat.
 */
export function parseRoute(pathname: string, search = ""): PageRoute {
  const parts = segments(pathname);
  const [first, second] = parts;
  // The old Routines tab's addresses: the same pages, under Schedule.
  if (first === "routines") {
    const [, , third, runId] = parts;
    if (parts.length === 1) return schedule();
    if (parts.length === 2) return schedule({ routineId: second });
    if (parts.length === 4 && third === "runs") return schedule({ routineId: second, runId });
  }
  if (first === "center" && second === "schedule" && parts.length > 2) {
    const [, , kind, id, runs, runId] = parts;
    if (kind === "routines" && parts.length === 4) return schedule({ routineId: id });
    if (kind === "routines" && parts.length === 6 && runs === "runs") return schedule({ routineId: id, runId });
    if (kind === "reminders" && parts.length === 4) return schedule({ reminderId: id });
    if (kind === "schedules" && parts.length === 4) return schedule({ scheduleId: id });
  }
  // A section this build does not have is the Center's landing section, and
  // the address is corrected to `/center` rather than kept naming it.
  if (first === "center" && parts.length <= 2) {
    return {
      ...CHAT,
      route: "center",
      section: second !== undefined && CENTER_SECTION_NAMES.has(second) ? (second as CenterSection) : DEFAULT_CENTER_SECTION,
    };
  }
  if (first === "chats" && parts.length === 2 && isChatsView(second)) return { ...CHAT, route: "chats", chats: second };
  if (first === "devices" && parts.length === 2) return { ...CHAT, route: "device", deviceId: second };
  if (first === "ideas" && parts.length === 1) return { ...CHAT, route: "ideas" };
  if (first === "welcome" && parts.length <= 2)
    return {
      ...CHAT,
      route: "welcome",
      ...(second === undefined ? {} : { stepId: second }),
      ...(new URLSearchParams(search).get("all") === "1" ? { welcomeAll: true } : {}),
    };
  // Settings → Schedules folded into Schedule.
  if (first === "settings" && second === "schedules" && parts.length === 2) return schedule();
  // An app's page, its connect sheet over it, and its channel's rooms.
  if (first === "settings" && second === "apps" && parts.length >= 3 && parts.length <= 4) {
    const third = parts[2] as string;
    if (parts.length === 3 && settingsSubLabel("apps", third) === undefined && !FORMER_SETTINGS.has(`apps/${third}`))
      return { route: "settings", view: "apps", taskId: undefined, appId: third };
    if (parts[3] === "connect") return { route: "settings", view: "apps", taskId: undefined, appId: third, appConnect: true };
    if (parts[3] === "rooms") return { route: "settings", view: "apps", taskId: undefined, appId: third, appRooms: true };
  }
  // A part of a device's page.
  if (first === "settings" && second === "hardware" && parts.length === 4 && isDevicePart(parts[3] as string))
    return { route: "settings", view: "hardware", settingsSub: `${parts[2] as string}/${parts[3] as string}`, taskId: undefined };
  if (first === "settings" && parts.length <= 3) {
    const [, , third] = parts;
    const former = FORMER_SETTINGS.get(parts.slice(1).join("/"));
    const view =
      former?.view ?? (second !== undefined && SETTINGS_VIEW_NAMES.has(second) ? (second as SettingsView) : DEFAULT_SETTINGS_VIEW);
    // A page this build does not have under a view is the view.
    const sub = former === undefined ? (third !== undefined && hasSub(view, third) ? third : undefined) : former.sub;
    const isUnknown = former === undefined && second !== undefined && !SETTINGS_VIEW_NAMES.has(second);
    return {
      route: "settings",
      view,
      ...(sub === undefined ? {} : { settingsSub: sub }),
      ...(isUnknown ? { settingsUnknown: true as const } : {}),
      taskId: undefined,
    };
  }
  if (first === "tasks" && parts.length === 2 && second !== undefined) return { ...CHAT, taskId: second };
  if (first === "tasks" && parts.length === 3 && second !== undefined && isChatPanelTab(parts[2]))
    return { ...CHAT, taskId: second, panel: parts[2] };
  // A tab the panel had before it was three: where its content is now.
  const former = first === "tasks" && parts.length === 3 && second !== undefined ? formerPanelTab(parts[2]) : undefined;
  if (former !== undefined && second !== undefined)
    return {
      ...CHAT,
      taskId: second,
      panel: former.tab,
      panelFormer: true,
      ...(former.section === undefined ? {} : { panelSection: former.section }),
    };
  // A plugin's tab: `/tasks/<id>/plugin:<plugin-id>/<contribution-id>`.
  const pluginTab = parts.length === 4 ? `${parts[2]}/${parts[3]}` : undefined;
  if (first === "tasks" && second !== undefined && isPluginPanelTab(pluginTab)) return { ...CHAT, taskId: second, panel: pluginTab };
  return CHAT;
}

/** The Center's Schedule section, or a page inside it. */
function schedule(inside: Pick<PageRoute, "routineId" | "runId" | "reminderId" | "scheduleId"> = {}): PageRoute {
  return { ...CHAT, route: "center", section: "schedule", ...inside };
}

/** Where a page lives: the one spelling of each route, and the read of `parseRoute`. */
export function routePath(page: PageRoute): string {
  if (page.route === "center") {
    if (page.section === "schedule") {
      if (page.routineId !== undefined) {
        const routine = `/center/schedule/routines/${encodeURIComponent(page.routineId)}`;
        return page.runId === undefined ? routine : `${routine}/runs/${encodeURIComponent(page.runId)}`;
      }
      if (page.reminderId !== undefined) return `/center/schedule/reminders/${encodeURIComponent(page.reminderId)}`;
      if (page.scheduleId !== undefined) return `/center/schedule/schedules/${encodeURIComponent(page.scheduleId)}`;
    }
    return page.section === undefined || page.section === DEFAULT_CENTER_SECTION ? "/center" : `/center/${page.section}`;
  }
  if (page.route === "chats" && page.chats !== undefined) return `/chats/${page.chats}`;
  if (page.route === "device" && page.deviceId !== undefined) return `/devices/${encodeURIComponent(page.deviceId)}`;
  if (page.route === "ideas") return "/ideas";
  if (page.route === "welcome")
    return `${page.stepId === undefined ? "/welcome" : `/welcome/${encodeURIComponent(page.stepId)}`}${page.welcomeAll === true ? "?all=1" : ""}`;
  if (page.route === "settings" && page.view === "apps" && page.settingsSub === undefined) {
    if (page.appId !== undefined)
      return `/settings/apps/${encodeURIComponent(page.appId)}${page.appConnect === true ? "/connect" : page.appRooms === true ? "/rooms" : ""}`;
  }
  if (page.route === "settings") {
    if (page.view === DEFAULT_SETTINGS_VIEW) return "/settings";
    return `/settings/${page.view}${page.settingsSub === undefined ? "" : `/${pathOfSub(page.view, page.settingsSub)}`}`;
  }
  if (page.taskId === undefined) return "/";
  const task = `/tasks/${encodeURIComponent(page.taskId)}`;
  return page.panel === undefined ? task : `${task}/${page.panel}`;
}

/** A session's address. */
export const taskPath = (taskId: string): string => routePath({ ...CHAT, taskId });

/** The address of a page of the chats list. */
export const chatsPath = (chats: ChatsView): string => routePath({ ...CHAT, route: "chats", chats });

/** The address of a device's own page. */
export const devicePath = (deviceId: string): string => routePath({ ...CHAT, route: "device", deviceId });

/** A Command Center section's address. */
export const centerPath = (section: CenterSection): string => routePath({ ...CHAT, route: "center", section });

/** A routine's page inside Schedule. */
export const routinePath = (routineId: string): string => routePath(schedule({ routineId }));

/** A reminder's page inside Schedule. */
export const reminderPath = (reminderId: string): string => routePath(schedule({ reminderId }));

/** A plain schedule's page inside Schedule. */
export const schedulePath = (scheduleId: string): string => routePath(schedule({ scheduleId }));

/** Every page inside Schedule closed: what a move to a section or another route clears. */
export const NO_SCHEDULE_PAGE = {
  routineId: undefined,
  runId: undefined,
  reminderId: undefined,
  scheduleId: undefined,
  scheduleForm: undefined,
} as const satisfies Partial<PageRoute>;

/** The addresses of Apps: the list, an app's page, its connect sheet, its channel's rooms. */
export const appsPath = (where: { readonly appId?: string; readonly connect?: boolean; readonly rooms?: boolean } = {}): string =>
  routePath({
    route: "settings",
    view: "apps",
    taskId: undefined,
    ...(where.appId === undefined ? {} : { appId: where.appId }),
    ...(where.connect === true ? { appConnect: true } : {}),
    ...(where.rooms === true ? { appRooms: true } : {}),
  });

/** The address of a settings view, or of the page `sub` under it. */
export const settingsPath = (view: SettingsView, sub?: string): string =>
  routePath({ route: "settings", view, settingsSub: sub, taskId: undefined });

/** A permission rule's address: Permissions, at that rule. */
export const rulePath = (ruleId: string): string => `${settingsPath("permissions")}#rule-${encodeURIComponent(ruleId)}`;

/** A plain primary click, which the page follows in place; a modified one opens the address as the browser would. */
export const isPlainClick = (event: {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly button: number;
}): boolean => !(event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0);

/** The page's address, as this module reads and writes it: `window`, or a test's fake. */
export interface PageNavigation {
  readonly location: { readonly pathname: string; readonly search?: string };
  readonly history: {
    pushState(data: unknown, unused: string, url?: string): void;
    replaceState(data: unknown, unused: string, url?: string): void;
  };
  addEventListener(type: "popstate", listener: () => void): void;
  removeEventListener(type: "popstate", listener: () => void): void;
}

/** Where the reader is going: the page itself, or the change from the current one. */
type RouteChange = PageRoute | ((page: PageRoute) => PageRoute);

/** One navigation's options: `replace` swaps the current entry rather than adding one. */
interface RouteOptions {
  readonly replace?: boolean;
}

/** How a page goes elsewhere: `usePageRoute`'s `navigate`. */
export type Navigate = (next: RouteChange, options?: RouteOptions) => void;

/**
 * The page the address bar names, and how to go elsewhere. With no host
 * (a component test, a page without `window`) the route still changes in
 * memory: the shell works, it just has no address to keep.
 *
 * A host that names a path this module does not know is corrected once, by
 * `replaceState`, so the address bar and the page agree and Back is not
 * offered a page that does not exist. `popstate` — Back, Forward, a bookmark
 * — is read back into the page, with what `onBack` changes.
 */
export function usePageRoute(
  navigation: PageNavigation | undefined,
  onBack?: { readonly current: (() => void) | undefined },
): {
  readonly page: PageRoute;
  readonly navigate: Navigate;
} {
  const [page, setPage] = useState<PageRoute>(() =>
    navigation === undefined ? CHAT : parseRoute(navigation.location.pathname, navigation.location.search),
  );
  const latest = useRef(page);
  useEffect(() => {
    latest.current = page;
  }, [page]);
  const navigate = useCallback(
    (next: RouteChange, options?: RouteOptions) => {
      const target = typeof next === "function" ? next(latest.current) : next;
      if (navigation !== undefined) {
        const url = routePath(target);
        // Clicking the route the reader is already on is not a step: a
        // duplicate entry would make Back appear to do nothing.
        if (`${navigation.location.pathname}${navigation.location.search ?? ""}` !== url) {
          const write = options?.replace === true ? navigation.history.replaceState : navigation.history.pushState;
          write.call(navigation.history, null, "", url);
        }
      }
      latest.current = target;
      setPage(target);
    },
    [navigation],
  );
  useEffect(() => {
    if (navigation === undefined) return;
    const read = (): void => {
      onBack?.current?.();
      setPage(parseRoute(navigation.location.pathname, navigation.location.search));
    };
    navigation.addEventListener("popstate", read);
    return () => navigation.removeEventListener("popstate", read);
  }, [navigation, onBack]);
  useEffect(() => {
    if (navigation === undefined) return;
    // A query only Welcome reads (`?all=1`) stays; the path is what is corrected.
    const canonical = routePath(parseRoute(navigation.location.pathname, navigation.location.search));
    if (navigation.location.pathname !== canonical.split("?")[0]) navigation.history.replaceState(null, "", canonical);
  }, [navigation]);
  return { page, navigate };
}
