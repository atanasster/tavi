import { afterEach, describe, expect, it } from "vitest";

import { CHAT_PANEL_TABS } from "../../../src/features/chat-panel/tabs.js";
import {
  CENTER_SECTIONS,
  CHAT,
  chatsPath,
  DEFAULT_CENTER_SECTION,
  DEFAULT_SETTINGS_VIEW,
  devicePath,
  parseRoute,
  routePath,
  ROUTES,
  schedulePath,
  settingsPage,
  settingsPath,
  rulePath,
  SETTINGS_GROUPS,
  SETTINGS_SUBS,
  SETTINGS_VIEWS,
  tabOf,
  type CenterSection,
  type PageRoute,
  deviceOfSub,
} from "../../../src/features/shell/route.js";
import { mcpReviewPath } from "../../../src/features/settings/McpServers.js";
import { TASK_STATUS_LABELS } from "../../../src/features/shell/shell.js";
import { setLocale } from "../../../src/lib/i18n.js";

/**
 * The page's address. Pure, so the grammar is asserted without a DOM:
 * one path per page, the one spelling of each, and everything else the chat.
 */

const chat = (taskId: string | undefined): PageRoute => ({ ...CHAT, taskId });
const schedule = (inside: Pick<PageRoute, "routineId" | "runId" | "reminderId" | "scheduleId"> = {}): PageRoute => ({
  ...CHAT,
  route: "center",
  section: "schedule",
  ...inside,
});
const routine = (routineId: string, runId?: string): PageRoute => schedule({ routineId, runId });
const settings = (view: PageRoute["view"]): PageRoute => ({ route: "settings", view, taskId: undefined });
const center = (section: CenterSection): PageRoute => ({ ...CHAT, route: "center", section });

describe("the page's address", () => {
  it("reads each route from its path", () => {
    expect(parseRoute("/")).toEqual(chat(undefined));
    expect(parseRoute("/chat")).toEqual(chat(undefined));
    expect(parseRoute("/tasks/task-1")).toEqual(chat("task-1"));
    expect(parseRoute("/settings")).toEqual(settings(DEFAULT_SETTINGS_VIEW));
    for (const view of SETTINGS_VIEWS) expect(parseRoute(`/settings/${view.value}`)).toEqual(settings(view.value));
  });

  it("names the Ideas tab /ideas, and nothing under it", () => {
    expect(parseRoute("/ideas")).toEqual({ ...CHAT, route: "ideas" });
    expect(parseRoute("/ideas/")).toEqual({ ...CHAT, route: "ideas" });
    expect(routePath({ ...CHAT, route: "ideas" })).toBe("/ideas");
    expect(parseRoute("/ideas/idea-1")).toEqual(chat(undefined));
  });

  it("names each section of the chats list, and what is archived", () => {
    for (const chats of ["mine", "people", "shared", "devices", "automatic", "archived"] as const) {
      const page: PageRoute = { ...CHAT, route: "chats", chats };
      expect(chatsPath(chats)).toBe(`/chats/${chats}`);
      expect(parseRoute(chatsPath(chats))).toEqual(page);
      expect(routePath(page)).toBe(chatsPath(chats));
    }
    for (const path of ["/chats", "/chats/other", "/chats/mine/more"]) expect(parseRoute(path)).toEqual(chat(undefined));
  });

  it("names a device's own page, whatever its id holds", () => {
    expect(devicePath("a/b c")).toBe("/devices/a%2Fb%20c");
    expect(parseRoute(devicePath("a/b c"))).toEqual({ ...CHAT, route: "device", deviceId: "a/b c" });
    for (const path of ["/devices", "/devices/hall/more"]) expect(parseRoute(path)).toEqual(chat(undefined));
  });

  it("lights the Chat tab on the pages of the chats list", () => {
    expect((["chat", "chats", "device", "center"] as const).map(tabOf)).toEqual(["chat", "chat", "chat", "center"]);
  });

  it("names a routine, and one of its runs, by id, inside Schedule", () => {
    expect(parseRoute("/center/schedule/routines/r1")).toEqual(routine("r1"));
    expect(parseRoute("/center/schedule/routines/r1/runs/run-1")).toEqual(routine("r1", "run-1"));
    expect(routePath(routine("r1"))).toBe("/center/schedule/routines/r1");
    expect(routePath(routine("r1", "run-1"))).toBe("/center/schedule/routines/r1/runs/run-1");
    expect(routePath(routine("a/b", "c d"))).toBe("/center/schedule/routines/a%2Fb/runs/c%20d");
    expect(parseRoute("/center/schedule/routines/a%2Fb/runs/c%20d")).toEqual(routine("a/b", "c d"));
  });

  it("reserves a reminder's address inside Schedule", () => {
    expect(parseRoute("/center/schedule/reminders/rem-1")).toEqual(schedule({ reminderId: "rem-1" }));
    expect(routePath(schedule({ reminderId: "a b" }))).toBe("/center/schedule/reminders/a%20b");
  });

  it("names a plain schedule's page inside Schedule", () => {
    expect(parseRoute("/center/schedule/schedules/s1")).toEqual(schedule({ scheduleId: "s1" }));
    expect(routePath(schedule({ scheduleId: "a/b" }))).toBe("/center/schedule/schedules/a%2Fb");
    expect(schedulePath("s 1")).toBe("/center/schedule/schedules/s%201");
    expect(parseRoute(schedulePath("a/b"))).toEqual(schedule({ scheduleId: "a/b" }));
  });

  it("redirects the Routines tab's and Settings → Schedules' old addresses to Schedule", () => {
    // Each parses as the new page; its path is the new address, which the
    // page writes back with `replaceState` (`usePageRoute`'s correction).
    const redirects: readonly (readonly [string, string, PageRoute])[] = [
      ["/routines", "/center/schedule", schedule()],
      ["/routines/", "/center/schedule", schedule()],
      ["/routines/r1", "/center/schedule/routines/r1", routine("r1")],
      ["/routines/r1/runs/run-1", "/center/schedule/routines/r1/runs/run-1", routine("r1", "run-1")],
      ["/routines/a%2Fb/runs/c%20d", "/center/schedule/routines/a%2Fb/runs/c%20d", routine("a/b", "c d")],
      ["/settings/schedules", "/center/schedule", schedule()],
    ];
    for (const [old, path, page] of redirects) {
      expect(parseRoute(old), old).toEqual(page);
      expect(routePath(parseRoute(old)), old).toBe(path);
    }
    expect(ROUTES.map((route) => route.value)).not.toContain("routines");
    expect(SETTINGS_VIEWS.map((view) => view.value)).not.toContain("schedules");
  });

  it("is slack about spelling and strict about routes: what it does not know is the chat", () => {
    expect(parseRoute("")).toEqual(chat(undefined));
    expect(parseRoute("/settings/")).toEqual(settings(DEFAULT_SETTINGS_VIEW));
    expect(parseRoute("//settings//models")).toEqual(settings("models"));
    // A view this build does not have: the settings, at their default view.
    expect(parseRoute("/settings/telepathy")).toEqual({ ...settings(DEFAULT_SETTINGS_VIEW), settingsUnknown: true });
    // Nothing else is a page.
    expect(parseRoute("/old-link")).toEqual(chat(undefined));
    expect(parseRoute("/tasks")).toEqual(chat(undefined));
    expect(parseRoute("/tasks/task-1/trajectory")).toEqual(chat(undefined));
    expect(parseRoute("/routines/r1/logs")).toEqual(chat(undefined));
    expect(parseRoute("/routines/r1/runs")).toEqual(chat(undefined));
    expect(parseRoute("/routines/r1/runs/run-1/extra")).toEqual(chat(undefined));
    expect(parseRoute("/center/schedule/routines")).toEqual(chat(undefined));
    expect(parseRoute("/center/schedule/routines/r1/logs")).toEqual(chat(undefined));
    expect(parseRoute("/center/schedule/reminders")).toEqual(chat(undefined));
    expect(parseRoute("/center/schedule/telepathy/x")).toEqual(chat(undefined));
    expect(parseRoute("/center/approvals/routines/r1")).toEqual(chat(undefined));
  });

  it("keeps a task id whole, whatever it holds", () => {
    expect(parseRoute("/tasks/task-1")).toEqual(chat("task-1"));
    expect(parseRoute("/tasks/a%2Fb%20c")).toEqual(chat("a/b c"));
    expect(routePath(chat("a/b c"))).toBe("/tasks/a%2Fb%20c");
    // A malformed escape is not a reason to lose the page: it is read as it came.
    expect(parseRoute("/tasks/%zz")).toEqual(chat("%zz"));
  });

  it("writes each page back to the one path that names it", () => {
    expect(routePath(chat(undefined))).toBe("/");
    expect(routePath(chat("task-1"))).toBe("/tasks/task-1");
    expect(routePath(schedule())).toBe("/center/schedule");
    expect(routePath(settings(DEFAULT_SETTINGS_VIEW))).toBe("/settings");
    expect(routePath(settings("instructions"))).toBe("/settings/instructions");
    expect(routePath(settings("people"))).toBe("/settings/people");
    expect(routePath({ ...settings("people"), settingsSub: "p/1" })).toBe("/settings/people/p%2F1");
  });

  it("opens Settings on its overview, and a page under another by its address", () => {
    expect(DEFAULT_SETTINGS_VIEW).toBe("overview");
    for (const [view, subs] of Object.entries(SETTINGS_SUBS))
      for (const { value } of subs) {
        const page = { ...settings(view as PageRoute["view"]), settingsSub: value };
        expect(parseRoute(`/settings/${view}/${value}`)).toEqual(page);
        expect(routePath(page)).toBe(`/settings/${view}/${value}`);
      }
    for (const view of ["hardware", "people", "models"] as const)
      expect(parseRoute(`/settings/${view}/some%20id`)).toEqual({ ...settings(view), settingsSub: "some id" });
  });

  it("says of an address that names no page of Settings that it names none, until another page is opened", () => {
    expect(parseRoute("/settings/cellar")).toEqual({ ...settings("overview"), settingsUnknown: true });
    for (const known of ["/settings", "/settings/hardware", "/settings/general"])
      expect(parseRoute(known)).not.toHaveProperty("settingsUnknown");
    expect(settingsPage("overview").settingsUnknown).toBeUndefined();
  });

  it("opens a part of a device's page, and none that there is not", () => {
    const part = { ...settings("hardware"), settingsSub: "hall/screen" };
    expect(parseRoute("/settings/hardware/hall/screen")).toEqual(part);
    expect(routePath(part)).toBe("/settings/hardware/hall/screen");
    expect(deviceOfSub("hall/screen")).toEqual({ id: "hall", part: "screen" });
    expect(deviceOfSub("hall")).toEqual({ id: "hall", part: undefined });
    expect(deviceOfSub(undefined)).toBeUndefined();
    expect(parseRoute("/settings/hardware/hall/cellar").settingsSub).toBeUndefined();
    expect(parseRoute("/settings/people/ana/screen").settingsSub).toBeUndefined();
  });

  it("sends every address Settings had to where its content is now", () => {
    const moved: Readonly<Record<string, string>> = {
      general: "/settings",
      search: "/settings/abilities/web-search",
      "web-search": "/settings/abilities/web-search",
      ideas: "/settings/abilities/ideas",
      "system-prompt": "/settings/instructions",
      credentials: "/settings/advanced/keys",
      plugins: "/settings/advanced/plugins",
      messaging: "/settings/apps",
      "apps/channels": "/settings/apps",
      "people/channels": "/settings/people",
      household: "/settings/people",
      devices: "/settings/account",
      "home-devices": "/settings/hardware",
    };
    for (const [old, now] of Object.entries(moved)) expect(routePath(parseRoute(`/settings/${old}`)), old).toBe(now);
  });

  it("names the Command Center and each of its sections, Activity by default", () => {
    expect(ROUTES.map((route) => route.label)).toEqual(["Chat", "Ideas", "Center", "Settings"]);
    expect(DEFAULT_CENTER_SECTION).toBe("activity");
    expect(parseRoute("/center")).toEqual(center("activity"));
    expect(parseRoute("/center/")).toEqual(center("activity"));
    for (const section of CENTER_SECTIONS) expect(parseRoute(`/center/${section.value}`)).toEqual(center(section.value));
    expect(routePath(center("activity"))).toBe("/center");
    expect(routePath({ ...CHAT, route: "center" })).toBe("/center");
    expect(routePath(center("approvals"))).toBe("/center/approvals");
    expect(routePath(center("identity"))).toBe("/center/identity");
  });

  it("reads a section it does not know as the Center's landing section, whose path corrects the address", () => {
    expect(parseRoute("/center/telepathy")).toEqual(center("activity"));
    expect(routePath(parseRoute("/center/telepathy"))).toBe("/center");
    // Deeper paths are pages only under Schedule.
    expect(parseRoute("/center/activity/x")).toEqual(chat(undefined));
  });

  it("round-trips every page the grammar can write", () => {
    const pages: readonly PageRoute[] = [
      chat(undefined),
      chat("task-1"),
      chat("a/b c"),
      schedule(),
      routine("r1"),
      routine("r1", "run-1"),
      schedule({ reminderId: "rem-1" }),
      ...SETTINGS_VIEWS.map((view) => settings(view.value)),
      ...CENTER_SECTIONS.map((section) => center(section.value)),
      ...CHAT_PANEL_TABS.map((panel) => ({ ...chat("task-1"), panel })),
    ];
    for (const page of pages) expect(parseRoute(routePath(page))).toEqual(page);
  });

  it("names the chat panel's tab beside its session, and only a tab it knows", () => {
    expect(parseRoute("/tasks/task-1/files")).toEqual({ ...chat("task-1"), panel: "files" });
    expect(routePath({ ...chat("task-1"), panel: "setup" })).toBe("/tasks/task-1/setup");
    // With no session there is no address to carry the tab.
    expect(routePath({ ...chat(undefined), panel: "setup" })).toBe("/");
    expect(parseRoute("/tasks/task-1/telepathy")).toEqual(chat(undefined));
  });

  it("opens a tab the panel had before it was three where its content is now", () => {
    expect(parseRoute("/tasks/task-1/schedule")).toEqual({ ...chat("task-1"), panel: "activity", panelFormer: true });
    expect(parseRoute("/tasks/task-1/memory")).toEqual({ ...chat("task-1"), panel: "setup", panelFormer: true, panelSection: "memory" });
    expect(parseRoute("/tasks/task-1/instructions")).toEqual({
      ...chat("task-1"),
      panel: "setup",
      panelFormer: true,
      panelSection: "instructions",
    });
    expect(parseRoute("/tasks/task-1/details")).toEqual({ ...chat("task-1"), panel: "setup", panelFormer: true, panelSection: "details" });
    // The section is the old address's alone: the address written back names the tab.
    expect(routePath({ ...chat("task-1"), panel: "setup", panelFormer: true, panelSection: "memory" })).toBe("/tasks/task-1/setup");
  });
});

describe("settingsPath", () => {
  it("spells a page of Settings as routePath does, and a rule at its anchor", () => {
    expect([rulePath("r 1"), settingsPath("overview"), settingsPath("advanced", "keys")]).toEqual([
      "/settings/permissions#rule-r%201",
      "/settings",
      "/settings/advanced/keys",
    ]);
  });
});

describe("Apps' routes", () => {
  it("reads and writes the list, its own pages, an app and its connect sheet", async () => {
    const { appsPath } = await import("../../../src/features/shell/route.js");
    const apps = (extra: Partial<PageRoute> = {}): PageRoute => ({ route: "settings", view: "apps", taskId: undefined, ...extra });
    expect(parseRoute("/settings/apps")).toEqual(apps());
    for (const page of ["discover", "incoming"]) expect(parseRoute(`/settings/apps/${page}`)).toEqual(apps({ settingsSub: page }));
    expect(parseRoute("/settings/apps/google-calendar")).toEqual(apps({ appId: "google-calendar" }));
    expect(parseRoute("/settings/apps/mcp.gcal/connect")).toEqual(apps({ appId: "mcp.gcal", appConnect: true }));
    expect(parseRoute("/settings/apps/mcp.gcal/rooms")).toEqual(apps({ appId: "mcp.gcal", appRooms: true }));
    // A fourth segment that is neither is no route of the apps view.
    expect(parseRoute("/settings/apps/x/y").route).toBe("chat");
    for (const where of [{}, { appId: "mcp.gcal" }, { appId: "mcp.gcal", connect: true }, { appId: "mcp.gcal", rooms: true }]) {
      expect(appsPath(where)).toBe(routePath(parseRoute(appsPath(where))));
    }
    expect(appsPath({ appId: "a b" })).toBe("/settings/apps/a%20b");
  });

  it("moves to an app's page by its id, as to any page of Apps", () => {
    expect(settingsPage("apps", "mcp.gcal")).toMatchObject({ appId: "mcp.gcal", settingsSub: undefined });
    expect(settingsPage("apps", "discover")).toMatchObject({ appId: undefined, settingsSub: "discover" });
    expect(settingsPage("hardware", "hall")).toMatchObject({ appId: undefined, settingsSub: "hall" });
  });

  it("sends an old MCP review link to Apps, naming the server in the query", () => {
    expect(mcpReviewPath("mcp.gcal")).toBe("/settings/apps?review=mcp.gcal");
  });

  describe("in another language", () => {
    afterEach(async () => {
      await setLocale("en");
    });

    it("says the tables' words in the page's language when they are read", async () => {
      await setLocale("bg");
      expect(ROUTES.map((route) => route.label)).toEqual(["Чат", "Идеи", "Център", "Настройки"]);
      expect(SETTINGS_GROUPS.map((group) => group.label)).toEqual(["Ти", "У дома", "Tavi", "Контрол"]);
      expect(TASK_STATUS_LABELS.idle).toBe("готов");
    });
  });
});
