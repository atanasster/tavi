// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it } from "vitest";

import { lifecycleWarningText, type LifecycleWarning } from "@tavi/contracts";

import {
  lifecycleNotice,
  roleRows,
  rolesLifecycleNotices,
  type BrowsedModel,
  type ConnectionSummary,
  type RolesDocument,
} from "../../../src/features/settings/models-api.js";
import type { ModelReplacements } from "../../../src/features/settings/lifecycle-api.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { ModelBrowser } from "../../../src/features/settings/ModelBrowser.js";
import { setLocale, translateCore } from "../../../src/lib/i18n.js";
import { announced, freshAnnouncer } from "../../announced.js";
import { close, offeredWords, open, pick } from "../../pick.js";
import { InWorkspace } from "../../support/workspace.js";
import { click, mount, mountSettled, rerender, settle } from "../../support/dom.js";
import { choose, groupOf, rowIn, rowNames } from "../../support/setting-rows.js";

beforeEach(() => void freshAnnouncer());

/** The Models page in a DOM: roles first, one picker for every slot, connections added in a dialog and each with its page. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function type(input: HTMLInputElement | null, value: string): Promise<void> {
  if (input === null) throw new Error("no input");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const byText = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find((candidate) => candidate.textContent === text);
const byLabel = <T extends Element = HTMLButtonElement>(label: string): T | null => document.querySelector<T>(`[aria-label="${label}"]`);

/** The rows of Jobs: the default, then each role. */
const jobs = (): HTMLElement => groupOf(document, "Jobs");
const job = (name: string): HTMLElement => rowIn(jobs(), name);
/** The picker's choices, by the name each shows. */
const choice = (name: string): HTMLInputElement | null | undefined =>
  [...document.querySelectorAll(".picker-row")]
    .find((row) => row.querySelector(".picker-model-name")?.textContent === name)
    ?.querySelector<HTMLInputElement>('input[type="radio"]');

const local: ConnectionSummary = {
  connectionId: "local",
  label: "Local",
  kind: "openai-compatible",
  baseUrl: "http://localhost:1234/v1",
  credentialRef: "local.apiKey",
  localOnly: true,
  defaultModel: null,
};
/** A cloud connection: what Rhumb's catalog covers. */
const cloud: ConnectionSummary = {
  ...local,
  connectionId: "cloud",
  label: "Cloud",
  baseUrl: "https://api.example.com/v1",
  localOnly: false,
};

/** A stateful owner: connections added through the page appear in its next `list`. */
function owner(start: {
  connections: ConnectionSummary[];
  roles: RolesDocument;
  disabledPlugins?: string[];
  lifecycle?: Record<string, BrowsedModel["lifecycle"]>;
  replacements?: Record<string, ModelReplacements>;
  /** Credentials already stored when the page opens. */
  credentials?: string[];
  /** A credential store that refuses every write. */
  storeFails?: boolean;
  /** An owner whose sync finds no key. */
  syncNoKey?: boolean;
  /** What each connection's catalog holds, when not models a (tools), b and c. */
  catalog?: { modelId: string; capabilities: string[] }[];
}) {
  const writes: { command: string; payload: Record<string, unknown> }[] = [];
  const connections = [...start.connections];
  const stored = new Set<string>(start.credentials ?? []);
  let thinks = false;
  const client: SettingsClient = {
    request: async (command, raw) => {
      const payload = raw as Record<string, unknown>;
      const action = payload["action"];
      // The page reads the workspace's settings for the plugins turned off, and writes whether a model on Ollama thinks.
      if (command === "workspace-settings") {
        if (action !== "get") {
          writes.push({ command, payload });
          thinks = payload["value"] === "on";
        }
        return {
          ok: true,
          result: {
            revision: 1,
            settings: {},
            effective: { ollamaThinking: thinks },
            ...(start.disabledPlugins === undefined ? {} : { disabledPlugins: start.disabledPlugins }),
          },
        };
      }
      if (command === "credentials") {
        if (action === "list") return { ok: true, result: { credentials: [...stored], unusable: [] } };
        writes.push({ command, payload });
        if (action === "set" && start.storeFails === true)
          return { ok: false, error: { code: "UNAVAILABLE", message: "the keychain is locked" } };
        if (action === "set") stored.add(String(payload["reference"]));
        return { ok: true, result: {} };
      }
      if (action === "list") return { ok: true, result: connections };
      if (action === "roles") return { ok: true, result: start.roles };
      if (action === "replace") {
        if (payload["confirmed"] === true) writes.push({ command, payload });
        return {
          ok: true,
          result: {
            usedBy: [
              { kind: "role", workspaceId: "default", detail: "main" },
              { kind: "chat", workspaceId: "default", count: 2 },
            ],
            ...(payload["confirmed"] === true
              ? {
                  changed: [{ kind: "role", workspaceId: "default", detail: "main" }],
                  skipped: [],
                  failed: [{ use: { kind: "chat", workspaceId: "default" }, error: "database is locked" }],
                }
              : {}),
          },
        };
      }
      if (action === "lifecycle")
        return {
          ok: true,
          result: {
            checkedAt: null,
            warnings: Object.entries(start.replacements ?? {}).map(([target, replacements]) => {
              const [connectionId, model] = target.split("/");
              return { connectionId, model, level: "warning", says: [], replacements };
            }),
            unread: [],
          },
        };
      if (action === "show")
        return {
          ok: true,
          result: {
            catalog: (start.catalog ?? ["a", "b", "c"].map((modelId) => ({ modelId, capabilities: modelId === "a" ? ["tools"] : [] }))).map(
              ({ modelId, capabilities }) => ({
                connectionId: payload["connectionId"],
                modelId,
                provenance: "live",
                state: "available",
                capabilities,
                ...(start.lifecycle?.[modelId] === undefined ? {} : { lifecycle: start.lifecycle[modelId] }),
              }),
            ),
          },
        };
      writes.push({ command, payload });
      if (action === "add")
        connections.push({
          ...local,
          connectionId: String(payload["connectionId"]),
          label: String(payload["label"]),
          baseUrl: String(payload["baseUrl"]),
          credentialRef: String(payload["credentialRef"]),
          localOnly: false,
        });
      if (action === "discover") return { ok: true, result: { models: [{}, {}, {}] } };
      if (action === "sync" && start.syncNoKey === true)
        return { ok: true, result: { skipped: "no-key", hint: "Store a Rhumb key first." } };
      if (action === "sync")
        return {
          ok: true,
          result: { warnings: [{ connectionId: "openai", model: "gpt-5", level: "warning", says: ["retires on 2026-12-11"] }], unread: [] },
        };
      return { ok: true, result: { restartRequired: false } };
    },
  };
  return { client, writes };
}

describe("the Models page", () => {
  it("says each model's lifecycle today, and which models the default and roles use that warn", () => {
    const at = { catalogVersion: "v", checkedAt: "2026-11-01T00:00:00.000Z" };
    const model = (modelId: string, lifecycle?: BrowsedModel["lifecycle"]): BrowsedModel => ({
      connectionId: "openai",
      modelId,
      provenance: "live",
      state: "available",
      capabilities: [],
      connectionLabel: "OpenAI",
      stale: false,
      ...(lifecycle === undefined ? {} : { lifecycle }),
    });
    const today = "2026-11-20";
    expect(lifecycleNotice(model("a"), today)).toBeUndefined();
    expect(lifecycleNotice(model("a", { status: "ga", ...at }), today)).toBeUndefined();
    expect(lifecycleNotice(model("a", { status: "deprecated", retiresOn: "2026-11-19", ...at }), today)).toMatchObject({
      level: "error",
      label: "Retired",
    });
    expect(lifecycleNotice(model("a", { status: "ga", redirect: { to: "b", on: "2026-12-01" }, ...at }), today)).toMatchObject({
      level: "warning",
      label: "Redirecting",
    });
    const models = [
      model("gpt-5", { status: "deprecated", retiresOn: "2026-12-11", ...at }),
      model("o3", { status: "deprecated", deprecatedOn: "2026-10-01", ...at }),
      model("gpt-4.1", { status: "ga", ...at }),
    ];
    const roles: RolesDocument = {
      workspaceDefault: { target: { connectionId: "openai", model: "gpt-5" } },
      resolved: [],
      roles: [
        {
          workspaceId: "default",
          role: "fast",
          target: { connectionId: "openai", model: "gpt-4.1" },
          fallback: [
            { connectionId: "openai", model: "gpt-5" },
            { connectionId: "openai", model: "o3" },
          ],
          updatedAt: "2026-11-01T00:00:00.000Z",
        } as never,
      ],
    };
    // gpt-5 once though named twice; o3's deprecation is a notice only, not a banner.
    expect(rolesLifecycleNotices({ models, roles }, today).map((entry) => entry.target)).toEqual(["openai/gpt-5"]);
  });

  it("says every lifecycle warning through contracts' lifecycleWarningText, in the page's language", async () => {
    const date = "2026-12-01";
    const warnings: LifecycleWarning[] = [
      { level: "error", code: "retired" },
      { level: "error", code: "retired", date, days: -1 },
      { level: "warning", code: "redirected", to: "b" },
      { level: "warning", code: "redirected", to: "b", via: "router", date, days: -1 },
      { level: "warning", code: "redirects_soon", to: "b" },
      { level: "warning", code: "redirects_soon", to: "b", via: "router", date, days: 10 },
      { level: "warning", code: "retires_soon" },
      { level: "warning", code: "retires_soon", date, days: 10 },
      { level: "info", code: "end_claimed" },
      { level: "info", code: "end_claimed", date, days: 10 },
      { level: "info", code: "end_claimed", date, days: 0 },
      { level: "info", code: "end_claimed", date, days: -3 },
      { level: "info", code: "deprecated" },
      { level: "info", code: "deprecated", date, days: -1 },
      { level: "info", code: "price_changes" },
      { level: "info", code: "price_changes", date, days: 10 },
    ];
    // The badge's title is the warnings in contracts' words: English as the CLI and the doctor say them.
    const lifecycle = {
      status: "deprecated" as const,
      retiresOn: "2026-11-19",
      redirect: { to: "b", via: "router", on: "2026-11-15" },
      catalogVersion: "v",
      checkedAt: "2026-11-01T00:00:00.000Z",
    };
    const browsed: BrowsedModel = {
      connectionId: "openai",
      modelId: "a",
      provenance: "live",
      state: "available",
      capabilities: [],
      connectionLabel: "OpenAI",
      stale: false,
      lifecycle,
    };
    const today = "2026-11-10";
    expect(lifecycleNotice(browsed, today)?.text).toBe(
      "will be answered and billed as b (via router) on 2026-11-15; retires on 2026-11-19",
    );
    for (const warning of warnings) expect(lifecycleWarningText(warning, translateCore)).toBe(lifecycleWarningText(warning));
    // In Bulgarian every clause comes from the core catalogue, none left in English.
    await setLocale("bg");
    try {
      for (const warning of warnings) expect(lifecycleWarningText(warning, translateCore)).not.toBe(lifecycleWarningText(warning));
      expect(lifecycleNotice(browsed, today)?.text).toBe(
        "ще отговаря и ще се таксува като b (през router) от 2026-11-15; спира на 2026-11-19",
      );
    } finally {
      await setLocale("en");
    }
  });

  it("resolves each role to its own chain, the default, or nothing", () => {
    const main = {
      workspaceId: "default",
      role: "main" as const,
      target: { connectionId: "local", model: "a" },
      fallback: [{ connectionId: "local", model: "b" }],
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const withDefault = roleRows({ workspaceDefault: { target: { connectionId: "local", model: "c" } }, resolved: [], roles: [main] });
    expect(withDefault.find((row) => row.role === "main")).toMatchObject({
      source: "override",
      target: main.target,
      fallback: main.fallback,
    });
    expect(withDefault.find((row) => row.role === "fast")).toMatchObject({ source: "default", target: { model: "c" } });
    // Embedding is served by its own binding alone, as the owner's embedding role is: never the default.
    expect(withDefault.find((row) => row.role === "embedding")).toMatchObject({ source: "unset" });
    expect(roleRows({ workspaceDefault: null, resolved: [], roles: [] }).every((row) => row.source === "unset")).toBe(true);
  });

  it("adds a first connection with a masked key, then asks for a default model", async () => {
    const fake = owner({ connections: [], roles: { workspaceDefault: null, resolved: [], roles: [] } });
    await mount(
      <InWorkspace client={fake.client} workspaceId="default">
        <ModelBrowser />
      </InWorkspace>,
    );
    expect(document.body.textContent).toContain("Connect a model provider");
    await click(byText("Add connection"));
    await click([...document.querySelectorAll(".provider-tile")].find((tile) => tile.textContent?.startsWith("OpenRouter")));

    // Each step has the focus: the provider's key first, and on the way back the provider left.
    expect(document.activeElement).toBe(byLabel("Model API key"));
    await click(byText("← All providers"));
    expect(document.activeElement?.textContent).toContain("OpenRouter");
    await click(document.activeElement);

    // Beside the documentation, a link to where an OpenRouter key is made.
    const create = [...document.querySelectorAll<HTMLAnchorElement>("a")].find((link) => link.textContent === "Create a key at OpenRouter");
    expect(create?.href).toBe("https://openrouter.ai/settings/keys");

    // A key is not a login: no password field for a password manager to fill.
    expect(document.querySelectorAll('input[type="password"]')).toHaveLength(0);
    const key = byLabel<HTMLInputElement>("Model API key");
    expect(key?.className).toBe("secret");
    expect(key?.autocomplete).toBe("off");

    await click(byText("Connect and discover models"));
    expect(document.body.textContent).toContain("Enter the provider key.");
    expect(fake.writes).toHaveLength(0);

    await type(key, "test-key");
    await click(byText("Connect and discover models"));
    expect(fake.writes.map((row) => `${row.command}:${row.payload["action"]}`)).toEqual([
      "credentials:set",
      "models:add",
      "models:discover",
    ]);
    expect(fake.writes[1]?.payload).toMatchObject({ connectionId: "openrouter", baseUrl: "https://openrouter.ai/api/v1" });
    expect(announced()).toContain("Discovered 3 models.");

    // No default yet: the default's picker opens, and a pick saves it.
    expect(document.querySelector(".modal h2")?.textContent).toBe("Default model");
    const choices = document.querySelectorAll<HTMLInputElement>('.picker-list input[type="radio"]');
    expect(choices).toHaveLength(3);
    await click(choices[0]);
    await click(byText("Save"));
    expect(fake.writes.at(-1)?.payload).toMatchObject({ action: "set-default", connectionId: "openrouter", model: "a" });
    expect(document.querySelector(".modal")).toBeNull();
  });

  it("names each role in Bulgarian, never its English id", async () => {
    await setLocale("bg");
    try {
      const fake = owner({
        connections: [local],
        roles: { workspaceDefault: { target: { connectionId: "local", model: "a" } }, resolved: [], roles: [] },
      });
      await mount(
        <InWorkspace client={fake.client} workspaceId="default">
          <ModelBrowser />
        </InWorkspace>,
      );
      expect(rowNames(groupOf(document, "Дейности"))).toEqual([
        "По подразбиране",
        "Основен",
        "Извличане",
        "Сбиване",
        "Бърз",
        "Ембединги",
        "Зрение",
      ]);
    } finally {
      await setLocale("en");
    }
  });

  it("edits a role's primary and ordered fallbacks in one picker, and resets it to the default", async () => {
    const main = {
      workspaceId: "default",
      role: "main" as const,
      target: { connectionId: "local", model: "a" },
      fallback: [{ connectionId: "local", model: "b" }],
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const fake = owner({
      connections: [local],
      roles: { workspaceDefault: { target: { connectionId: "local", model: "a" } }, resolved: [], roles: [main] },
    });
    await mount(
      <InWorkspace client={fake.client} workspaceId="default">
        <ModelBrowser />
      </InWorkspace>,
    );

    expect(rowNames(jobs())).toHaveLength(7);
    expect(job("Default").textContent).toContain("a Local");
    expect(job("Main").textContent).toContain("if it fails: b (Local)");
    expect(job("Fast").textContent).toContain("Uses default · a");
    // Embedding is never served by the default: it says what an unbound one means, and is not marked as a gap.
    expect(job("Embedding").textContent).toContain("without a model, memory search matches words only");
    expect(document.querySelector(".badge-warning")).toBeNull();
    expect(document.querySelector('a[href="/settings/models/local"]')?.textContent).toContain("3 models");

    await click(byLabel("Change: Model for main"));
    expect(choice("Use the default")?.checked).toBe(false);
    expect(document.querySelector(".picker-chain")?.textContent).toContain("Primary");
    await click(byLabel("Add c as a fallback"));
    expect(byLabel("Add a as a fallback")?.disabled).toBe(true);
    await click(byLabel("Move c earlier"));
    await click(byLabel("Remove b from fallbacks"));
    await click(byText("Save"));
    expect(fake.writes.at(-1)?.payload).toMatchObject({
      action: "set-role",
      role: "main",
      connectionId: "local",
      model: "a",
      fallback: [{ connectionId: "local", model: "c" }],
    });

    // Back to the default is the list's first choice.
    await click(byLabel("Change: Model for main"));
    await click(choice("Use the default"));
    expect(document.querySelector(".picker-chain")?.textContent).toBe("PrimaryUse the default");
    await click(byText("Save"));
    expect(fake.writes.at(-1)?.payload).toMatchObject({ action: "clear-role", role: "main" });

    // A job that has no model of its own has that chosen, and saving it so changes nothing.
    const made = fake.writes.length;
    await click(byLabel("Change: Model for fast"));
    expect(choice("Use the default")?.checked).toBe(true);
    await click(byText("Save"));
    expect(document.querySelector(".modal")).toBeNull();
    expect(fake.writes).toHaveLength(made);
    await click(byLabel("Change: Model for embedding"));
    expect(choice("No model")?.checked).toBe(true);
    await click(byText("Cancel"));
    await click(byLabel("Change: Default model"));
    await click(choice("No model"));
    await click(byText("Save"));
    expect(fake.writes.at(-1)?.payload).toEqual({ action: "clear-default", workspaceId: "default" });
  });

  it("lists only models that read images for the vision role, tagged image, and counts in its search what it lists (SER8 RT-UI-3, RT-UI-8)", async () => {
    const fake = owner({
      connections: [local],
      roles: { workspaceDefault: { target: { connectionId: "local", model: "gpt-oss-20b" } }, resolved: [], roles: [] },
      catalog: [
        { modelId: "gpt-oss-20b", capabilities: ["tools"] },
        { modelId: "gemma-4-26b-a4b-text", capabilities: ["tools"] },
        { modelId: "qwen4-35b", capabilities: ["tools"] },
        { modelId: "qwen3-embed", capabilities: ["embedding"] },
        { modelId: "qwen3.5-2b", capabilities: ["video"] },
      ],
    });
    await mount(
      <InWorkspace client={fake.client} workspaceId="default">
        <ModelBrowser />
      </InWorkspace>,
    );
    const listed = () => [...document.querySelectorAll(".picker-row .picker-model-name")].map((name) => name.textContent);
    const search = () => document.querySelector<HTMLInputElement>('.picker-filters input[aria-label="Search models"]')?.placeholder;

    await click(byLabel("Change: Model for vision"));
    // gemma-4-26b-a4b-text is a Gemma 4, which the owner counts as reading images by its name.
    expect(listed()).toEqual(["No model", "gemma-4-26b-a4b-text", "qwen3.5-2b"]);
    expect(search()).toBe("Search 2 models");
    const qwen = [...document.querySelectorAll(".picker-row")].find((row) => row.textContent?.includes("qwen3.5-2b"));
    expect([...(qwen?.querySelectorAll(".badge") ?? [])].map((badge) => badge.textContent)).toEqual(["image", "video"]);
    await click(byText("Cancel"));

    await click(byLabel("Change: Model for embedding"));
    expect(listed()).toEqual(["No model", "qwen3-embed"]);
    expect(search()).toBe("Search 1 model");
    await click(byText("Cancel"));

    await click(byLabel("Change: Model for main"));
    expect(listed()).toHaveLength(5);
    expect(listed()[0]).toBe("Use the default");
    expect(search()).toBe("Search 4 models");
  });

  it("stores a Rhumb key from Model retirements, then checks the models in use on demand", async () => {
    const roles: RolesDocument = { workspaceDefault: null, resolved: [], roles: [] };
    const fake = owner({ connections: [local, cloud], roles });
    const host = await mountSettled(
      <InWorkspace client={fake.client} workspaceId="default">
        <ModelBrowser />
      </InWorkspace>,
    );
    expect(host.textContent).toContain("Model retirements");
    expect(host.querySelector<HTMLAnchorElement>('a[href="https://rhumbdata.com/sign-up"]')).not.toBeNull();
    expect(host.textContent).toContain("Only the names of your providers are sent, never which models you use.");
    await click(byText("Add key…"));
    await type(document.querySelector<HTMLInputElement>("#rhumb-key"), "rk_test_1");
    await click(byText("Store key"));
    await settle();
    expect(fake.writes).toContainEqual({ command: "credentials", payload: { action: "set", reference: "rhumb", value: "rk_test_1" } });
    expect(document.querySelector(".modal")).toBeNull();
    await click(byText("Check now"));
    await settle();
    expect(fake.writes.some((write) => write.command === "models" && write.payload["action"] === "sync")).toBe(true);
    expect(host.textContent).toContain("openai/gpt-5 retires on 2026-12-11");
  });

  it("shows no Model retirements when every connection is local, which Rhumb does not cover (SER8 UI-21)", async () => {
    const roles: RolesDocument = { workspaceDefault: null, resolved: [], roles: [] };
    const fake = owner({ connections: [local], roles });
    const host = await mountSettled(
      <InWorkspace client={fake.client} workspaceId="default">
        <ModelBrowser />
      </InWorkspace>,
    );
    expect(host.textContent).toContain("Local");
    expect(host.textContent).not.toContain("Model retirements");
    expect(byText("Add key…")).toBeUndefined();
  });

  it("keeps a key the store refused, to try again, and stores nothing blank", async () => {
    const roles: RolesDocument = { workspaceDefault: null, resolved: [], roles: [] };
    const fake = owner({ connections: [local, cloud], roles, storeFails: true });
    const host = await mountSettled(
      <InWorkspace client={fake.client} workspaceId="default">
        <ModelBrowser />
      </InWorkspace>,
    );
    const store = () => byText("Store key") as HTMLButtonElement | null;
    await click(byText("Add key…"));
    await type(document.querySelector<HTMLInputElement>("#rhumb-key"), "   ");
    expect(store()?.disabled).toBe(true);
    await type(document.querySelector<HTMLInputElement>("#rhumb-key"), "rk_test_2");
    await click(store());
    await settle();
    expect(document.querySelector(".modal")?.textContent).toContain("the keychain is locked");
    // The dialog stays, with the key in it, for another try.
    expect(document.querySelector<HTMLInputElement>("#rhumb-key")?.value).toBe("rk_test_2");
    expect(store()?.disabled).toBe(false);
    expect(host.textContent).not.toContain("Check now");
  });

  it("offers Check now, and to replace the key, when one is already stored; a sync without one says why", async () => {
    const roles: RolesDocument = { workspaceDefault: null, resolved: [], roles: [] };
    const fake = owner({ connections: [local, cloud], roles, credentials: ["rhumb"], syncNoKey: true });
    const host = await mountSettled(
      <InWorkspace client={fake.client} workspaceId="default">
        <ModelBrowser />
      </InWorkspace>,
    );
    expect(byText("Replace…")).toBeDefined();
    expect(host.textContent).toContain("A Rhumb key is stored");
    await click(byText("Check now"));
    await settle();
    expect(host.textContent).toContain("Store a Rhumb key first.");
  });

  it("names the models in use that retire above the roles, and counts them on their connection", async () => {
    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    const roles: RolesDocument = { workspaceDefault: null, activeTarget: { connectionId: "local", model: "a" }, resolved: [], roles: [] };
    const fake = owner({
      connections: [local],
      roles,
      lifecycle: { a: { status: "deprecated", retiresOn: soon, catalogVersion: "v", checkedAt: "2026-11-20T08:00:00.000Z" } },
      replacements: { "local/a": { provider: { model: "b" }, rhumb: [{ for: "agent", model: "c" }] } },
    });
    const host = await mountSettled(
      <InWorkspace client={fake.client} workspaceId="default">
        <ModelBrowser />
      </InWorkspace>,
    );
    const banner = host.querySelector('[aria-labelledby="lifecycle-banner-title"]');
    expect(banner?.textContent).toContain(`local/a retires on ${soon}`);
    // The provider's choice, then Rhumb's pick, each named as such.
    expect([...(banner?.querySelectorAll(".lifecycle-replacements li") ?? [])].map((item) => item.textContent)).toEqual([
      "Provider's choice: b",
      "Rhumb suggests c (with tools)",
    ]);

    // Replace lists every use first, and moves nothing before the yes.
    await click(byText("Replace with c (with tools)"));
    await settle();
    const dialog = document.querySelector(".modal");
    expect(dialog?.querySelector("h2")?.textContent).toBe("Replace a with c?");
    expect([...(dialog?.querySelectorAll(".replace-uses li") ?? [])].map((item) => item.textContent)).toEqual([
      "The main job",
      "2 chats that chose it",
    ]);
    expect(fake.writes.some((write) => write.payload["action"] === "replace")).toBe(false);
    expect(byText("Replace with b (provider's choice)")).toBeDefined();
    const confirm = [...(dialog?.querySelectorAll("button") ?? [])].find((button) => button.textContent === "Replace");
    await click(confirm);
    await settle();
    expect(fake.writes.find((write) => write.payload["action"] === "replace")?.payload).toMatchObject({
      connectionId: "local",
      model: "a",
      replaceWith: { connectionId: "local", model: "c" },
      confirmed: true,
    });
    expect(host.textContent).toContain(
      "Replaced local/a with local/c in 1 place. Not done: 1 chat that chose it failed: database is locked.",
    );
    expect(host.querySelector('a[href="/settings/models/local"]')?.textContent).toContain("1 model retired, retiring or redirected");
  });

  it("shows no video controls while tavi.video is off", async () => {
    const roles: RolesDocument = { workspaceDefault: null, resolved: [], roles: [] };
    const page = async (disabledPlugins?: string[], providerId?: string) => {
      const fake = owner({ connections: [local], roles, ...(disabledPlugins === undefined ? {} : { disabledPlugins }) });
      const host = await mountSettled(
        <InWorkspace client={fake.client} workspaceId="default">
          <ModelBrowser providerId={providerId} />
        </InWorkspace>,
      );
      return host.textContent ?? "";
    };
    expect(await page()).toContain("Video analysers");
    expect(await page([], "local")).toContain("Native video");
    expect(await page(["tavi.video"])).not.toContain("Video analysers");
    expect(await page(["tavi.video"], "local")).not.toContain("Native video");
  });
});

describe("Think before answering", () => {
  const roles: RolesDocument = { workspaceDefault: null, resolved: [], roles: [] };
  const row = (): HTMLElement => rowIn(groupOf(document, "Ollama"), "Think before answering");

  it("lets a model on Ollama think again, and turns it back off as the default is", async () => {
    const fake = owner({ connections: [{ ...local, baseUrl: "http://localhost:11434/v1" }], roles });
    await mountSettled(
      <InWorkspace client={fake.client} workspaceId="default">
        <ModelBrowser />
      </InWorkspace>,
    );
    expect(row().textContent).toContain("answers a chat at once");
    const button = row().querySelector<HTMLElement>('[role="switch"], input[type="checkbox"]');
    if (button === null) throw new Error("no switch");
    await click(button);
    await settle();
    expect(row().textContent).toContain("can take minutes");
    await click(button);
    await settle();
    expect(fake.writes.map(({ payload }) => [payload["action"], payload["key"], payload["value"]])).toEqual([
      ["set", "ollamaThinking", "on"],
      ["unset", "ollamaThinking", undefined],
    ]);
  });

  it("is not there without an Ollama", async () => {
    const fake = owner({ connections: [local], roles });
    const host = await mountSettled(
      <InWorkspace client={fake.client} workspaceId="default">
        <ModelBrowser />
      </InWorkspace>,
    );
    expect(host.textContent).not.toContain("Think before answering");
  });
});

describe("a provider's page", () => {
  const roles: RolesDocument = { workspaceDefault: null, resolved: [], roles: [] };
  /** The page of `connection`, beside `others`, and where it went from there. */
  const provider = async (connection: ConnectionSummary, others: ConnectionSummary[] = [], credentials: string[] = []) => {
    const fake = owner({ connections: [connection, ...others], roles, credentials });
    const went: unknown[][] = [];
    const page = await mountSettled(
      <InWorkspace client={fake.client} workspaceId="default">
        <ModelBrowser providerId={connection.connectionId} onOpen={(...to) => went.push(to)} />
      </InWorkspace>,
    );
    return { ...fake, page, went };
  };

  it("opens from its row on the list, says what it offers, and leads back", async () => {
    const fake = owner({ connections: [local], roles });
    const went: unknown[][] = [];
    await mountSettled(
      <InWorkspace client={fake.client} workspaceId="default">
        <ModelBrowser onOpen={(...to) => went.push(to)} />
      </InWorkspace>,
    );
    await click(document.querySelector('a[href="/settings/models/local"]'));
    expect(went).toEqual([["models", "local"]]);

    const { page, writes, went: from } = await provider(local);
    expect(page.querySelector("h1")?.textContent).toBe("Local");
    expect(page.textContent).toContain("3 models");
    expect(page.textContent).toContain("http://localhost:1234/v1");
    await click(byLabel("Rediscover Local's models"));
    expect(writes.at(-1)?.payload).toEqual({ action: "discover", connectionId: "local" });
    expect(announced()).toContain("Discovered 3 models.");
    await click(page.querySelector('.settings-up a[href="/settings/models"]'));
    expect(from).toEqual([["models", undefined]]);
  });

  it("replaces a key in a dialog that says who else uses it, and never shows it", async () => {
    const { page, writes } = await provider(cloud, [{ ...cloud, connectionId: "twin", label: "Twin" }], [cloud.credentialRef]);
    const row = rowIn(page, "API key");
    expect(row.textContent).toContain("Stored");
    await click(byText("Replace…"));
    expect(document.querySelector(".modal")?.textContent).toContain("Twin uses the same key");
    await type(document.querySelector<HTMLInputElement>(".modal input"), "replacement");
    await click(byText("Store key"));
    await settle();
    expect(writes.map(({ payload }) => payload)).toEqual([
      { action: "set", reference: "local.apiKey", value: "replacement" },
      { action: "rebind", connectionId: "cloud", credentialRef: "local.apiKey" },
    ]);
    expect(document.querySelector(".modal")).toBeNull();
    expect(page.textContent).not.toContain("replacement");
  });

  it("uses another stored key in its place", async () => {
    const { page, writes } = await provider(cloud, [], [cloud.credentialRef, "work.apiKey"]);
    await choose(page, "API key", "Use another stored key…");
    expect(byText("Save")?.disabled).toBe(true);
    const keys = byLabel("Stored key");
    await open(keys);
    // By name, without the one it has.
    expect(offeredWords()).toEqual(["Choose a key…", "work API key"]);
    await close();
    await pick(keys, "work.apiKey");
    await click(byText("Save"));
    expect(writes.at(-1)?.payload).toEqual({ action: "rebind", connectionId: "cloud", credentialRef: "work.apiKey" });
    expect(page.textContent).toContain("Saved.");
    // One that is not listed is written under Details.
    await choose(page, "API key", "Use another stored key…");
    await type(document.querySelector<HTMLInputElement>(".modal details input"), "far.apiKey");
    await click(byText("Save"));
    expect(writes.at(-1)?.payload).toEqual({ action: "rebind", connectionId: "cloud", credentialRef: "far.apiKey" });
  });

  it("says of a server at home that it usually takes no key, not that one is stored", async () => {
    const { page } = await provider(local, [], [local.credentialRef]);
    expect(rowIn(page, "API key").querySelector(".setting-value")).toBeNull();
    expect(byText("Add key…")).toBeDefined();
  });

  it("changes local only and the wait as tavi models add does, each on its row (SER8 UI-20)", async () => {
    const { page, writes } = await provider(local);
    const localOnly = byLabel("Local only");
    expect(localOnly?.getAttribute("aria-checked")).toBe("true");
    await click(localOnly);
    expect(writes.at(-1)?.payload).toMatchObject({
      action: "add",
      connectionId: "local",
      localOnly: false,
      streamFirstByteSeconds: "default",
    });
    const wait = rowIn(page, "Seconds to wait for an answer to begin").querySelector("input");
    await type(wait, "soon");
    expect(byText("Save")?.disabled).toBe(true);
    await type(wait, "600");
    await click(byText("Save"));
    expect(writes.at(-1)?.payload).toMatchObject({ action: "add", connectionId: "local", streamFirstByteSeconds: 600 });
    // What the first change left goes with the second, though the page still reads the connection as it was.
    expect(writes.at(-1)?.payload).toMatchObject({ localOnly: false });
  });

  it("shows a key that was missing as stored once it is added", async () => {
    const { page } = await provider(cloud);
    expect(rowIn(page, "API key").querySelector(".setting-value")).toBeNull();
    await click(byText("Add key…"));
    await type(document.querySelector<HTMLInputElement>(".modal input"), "new-key");
    await click(byText("Store key"));
    await settle();
    expect(rowIn(page, "API key").querySelector(".setting-value")?.textContent).toBe("Stored");
    expect(byText("Replace…")).toBeDefined();
  });

  it("keeps what was said on one connection's page off another's", async () => {
    const fake = owner({ connections: [local, cloud], roles });
    const at = (providerId: string) => (
      <InWorkspace client={fake.client} workspaceId="default">
        <ModelBrowser providerId={providerId} />
      </InWorkspace>
    );
    const view = await mountSettled(at("local"));
    await click(byLabel("Rediscover Local's models"));
    expect(view.querySelector(".page-note, .note")?.textContent ?? view.textContent).toContain("Discovered 3 models.");
    // As the browser's Back does, and the list of Settings: no link of this page was followed.
    await rerender(at("cloud"));
    await settle();
    expect(view.querySelector("h1")?.textContent).toBe("Cloud");
    expect(view.textContent).not.toContain("Discovered 3 models.");
  });

  it("removes it only when confirmed, and goes back to the list", async () => {
    const { client, writes, went } = await provider(local);
    await click(byText("Remove…"));
    expect(document.querySelector(".modal h2")?.textContent).toBe("Remove Local?");
    expect(writes).toHaveLength(0);
    await click([...document.querySelectorAll(".modal button")].find((button) => button.textContent === "Remove connection"));
    await settle();
    expect(writes.at(-1)?.payload).toEqual({ action: "remove", connectionId: "local" });
    expect(went).toEqual([["models"]]);
    // Said on the list, where the reader is by then.
    await rerender(
      <InWorkspace client={client} workspaceId="default">
        <ModelBrowser />
      </InWorkspace>,
    );
    await settle();
    expect(announced()).toContain("Removed Local.");
  });

  it("leaves one that a plugin manages to Plugins, and says when there is none by that name", async () => {
    const { page } = await provider({
      ...cloud,
      providerBinding: { instanceId: "acme.models", workspaceId: "default", principalId: "operator", bindingHash: "h" },
    });
    const managed = rowIn(page, "Managed by a plugin");
    expect(managed.querySelector(".setting-help")?.textContent).not.toContain("acme.models");
    expect(managed.querySelector("details")?.textContent).toContain("acme.models");
    expect(byText("Remove…")).toBeUndefined();
    const fake = owner({ connections: [local], roles });
    const gone = await mountSettled(
      <InWorkspace client={fake.client} workspaceId="default">
        <ModelBrowser providerId="nobody" />
      </InWorkspace>,
    );
    expect(gone.textContent).toContain("This provider is no longer connected.");
  });
});
