import { chmodSync } from "node:fs";

import type { ChannelDescriptor, ChannelsPayload, ConnectableApp, MessagingConnectionRecord } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appsCommand } from "../../src/features/apps/owner.js";
import type { AppsContext } from "../../src/features/apps/registry.js";
import {
  channelDescriptorOf,
  registerChannelDescriptor,
  setSharedClientBindings,
  unregisterChannelDescriptor,
} from "../../src/features/channels/catalog.js";
import { createLocalCredentialStore } from "../../src/features/credentials/store.js";
import { BUILTIN_CHANNELS } from "../../src/features/plugins/catalog.js";

/**
 * Connected apps while the `gmail` pack is missing, beside another app of Google's shared client (a channel plugin
 * bound to it): a saved, signed-in Gmail account still counts in Google's shared grant, so the other app's sign-out
 * never revokes it at Google; and changing Google's client signs the Gmail account out here, to be connected again
 * once the pack is back, saying so.
 */

const GMAIL = "@tavi/plugin-gmail";
vi.mock("../../src/shared/optional-import.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/shared/optional-import.js")>();
  return {
    ...actual,
    packInstalled: (packageName: string) => packageName !== GMAIL && actual.packInstalled(packageName),
    optionalImport: (specifier: string, packageName: string | readonly string[], importer?: (specifier: string) => Promise<unknown>) =>
      [packageName].flat().includes(GMAIL) ? Promise.resolve(undefined) : actual.optionalImport(specifier, packageName, importer),
  };
});

const NOW = "2026-10-15T12:00:00.000Z";
const CLIENT = "111-shared.apps.googleusercontent.com";

const shipped = BUILTIN_CHANNELS.find((channel) => channel.pluginId === "tavi.gmail")?.descriptor as ChannelDescriptor;
/** A reviewed channel plugin that signs in at Google's own addresses, bound to Google's shared client. */
const acme: ChannelDescriptor = {
  ...shipped,
  providerId: "acme-mail",
  label: "Acme Mail",
  app: { ...shipped.app, name: "Acme Mail", provider: "google", mailbox: false, calendar: false },
} as unknown as ChannelDescriptor;

beforeEach(() => {
  registerChannelDescriptor(acme, "acme.mail", undefined, "1.0.0");
  setSharedClientBindings(new Map([["google", { pluginId: "acme.mail", version: "1.0.0" }]]));
});

const directories = temporaryDirectories();
afterEach(() => {
  unregisterChannelDescriptor("acme-mail");
  setSharedClientBindings(new Map());
  directories.cleanup();
});

const signedIn = (connectionId: string, providerId: string): MessagingConnectionRecord => ({
  connectionId,
  providerId,
  workspaceId: "default",
  accountIdentity: "you@gmail.com",
  settings: {},
  credentialRefs: { oauth: `channels.${connectionId}.oauth` },
  enabled: true,
  configRevision: 1,
  authState: "connected",
  createdAt: NOW,
  updatedAt: NOW,
});

/** An owner's Connected apps over a saved Gmail account (its pack missing) and an Acme Mail account, both signed in. */
async function fake() {
  const directory = directories.create("tavi-gmail-missing-apps-");
  chmodSync(directory, 0o700);
  await createLocalCredentialStore(directory).setSecret("oauth-clients.google.id", CLIENT);
  const connections = [signedIn("gmail-default", "gmail"), signedIn("acme-1", "acme-mail")];
  const sent: ChannelsPayload[] = [];
  const expired: string[] = [];
  const context: AppsContext = {
    mcp: async () => ({ ok: true, result: { servers: { enabled: true, workspaceId: "default", servers: [] } } }),
    plugins: async () => ({ ok: true, result: {} }),
    views: async () => [],
    manifestOf: () => undefined,
    connections: async () => connections,
    descriptorOf: (providerId) => channelDescriptorOf(providerId),
    descriptors: () => [acme],
    rules: { inForce: async () => [], put: async () => undefined, remove: async () => false },
    getMeta: async () => undefined,
    setMeta: async () => undefined,
    workspaceSettings: async () => ({}),
    workspaceIds: () => ["default"],
    credentialRefs: async () => new Set(["oauth-clients.google.id"]),
    dataDirectory: directory,
    now: () => NOW,
    actor: "operator:cli",
    channels: async (payload) => {
      sent.push(payload);
      return { ok: true, result: { ok: true } };
    },
    expireSignIn: async (connection) => {
      expired.push(connection.connectionId);
    },
  };
  return { context, sent, expired };
}

async function acmeApp(context: AppsContext): Promise<ConnectableApp | undefined> {
  const answer = await appsCommand(context, { action: "list", workspaceId: "default" });
  if (!answer.ok) throw new Error(answer.error.message);
  return (answer.result as { readonly apps: readonly ConnectableApp[] }).apps.find((app) => app.name === "Acme Mail");
}

describe("Connected apps without the gmail pack", () => {
  it("counts the saved Gmail account in Google's grant: another Google app's sign-out leaves it at Google", async () => {
    const { context, sent } = await fake();
    const app = await acmeApp(context);
    expect(app?.accounts[0]).toMatchObject({ accountId: "acme-1", keptBy: ["Google (gmail-default)"] });

    const out = await appsCommand(context, {
      action: "disconnect",
      appId: app?.appId ?? "",
      accountId: "acme-1",
      remove: false,
      workspaceId: "default",
    });
    expect(out).toMatchObject({ ok: true, result: { disconnected: { keptBy: ["Google (gmail-default)"] } } });
    // Google's revoke is skipped: only Acme Mail's token goes, here.
    expect(sent).toEqual([{ action: "oauth-disconnect", workspaceId: "default", connectionId: "acme-1", upstream: false }]);
  });

  it("signs the Gmail account out here when Google's client changes, and says to reconnect it once the pack is back", async () => {
    const { context, sent, expired } = await fake();
    const app = await acmeApp(context);
    const configure = (clientId: string) =>
      appsCommand(context, {
        action: "configure",
        appId: app?.appId ?? "",
        accountId: "acme-1",
        values: { clientId },
        workspaceId: "default",
      });

    // The same client: nothing is signed out.
    expect(await configure(CLIENT)).toMatchObject({ ok: true, result: { configured: { accountId: "acme-1" } } });
    expect(expired).toEqual([]);

    const changed = await configure("222-other.apps.googleusercontent.com");
    expect(changed).toMatchObject({
      ok: true,
      result: {
        configured: {
          accountId: "acme-1",
          signedOut: "Gmail's sign-in was removed here; reconnect it once tavi.gmail is installed",
        },
      },
    });
    expect(expired).toEqual(["gmail-default"]);
    // Acme Mail's own client change still goes through the channels command, which signs its connections out.
    expect(sent.at(-1)).toEqual({ action: "oauth-client", providerId: "acme-mail", clientId: "222-other.apps.googleusercontent.com" });
  });
});
