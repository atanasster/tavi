import { saidRecord } from "../shell/said.js";

/** The chat panel's tabs, in the order they are shown. */
export const CHAT_PANEL_TABS = ["activity", "files", "setup"] as const;
export type ChatPanelTab = (typeof CHAT_PANEL_TABS)[number];

export const CHAT_PANEL_LABELS: Readonly<Record<ChatPanelTab, string>> = saidRecord({
  activity: "chatPanel.tab.activity",
  files: "chatPanel.tab.files",
  setup: "chatPanel.tab.setup",
});

/** Setup's sections, in the order they are shown. */
const SETUP_SECTIONS = ["instructions", "model", "memory", "people", "reach", "earlier", "details"] as const;
export type SetupSection = (typeof SETUP_SECTIONS)[number];

export function isSetupSection(value: unknown): value is SetupSection {
  return typeof value === "string" && (SETUP_SECTIONS as readonly string[]).includes(value);
}

/** The section Setup shows open: the one the panel names, its first when it names none, none when the reader folded it. */
export function setupSectionOf(section: SetupSection | null | undefined): SetupSection | undefined {
  return section === null ? undefined : (section ?? SETUP_SECTIONS[0]);
}

/** Where in the panel a place is: a tab, and in Setup the section open. */
export interface PanelSpot {
  readonly tab: ChatPanelTab;
  readonly section?: SetupSection;
}

/**
 * The tabs the panel had before it was three: an address, a stored tab or a
 * link that names one opens where its content is now — the chat's schedule in
 * Activity, the rest as a section of Setup.
 */
const FORMER_TABS: Readonly<Record<string, PanelSpot>> = {
  schedule: { tab: "activity" },
  memory: { tab: "setup", section: "memory" },
  instructions: { tab: "setup", section: "instructions" },
  details: { tab: "setup", section: "details" },
};

/** Where a former tab's content is now; undefined for a name the panel never had. */
export function formerPanelTab(value: unknown): PanelSpot | undefined {
  return typeof value === "string" && Object.hasOwn(FORMER_TABS, value) ? FORMER_TABS[value] : undefined;
}

export function isChatPanelTab(value: unknown): value is ChatPanelTab {
  return typeof value === "string" && (CHAT_PANEL_TABS as readonly string[]).includes(value);
}

/**
 * A tab a UI plugin contributes (slot `chat.panel.tab`): `plugin:<plugin-id>/<contribution-id>`, shown after the
 * built-in ones while the plugin is enabled and placed there.
 */
export type PluginPanelTab = `plugin:${string}`;
/** Any tab the panel can show: a built-in, or a contributed one. */
export type PanelTab = ChatPanelTab | PluginPanelTab;

const PLUGIN_TAB = /^plugin:[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+\/[a-z][a-z0-9-]*$/;

export function isPluginPanelTab(value: unknown): value is PluginPanelTab {
  return typeof value === "string" && value.length <= 120 && PLUGIN_TAB.test(value);
}

export function isPanelTab(value: unknown): value is PanelTab {
  return isChatPanelTab(value) || isPluginPanelTab(value);
}

/** A contribution's tab, by its key (`<plugin-id>/<contribution-id>`). */
export function pluginPanelTab(key: string): PluginPanelTab {
  return `plugin:${key}`;
}
