import {
  describeDisplayDeclaration,
  describeIdeasDeclaration,
  describeMemoryDeclaration,
  describeOnboardingDeclaration,
  describePluginApps,
  describePluginHeartbeat,
  describePluginTool,
  describePluginUiContribution,
  describeRouterDeclaration,
  pluginRunningVersion,
  type PluginModHookView,
  type PluginView,
} from "@tavi/contracts";

import { codeLabel, firstLine, listed } from "../../lib/format.js";
import { translateCore, translateNow, type useT } from "../../lib/i18n.js";
import type { UiKey } from "../../locales/en.js";

type Translate = ReturnType<typeof useT>;
export type PluginVersionView = PluginView["versions"][number];

/** What a plugin is called: a built-in by Tavi's own word for it, any other by its author's. */
export const pluginName = (plugin: Pick<PluginView, "name" | "words">): string => plugin.words?.name ?? plugin.name;

/** An MCP server is a plugin too, but an app to a person: Settings → Apps has it. */
export const addedPlugins = (plugins: readonly PluginView[]): readonly PluginView[] => plugins.filter(({ kind }) => kind === "external");

export const proposedOf = (plugin: PluginView): readonly PluginVersionView[] =>
  plugin.versions.filter(({ reviewState }) => reviewState === "proposed");

/** How many plugins a person added, how many of Tavi's own they may turn off, and how many versions wait for their review. */
export function pluginCounts(plugins: readonly PluginView[]): {
  readonly added: number;
  readonly builtin: number;
  readonly waiting: number;
} {
  const added = addedPlugins(plugins);
  return {
    added: added.length,
    builtin: plugins.filter(({ kind, core }) => kind === "builtin" && !core).length,
    waiting: added.reduce((sum, plugin) => sum + proposedOf(plugin).length, 0),
  };
}

/** A plugin that only adds to the canvas: no owner code and no hooks, so the owner never loads it. */
const canvasOnly = (plugin: PluginView): boolean => plugin.uiOnly === true && plugin.mods === undefined;

/**
 * The running state worth a badge. Not loaded is said only of an enabled plugin, as when it loads; of a disabled one it
 * would only repeat that. A plugin that only adds to the canvas is never loaded by the owner: it applies at once, so it
 * has no start to wait for.
 */
export function phaseSaid(plugin: PluginView): string | undefined {
  if (plugin.phase === undefined || plugin.phase === "ready" || plugin.installed === false) return undefined;
  if (plugin.phase === "not_composed")
    return plugin.enabled && !canvasOnly(plugin) ? translateNow("settings.plugins.loadsNext") : undefined;
  return plugin.phase;
}

/** Something about it is not as it should be: a fold that holds it opens. */
export const needsLook = (plugin: PluginView): boolean => plugin.phase !== undefined && phaseSaid(plugin) !== undefined;

/** Its code runs inside Tavi with all of its rights, not apart from it: said on its row for as long as it does. */
export const runsUnconfined = (plugin: PluginView): boolean =>
  plugin.kind === "external" &&
  plugin.runsOwnerCode &&
  (plugin.activeVersion !== undefined || plugin.isolation !== undefined) &&
  plugin.isolation !== "process";

/** A version only `tavi plugins approve --in-process` can approve: owner code that cannot be a confined worker. */
export const needsTerminal = (version: PluginVersionView): boolean =>
  version.workerRefusal !== undefined && version.runsOwnerCode && version.mcp === undefined;

/** What a hook's failure does, as its line says it; a rule this page does not know reads as it arrives. */
const FAILURE_RULES: Readonly<Record<string, UiKey>> = {
  skip: "settings.plugins.failure.skip",
  drop: "settings.plugins.failure.drop",
  ask: "settings.plugins.failure.ask",
  deny: "settings.plugins.failure.deny",
  withhold: "settings.plugins.failure.withhold",
};

/** A sentence with one full stop, whether its author wrote one or not. */
const sentence = (text: string): string => `${text.trim().replace(/\.+$/, "")}.`;

const hookSaid = (hook: PluginModHookView): string =>
  `${translateNow(hook.contextTrusted === true ? "settings.plugins.hookTrusted" : "settings.plugins.hook", {
    event: hook.event,
    onFailure: codeLabel(FAILURE_RULES, hook.onFailure),
  })} ${sentence(hook.disclosure)} ${hook.reads}`;

/** What a plugin declares, whether one of its versions says it or the plugin as it runs. */
type Declared = Partial<
  Pick<
    PluginVersionView,
    | "tools"
    | "router"
    | "heartbeat"
    | "heartbeatSignals"
    | "memory"
    | "ideas"
    | "onboarding"
    | "ui"
    | "mods"
    | "commands"
    | "capabilities"
    | "channels"
    | "display"
  >
>;

/** Everything `declared` adds to Tavi, a line for each: a tool, a channel, a hook, its part in the memory. */
function adds(declared: Declared): string[] {
  return [
    ...(declared.tools ?? []).map((tool) => describePluginTool(tool, translateCore)),
    ...(declared.capabilities ?? []).map(({ id, kind, disclosure }) =>
      translateNow("settings.plugins.review.provider", { id, kind, disclosure: sentence(disclosure) }),
    ),
    ...(declared.router === undefined ? [] : [describeRouterDeclaration(declared.router, translateCore)]),
    ...describePluginHeartbeat(declared, translateCore),
    ...(declared.memory === undefined ? [] : [describeMemoryDeclaration(declared.memory, translateCore)]),
    ...(declared.ideas === undefined ? [] : [describeIdeasDeclaration(declared.ideas, translateCore)]),
    ...(declared.onboarding === undefined ? [] : [describeOnboardingDeclaration(declared.onboarding, translateCore)]),
    ...(declared.display === undefined ? [] : [sentence(describeDisplayDeclaration(declared.display, translateCore))]),
    ...(declared.channels ?? []).map(({ label, kind, disclosure, endpoints }) =>
      [
        translateNow("settings.plugins.review.channel", { label, kind, disclosure: disclosure.replace(/\.+$/, "") }),
        ...(endpoints.length === 0 ? [] : [translateNow("settings.plugins.review.reaches", { endpoints: endpoints.join("; ") })]),
      ].join(" "),
    ),
    ...(declared.ui?.contributions ?? []).map((contribution) =>
      translateNow("settings.plugins.review.canvas", {
        what: describePluginUiContribution(contribution, translateCore).replace(/\.+$/, ""),
      }),
    ),
    ...(declared.mods ?? []).map(hookSaid),
    ...(declared.commands ?? []).map(({ name, description }) =>
      translateNow("settings.plugins.command", { name, description: sentence(description) }),
    ),
  ];
}

/** What the plugin that runs now adds, for its row's Details. */
export const addsNow = (plugin: PluginView): string[] => adds({ ...pluginRunningVersion(plugin), ...plugin });

/**
 * Where a version's code would run and what it reaches: a confined worker's network domains and the secrets it holds as
 * they are, or why it cannot be one. None for a version that runs no code of its own (a UI-only one).
 */
function runs(version: PluginVersionView): string[] {
  if (!version.runsOwnerCode || version.mcp !== undefined) return [];
  const domains = version.networkDomains ?? [];
  const secrets = version.rawSecrets ?? [];
  return [
    version.workerRefusal !== undefined
      ? translateNow("settings.plugins.review.inProcess", { reason: version.workerRefusal })
      : domains.length === 0
        ? translateNow("settings.plugins.review.workerNoNetwork")
        : translateNow("settings.plugins.review.worker", { domains: domains.join(", ") }),
    ...(secrets.length === 0 ? [] : [translateNow("settings.plugins.review.rawSecrets", { secrets: secrets.join(", ") })]),
  ];
}

/** One part of a version's review: what a person decides on, a line for each thing it declares. */
export interface ReviewPart {
  readonly title: UiKey;
  readonly lines: readonly string[];
  /** Its author's own words, not Tavi's. */
  readonly author?: true;
}

/** Everything a version declares, as its review says it: it is decided on this, not on the version that runs. */
export function reviewParts(version: PluginVersionView): readonly ReviewPart[] {
  const added = adds(version);
  const settings = Object.entries(version.configFields).map(([key, field]) => field.label ?? key);
  const parts: readonly ReviewPart[] = [
    { title: "settings.plugins.review.adds", lines: added.length === 0 ? [translateNow("settings.plugins.review.addsNothing")] : added },
    { title: "settings.plugins.review.runs", lines: runs(version) },
    { title: "settings.plugins.review.asksFor", lines: settings.length === 0 ? [] : [settings.join(", ")] },
    {
      title: "settings.plugins.review.author",
      lines: version.apps === undefined ? [] : describePluginApps(version.apps, translateCore).map(sentence),
      author: true,
    },
    {
      title: "settings.plugins.review.packages",
      lines: (version.provenance?.packages ?? []).map((pkg) => `${pkg.name} ${pkg.version} (${pkg.license})`),
    },
  ];
  return parts.filter(({ lines }) => lines.length > 0);
}

/**
 * What a proposed version declares that the one running now does not, packages apart: those change with every version.
 * Undefined when none was approved, so all of it is new.
 */
export function newInVersion(plugin: PluginView, version: PluginVersionView): readonly string[] | undefined {
  const before = plugin.versions.find((other) => other.version === plugin.activeVersion && other.reviewState === "approved");
  if (before === undefined) return undefined;
  // Part by part: a name its author chose for a setting must not hide a new line of Tavi's own.
  const known = new Map(reviewParts(before).map(({ title, lines }) => [title, lines]));
  return reviewParts(version).flatMap(({ title, lines }) =>
    title === "settings.plugins.review.packages" ? [] : lines.filter((line) => known.get(title)?.includes(line) !== true),
  );
}

/** A version approved after the one a plugin that is on runs: turning it on once more moves it there. */
export function waitingVersion(plugin: PluginView): string | undefined {
  if (plugin.kind !== "external" || !plugin.enabled) return undefined;
  const approved = plugin.versions.filter(({ reviewState }) => reviewState === "approved").at(-1)?.version;
  return approved === plugin.activeVersion ? undefined : approved;
}

/** The parts of Tavi that a plugin may take over, each by its name. */
const PARTS: readonly {
  readonly of: "router" | "heartbeat" | "heartbeatSignals" | "memory" | "ideas" | "onboarding";
  readonly name: UiKey;
}[] = [
  { of: "router", name: "settings.plugins.part.router" },
  { of: "heartbeat", name: "settings.plugins.part.heartbeat" },
  { of: "heartbeatSignals", name: "settings.plugins.part.heartbeat" },
  { of: "memory", name: "settings.plugins.part.memory" },
  { of: "ideas", name: "settings.plugins.part.ideas" },
  { of: "onboarding", name: "settings.plugins.part.onboarding" },
];

/** What stops working while a plugin is off: Tavi's own words for a built-in's, what it declares for any other's. */
export function whatStops(t: Translate, plugin: PluginView): readonly string[] {
  if (plugin.words !== undefined) return plugin.words.stops === undefined ? [] : [plugin.words.stops];
  const version = pluginRunningVersion(plugin);
  const parts = [...new Set(PARTS.filter(({ of }) => version?.[of] !== undefined).map(({ name }) => t(name)))];
  const channels = (version?.channels ?? []).map(({ label }) => label);
  const services = (version?.capabilities ?? []).map(({ id }) => id);
  const shown = (plugin.ui?.contributions ?? []).map(({ title }) => title);
  const stops = [
    ...plugin.tools.map(({ id, description }) => firstLine(description, 120) || id),
    ...(channels.length === 0 ? [] : [t("settings.plugins.stops.channels", { names: listed(channels) })]),
    ...(services.length === 0 ? [] : [t("settings.plugins.stops.services", { names: listed(services) })]),
    ...(shown.length === 0 ? [] : [t("settings.plugins.stops.shown", { names: listed(shown) })]),
    ...(parts.length === 0 ? [] : [t("settings.plugins.stops.parts", { names: listed(parts) })]),
    ...((plugin.commands ?? []).length === 0
      ? []
      : [t("settings.plugins.stops.commands", { names: listed((plugin.commands ?? []).map(({ name }) => `/${name}`)) })]),
    ...(plugin.mods ?? []).map(({ disclosure }) => disclosure),
  ];
  return stops.length === 0 && plugin.description !== "" ? [plugin.description] : stops;
}
