import { translateNow } from "../../lib/i18n.js";
import type { UiKey } from "../../locales/en.js";
import { SETTINGS_SUBS, SETTINGS_VIEWS, settingsSubLabel, settingsViewFor, type SettingsView } from "../shell/route.js";

/** Whose Settings these are, and what the owner offers them. */
export interface SettingsOffer {
  readonly admin: boolean;
  /** People sign in to this Tavi. */
  readonly accounts: boolean;
  /** The owner offers Ideas. */
  readonly ideas: boolean;
}

/** A setting that can be searched for, by the words its page shows. */
interface SettingEntry {
  readonly view: SettingsView;
  readonly sub?: string;
  /** Its name, as its row or heading says it. */
  readonly label: UiKey;
  readonly help?: UiKey;
  /** What else people call it. */
  readonly words?: UiKey;
  /** Shown where people sign in, or only where nobody does; on both when absent. */
  readonly where?: "accounts" | "solo";
  /** Listed for an admin alone, on a page that a member has too. */
  readonly admin?: true;
  /** It is on the page of each thing listed there, such as a device's: the list opens, to choose which. */
  readonly each?: true;
}

const on = (view: SettingsView, sub: string | undefined, entries: readonly Omit<SettingEntry, "view" | "sub">[]): readonly SettingEntry[] =>
  entries.map((entry) => ({ view, ...(sub === undefined ? {} : { sub }), ...entry }));

/** One entry for each setting on the pages, which `settings-index.test.tsx` checks both ways against the pages themselves. */
export const SETTINGS_INDEX: readonly SettingEntry[] = [
  ...on("account", undefined, [
    { label: "settings.account.name", help: "settings.account.nameHint", where: "accounts" },
    { label: "settings.account.password", words: "settings.find.password", where: "accounts" },
    { label: "settings.language.label", help: "settings.language.hint", words: "settings.find.language" },
    { label: "settings.general.timezone", help: "settings.account.timezoneHint", words: "settings.find.timezone" },
    { label: "settings.browser.profile.title", words: "settings.find.browserProfile", where: "accounts" },
  ]),
  ...on("memory", undefined, [
    { label: "settings.memory.open", help: "settings.memory.openHint", words: "settings.find.memories" },
    { label: "settings.memory.use", help: "settings.memory.useOn", words: "settings.find.pauseMemory", admin: true },
    { label: "settings.memory.learn", help: "settings.memory.learnOff", admin: true },
    { label: "settings.memory.sensitive", help: "settings.memory.sensitiveSkipHint", admin: true },
    { label: "center.memoryModel.group.preference", help: "settings.memory.keep", admin: true },
    { label: "center.memoryModel.group.fact", help: "settings.memory.keep", admin: true },
    { label: "center.memoryModel.group.lesson", help: "settings.memory.keep", admin: true },
    { label: "settings.memory.search", help: "settings.memory.wordsHint", words: "settings.find.meaning", admin: true },
    { label: "settings.memory.digest", help: "settings.memory.digestOn", admin: true },
    { label: "settings.memory.tidy", help: "settings.memory.tidyOff", admin: true },
    { label: "center.memoryModel.limit.contextTokens.label", help: "center.memoryModel.limit.contextTokens.hint", admin: true },
    { label: "center.memoryModel.limit.evidence.label", help: "center.memoryModel.limit.evidence.hint", admin: true },
    { label: "center.memoryModel.limit.proposalDays.label", help: "center.memoryModel.limit.proposalDays.hint", admin: true },
    { label: "center.memoryModel.limit.maxRecords.label", help: "center.memoryModel.limit.maxRecords.hint", admin: true },
    { label: "settings.memory.provider", help: "settings.memory.builtInHint", words: "settings.find.memoryPlugin", admin: true },
  ]),
  ...on("people", undefined, [
    {
      label: "settings.household.livesHere",
      help: "settings.household.livesHereHelp",
      words: "settings.find.livesHere",
      where: "accounts",
    },
    { label: "settings.language.label", help: "settings.home.about", words: "settings.find.language", where: "accounts" },
    { label: "settings.general.timezone", help: "settings.home.about", words: "settings.find.timezone", where: "accounts" },
  ]),
  ...on("access", undefined, [
    { label: "settings.access.here", help: "settings.access.hereAbout", where: "accounts" },
    { label: "settings.access.home", help: "settings.access.homeAbout", words: "settings.find.homeNetwork", where: "accounts" },
    { label: "settings.access.tailscale", help: "settings.access.tailscaleAbout", words: "settings.find.tailscale", where: "accounts" },
  ]),
  ...on("hardware", undefined, [
    { label: "settings.things.title", words: "settings.find.lights", admin: true },
    { label: "settings.device.remember", help: "settings.device.rememberHint", words: "settings.find.readings", admin: true },
    { label: "settings.device.comfortable", help: "settings.device.comfortableHint", words: "settings.find.comfort", admin: true },
    { label: "settings.hardware.doorLabel", help: "settings.hardware.doorHelp", words: "settings.find.homeDevices", admin: true },
    { label: "settings.hardware.server.title", words: "settings.find.serverName", admin: true },
    { label: "settings.hardware.name", words: "settings.find.deviceName", each: true, admin: true },
    { label: "settings.device.room", words: "settings.find.room", each: true, admin: true },
    { label: "settings.device.volume", words: "settings.find.volume", each: true, admin: true },
    { label: "settings.device.brightness", words: "settings.find.brightness", each: true, admin: true },
  ]),
  ...on("models", undefined, [
    { label: "settings.modelsPage.default", help: "settings.modelsPage.defaultPurpose", words: "settings.find.models" },
    { label: "settings.modelsPage.connections", words: "settings.find.providers" },
    { label: "settings.modelsPage.role.main", help: "settings.modelsPage.purpose.main" },
    { label: "settings.modelsPage.role.extraction", help: "settings.modelsPage.purpose.extraction" },
    { label: "settings.modelsPage.role.compaction", help: "settings.modelsPage.purpose.compaction" },
    { label: "settings.modelsPage.role.fast", help: "settings.modelsPage.purpose.fast" },
    { label: "settings.modelsPage.role.embedding", help: "settings.modelsPage.purpose.embedding" },
    { label: "settings.modelsPage.role.vision", help: "settings.modelsPage.purpose.vision" },
    { label: "settings.modelsPage.ollamaThinking", help: "settings.modelsPage.ollamaThinkingOn", words: "settings.find.ollamaThinking" },
    { label: "settings.video.analysers", words: "settings.find.video" },
  ]),
  ...on("abilities", undefined, [
    { label: "settings.tools.summaries.title", help: "settings.tools.summaries.on", words: "settings.find.summaries" },
    { label: "settings.tools.summaries.model", help: "settings.tools.summaries.modelHint", words: "settings.find.summaries" },
    { label: "settings.tools.skills.title", help: "settings.tools.skills.on", words: "settings.find.skills" },
    { label: "settings.tools.tasksHome.title", help: "settings.tools.tasksHome.help", words: "settings.find.tasks" },
  ]),
  ...on("abilities", "browser", [
    { label: "settings.browser.thumbnails.title", words: "settings.find.thumbnails" },
    { label: "settings.browser.profile.title", words: "settings.find.browserProfile", where: "solo" },
  ]),
  ...on("abilities", "flights", [
    { label: "settings.tools.flights.kiwi", help: "settings.tools.flights.on" },
    { label: "settings.tools.flights.google", help: "settings.tools.flights.googlePage" },
    { label: "settings.tools.flights.key", help: "settings.tools.flights.noKey" },
  ]),
  ...on("abilities", "prices", [{ label: "settings.tools.prices.key", help: "settings.tools.prices.noKey" }]),
  ...on("abilities", "video", [
    { label: "settings.tools.video.check", help: "settings.tools.video.on" },
    { label: "settings.tools.video.keep", help: "settings.tools.video.keepHint" },
  ]),
  ...on("abilities", "ideas", [
    { label: "ideas.settings.enabled" },
    { label: "ideas.settings.chips" },
    { label: "ideas.settings.writtenBy" },
    { label: "ideas.settings.digest", words: "settings.find.digest" },
    { label: "ideas.settings.source.memory", help: "ideas.settings.source.memoryHint" },
    { label: "ideas.settings.source.tasks", help: "ideas.settings.source.tasksHint" },
    { label: "ideas.settings.source.brief", help: "ideas.settings.source.briefHint" },
    { label: "ideas.settings.forget", help: "ideas.settings.forgetHint" },
  ]),
  ...on("apps", undefined, [{ label: "apps.pause.title", help: "apps.pause.help", words: "settings.find.pauseApps" }]),
  ...on("apps", "incoming", [{ label: "apps.incoming.address", help: "apps.incoming.addressHelp" }, { label: "apps.incoming.port" }]),
  ...on("permissions", undefined, [
    { label: "settings.permissions.always", words: "settings.find.rules" },
    { label: "settings.permissions.untilTomorrow", words: "settings.find.grants" },
    { label: "settings.permissions.orders", help: "settings.permissions.ordersHelp", words: "settings.find.untrusted", admin: true },
    { label: "settings.permissions.detector", help: "settings.permissions.detectorHelp", words: "settings.find.detector", admin: true },
    { label: "settings.redact.title", help: "settings.redact.help", words: "settings.find.redact", admin: true },
    { label: "settings.permissions.held", words: "settings.find.held" },
    { label: "settings.permissions.shipped", help: "settings.permissions.shippedAbout" },
  ]),
  ...on("advanced", "plugins", [
    { label: "settings.plugins.fromFolder", help: "settings.plugins.fromFolderHelp" },
    { label: "settings.canvas.browserView", help: "settings.canvas.browserViewHelp" },
    { label: "settings.plugins.builtIn", help: "settings.plugins.builtInAbout" },
    { label: "settings.plugins.core", help: "settings.plugins.coreAbout" },
  ]),
  ...on("advanced", "keys", [
    { label: "settings.keys.stored" },
    { label: "settings.keys.encryption" },
    { label: "settings.keys.add", help: "settings.keys.addHelp" },
  ]),
  ...on("advanced", undefined, [
    { label: "settings.general.setup", help: "settings.general.setupHint", words: "settings.find.setup" },
    { label: "settings.tools.deferral.title", help: "settings.tools.deferral.help", words: "settings.find.deferral" },
    { label: "settings.reset.title", help: "settings.reset.help", words: "settings.find.reset" },
  ]),
];

interface PageWords {
  readonly help: UiKey;
  readonly words?: UiKey;
}
/** What else people call a page, and one line about it, for those whose own name says too little; to a `member`, who has another part of it. */
const PAGES: Readonly<Record<Exclude<SettingsView, "overview">, PageWords & { readonly member?: PageWords }>> = {
  account: { help: "settings.about.account", words: "settings.find.account" },
  memory: { help: "settings.about.memory", words: "settings.find.memory" },
  people: { help: "settings.about.people", words: "settings.find.people" },
  hardware: {
    help: "settings.about.hardware",
    words: "settings.find.hardware",
    member: { help: "settings.things.aboutYours", words: "settings.find.lights" },
  },
  access: { help: "settings.about.access", words: "settings.find.access" },
  models: { help: "settings.about.models", words: "settings.find.models" },
  instructions: { help: "settings.about.instructions", words: "settings.find.instructions" },
  abilities: { help: "settings.about.abilities", words: "settings.find.abilities" },
  apps: { help: "settings.about.apps", words: "settings.find.apps" },
  permissions: { help: "settings.about.permissions", words: "settings.find.permissions" },
  advanced: { help: "settings.about.advanced" },
};
const SUB_PAGES: Readonly<Record<string, UiKey>> = {
  "abilities/web-search": "settings.find.search",
  "abilities/browser": "settings.find.browser",
  "abilities/flights": "settings.find.flights",
  "abilities/prices": "settings.find.prices",
  "abilities/video": "settings.find.video",
  "abilities/ideas": "settings.find.ideas",
  "advanced/plugins": "settings.find.plugins",
  "advanced/keys": "settings.find.keys",
  "apps/discover": "settings.find.discover",
  "apps/incoming": "settings.find.incoming",
};

const wordsOf = (view: Exclude<SettingsView, "overview">, admin: boolean): PageWords =>
  (admin ? undefined : PAGES[view].member) ?? PAGES[view];

/** One line on what a page of Settings holds. */
export const settingsAbout = (view: Exclude<SettingsView, "overview">, admin = true): string => translateNow(wordsOf(view, admin).help);

/** The pages of Settings that `offer` has, the overview apart. */
export const offeredSettings = (offer: SettingsOffer): readonly Exclude<SettingsView, "overview">[] =>
  SETTINGS_VIEWS.map(({ value }) => value).filter(
    (view): view is Exclude<SettingsView, "overview"> =>
      view !== "overview" && settingsViewFor(view, offer.admin) === view && (offer.accounts || view !== "access"),
  );

/** Whether `offer` has the page `sub` under `view`. */
export const offersSub = (view: SettingsView, sub: string, { ideas }: Pick<SettingsOffer, "ideas">): boolean =>
  !(view === "abilities" && sub === "ideas") || ideas;

/** What a search found: a page, or a setting on one. */
export interface FoundSetting {
  readonly view: SettingsView;
  readonly sub?: string | undefined;
  readonly label: string;
  /** The pages it is under, outermost first. */
  readonly where: readonly string[];
  /** It is a setting on that page, which points it out; the page itself otherwise. */
  readonly row: boolean;
}

/** The page of one thing that is there now, an app, a device or a person, by its own name. */
export interface NamedPage {
  readonly view: SettingsView;
  readonly sub: string;
  readonly name: string;
}

/** How many a search shows. */
const FOUND_MAX = 12;

const plain = (text: string): string => text.toLocaleLowerCase();

/** Whether it is called what was typed: all of it is in the name, begun at a word's start ("api key" is not SerpApi's). */
const isCalled = (name: string, wanted: readonly string[]): boolean =>
  ` ${name}`.includes(` ${wanted[0] ?? ""}`) && wanted.every((word) => name.includes(word));

/**
 * The pages and settings that `typed` finds for `offer`, in the page's language: each of its words stands in
 * one's name, help or other names. Those found by their name come first. `named`: the pages of what is there now.
 */
export function findSettings(typed: string, offer: SettingsOffer, named: readonly NamedPage[] = []): readonly FoundSetting[] {
  const wanted = plain(typed)
    .split(/\s+/u)
    .filter((word) => word !== "");
  if (wanted.length === 0) return [];
  const views = offeredSettings(offer);
  const labelOf = (view: SettingsView): string => SETTINGS_VIEWS.find(({ value }) => value === view)?.label ?? view;
  const found: { readonly entry: FoundSetting; readonly rank: number }[] = [];
  const consider = (entry: FoundSetting, ...others: readonly (UiKey | undefined)[]): void => {
    const name = plain(entry.label);
    const all = [name, ...others.flatMap((key) => (key === undefined ? [] : [plain(translateNow(key))]))].join(" ");
    if (!wanted.every((word) => all.includes(word))) return;
    found.push({ entry, rank: isCalled(name, wanted) ? 0 : 1 });
  };
  for (const view of views) {
    const { help, words } = wordsOf(view, offer.admin);
    consider({ view, label: labelOf(view), where: [], row: false }, help, words);
    for (const { value: sub, label } of (SETTINGS_SUBS as Partial<Record<SettingsView, readonly { value: string; label: string }[]>>)[
      view
    ] ?? [])
      if (offersSub(view, sub, offer)) consider({ view, sub, label, where: [labelOf(view)], row: false }, SUB_PAGES[`${view}/${sub}`]);
  }
  for (const { view, sub, name } of named)
    if (views.includes(view as Exclude<SettingsView, "overview">)) consider({ view, sub, label: name, where: [labelOf(view)], row: false });
  for (const { view, sub, label, help, words, where, admin, each } of SETTINGS_INDEX) {
    if (!views.includes(view as Exclude<SettingsView, "overview">) || (admin === true && !offer.admin)) continue;
    if (where !== undefined && (where === "accounts") !== offer.accounts) continue;
    if (sub !== undefined && !offersSub(view, sub, offer)) continue;
    const under = settingsSubLabel(view, sub);
    consider(
      { view, sub, label: translateNow(label), where: [labelOf(view), ...(under === undefined ? [] : [under])], row: each !== true },
      help,
      words,
    );
  }
  return found
    .sort((a, b) => a.rank - b.rank)
    .slice(0, FOUND_MAX)
    .map(({ entry }) => entry);
}

/**
 * What on a page is a setting's name: a row's, a heading's, a step's, or the title of a group whose rows are a list of
 * what is there. A row that leads to another page of Settings is that page's.
 */
const NAMES = [
  '.setting-name:not(a[href^="/settings/"] *, .setting-list *)',
  ".access-step-head strong",
  ".settings :is(h2, h3.eyebrow):not(.setting-group:not(.setting-list) > h2, .visually-hidden)",
].join(", ");

/** The names of the settings that `page` shows now, with the element of each. */
export function settingNames(page: ParentNode): readonly { readonly name: string; readonly element: HTMLElement }[] {
  return [...page.querySelectorAll<HTMLElement>(NAMES)].map((element) => ({ name: element.textContent.trim(), element }));
}
