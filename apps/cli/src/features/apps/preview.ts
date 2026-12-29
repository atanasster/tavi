import {
  keyedError,
  type AppsPayload,
  type ChannelDescriptor,
  type ConnectableApp,
  type MessagingConnectionRecord,
  type PluginManifest,
  type PluginView,
} from "@tavi/contracts";

import { mcpAddManifest } from "../mcp/manifest.js";
import type { AppsContext } from "./registry.js";
import { channelApps } from "./sources/channel.js";
import { mcpApps } from "./sources/mcp.js";
import { PRESET_SLUGS } from "./slugs.js";

/**
 * The app a catalog entry would add, drawn by the source that will list it, from a record that is written nowhere: its
 * sheet says what it can do and what it asks for before anything is added. Its one account stands for the one to come.
 */
export async function previewApp(
  context: AppsContext,
  { entry, workspaceId }: Extract<AppsPayload, { readonly action: "preview" }>,
): Promise<ConnectableApp> {
  const t = await context.words(workspaceId);
  if (entry.kind === "channel") {
    const descriptor = context.descriptorOf(entry.providerId);
    if (descriptor === undefined) throw keyedError("NOT_FOUND", "error.apps.noChannel", { providerId: entry.providerId });
    const [app] = channelApps({
      connections: [connectionToCome(descriptor, workspaceId, context.now())],
      descriptorOf: () => descriptor,
      sharing: {},
      credentialRefs: await context.credentialRefs(),
      t,
    });
    return app as ConnectableApp;
  }
  const slug = PRESET_SLUGS[entry.id] ?? entry.id;
  const manifest = mcpAddManifest({ slug, form: { kind: "preset", preset: entry.id } });
  const [app] = mcpApps({
    views: [serverToCome(manifest, context.now())],
    rows: new Map(),
    reviews: new Map(),
    manifestOf: () => manifest,
    rules: [],
    settings: await context.workspaceSettings(workspaceId),
    workspaceId,
    sharing: {},
    credentialRefs: new Set(),
    t,
  });
  return app as ConnectableApp;
}

/** A channel's connection as it would first be saved: its settings' defaults, and no sign-in. */
function connectionToCome(descriptor: ChannelDescriptor, workspaceId: string, now: string): MessagingConnectionRecord {
  return {
    connectionId: descriptor.providerId,
    providerId: descriptor.providerId,
    workspaceId,
    label: descriptor.label,
    accountIdentity: "",
    settings: settingDefaults(descriptor),
    credentialRefs: {},
    enabled: true,
    configRevision: 1,
    authState: "none",
    createdAt: now,
    updatedAt: now,
  };
}

/** What a channel's settings are until they are changed. */
export function settingDefaults(descriptor: ChannelDescriptor): Readonly<Record<string, string | number | boolean>> {
  return Object.fromEntries(descriptor.settings.flatMap((field) => (field.default === undefined ? [] : [[field.key, field.default]])));
}

/** A server's plugin as it would first be installed: proposed, with nothing given. */
function serverToCome(manifest: PluginManifest, now: string): PluginView {
  return {
    id: manifest.id,
    kind: "mcp",
    name: manifest.name,
    description: manifest.description,
    enabled: true,
    core: false,
    versions: [
      {
        version: manifest.version,
        reviewState: "proposed",
        contentHash: "",
        installedAt: now,
        tools: [],
        configFields: manifest.config,
        runsOwnerCode: false,
      },
    ],
    tools: [],
    configFields: manifest.config,
    config: {},
    runsOwnerCode: false,
    ...(manifest.mcp === undefined ? {} : { mcp: manifest.mcp }),
  };
}
