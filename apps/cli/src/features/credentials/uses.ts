import {
  FINNHUB_CREDENTIAL_REF,
  pluginClientSecretRef,
  RHUMB_CREDENTIAL_REF,
  SERPAPI_CREDENTIAL_REF,
  type CollectorSettings,
  type ConnectableApp,
  type CredentialUse,
  type CredentialUses,
  type ModelConnection,
  type PluginView,
  type Project,
  type SearchProviderConfig,
  type SensorSources,
} from "@tavi/contracts";

import { APPROVAL_PIN_CREDENTIAL_REF } from "../../runtime/approvals.js";
import { oauthClientCredentialRefs } from "../apps/oauth-clients.js";
import { mcpOAuthRef } from "../mcp/oauth-provider.js";
import { isPdfPassword } from "../pdf/password-ref.js";

/** What may name a stored key, as the owner has it now. */
export interface CredentialUsers {
  readonly connections: readonly Pick<ModelConnection, "label" | "credentialRef" | "wireApi">[];
  readonly searchProviders: readonly Pick<SearchProviderConfig, "providerId" | "kind" | "credentialRef">[];
  /** Channel connections, the removed ones left out. */
  readonly channels: readonly {
    readonly connectionId: string;
    readonly providerId: string;
    readonly credentialRefs: Readonly<Record<string, string>>;
  }[];
  /** What a channel's provider is called. */
  readonly channelName: (providerId: string) => string;
  readonly plugins: readonly Pick<PluginView, "id" | "name" | "words" | "configFields" | "config" | "instances">[];
  /** What each built-in routing provider is set to, by its plugin's id, for everyone who set one. */
  readonly routing: readonly Readonly<Record<string, Readonly<Record<string, unknown>>>>[];
  /** The daily brief's projects, parked ones too, and what every workspace's brief shares. */
  readonly projects: readonly Pick<Project, "id" | "name" | "stripeCredentialRef">[];
  readonly collectors: readonly CollectorSettings[];
  /** The apps, by whose accounts a channel's or a server's key is named, with how each account is now. */
  readonly apps: readonly Pick<ConnectableApp, "name" | "accounts">[];
  /** Each workspace's home systems. */
  readonly homes: readonly SensorSources[];
  /** The references bound on the command line that started the owner. */
  readonly launched: readonly string[];
}

/** The keys one part of Tavi alone reads, by the reference it reads each under. */
const OWN: Readonly<Record<string, CredentialUse>> = {
  [RHUMB_CREDENTIAL_REF]: { by: "model-news" },
  [SERPAPI_CREDENTIAL_REF]: { by: "flights" },
  [FINNHUB_CREDENTIAL_REF]: { by: "prices" },
  [APPROVAL_PIN_CREDENTIAL_REF]: { by: "approval-pin" },
};

/**
 * What uses each of `references`, by the name a person gave it or an app has. One that nothing here names is left
 * out: it was typed in by itself, or what used it is gone.
 */
export function credentialUses(references: readonly string[], users: CredentialUsers): CredentialUses {
  const uses = new Map<string, CredentialUse[]>(references.map((reference) => [reference, []]));
  const add = (reference: unknown, use: CredentialUse): void => {
    const there = typeof reference === "string" ? uses.get(reference) : undefined;
    // One key that the same thing names twice is one use of it.
    if (there === undefined || there.some((one) => one.by === use.by && one.name === use.name && one.account === use.account)) return;
    there.push(use);
  };
  /** An account as its app shows it, or `otherwise` for one no app lists. */
  const account = (accountId: string, otherwise: CredentialUse): CredentialUse => {
    for (const app of users.apps) {
      const found = app.accounts.find((one) => one.accountId === accountId);
      if (found === undefined) continue;
      const which = app.accounts.length > 1 ? { account: found.identity ?? found.label } : {};
      return { by: "app", name: app.name, ...which, health: found.health };
    }
    return otherwise;
  };

  for (const { label, credentialRef, wireApi } of users.connections) {
    // Only a ChatGPT sign-in speaks this one: what is stored is its token record.
    const signedIn = wireApi === "responses" ? { signIn: true as const } : {};
    add(credentialRef, { by: "models", name: label, ...signedIn });
  }
  for (const { providerId, kind, credentialRef } of users.searchProviders)
    add(credentialRef, { by: "search", name: providerId, search: kind });
  for (const { connectionId, providerId, credentialRefs } of users.channels) {
    const name = users.channelName(providerId);
    const use = account(connectionId, { by: "app", name });
    for (const reference of Object.values(credentialRefs)) add(reference, use);
    add(pluginClientSecretRef(providerId), { by: "app", name });
  }
  for (const plugin of users.plugins) {
    const use = account(plugin.id, { by: "plugin", name: plugin.words?.name ?? plugin.name });
    for (const [key, field] of Object.entries(plugin.configFields)) if (field.type === "credential") add(plugin.config[key], use);
    for (const { credentials } of plugin.instances ?? []) for (const reference of Object.values(credentials)) add(reference, use);
    add(mcpOAuthRef(plugin.id), { ...use, signIn: true });
    for (const settings of users.routing) add(settings[plugin.id]?.["credentialRef"], use);
  }
  for (const { id, name, stripeCredentialRef } of users.projects) add(stripeCredentialRef, { by: "brief", name: `Stripe (${name ?? id})` });
  for (const { googleServiceAccountRef, news } of users.collectors) {
    add(googleServiceAccountRef, { by: "brief", name: "Google" });
    add(news?.searchCredentialRef, { by: "brief" });
  }
  for (const home of users.homes) {
    add(home["home-assistant"]?.tokenRef, { by: "home", name: "Home Assistant" });
    add(home.mqtt?.passwordRef, { by: "home", name: "MQTT" });
  }
  for (const [reference, use] of Object.entries(OWN)) add(reference, use);
  for (const reference of users.launched) add(reference, { by: "launch" });
  for (const reference of references) if (isPdfPassword(reference)) add(reference, { by: "pdf" });
  // A provider's own OAuth app, which every app that signs in with it shares.
  for (const reference of references) {
    const provider = /^oauth-clients\.([^.]+)\./u.exec(reference)?.[1];
    if (provider === undefined || !Object.values(oauthClientCredentialRefs(provider)).includes(reference)) continue;
    add(reference, { by: "sign-in", name: provider.charAt(0).toUpperCase() + provider.slice(1) });
  }
  return Object.fromEntries([...uses].filter(([, by]) => by.length > 0));
}
