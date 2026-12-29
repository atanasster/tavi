import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { createFixtureModel } from "@tavi/test-support/fakes";
import { describe, expect, it, vi } from "vitest";

import type { ConnectableApp, CredentialUses } from "@tavi/contracts";

import { credentialUses, type CredentialUsers } from "../../src/features/credentials/uses.js";
import { EXIT, main } from "../../src/main.js";
import { ATTACHED, useAttachedOwners } from "../support/attached-owner.js";

/** What Settings → Advanced → Stored keys says of each key: what in Tavi uses it, and how that is now. */

const NOBODY: CredentialUsers = {
  connections: [],
  searchProviders: [],
  channels: [],
  channelName: (providerId) => providerId,
  plugins: [],
  apps: [],
  homes: [],
  routing: [],
  projects: [],
  collectors: [],
  launched: [],
};
const app = (name: string, accountId: string, health: string) => ({ name, accounts: [{ accountId, health }] }) as unknown as ConnectableApp;

describe("what uses a stored key", () => {
  it("names models and search services by what a person called them, each once", () => {
    const users: CredentialUsers = {
      ...NOBODY,
      connections: [
        { label: "OpenRouter", credentialRef: "openrouter" },
        { label: "OpenRouter, cheap", credentialRef: "openrouter" },
        { label: "OpenRouter", credentialRef: "openrouter" },
        { label: "Elsewhere", credentialRef: "not-stored" },
        // Its stored value is a sign-in's token record, not a key to paste.
        { label: "ChatGPT", credentialRef: "chatgpt", wireApi: "responses" },
      ],
      searchProviders: [
        { providerId: "brave", kind: "brave", credentialRef: "search.brave" },
        { providerId: "searxng", kind: "searxng" },
      ],
    };
    expect(credentialUses(["openrouter", "chatgpt", "search.brave", "left-over"], users)).toEqual({
      chatgpt: [{ by: "models", name: "ChatGPT", signIn: true }],
      openrouter: [
        { by: "models", name: "OpenRouter" },
        { by: "models", name: "OpenRouter, cheap" },
      ],
      "search.brave": [{ by: "search", name: "brave", search: "brave" }],
    });
  });

  it("says whose account a key is of, for an app that has several", () => {
    const channel = (connectionId: string) => ({
      connectionId,
      providerId: "mail",
      credentialRefs: { token: `channels.${connectionId}.token` },
    });
    const accounts = [
      { accountId: "home", label: "Mail", identity: "me@example.com", health: "ready" },
      { accountId: "work", label: "Work mail", health: "ready" },
    ];
    const users: CredentialUsers = {
      ...NOBODY,
      channels: [channel("home"), channel("work")],
      apps: [{ name: "Mail", accounts } as unknown as ConnectableApp],
    };
    expect(credentialUses(["channels.home.token", "channels.work.token"], users)).toEqual({
      "channels.home.token": [{ by: "app", name: "Mail", account: "me@example.com", health: "ready" }],
      "channels.work.token": [{ by: "app", name: "Mail", account: "Work mail", health: "ready" }],
    });
  });

  it("names a channel's and a server's keys by the app, with how its account is", () => {
    const users: CredentialUsers = {
      ...NOBODY,
      channels: [
        { connectionId: "tg-1", providerId: "telegram", credentialRefs: { token: "channels.abc.token" } },
        { connectionId: "gone", providerId: "pager", credentialRefs: { token: "channels.def.token" } },
      ],
      channelName: (providerId) => (providerId === "pager" ? "Pager" : "Telegram"),
      plugins: [
        { id: "mcp.todoist", name: "todoist", configFields: { key: { type: "credential" } }, config: { key: "plugins.mcp.todoist.key" } },
        {
          id: "acme.jobs",
          name: "Jobs",
          configFields: { key: { type: "credential" }, city: { type: "string" } },
          config: { key: "jobs", city: "left-over" },
          instances: [
            { id: "one", factory: "one", workspaceId: "default", accountId: "me", settings: {}, credentials: { api: "jobs.api" } },
          ],
        },
      ],
      apps: [app("Telegram", "tg-1", "error"), app("Todoist", "mcp.todoist", "ready")],
    };
    const references = [
      ...["channels.abc.token", "channels.def.token", "channels.plugin-client.pager.secret"],
      ...["plugins.mcp.todoist.key", "plugins.mcp.todoist.oauth", "jobs", "jobs.api", "left-over"],
    ];
    expect(credentialUses(references, users)).toEqual({
      "channels.abc.token": [{ by: "app", name: "Telegram", health: "error" }],
      "channels.def.token": [{ by: "app", name: "Pager" }],
      "channels.plugin-client.pager.secret": [{ by: "app", name: "Pager" }],
      "plugins.mcp.todoist.key": [{ by: "app", name: "Todoist", health: "ready" }],
      "plugins.mcp.todoist.oauth": [{ by: "app", name: "Todoist", health: "ready", signIn: true }],
      jobs: [{ by: "plugin", name: "Jobs" }],
      "jobs.api": [{ by: "plugin", name: "Jobs" }],
    });
  });

  it("knows the keys that one part of Tavi alone reads, a home's, and a provider's shared sign-in", () => {
    const homes: CredentialUsers["homes"] = [
      { "home-assistant": { url: "http://home.local:8123", entities: ["sensor.hall"], tokenRef: "homeassistant.token" } },
      { mqtt: { url: "mqtt://home.local", entities: ["sensor.hall"], passwordRef: "mqtt.password" } },
    ];
    const references = [
      ...["rhumb", "serpapi", "finnhub", "approvals.pin", "homeassistant.token", "mqtt.password"],
      ...["oauth-clients.google.id", "oauth-clients.google.secret", "oauth-clients.google.other"],
    ];
    expect(credentialUses(references, { ...NOBODY, homes })).toEqual({
      rhumb: [{ by: "model-news" }],
      serpapi: [{ by: "flights" }],
      finnhub: [{ by: "prices" }],
      "approvals.pin": [{ by: "approval-pin" }],
      "homeassistant.token": [{ by: "home", name: "Home Assistant" }],
      "mqtt.password": [{ by: "home", name: "MQTT" }],
      "oauth-clients.google.id": [{ by: "sign-in", name: "Google" }],
      "oauth-clients.google.secret": [{ by: "sign-in", name: "Google" }],
    });
  });
});

describe("what uses a key outside Settings", () => {
  it("knows the daily brief's keys, a routing provider's, a PDF's password, and those given at the start", () => {
    const pdf = `pdf.${"a".repeat(64)}`;
    const users: CredentialUsers = {
      ...NOBODY,
      plugins: [
        { id: "tavi.router", name: "tavi.router", words: { name: "Routing by Jev", does: "Suggests." }, configFields: {}, config: {} },
      ],
      routing: [{ "tavi.router": { credentialRef: "jev" } }, { "tavi.router": {} }],
      projects: [
        { id: "acme", name: "Acme", stripeCredentialRef: "stripe.acme" },
        { id: "bare", stripeCredentialRef: "stripe.bare" },
      ],
      collectors: [{ googleServiceAccountRef: "google.sa", news: { searchCredentialRef: "news" } }, {}],
      launched: ["given"],
    };
    const references = [pdf, "pdf.notes", "jev", "stripe.acme", "stripe.bare", "google.sa", "news", "given"];
    expect(credentialUses(references, users)).toEqual({
      [pdf]: [{ by: "pdf" }],
      jev: [{ by: "plugin", name: "Routing by Jev" }],
      "stripe.acme": [{ by: "brief", name: "Stripe (Acme)" }],
      "stripe.bare": [{ by: "brief", name: "Stripe (bare)" }],
      "google.sa": [{ by: "brief", name: "Google" }],
      news: [{ by: "brief" }],
      given: [{ by: "launch" }],
    });
  });
});

describe("an owner's list of keys", () => {
  const owners = useAttachedOwners("tavi-credential-uses-");

  it("says what uses each when asked, and lists them still when that cannot be read", ATTACHED, async () => {
    const directory = owners.tempDirectory();
    const file = (name: string, value: string): string => {
      const path = join(directory, name);
      writeFileSync(path, value, { mode: 0o600 });
      return path;
    };
    for (const argv of [
      ["channels", "add", "telegram", "--secret-file", `token=${file("bot", "123456789:AAexampleexampleexampleexampleexample")}`],
      ["credentials", "set", "left-over", "--file", file("left", "a-value")],
      ["credentials", "set", "stripe.acme", "--file", file("stripe", "a-value")],
      ["credentials", "set", "jev", "--file", file("jev", "a-value")],
    ])
      expect(
        await main([...argv, "--data-dir", directory], { io: { stdout: () => {}, stderr: () => {}, isTty: false } }),
        argv.join(" "),
      ).toBe(EXIT.ok);
    const { handle } = await owners.startOwner(createFixtureModel({ turns: [] }), { directory });
    const client = await owners.attach(handle);
    const { routerRepository } = handle.runtime;
    const { repositories } = handle.runtime.store.asPort();
    const project = { id: "acme", name: "Acme", stripeCredentialRef: "stripe.acme" };
    await repositories.projects.create({ workspaceId: "default", project, enabled: false, now: "2026-12-29T10:00:00.000Z" });
    const principalId = handle.runtime.access.resolveWorkspace("default")?.principalId ?? "";
    const scope = { workspaceId: "default", principalId };
    const { settings, revision } = await routerRepository.configuration(scope);
    await routerRepository.configure(scope, { ...settings, providerSettings: { "tavi.router": { credentialRef: "jev" } } }, revision);
    let asked = 0;
    const list = async (more: { readonly uses?: boolean } = {}) => {
      const answer = await client.request("credentials", { action: "list", ...more }, `keys-${String(++asked)}`);
      if (!answer.ok) throw new Error(answer.error?.message);
      return answer.result as { readonly credentials: readonly string[]; readonly uses?: CredentialUses };
    };
    expect(await list()).not.toHaveProperty("uses");
    const { credentials, uses = {} } = await list({ uses: true });
    const token = credentials.find((reference) => reference.startsWith("channels.")) ?? "";
    expect(uses[token]).toEqual([{ by: "app", name: "Telegram", health: expect.any(String) as string }]);
    // A parked project's key is still its own, and so is a router's that suggests nothing yet.
    expect(uses["stripe.acme"]).toEqual([{ by: "brief", name: "Stripe (Acme)" }]);
    expect(uses["jev"]).toEqual([{ by: "plugin", name: "Routing by Jev" }]);
    expect(credentials).toContain("left-over");
    expect(uses).not.toHaveProperty("left-over");

    vi.spyOn(handle.runtime.plugins.registry, "list").mockRejectedValue(new Error("the plugins cannot be read"));
    const unread = await list({ uses: true });
    expect(unread.credentials).toEqual(credentials);
    expect(unread).not.toHaveProperty("uses");
  });
});
