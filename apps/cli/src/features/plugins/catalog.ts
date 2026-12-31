import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  keyedError,
  modHookViewsOf,
  type BuiltinPluginWords,
  type BuiltinPluginInfo,
  type BuiltinRouterProvider,
  type ChannelDescriptor,
  type ChannelHostServices,
  type ChannelCalendarKit,
  type ChannelMailboxKit,
  type MessagingConnectorDefinition,
  type ModsDeclaration,
  type PluginView,
} from "@tavi/contracts";
import { coreEnglish, type CoreKey, type CoreT } from "@tavi/contracts/locales/core";
import { CORE_EN } from "@tavi/contracts/locales/core-en";
import { BROWSER_VIEW_MANIFEST } from "@tavi/plugin-browser-view/manifest";
import * as gmail from "@tavi/plugin-gmail/descriptor";
import * as mailgun from "@tavi/plugin-mailgun/descriptor";
import { JEV_ROUTER } from "@tavi/plugin-router/manifest";
import * as telegram from "@tavi/plugin-telegram/descriptor";
import { hashPluginDirectory } from "@tavi/runtime";

import { GUARD_MODS, GUARD_PLUGIN_ID, guardMods } from "@tavi/plugin-guard/manifest";

import { COLLECTORS_PLUGIN_ID } from "../collectors/ids.js";
import { SITE_SKILLS_PLUGIN_ID } from "../browser/site-skills-ids.js";
import { FLIGHT_SEARCH_TOOL_ID, FLIGHTS_PLUGIN_ID } from "../flights/ids.js";
import { SENSORS_PLUGIN_ID } from "../sensor/ids.js";
import { optionalImport, packInstalled } from "../../shared/optional-import.js";
import { MCP_PACK, MCP_PACKAGES } from "../mcp/pack.js";

/** The plugin that opens every installed channel's saved connections: core, since every channel plugin needs it. */
export const CHANNEL_HOST_PLUGIN_ID = "tavi.channelhost";

/** The engines a person may turn off: each one's tools are offered while it is enabled. */
export const BROWSER_ENGINE_PLUGIN_ID = "tavi.browser";
/** Desktop control: experimental, macOS only, off until enabled. */
export const DESKTOP_PLUGIN_ID = "tavi.desktop";
export const PDF_ENGINE_PLUGIN_ID = "tavi.pdf";
export const VIDEO_ENGINE_PLUGIN_ID = "tavi.video";

/** A built-in's description, as the catalogue says it in English (`plugins.catalog.<id>`). */
function said(pluginId: string): string {
  return coreEnglish(`plugins.catalog.${pluginId}` as CoreKey);
}

/**
 * The plugins this build composes, as `tavi plugins list` and the
 * Plugins settings page present them. `core` cannot be disabled: it provides a
 * service another plugin depends on, or it is the confinement every plugin runs
 * under (`tavi.sandbox`, `tavi.limits`, `tavi.worker`). The others can be
 * switched off; composition leaves a disabled one out. `package` names the npm package a plugin's code ships in when
 * an install may leave it out; the core ones ship in packages every install has, and name none.
 * `test/plugins.test.ts` pins this list against what composition composes.
 */
export const BUILTIN_PLUGINS: readonly BuiltinPluginInfo[] = [
  // Composed beside the external plugins (`runtime/external-plugins.ts`), since it waits on what they provide.
  { id: "tavi.providerreadiness", description: said("tavi.providerreadiness"), core: true },
  { id: "tavi.providers", description: said("tavi.providers"), core: true },
  { id: "tavi.logger", description: said("tavi.logger"), core: true },
  { id: "tavi.persistence", description: said("tavi.persistence"), core: true },
  { id: "tavi.tools", description: said("tavi.tools"), core: true },
  { id: "tavi.access", description: said("tavi.access"), core: true },
  { id: "tavi.clock", description: said("tavi.clock"), core: true },
  { id: "tavi.router", description: said("tavi.router"), core: false, package: "@tavi/plugin-router" },
  { id: "tavi.models", description: said("tavi.models"), core: true },
  { id: "tavi.workflow", description: said("tavi.workflow"), core: true },
  { id: "tavi.retention", description: said("tavi.retention"), core: false },
  { id: "tavi.agentwaitscheduler", description: said("tavi.agentwaitscheduler"), core: false },
  { id: "tavi.schedules", description: said("tavi.schedules"), core: false },
  { id: "tavi.ideas", description: said("tavi.ideas"), core: false },
  { id: "tavi.heartbeat", description: said("tavi.heartbeat"), core: false },
  { id: "tavi.heartbeatagent", description: said("tavi.heartbeatagent"), core: false },
  { id: "tavi.ideasagent", description: said("tavi.ideasagent"), core: false },
  { id: "tavi.onboarding", description: said("tavi.onboarding"), core: false },
  { id: "tavi.heartbeatsignals", description: said("tavi.heartbeatsignals"), core: false },
  { id: "tavi.memoryprovider", description: said("tavi.memoryprovider"), core: false },
  { id: "tavi.memory", description: said("tavi.memory"), core: false },
  { id: "tavi.reminderrule", description: said("tavi.reminderrule"), core: false },
  { id: "tavi.reminders", description: said("tavi.reminders"), core: false },
  { id: "tavi.tasksummaries", description: said("tavi.tasksummaries"), core: false },
  { id: "tavi.localmessaging", description: said("tavi.localmessaging"), core: true },
  { id: CHANNEL_HOST_PLUGIN_ID, description: said("tavi.channelhost"), core: true },
  // The built-in channels, each its own plugin: disabled, its channel is not installed, and a plugin may take its place.
  { id: "tavi.telegram", description: said("tavi.telegram"), core: false, package: "@tavi/plugin-telegram", reaches: ["telegram.org"] },
  { id: "tavi.mailgun", description: said("tavi.mailgun"), core: false, package: "@tavi/plugin-mailgun", reaches: ["mailgun.net"] },
  {
    id: "tavi.gmail",
    description: said("tavi.gmail"),
    core: false,
    package: "@tavi/plugin-gmail",
    reaches: ["googleapis.com", "google.com"],
  },
  // Domain tools: composed with the owner's tools, left out while disabled.
  // Kiwi's search is reached through the owner's MCP client: without the `mcp` pack, flight search is not installed either.
  {
    id: FLIGHTS_PLUGIN_ID,
    description: said("tavi.flights"),
    core: false,
    package: "@tavi/plugin-flights",
    needs: [{ pack: MCP_PACK, packages: MCP_PACKAGES }],
    pack: "flights",
    tools: [FLIGHT_SEARCH_TOOL_ID],
    // Kiwi.com's public MCP server, and Google Flights' page (`features/flights/host.ts`).
    reaches: ["kiwi.com", "google.com"],
  },
  // The Home Assistant and the MQTT broker that a home runs already (`home`): heard by the owner, left out while disabled.
  { id: SENSORS_PLUGIN_ID, description: said("tavi.sensors"), core: false, package: "@tavi/plugin-sensors" },
  {
    id: BROWSER_ENGINE_PLUGIN_ID,
    description: said("tavi.browser"),
    core: false,
    package: "@tavi/plugin-browser",
    pack: "browser",
    tools: ["browser.*"],
  },
  { id: PDF_ENGINE_PLUGIN_ID, description: said("tavi.pdf"), core: false, package: "@tavi/plugin-pdf", pack: "pdf", tools: ["pdf.*"] },
  {
    id: VIDEO_ENGINE_PLUGIN_ID,
    description: said("tavi.video"),
    core: false,
    package: "@tavi/plugin-video",
    pack: "video",
    tools: ["video.*"],
  },
  { id: "tavi.sandbox", description: said("tavi.sandbox"), core: true },
  { id: "tavi.limits", description: said("tavi.limits"), core: true },
  { id: "tavi.worker", description: said("tavi.worker"), core: true },
  { id: SITE_SKILLS_PLUGIN_ID, description: said("tavi.siteskills"), core: false, package: "@tavi/plugin-site-skills" },
  {
    id: COLLECTORS_PLUGIN_ID,
    description: said("tavi.collectors"),
    core: false,
    package: "@tavi/plugin-collectors",
    pack: "collectors",
    tools: [
      "projects.get",
      "ga4.report",
      "gsc.query",
      "gcp.billing",
      "stripe.subscriptions",
      "news.search",
      "collect.daily",
      "reports.generate",
      "reports.history",
    ],
  },
  // Experimental: off until enabled, macOS only.
  {
    id: DESKTOP_PLUGIN_ID,
    description: said("tavi.desktop"),
    core: false,
    enabledByDefault: false,
    package: "@tavi/plugin-desktop",
    pack: "desktop",
    tools: ["desktop.*"],
  },
  // A first-party mod: off until enabled; its hooks join the turn while it is on.
  {
    id: GUARD_PLUGIN_ID,
    description: said("tavi.guard"),
    core: false,
    enabledByDefault: false,
    mods: GUARD_MODS,
    package: "@tavi/plugin-guard",
  },
  // UI only: nothing composes it; the canvas frames it.
  {
    id: BROWSER_VIEW_MANIFEST.id,
    description: BROWSER_VIEW_MANIFEST.description,
    core: false,
    uiOnly: true,
    ui: BROWSER_VIEW_MANIFEST.ui,
    package: "@tavi/plugin-browser-view",
  },
];

/**
 * Whether built-in `pluginId`'s package is installed beside this build (`packInstalled`), and every pack it needs; a
 * built-in that names no package, or an id this catalog does not have, always is.
 */
export function builtinInstalled(pluginId: string, installed: (packageName: string) => boolean = packInstalled): boolean {
  return builtinMissing(pluginId, installed) === undefined;
}

/**
 * Why built-in `pluginId` is not installed: its own package missing, or a pack it needs (`needs`); `undefined` when
 * it is installed.
 */
export function builtinMissing(
  pluginId: string,
  installed: (packageName: string) => boolean = packInstalled,
): { readonly package: string; readonly pack?: string } | undefined {
  const builtin = BUILTIN_PLUGINS.find((plugin) => plugin.id === pluginId);
  if (builtin?.package !== undefined && !installed(builtin.package)) return { package: builtin.package };
  for (const need of builtin?.needs ?? []) {
    const name = need.packages.find((candidate) => !installed(candidate));
    if (name !== undefined) return { package: name, pack: need.pack };
  }
  return undefined;
}

/** The tools an optional pack provides (ids, or `family.*`), and the built-in that registers them: none without the pack. */
export interface PackTools {
  readonly pack: string;
  /** The built-in whose package (and `needs`) the pack is; absent for the `mcp` pack, whose tools are the servers'. */
  readonly pluginId?: string;
  readonly tools: readonly string[];
}

/**
 * The optional packs' tools: each built-in's that registers some (`BuiltinPluginInfo.pack` and `tools`), and the `mcp`
 * pack's, its servers'. Without its pack none of these is registered, so what names one — a routine's research tools,
 * a skill's `allowed-tools` — says it needs the pack (`toolPackMissing`) rather than failing part-way.
 * `tests/tool-references.test.ts` holds this to the registrations, both ways, and to `scripts/packs.config.json`.
 */
export const PACK_TOOLS: readonly PackTools[] = [
  ...BUILTIN_PLUGINS.flatMap((plugin) =>
    plugin.pack === undefined || plugin.tools === undefined ? [] : [{ pack: plugin.pack, pluginId: plugin.id, tools: plugin.tools }],
  ),
  { pack: MCP_PACK, tools: ["mcp.*"] },
];

/** Whether `pattern` (an id or `family.*`) names `tool` (an id, or itself a `family.*` a skill may give): either covers the other. */
function namesTool(pattern: string, tool: string): boolean {
  const covers = (wide: string, narrow: string) => wide === narrow || (wide.endsWith(".*") && narrow.startsWith(wide.slice(0, -1)));
  return covers(pattern, tool) || covers(tool, pattern);
}

/** The pack that provides `toolId` (an id or `family.*`); undefined for core's tools and a plugin's own. */
export function packOfTool(toolId: string): PackTools | undefined {
  return PACK_TOOLS.find((entry) => entry.tools.some((pattern) => namesTool(pattern, toolId)));
}

/**
 * The pack `toolId` needs that is not installed here; undefined when it is, when the tool is no pack's, or when
 * `registered` says something registered here answers it. A `family.*` the pack does not own whole (`reports.*`,
 * where a plugin may add a tool of the family) is the pack's only when `registered` says nothing here matches it.
 */
export function toolPackMissing(
  toolId: string,
  installed: (packageName: string) => boolean = packInstalled,
  registered?: (toolId: string) => boolean,
): string | undefined {
  if (registered?.(toolId) === true) return undefined;
  const owner = packOfTool(toolId);
  if (owner === undefined) return undefined;
  if (toolId.endsWith(".*") && !owner.tools.includes(toolId) && registered === undefined) return undefined;
  const missing =
    owner.pluginId === undefined ? MCP_PACKAGES.some((name) => !installed(name)) : builtinMissing(owner.pluginId, installed) !== undefined;
  return missing ? owner.pack : undefined;
}

/** Whether a tool `registry` holds answers `toolId`: the id itself, or for a `family.*` any tool of the family. */
export function registeredIn(registry: {
  get(id: string): unknown;
  list(): readonly { readonly id: string }[];
}): (toolId: string) => boolean {
  return (toolId) =>
    toolId.endsWith(".*") ? registry.list().some((tool) => tool.id.startsWith(toolId.slice(0, -1))) : registry.get(toolId) !== undefined;
}

/** The built-ins whose hooks a person reads a disclosure of, by the language it is read in. */
const BUILTIN_MODS_IN: Readonly<Record<string, (t: CoreT) => ModsDeclaration>> = { [GUARD_PLUGIN_ID]: guardMods };

/** Built-in `pluginId` as Settings says it (`plugins.words.<id>`); undefined for an id the catalogue has no words for. */
function builtinWordsIn(pluginId: string, t: CoreT): BuiltinPluginWords | undefined {
  const said = (part: "name" | "does" | "stops"): string | undefined => {
    const key = `plugins.words.${pluginId}.${part}`;
    return Object.hasOwn(CORE_EN, key) ? t(key as CoreKey) : undefined;
  };
  const [name, does, stops] = [said("name"), said("does"), said("stops")];
  return name === undefined || does === undefined ? undefined : { name, does, ...(stops === undefined ? {} : { stops }) };
}

/**
 * A built-in's listing in `t`'s words: its name and what it does, its description and its hooks'
 * disclosures, for the canvas's plugin list and detail. Any other view, or a
 * built-in the catalogue has no words for (one whose UI is its own manifest's),
 * is as listed.
 */
export function builtinViewIn(view: PluginView, t: CoreT): PluginView {
  if (view.kind !== "builtin") return view;
  const key = `plugins.catalog.${view.id}`;
  const mods = BUILTIN_MODS_IN[view.id];
  const words = builtinWordsIn(view.id, t);
  return {
    ...view,
    ...(words === undefined ? {} : { words }),
    ...(Object.hasOwn(CORE_EN, key) ? { description: t(key as CoreKey) } : {}),
    ...(mods === undefined || view.mods === undefined ? {} : { mods: modHookViewsOf(mods(t), t) }),
  };
}

/**
 * A built-in channel's descriptor in `t`'s words; `undefined` for a provider
 * id no built-in channel of this build has.
 */
export function builtinChannelDescriptorIn(providerId: string, t: CoreT): ChannelDescriptor | undefined {
  const channel = BUILTIN_CHANNELS.find((candidate) => candidate.descriptor.providerId === providerId);
  return channel?.descriptorIn?.(t);
}

/** A built-in channel's code: its connector made for an owner, and the mailbox and calendar its accounts' tools use, if its app has them. */
export interface BuiltinChannelCode {
  /** Its connector, made with the services every channel gets, builtin or a plugin's (`ChannelHostServices`). */
  readonly connector: (host: ChannelHostServices<typeof globalThis.fetch>) => MessagingConnectorDefinition;
  readonly mailbox?: ChannelMailboxKit<typeof globalThis.fetch>;
  readonly calendar?: ChannelCalendarKit<typeof globalThis.fetch>;
}

/** A channel this build ships: its descriptor, and its code, loaded only when its plugin starts. */
export interface BuiltinChannel {
  /** The built-in plugin that installs it: disabled, the channel is not installed and its provider id is free. */
  readonly pluginId: string;
  readonly descriptor: ChannelDescriptor;
  /** Its descriptor in a language's words, for a person's screens (channel setup, Connected apps). */
  readonly descriptorIn?: (t: CoreT) => ChannelDescriptor;
  readonly load: () => Promise<BuiltinChannelCode>;
}

/**
 * A built-in channel: its descriptor's module, built in as data (`deps.alwaysBundle`), and its code's module, imported
 * only when the plugin starts. Its plugin is `tavi.<provider id>`, whose package (`BuiltinPluginInfo.package`) is its
 * pack's: an install may leave it out, and the code then loads as "not installed", with how to add it. Each module
 * gives its own under the names every built-in channel's share.
 */
function builtinChannel(
  own: { readonly descriptor: ChannelDescriptor; readonly descriptorIn: (t: CoreT) => ChannelDescriptor },
  code: () => Promise<{ readonly channel: BuiltinChannelCode }>,
): BuiltinChannel {
  const pluginId = `tavi.${own.descriptor.providerId}`;
  const packageName = BUILTIN_PLUGINS.find((plugin) => plugin.id === pluginId)?.package;
  return {
    pluginId,
    descriptor: own.descriptor,
    descriptorIn: own.descriptorIn,
    load: async () => {
      // Only the channel's own package missing is "not installed": the channel kit missing under it is a broken install.
      const loaded =
        packageName === undefined
          ? await code()
          : await optionalImport<{ readonly channel: BuiltinChannelCode }>(`${packageName}/channel`, packageName, code);
      if (loaded === undefined) throw keyedError("UNAVAILABLE", "error.plugin.notInstalled", { pluginId });
      return loaded.channel;
    },
  };
}

/**
 * The messaging channels this build ships, each its own built-in plugin,
 * loaded through the same registration a channel plugin's go through, with
 * builtin trust. `features/channels/catalog.ts` is how the rest of the owner
 * reads the ones installed.
 */
export const BUILTIN_CHANNELS: readonly BuiltinChannel[] = [
  builtinChannel(telegram, () => import("@tavi/plugin-telegram/channel")),
  builtinChannel(mailgun, () => import("@tavi/plugin-mailgun/channel")),
  builtinChannel(gmail, () => import("@tavi/plugin-gmail/channel")),
];

export const BUILTIN_CHANNEL_DESCRIPTORS: readonly ChannelDescriptor[] = BUILTIN_CHANNELS.map((channel) => channel.descriptor);

/**
 * The routing providers this build ships, as the owner knows them without
 * running them: their settings' schema, price sheet and readiness. The router's
 * commands and `doctor` read them here and name no provider of their own.
 */
export const BUILTIN_ROUTER_PROVIDERS: readonly BuiltinRouterProvider[] = [JEV_ROUTER];

/** A built-in routing provider by plugin id; undefined for any other. */
export function builtinRouterProvider(providerId: string): BuiltinRouterProvider | undefined {
  return BUILTIN_ROUTER_PROVIDERS.find((provider) => provider.id === providerId);
}

/** The built-in onboarding flow's provider (`tavi.onboarding`), for `tavi onboard` offline, as the owner's composition installs it. */
export { createBuiltinOnboardingProvider } from "@tavi/plugin-defaults/onboarding";

/**
 * The catalog with each UI built-in's content hash, read from the canvas
 * build that ships it (`<canvas>/plugins/<id>/`): what its `/plugin-ui/`
 * address names, and what the bridge checks its files against. A built-in
 * whose files are not there — no canvas built — gets no hash, so the canvas
 * is never offered it.
 */
export function builtinPluginsWithUi(
  canvasDirectory: string | undefined,
  plugins: readonly BuiltinPluginInfo[] = BUILTIN_PLUGINS,
): readonly BuiltinPluginInfo[] {
  return plugins.map((plugin) => {
    if (plugin.ui === undefined || canvasDirectory === undefined) return plugin;
    const directory = join(canvasDirectory, "plugins", plugin.id);
    // Not built: never offered. Files that are there but cannot be hashed are a broken install, and said so.
    if (!existsSync(directory)) return plugin;
    return { ...plugin, uiContentHash: hashPluginDirectory(directory).hash };
  });
}
